#!/usr/bin/env bash
# PhotoX updater. Brings an installed PhotoX to a newer version and restarts it.
# Your .env, photos, database and settings are never touched.
#
#   sudo bash update.sh                    run inside the NEW PhotoX folder you copied to the server,
#                                          or inside the installed folder when it is a git checkout
#   sudo bash update.sh /path/to/photox    a folder, .tar.gz or .zip with the new version
#   sudo bash update.sh https://.../photox.tar.gz | <git URL>
#   sudo bash update.sh --rollback         put the previous version back
#
# Options: --yes (no questions), --no-pull (don't refresh db/caddy/cloudflared images), --keep-images
set -Eeuo pipefail

B=$'\e[1m' G=$'\e[32m' Y=$'\e[33m' R=$'\e[31m' N=$'\e[0m'
[ -t 1 ] || { B='' G='' Y='' R='' N=''; }
say() { printf '%s==>%s %s\n' "$B" "$N" "$*"; }
ok() { printf '  %sok%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*" >&2; }
die() { printf '%serror:%s %s\n' "$R" "$N" "$*" >&2; exit 1; }
trap 'die "update stopped at line $LINENO. Nothing after that step ran; the running PhotoX keeps working until it is restarted."' ERR

YES=0 PULL=1 PRUNE=1 ROLLBACK=0 SOURCE=
for a in "$@"; do
  case "$a" in
    -y | --yes) YES=1 ;;
    --no-pull) PULL=0 ;;
    --keep-images) PRUNE=0 ;;
    --rollback) ROLLBACK=1 ;;
    -h | --help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown option $a (see --help)" ;;
    *) SOURCE=$a ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run it with sudo: sudo bash $0 $*"
if ! command -v docker > /dev/null || ! docker compose version > /dev/null 2>&1; then die "docker compose is not available"; fi

is_photox_dir() { [ -f "$1/docker-compose.yml" ] && [ -f "$1/server/package.json" ] && [ -f "$1/deploy/host/photox-sysbackup" ]; }
version_of() { sed -n "/^  version: '/{s/^  version: '\([^']*\)'.*/\1/p;q;}" "$1/server/src/config.ts" 2> /dev/null || true; }
confirm() {
  [ "$YES" = 1 ] && return 0
  local r; read -r -p "$1 [Y/n] " r < /dev/tty || r=n
  case "$r" in '' | y | Y | yes) return 0 ;; *) return 1 ;; esac
}
# 0.10.0 > 0.9.2: compare as version numbers, not text.
newer_or_same() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n1)" = "$1" ]; }

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
CONF=/etc/photox/install.conf
INSTALL_DIR=${PX_INSTALL_DIR:-}
[ -z "$INSTALL_DIR" ] && [ -f "$CONF" ] && INSTALL_DIR=$(sed -n '/^INSTALL_DIR=/{s/^INSTALL_DIR=//p;q;}' "$CONF")
[ -z "$INSTALL_DIR" ] && is_photox_dir "$SCRIPT_DIR" && [ -f "$SCRIPT_DIR/.env" ] && INSTALL_DIR=$SCRIPT_DIR
INSTALL_DIR=${INSTALL_DIR:-/opt/photox}
if ! is_photox_dir "$INSTALL_DIR" || [ ! -f "$INSTALL_DIR/.env" ]; then
  die "no installed PhotoX in $INSTALL_DIR (no docker-compose.yml or .env). For a first install run install.sh; for another folder set PX_INSTALL_DIR=/path"
fi
BACKUPS=/var/backups/photox-app
dc() { (cd "$INSTALL_DIR" && docker compose "$@"); }
OLD_VERSION=$(version_of "$INSTALL_DIR")

copy_into_place() {
  command -v rsync > /dev/null || { say "installing rsync"; apt-get install -y -qq rsync > /dev/null; }
  # Same rules as install.sh: --delete keeps the folder identical to the new version, the protect rules keep your settings.
  rsync -a --no-owner --no-group --chmod=go-w --delete \
    --filter='protect /.env' --filter='protect /.env.before-encrypted-db' --filter='protect /.env.bak.*' \
    --exclude=/.env --exclude=/.env.before-encrypted-db --exclude='/.env.bak.*' \
    --exclude=node_modules/ --exclude=/server/data/ --exclude=/web/dist/ --exclude=/mobile/build/ --exclude=/mobile/.dart_tool/ --exclude=/.git/ \
    "$1/" "$INSTALL_DIR/"
  chmod 0755 "$INSTALL_DIR"
}

save_rollback_copy() {
  mkdir -p "$BACKUPS"; chmod 0700 "$BACKUPS"
  local f; f="$BACKUPS/photox-${OLD_VERSION:-unknown}-$(date +%Y%m%d-%H%M%S).tar.gz"
  tar -czf "$f" -C "$INSTALL_DIR" --exclude=./.env --exclude='./.env.*' --exclude=./node_modules --exclude=./.git --exclude=./server/data .
  # Keep the last 3 versions.
  find "$BACKUPS" -maxdepth 1 -name 'photox-*.tar.gz' -printf '%T@ %p\n' | sort -rn | tail -n +4 | cut -d' ' -f2- | xargs -r rm -f
  ok "previous version saved to $f (sudo bash update.sh --rollback puts it back)"
}

backup_env() {
  local f; f="$INSTALL_DIR/.env.bak.$(date +%Y%m%d-%H%M%S)"
  install -m 0600 "$INSTALL_DIR/.env" "$f"
  find "$INSTALL_DIR" -maxdepth 1 -name '.env.bak.*' -printf '%T@ %p\n' | sort -rn | tail -n +6 | cut -d' ' -f2- | xargs -r rm -f
  ok ".env copied to $f"
}

restart() {
  if [ "$PULL" = 1 ]; then
    say "refreshing the database, proxy and tunnel images"
    dc pull --quiet --ignore-buildable 2> /dev/null || dc pull --quiet --ignore-pull-failures || warn "could not refresh some images; using the ones already here"
  fi
  say "building PhotoX (a few minutes on a Ryzen 5 3400G)"
  dc build --pull photox
  say "restarting"
  dc up -d --remove-orphans
  local _ state=
  for _ in $(seq 1 60); do
    state=$(dc ps --format '{{.State}}' photox 2> /dev/null | head -n1 || true)
    [ "$state" = running ] && break
    sleep 2
  done
  [ "$state" = running ] || { dc logs --tail 40 photox >&2 || true; die "PhotoX did not start (state: ${state:-none}). The log is above; sudo bash update.sh --rollback goes back."; }
  ok "PhotoX is running"
  if [ "$PRUNE" = 1 ]; then docker image prune -f > /dev/null && ok "removed unused old images"; fi
  if [ -f "$CONF" ]; then sed -i "s/^VERSION=.*/VERSION=$(version_of "$INSTALL_DIR")/" "$CONF"; fi
}

TMP=
cleanup() { if [ -n "$TMP" ]; then rm -rf "$TMP"; fi; }
trap cleanup EXIT

if [ "$ROLLBACK" = 1 ]; then
  last=$(find "$BACKUPS" -maxdepth 1 -name 'photox-*.tar.gz' -printf '%T@ %p\n' 2> /dev/null | sort -rn | sed -n '1{s/^[^ ]* //p;q;}' || true)
  [ -n "$last" ] || die "no previous version saved in $BACKUPS"
  confirm "Put back $(basename "$last") (now ${OLD_VERSION:-unknown})?" || exit 0
  TMP=$(mktemp -d /var/tmp/photox-rollback.XXXXXX)
  tar -xzf "$last" -C "$TMP"
  is_photox_dir "$TMP" || die "$last does not contain PhotoX"
  backup_env
  # The version being replaced is kept too, so a rollback can itself be undone with update.sh <that file>.
  save_rollback_copy
  copy_into_place "$TMP"
  restart
  warn "the database is not rolled back. If the newer version changed it, restore the nightly backup as well (README, Backups)."
  say "PhotoX $(version_of "$INSTALL_DIR") is back. Open it in the browser and unlock it with your passphrase."
  exit 0
fi

# ---------- find the new version ----------
SRC=
fetch() {
  TMP=$(mktemp -d /var/tmp/photox-update.XXXXXX)
  case "$1" in
    # Plain http is refused: the files end up running as root, so they must not be swappable on the way.
    http://*) die "use an https:// address (plain http could be tampered with on the way)" ;;
    https://*.tar.gz | https://*.tgz) curl -fL --proto '=https' -o "$TMP/src.tgz" "$1"; tar -xzf "$TMP/src.tgz" -C "$TMP" ;;
    https://*.zip) command -v unzip > /dev/null || apt-get install -y -qq unzip > /dev/null; curl -fL --proto '=https' -o "$TMP/src.zip" "$1"; unzip -q "$TMP/src.zip" -d "$TMP" ;;
    https://* | git@* | *.git) command -v git > /dev/null || apt-get install -y -qq git > /dev/null; git clone -q --depth 1 "$1" "$TMP/photox" ;;
    *.tar.gz | *.tgz) tar -xzf "$1" -C "$TMP" ;;
    *.zip) command -v unzip > /dev/null || apt-get install -y -qq unzip > /dev/null; unzip -q "$1" -d "$TMP" ;;
    *) die "not a folder, archive or address: $1" ;;
  esac
  local d; d=$(find "$TMP" -maxdepth 3 -name docker-compose.yml -printf '%h\n' -quit)
  is_photox_dir "${d:-$TMP/none}" || die "no PhotoX found in $1"
  SRC=$d
}

if [ -n "$SOURCE" ]; then
  if [ -d "$SOURCE" ]; then SRC=$(cd "$SOURCE" && pwd); is_photox_dir "$SRC" || die "no PhotoX in $SOURCE"; else fetch "$SOURCE"; fi
elif [ "$SCRIPT_DIR" != "$INSTALL_DIR" ] && is_photox_dir "$SCRIPT_DIR"; then
  SRC=$SCRIPT_DIR
elif [ -d "$INSTALL_DIR/.git" ]; then
  command -v git > /dev/null || die "git is not installed"
  say "fetching the newest version with git"
  git -c safe.directory="$INSTALL_DIR" -C "$INSTALL_DIR" fetch -q
  if [ "$(git -c safe.directory="$INSTALL_DIR" -C "$INSTALL_DIR" rev-parse HEAD)" = "$(git -c safe.directory="$INSTALL_DIR" -C "$INSTALL_DIR" rev-parse '@{u}' 2> /dev/null || true)" ]; then
    ok "already the newest version ($OLD_VERSION)"
    confirm "Rebuild and restart anyway?" || exit 0
  fi
  SRC=$INSTALL_DIR
else
  cat >&2 << HELP
${B}Where is the new version?${N} $INSTALL_DIR is not a git checkout, so give it one of:
  1. Copy the new PhotoX folder to the server (e.g. scp -r PhotoX you@server:~/photox-new), then
       sudo bash ~/photox-new/update.sh
  2. sudo bash $0 /path/to/photox-0.7.0.tar.gz     (or .zip, or a folder)
  3. sudo bash $0 https://example.com/photox-0.7.0.tar.gz
HELP
  exit 1
fi

NEW_VERSION=$(version_of "$SRC")
[ "$SRC" = "$INSTALL_DIR" ] && NEW_VERSION="(from git)"
say "PhotoX in $INSTALL_DIR: ${OLD_VERSION:-unknown} -> ${NEW_VERSION:-unknown}"
if [ "$SRC" != "$INSTALL_DIR" ] && [ -n "$OLD_VERSION" ] && [ -n "$NEW_VERSION" ] && ! newer_or_same "$NEW_VERSION" "$OLD_VERSION"; then
  warn "that is an older version than the one installed. Downgrading can break the database; --rollback is the safe way back."
  [ "${PX_FORCE:-0}" = 1 ] || die "set PX_FORCE=1 to downgrade anyway"
fi
if [ "$SRC" != "$INSTALL_DIR" ] && [ -f "$SRC/CHANGELOG.md" ]; then
  # Upgrade notes of every version newer than the installed one.
  notes=$(awk -v old="${OLD_VERSION:-0}" '
    /^## \[/ { v=$2; sub(/^\[/, "", v); sub(/\].*$/, "", v); if (v == old) exit }
    /^### Upgrade notes/ { inn=1; print "  " v ":"; next }
    /^#/ { inn=0 }
    inn && NF { print "  " $0 }' "$SRC/CHANGELOG.md")
  if [ -n "$notes" ]; then printf '%sUpgrade notes since %s:%s\n%s\n' "$B" "$OLD_VERSION" "$N" "$notes"; fi
fi
confirm "Update now? PhotoX restarts and has to be unlocked again" || exit 0

backup_env
save_rollback_copy
if [ "$SRC" = "$INSTALL_DIR" ]; then
  git -c safe.directory="$INSTALL_DIR" -C "$INSTALL_DIR" pull -q --ff-only ||
    die "git pull failed (local changes in $INSTALL_DIR?). See: git -C $INSTALL_DIR status"
  ok "files updated with git"
else
  copy_into_place "$SRC"
  ok "files copied to $INSTALL_DIR"
fi
restart
say "PhotoX $(version_of "$INSTALL_DIR") is running. Open it in the browser and unlock it with your passphrase."
