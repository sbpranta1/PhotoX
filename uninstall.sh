#!/usr/bin/env bash
# PhotoX uninstaller: removes what install.sh put on this server. Your photos stay.
#
#   sudo bash uninstall.sh             asks a few questions, shows what goes and what stays, removes it after you say yes
#   sudo bash uninstall.sh --dry-run   only shows what would be removed and kept (changes nothing)
#   sudo bash uninstall.sh --help
#
# Removed: the PhotoX containers and Docker images, the app folder (/opt/photox, with .env), /etc/photox, the
# helpers photox-disk, photox-sysbackup and photox-unlock-drive with their systemd units and Docker drop-ins,
# the firewall rules PhotoX opened for Caddy, Tailscale serve for PhotoX, and /var/log/photox-install.log.
# Always kept: the photo folder (/srv/photox: photos, database, the encrypted database volume, settings and
# backups), the drives themselves (RAID, LUKS, their lines in /etc/fstab, /etc/crypttab, /etc/mdadm/mdadm.conf),
# LUKS header copies in /root, and the tools the drives need (cryptsetup, mdadm). A copy of .env goes to /root
# unless you say no.
# Asked, and kept unless you say yes: undo the server hardening, remove Tailscale, remove Docker.
#
# Reinstall later with  sudo bash install.sh  and the same photo folder: PhotoX finds its vault and database.
#
# Unattended: --yes (or PX_YES=1) plus any of PX_KEEP_ENV, PX_UNDO_HARDENING, PX_REMOVE_TAILSCALE,
#   PX_REMOVE_DOCKER (yes|no); unset ones take their default.
set -Eeuo pipefail
umask 022
export DEBIAN_FRONTEND=noninteractive
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

CONF=/etc/photox/install.conf
DISK_CONF=/etc/photox/disk.conf
INSTALL_LOG=/var/log/photox-install.log
# Every profile in docker-compose.yml and deploy/*.yml, so `down` sees every service.
PROFILES=tunnel,https,encrypted-db,clamav-disabled
# The images docker-compose.yml builds or pulls; the compose files are read as well while they are still there.
IMAGES_DEFAULT=(photox:latest pgvector/pgvector:pg17 clamav/clamav:stable cloudflare/cloudflared:latest caddy:2)
HELPERS=(/usr/local/sbin/photox-disk /usr/local/sbin/photox-sysbackup /usr/local/sbin/photox-unlock-drive)
UNITS=(photox-sysbackup.timer photox-sysbackup.service photox-disk.socket photox-disk@.service)
DROPINS=(/etc/systemd/system/docker.service.d/photox-disk.conf /etc/systemd/system/docker.service.d/photox-storage.conf)
DOCKER_PKGS=(docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin docker-ce-rootless-extras docker-model-plugin)

# ---------------------------------------------------------------- output and questions
if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; N=$'\033[0m'; else B=; G=; Y=; R=; N=; fi
say() { printf '%s\n' "$*"; }
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
ok() { printf '  %sok%s  %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!!%s  %s\n' "$Y" "$N" "$*" >&2; }
line() { printf '    - %s\n' "$*"; }
STARTED=0
die() {
  printf '\n%sERROR:%s %s\n' "$R" "$N" "$*" >&2
  if [ "$STARTED" = 1 ]; then
    printf 'Fix the problem and run the uninstaller again; it continues where it stopped. Your photos were not touched.\n' >&2
  else
    printf 'Nothing was changed.\n' >&2
  fi
  exit 1
}
# shellcheck disable=SC2317  # called from the ERR trap
on_err() { trap - ERR; die "a command failed (exit $1) at line $2: $3"; }
trap 'on_err $? $LINENO "$BASH_COMMAND"' ERR
trap 'stty echo </dev/tty 2>/dev/null; printf "\nStopped. Run the uninstaller again any time.\n" >&2; exit 130' INT TERM

have() { command -v "$1" >/dev/null 2>&1; }
# hard_list: the hardening items as "a, b, c"
hard_list() { local out='' h; for h in "${HARD[@]}"; do out+="${out:+, }$h"; done; printf '%s' "$out"; }

TTY=
if [ -z "${PX_YES:-}" ] && (exec 3<>/dev/tty) 2>/dev/null; then TTY=/dev/tty; fi
# shellcheck disable=SC2317  # called from is_yesno
bad() { printf '    %s\n' "$*" > "${TTY:-/dev/stderr}"; return 1; }
tell() { if [ -n "$TTY" ]; then printf '%s\n' "$@" > "$TTY"; else printf '%s\n' "$@"; fi; }

# ask VAR "question" DEFAULT [check_function]. A preset VAR (environment) is used without asking.
ask() {
  local var=$1 q=$2 def=${3-} check=${4-} ans
  if [ -n "${!var:-}" ]; then
    ans=${!var}
    say "  $q: $ans (preset)"
    if [ -n "$check" ] && ! "$check" "$ans"; then die "$var=$ans is not a valid answer"; fi
    return 0
  fi
  if [ -z "$TTY" ]; then
    printf -v "$var" '%s' "$def"
    say "  $q: $def"
    return 0
  fi
  while :; do
    printf '%s?%s %s [%s]: ' "$B" "$N" "$q" "$def" > "$TTY"
    IFS= read -r ans < "$TTY" || die "no input"
    ans=${ans:-$def}
    ans=${ans#"${ans%%[![:space:]]*}"}; ans=${ans%"${ans##*[![:space:]]}"}
    if [ -n "$check" ] && ! "$check" "$ans"; then continue; fi
    break
  done
  printf -v "$var" '%s' "$ans"
}
# shellcheck disable=SC2317  # called by name from ask
is_yesno() { case "$1" in y|Y|yes|Yes|YES|n|N|no|No|NO) return 0 ;; *) bad "answer yes or no" ;; esac; }
# yesno VAR "question" yes|no  ->  VAR is exactly "yes" or "no" afterwards
yesno() {
  ask "$1" "$2 (yes/no)" "$3" is_yesno
  case "${!1}" in y|Y|yes|Yes|YES) printf -v "$1" yes ;; *) printf -v "$1" no ;; esac
}

# KEY=value files (install.conf, disk.conf, .env): read without running them.
conf_get() {
  [ -r "$2" ] || return 0
  local v
  v=$(grep -E "^$1=" "$2" 2>/dev/null | tail -n1) || true
  v=${v#*=}
  printf '%s' "$v" | tr -d '"'"'"'\r'
}

# ---------------------------------------------------------------- small checks
real() { realpath -m -- "$1" 2>/dev/null || printf '%s' "$1"; }
# under A B: A is B or inside B (both absolute, normalized)
under() { [ "$2" = / ] && return 0; case "$1/" in "$2"/*) return 0 ;; esac; return 1; }
# Files the installer wrote carry this mark, so nothing of yours is removed by name alone.
is_ours() { [ -f "$1" ] && [[ $(head -n2 -- "$1" 2>/dev/null) == *'PhotoX installer'* ]]; }
fstab_has() { grep -qsE "^[^#]*[[:space:]]$1[[:space:]]" /etc/fstab; }
looks_like_app() { [ -f "$1/docker-compose.yml" ] && grep -qE '^name:[[:space:]]*photox[[:space:]]*$' "$1/docker-compose.yml" && [ -d "$1/server" ]; }
is_photox_dir() { [ -f "$1/docker-compose.yml" ] && [ -f "$1/server/package.json" ] && [ -f "$1/deploy/host/photox-sysbackup" ]; }

ufw_active() { have ufw && [[ $(ufw status 2>/dev/null) == 'Status: active'* ]]; }
ufw_rules() { ufw status numbered 2>/dev/null | grep -E '^\[ *[0-9]+\]' || true; }
ufw_count() { ufw_active || { echo 0; return 0; }; ufw_rules | grep -cE "# PhotoX: ($1)[[:space:]]*\$" || true; }
# ufw_delete REGEX: delete the rules whose comment is "PhotoX: <REGEX>" (one at a time: numbers shift after each)
ufw_delete() {
  ufw_active || return 0
  local n i=0
  while [ "$i" -lt 100 ]; do
    n=$(ufw_rules | grep -E "# PhotoX: ($1)[[:space:]]*\$" | head -n1 | sed -E 's/^\[ *([0-9]+)\].*/\1/' || true)
    [ -n "$n" ] || return 0
    ufw --force delete "$n" > /dev/null 2>&1 || { warn "could not delete firewall rule $n (see: sudo ufw status numbered)"; return 0; }
    i=$((i + 1))
  done
}

# An SSH session that comes in over Tailscale right now (100.64.0.0/10 or Tailscale's IPv6 range).
ssh_over_tailscale() {
  local ports port peer
  ports=$(sshd -T 2>/dev/null | awk '$1 == "port" {print $2}' | sort -un | tr '\n' ' ' || true)
  for port in ${ports:-22}; do
    while read -r peer; do
      peer=${peer%:*}; peer=${peer#[}; peer=${peer%]}; peer=${peer#::ffff:}
      if [[ $peer =~ ^100\.([0-9]+)\. ]] && [ "${BASH_REMATCH[1]}" -ge 64 ] && [ "${BASH_REMATCH[1]}" -le 127 ]; then return 0; fi
      case "$peer" in fd7a:115c:a1e0:*) return 0 ;; esac
    done < <(ss -Htn state established "( sport = :$port )" 2>/dev/null | awk '{print $4}' || true)
  done
  return 1
}

docker_up() { timeout 20 docker info > /dev/null 2>&1; }

image_list() {
  local f img
  {
    printf '%s\n' "${IMAGES_DEFAULT[@]}"
    if [ -n "$INSTALL_DIR" ]; then
      for f in "$INSTALL_DIR"/docker-compose.yml "$INSTALL_DIR"/deploy/*.yml; do
        [ -f "$f" ] || continue
        sed -nE "s/^[[:space:]]*image:[[:space:]]*[\"']?([^\"'[:space:]]+).*/\1/p" "$f"
      done
    fi
  } | while read -r img; do
    case "$img" in '' | *'$'*) ;; *) printf '%s\n' "$img" ;; esac
  done | sort -u
}

# ---------------------------------------------------------------- what is installed
discover() {
  INSTALL_DIR=$(conf_get INSTALL_DIR "$CONF")
  PHOTOX_ROOT=$(conf_get PHOTOX_ROOT "$CONF")
  ACCESS=$(conf_get ACCESS "$CONF")
  STORAGE_LUKS_UUID=$(conf_get STORAGE_LUKS_UUID "$CONF")
  [ -n "$INSTALL_DIR" ] || INSTALL_DIR=$(conf_get COMPOSE_DIR "$DISK_CONF")
  if [ -z "$INSTALL_DIR" ] && looks_like_app /opt/photox; then INSTALL_DIR=/opt/photox; fi
  [ -n "$PHOTOX_ROOT" ] || PHOTOX_ROOT=$(conf_get PHOTOX_ROOT "$DISK_CONF")
  if [ -z "$PHOTOX_ROOT" ] && [ -n "$INSTALL_DIR" ]; then PHOTOX_ROOT=$(conf_get PHOTOX_ROOT "$INSTALL_DIR/.env"); fi
  PHOTOX_ROOT=$(real "${PHOTOX_ROOT:-/srv/photox}")
  ENV_FILE=
  if [ -n "$INSTALL_DIR" ] && [ -f "$INSTALL_DIR/.env" ]; then ENV_FILE=$INSTALL_DIR/.env; fi
  HTTP_PORT=$(conf_get PHOTOX_HTTP_PORT "$ENV_FILE"); HTTP_PORT=${HTTP_PORT:-2283}
  DB_MAPPER=$(conf_get MAPPER "$DISK_CONF")
  [[ $DB_MAPPER =~ ^[A-Za-z0-9_-]+$ ]] || DB_MAPPER=photox-db
  DB_MOUNT=$(conf_get MOUNT "$DISK_CONF"); DB_MOUNT=${DB_MOUNT:-$PHOTOX_ROOT/postgres-crypt}
  DB_CONTAINER=$(conf_get CONTAINER "$DISK_CONF"); DB_CONTAINER=${DB_CONTAINER:-$PHOTOX_ROOT/db.luks}

  # The app folder is deleted only when it is clearly PhotoX's and has nothing to do with the photo folder.
  APP_OK=0; APP_WHY=
  if [ -n "$INSTALL_DIR" ] && [ -d "$INSTALL_DIR" ]; then
    INSTALL_DIR=$(real "$INSTALL_DIR")
    case "$INSTALL_DIR" in
      / | /bin | /boot | /dev | /etc | /etc/* | /home | /lib* | /media | /mnt | /opt | /proc | /root | /run | /run/* | /sbin | /srv | /sys | /tmp | /usr | /usr/* | /var | /var/lib/docker*)
        APP_WHY="$INSTALL_DIR is a system folder" ;;
      *)
        if under "$INSTALL_DIR" "$PHOTOX_ROOT" || under "$PHOTOX_ROOT" "$INSTALL_DIR"; then APP_WHY="it overlaps the photo folder $PHOTOX_ROOT"
        elif mountpoint -q "$INSTALL_DIR"; then APP_WHY="it is a mount point"
        elif ! looks_like_app "$INSTALL_DIR"; then APP_WHY="it does not look like a PhotoX folder"
        else APP_OK=1; fi ;;
    esac
  fi

  DOCKER_UP=0; N_CONTAINERS=0; IMAGES_PRESENT=
  if have docker && docker_up; then
    DOCKER_UP=1
    N_CONTAINERS=$(docker ps -aq --filter label=com.docker.compose.project=photox 2>/dev/null | wc -l || true)
    local img
    while read -r img; do
      if docker image inspect "$img" > /dev/null 2>&1; then IMAGES_PRESENT+="${IMAGES_PRESENT:+ }$img"; fi
    done < <(image_list)
  fi

  HARD=()
  if is_ours /etc/ssh/sshd_config.d/10-photox.conf; then HARD+=("SSH keys only"); fi
  if [ "$(ufw_count 'SSH.*')" -gt 0 ]; then HARD+=("firewall"); fi
  if is_ours /etc/fail2ban/jail.d/sshd.local; then HARD+=("fail2ban for SSH"); fi
  if is_ours /etc/sysctl.d/90-photox.conf || is_ours /etc/security/limits.d/90-nocore.conf; then HARD+=("kernel hardening"); fi
  if is_ours /etc/apt/apt.conf.d/52photox-unattended; then HARD+=("no automatic reboots after updates"); fi
  if grep -qs '^# PhotoX installer, zram instead: ' /etc/fstab; then HARD+=("RAM swap (zram) instead of disk swap"); fi
}

anything_installed() {
  local f
  if [ -f "$CONF" ] || [ -f "$DISK_CONF" ] || [ -f "$INSTALL_LOG" ]; then return 0; fi
  if [ -n "$INSTALL_DIR" ] && [ -d "$INSTALL_DIR" ]; then return 0; fi
  for f in "${HELPERS[@]}" "${DROPINS[@]}"; do if [ -e "$f" ]; then return 0; fi; done
  for f in "${UNITS[@]}"; do if [ -e "/etc/systemd/system/$f" ]; then return 0; fi; done
  if [ "$N_CONTAINERS" -gt 0 ] || [ -n "$IMAGES_PRESENT" ]; then return 0; fi
  return 1
}

# ---------------------------------------------------------------- questions and summary
ask_questions() {
  step "A few questions"
  PX_KEEP_ENV=${PX_KEEP_ENV:-}
  if [ -n "$ENV_FILE" ] && [ "$APP_OK" = 1 ]; then
    tell "  .env holds the database password and the Cloudflare tunnel token. With a copy, a reinstall carries on" \
         "  exactly where you left off (without one it can still use the system backup in $PHOTOX_ROOT/data/backup)."
    yesno PX_KEEP_ENV "Keep a copy of .env in /root (readable by root only)?" yes
  else
    PX_KEEP_ENV=no
  fi
  if [ "${#HARD[@]}" -gt 0 ]; then
    tell "  The installer also secured this server: $(hard_list). That protects the server with or without PhotoX."
    yesno PX_UNDO_HARDENING "Undo those settings too?" no
  else
    PX_UNDO_HARDENING=no
  fi
  if have tailscale; then
    tell "  Tailscale is installed. Keep it if you use it for anything else, such as SSH from outside."
    yesno PX_REMOVE_TAILSCALE "Remove Tailscale from this server?" no
  else
    PX_REMOVE_TAILSCALE=no
  fi
  if have docker; then
    tell "  Docker: remove it only if nothing else on this server uses it (it is skipped while other containers exist)."
    yesno PX_REMOVE_DOCKER "Remove Docker too, with everything in /var/lib/docker?" no
  else
    PX_REMOVE_DOCKER=no
  fi
}

summary() {
  local f u any=0
  step "Summary"
  say "  Removed:"
  if have docker; then
    if [ "$DOCKER_UP" = 1 ]; then
      line "PhotoX containers ($N_CONTAINERS) and Docker images: ${IMAGES_PRESENT:-none left}"
    else
      line "PhotoX containers and images (Docker is not running now; it is started to remove them)"
    fi
  fi
  if [ -e "/dev/mapper/$DB_MAPPER" ]; then line "the open encrypted database volume gets closed (the volume itself, $DB_CONTAINER, stays)"; fi
  if [ "$APP_OK" = 1 ]; then line "app folder $INSTALL_DIR (program files and .env)"; fi
  if [ -d /etc/photox ]; then line "/etc/photox (installer answers, encrypted database settings, pinned backup key)"; fi
  for f in "${HELPERS[@]}"; do if [ -e "$f" ]; then line "$f"; fi; done
  for u in "${UNITS[@]}"; do if [ -e "/etc/systemd/system/$u" ]; then any=1; fi; done
  for f in "${DROPINS[@]}"; do if [ -e "$f" ]; then any=1; fi; done
  if [ "$any" = 1 ]; then line "PhotoX's systemd units (nightly system backup, database disk socket) and Docker drop-ins"; fi
  if [ -f "$INSTALL_LOG" ]; then line "$INSTALL_LOG"; fi
  if [ "$(ufw_count 'Caddy')" -gt 0 ]; then line "the firewall rules PhotoX opened for Caddy (ports 80 and 443)"; fi
  if [ "$ACCESS" = tailscale ] && have tailscale; then line "Tailscale serve for PhotoX"; fi
  if [ "$PX_UNDO_HARDENING" = yes ]; then
    line "server hardening: $(hard_list) (a zram swap goes back to the disk swap line in /etc/fstab)"
  fi
  if [ "$PX_REMOVE_TAILSCALE" = yes ]; then line "Tailscale (it logs this machine out of your tailnet)"; fi
  if [ "$PX_REMOVE_DOCKER" = yes ]; then line "Docker and /var/lib/docker (only if no other containers or volumes are there)"; fi
  say "  Kept:"
  line "$PHOTOX_ROOT and everything in it: photos, database, settings and backups"
  if [ -f "$DB_CONTAINER" ]; then line "the encrypted database volume $DB_CONTAINER"; fi
  line "the photo drive setup: its lines in /etc/fstab and /etc/crypttab, /etc/mdadm/mdadm.conf, cryptsetup and mdadm"
  if [ -d /root/photox-luks-headers ]; then line "LUKS header backups in /root/photox-luks-headers"; fi
  if [ "$PX_KEEP_ENV" = yes ]; then line "a copy of .env in /root (root only)"; fi
  if [ "$APP_OK" = 0 ] && [ -n "$INSTALL_DIR" ] && [ -d "$INSTALL_DIR" ]; then line "$INSTALL_DIR, because $APP_WHY (delete it by hand if it only holds PhotoX)"; fi
  if [ "$PX_UNDO_HARDENING" = no ] && [ "${#HARD[@]}" -gt 0 ]; then
    line "server hardening: $(hard_list)"
  fi
  if [ "$PX_REMOVE_TAILSCALE" = no ] && have tailscale; then line "Tailscale"; fi
  if [ "$PX_REMOVE_DOCKER" = no ] && have docker; then line "Docker"; fi
}

# ---------------------------------------------------------------- removing
stop_services() {
  local u
  for u in photox-sysbackup.timer photox-disk.socket; do
    if [ -e "/etc/systemd/system/$u" ]; then systemctl disable --now "$u" > /dev/null 2>&1 || systemctl stop "$u" > /dev/null 2>&1 || true; fi
  done
  systemctl stop photox-sysbackup.service 'photox-disk@*.service' > /dev/null 2>&1 || true
  ok "nightly system backup and the database disk socket stopped"
}

DOCKER_OK=0
remove_containers() {
  have docker || return 0
  if ! docker_up; then
    systemctl start docker > /dev/null 2>&1 || true
    docker_up || die "Docker does not start (see: systemctl status docker), so the PhotoX containers cannot be removed yet"
  fi
  DOCKER_OK=1
  if [ -n "$INSTALL_DIR" ] && [ -f "$INSTALL_DIR/docker-compose.yml" ] && docker compose version > /dev/null 2>&1; then
    # stops PhotoX before the database; no -v: PhotoX keeps no data in Docker volumes, and that stays so
    (cd "$INSTALL_DIR" && COMPOSE_PROFILES=$PROFILES docker compose down --remove-orphans --timeout 60) > /dev/null 2>&1 || true
  fi
  # Whatever compose could not reach (no .env, folder already gone): by the project label.
  local ids
  ids=$(docker ps -aq --filter label=com.docker.compose.project=photox 2>/dev/null || true)
  if [ -n "$ids" ]; then
    # shellcheck disable=SC2086
    docker stop -t 60 $ids > /dev/null 2>&1 || true
    # shellcheck disable=SC2086
    docker rm -f $ids > /dev/null 2>&1 || true
  fi
  ids=$(docker network ls -q --filter label=com.docker.compose.project=photox 2>/dev/null || true)
  # shellcheck disable=SC2086
  if [ -n "$ids" ]; then docker network rm $ids > /dev/null 2>&1 || warn "could not remove the photox Docker network (sudo docker network ls)"; fi
  if [ -n "$(docker ps -aq --filter label=com.docker.compose.project=photox 2>/dev/null || true)" ]; then
    die "some PhotoX containers are still there (sudo docker ps -a)"
  fi
  ok "PhotoX containers stopped and removed"
}

close_db_volume() {
  local was=0
  if mountpoint -q "$DB_MOUNT" 2>/dev/null; then
    umount "$DB_MOUNT" || die "the encrypted database volume ($DB_MOUNT) is still in use (see: sudo fuser -vm $DB_MOUNT)"
    was=1
  fi
  if [ -e "/dev/mapper/$DB_MAPPER" ]; then
    cryptsetup close "$DB_MAPPER" || die "could not close /dev/mapper/$DB_MAPPER (see: sudo dmsetup info $DB_MAPPER)"
    was=1
  fi
  rm -f /run/photox-disk.token
  rmdir /run/photox-disk 2> /dev/null || true
  if [ "$was" = 1 ]; then ok "encrypted database volume closed ($DB_CONTAINER is kept)"; fi
}

remove_images() {
  [ "$DOCKER_OK" = 1 ] || return 0
  local img removed=() kept=()
  while read -r img; do
    docker image inspect "$img" > /dev/null 2>&1 || continue
    if docker image rm "$img" > /dev/null 2>&1; then removed+=("$img"); else kept+=("$img"); fi
  done < <(image_list)
  if [ "${#removed[@]}" -gt 0 ]; then ok "images removed: ${removed[*]}"; fi
  if [ "${#kept[@]}" -gt 0 ]; then warn "kept, other containers use them: ${kept[*]}"; fi
}

remove_system_files() {
  local f u
  for f in "${HELPERS[@]}" "${DROPINS[@]}"; do rm -f "$f"; done
  for u in "${UNITS[@]}"; do rm -f "/etc/systemd/system/$u"; done
  rm -f /etc/systemd/system/sockets.target.wants/photox-disk.socket /etc/systemd/system/timers.target.wants/photox-sysbackup.timer
  rmdir /etc/systemd/system/docker.service.d 2> /dev/null || true
  systemctl daemon-reload
  systemctl reset-failed 'photox-*' > /dev/null 2>&1 || true
  ok "helpers, systemd units and Docker drop-ins removed"
}

network_cleanup() {
  if [ "$(ufw_count 'Caddy')" -gt 0 ]; then
    ufw_delete 'Caddy'
    ok "firewall: ports 80 and 443 for Caddy closed again"
  fi
  if [ "$ACCESS" = tailscale ] && have tailscale; then
    if [[ $(timeout 30 tailscale serve status 2> /dev/null) == *"127.0.0.1:$HTTP_PORT"* ]]; then
      if timeout 30 tailscale serve --https=443 off > /dev/null 2>&1; then ok "Tailscale serve for PhotoX turned off"
      else warn "could not turn off Tailscale serve (try: sudo tailscale serve reset)"; fi
    fi
  fi
}

SAVED_ENV=
remove_app() {
  if [ "$PX_KEEP_ENV" = yes ] && [ -n "$ENV_FILE" ] && [ -f "$ENV_FILE" ]; then
    SAVED_ENV=/root/photox-$(date +%Y%m%d-%H%M%S).env
    install -m 0600 -o root -g root "$ENV_FILE" "$SAVED_ENV"
    ok "settings saved as $SAVED_ENV (root only)"
  fi
  if [ "$APP_OK" = 1 ]; then
    rm -rf --one-file-system -- "$INSTALL_DIR"
    ok "app folder $INSTALL_DIR removed"
  elif [ -n "$INSTALL_DIR" ] && [ -d "$INSTALL_DIR" ]; then
    warn "left $INSTALL_DIR alone: $APP_WHY"
  fi
  rm -rf -- /etc/photox
  rm -f -- "$INSTALL_LOG"
  ok "/etc/photox and the install log removed"
}

undo_hardening() {
  [ "$PX_UNDO_HARDENING" = yes ] || return 0
  step "Undoing the server hardening"
  local f
  f=/etc/ssh/sshd_config.d/10-photox.conf
  if is_ours "$f"; then
    rm -f "$f"
    if have sshd && sshd -t > /dev/null 2>&1; then systemctl reload ssh 2> /dev/null || systemctl reload sshd 2> /dev/null || true; fi
    ok "SSH: PhotoX's keys-only rules removed (the system's own sshd_config applies again)"
  fi
  if [ "$(ufw_count '.*')" -gt 0 ]; then
    if [ "$(ufw_rules | grep -cvE '# PhotoX: ' || true)" -eq 0 ]; then
      if ufw --force reset > /dev/null 2>&1; then ok "firewall: off and back to its defaults (the old rules are saved in /etc/ufw as *.rules.<date>)"
      else warn "could not reset the firewall (sudo ufw status)"; fi
    else
      warn "firewall: it has rules of your own as well, so it stays on, PhotoX's SSH rules included (sudo ufw status numbered)"
    fi
  fi
  f=/etc/fail2ban/jail.d/sshd.local
  if is_ours "$f"; then
    rm -f "$f"
    systemctl try-restart fail2ban > /dev/null 2>&1 || true
    ok "fail2ban: PhotoX's SSH jail removed"
  fi
  if is_ours /etc/sysctl.d/90-photox.conf || is_ours /etc/security/limits.d/90-nocore.conf; then
    if is_ours /etc/sysctl.d/90-photox.conf; then rm -f /etc/sysctl.d/90-photox.conf; fi
    if is_ours /etc/security/limits.d/90-nocore.conf; then rm -f /etc/security/limits.d/90-nocore.conf; fi
    sysctl --system > /dev/null 2>&1 || true
    ok "kernel hardening removed (fully back to the defaults after the next reboot)"
  fi
  if is_ours /etc/apt/apt.conf.d/52photox-unattended; then
    rm -f /etc/apt/apt.conf.d/52photox-unattended
    ok "update settings: PhotoX's no-reboot rule removed (daily security updates stay on)"
  fi
  if grep -qs '^# PhotoX installer, zram instead: ' /etc/fstab; then
    cp -p /etc/fstab "/etc/fstab.bak.$(date +%s)"
    sed -i 's/^# PhotoX installer, zram instead: //' /etc/fstab
    swapon -a 2> /dev/null || warn "could not turn the disk swap back on (sudo swapon -a)"
    if [ -f /etc/default/zramswap ]; then sed -i '/^# PhotoX installer$/{N;N;/\nALGO=zstd\nPERCENT=25$/d}' /etc/default/zramswap; fi
    systemctl disable --now zramswap > /dev/null 2>&1 || warn "could not stop zramswap (sudo systemctl disable --now zramswap)"
    ok "swap: back on the disk, zram off (the old /etc/fstab is saved as /etc/fstab.bak.*)"
  fi
}

remove_tailscale() {
  [ "$PX_REMOVE_TAILSCALE" = yes ] || return 0
  step "Tailscale"
  if ssh_over_tailscale; then
    warn "kept: an SSH session comes in over Tailscale right now, and removing it would cut that off"
    return 0
  fi
  timeout 30 tailscale logout > /dev/null 2>&1 || true
  systemctl disable --now tailscaled > /dev/null 2>&1 || true
  apt-get -y -o DPkg::Lock::Timeout=600 purge tailscale > /dev/null 2>&1 || warn "apt-get purge tailscale failed"
  rm -f /etc/apt/sources.list.d/tailscale.list /usr/share/keyrings/tailscale-archive-keyring.gpg
  rm -rf -- /var/lib/tailscale
  ufw_delete 'Tailscale.*'
  ok "Tailscale removed (also remove this machine in the Tailscale admin console)"
}

remove_docker() {
  [ "$PX_REMOVE_DOCKER" = yes ] || return 0
  step "Docker"
  local c=0 v=0 p pkgs=()
  if [ "$DOCKER_OK" = 1 ]; then
    c=$(docker ps -aq 2> /dev/null | wc -l || true)
    v=$(docker volume ls -q 2> /dev/null | wc -l || true)
  fi
  if [ "$c" -gt 0 ] || [ "$v" -gt 0 ]; then
    warn "kept: Docker still has $c other container(s) and $v volume(s) (sudo docker ps -a; sudo docker volume ls)"
    return 0
  fi
  if under "$PHOTOX_ROOT" /var/lib/docker || under "$PHOTOX_ROOT" /var/lib/containerd; then
    warn "kept: the photo folder is inside Docker's own folder"
    return 0
  fi
  systemctl disable --now docker.socket docker.service containerd.service > /dev/null 2>&1 || true
  for p in "${DOCKER_PKGS[@]}"; do
    # shellcheck disable=SC2016
    if [[ $(dpkg-query -W -f='${Status}' "$p" 2> /dev/null) == *'ok installed' ]]; then pkgs+=("$p"); fi
  done
  if [ "${#pkgs[@]}" -gt 0 ]; then
    apt-get -y -o DPkg::Lock::Timeout=600 purge "${pkgs[@]}" > /dev/null 2>&1 || die "apt-get purge ${pkgs[*]} failed"
  fi
  rm -rf --one-file-system -- /var/lib/docker /var/lib/containerd || warn "some of /var/lib/docker could not be deleted (still mounted?)"
  rm -f /etc/apt/sources.list.d/docker.list /etc/apt/keyrings/docker.asc
  apt-get -o DPkg::Lock::Timeout=600 update > /dev/null 2>&1 || true
  ok "Docker removed, with its images and build cache"
}

report() {
  step "Done"
  say "  PhotoX is removed. Your photos, database and settings are still in $PHOTOX_ROOT."
  if [ -n "$SAVED_ENV" ]; then
    say "  Settings copy: $SAVED_ENV (database password and tunnel token, root only; delete it if you will not reinstall)."
  fi
  if [ -n "$STORAGE_LUKS_UUID" ]; then
    say "  The photo drive is encrypted. After a reboot, open it with:" \
        "    sudo cryptsetup open /dev/disk/by-uuid/$STORAGE_LUKS_UUID photox && sudo mount $PHOTOX_ROOT"
  fi
  if [ "$ACCESS" = tunnel ]; then
    say "  Cloudflare: the tunnel and its public hostname are still in your dashboard (Zero Trust > Networks > Tunnels)."
  fi
  if have docker; then say "  Docker stays. To free the space PhotoX's image builds used:  sudo docker builder prune -a"; fi
  if [ -n "$SCRIPT_DIR" ] && [ "$SCRIPT_DIR" != "$INSTALL_DIR" ] && [ -d "$SCRIPT_DIR" ] && is_photox_dir "$SCRIPT_DIR"; then
    say "  The PhotoX folder this script ran from ($SCRIPT_DIR) was left alone."
  fi
  say "" "Reinstall later: copy the PhotoX folder to the server, put the saved .env in it as .env if you kept one," \
      "run  sudo bash install.sh  and give the same photo folder ($PHOTOX_ROOT). PhotoX finds its vault and database;" \
      "unlock it with your passphrase as usual. Without a .env copy, use  sudo bash install.sh --restore : it takes the" \
      "settings from the system backup in $PHOTOX_ROOT/data/backup."
}

# ---------------------------------------------------------------- main
# Everything runs inside main, so bash has read the whole script before the app folder (which may hold it) is deleted.
main() {
  local a dry=0
  for a in "$@"; do
    case "$a" in
      --dry-run | -n) dry=1 ;;
      --yes | -y) PX_YES=1; TTY= ;;
      -h | --help) awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "${BASH_SOURCE[0]:-uninstall.sh}" 2>/dev/null; exit 0 ;;
      *) echo "unknown option: $a (try --help)" >&2; exit 2 ;;
    esac
  done
  if [ "$(id -u)" != 0 ]; then
    if have sudo && [ -f "${BASH_SOURCE[0]:-}" ]; then exec sudo -E bash "${BASH_SOURCE[0]}" "$@"; fi
    echo "Run this as root:  sudo bash uninstall.sh" >&2
    exit 1
  fi
  SCRIPT_DIR=
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then SCRIPT_DIR=$(real "$(dirname "${BASH_SOURCE[0]}")"); fi
  cd /
  [ -d /run/systemd/system ] || die "this system does not run systemd"

  printf '\n%sPhotoX uninstaller%s\n' "$B" "$N"
  say "Removes the PhotoX programs from this server. The photo folder and its drive are never touched."
  discover
  if ! anything_installed; then say "PhotoX is not installed here (no /etc/photox, no app folder, no helpers, no containers)."; exit 0; fi
  say "  App folder:      ${INSTALL_DIR:-not found}"
  say "  Photo folder:    $PHOTOX_ROOT (kept)"
  if fstab_has "$PHOTOX_ROOT" && ! mountpoint -q "$PHOTOX_ROOT"; then
    # Docker waits for this drive, and PhotoX must never start on the empty folder underneath it.
    local m="the photo drive is not mounted on $PHOTOX_ROOT: mount it first (sudo mount $PHOTOX_ROOT)"
    if [ -x /usr/local/sbin/photox-unlock-drive ]; then m="the photo drive is not mounted on $PHOTOX_ROOT: unlock and mount it first (sudo photox-unlock-drive)"; fi
    if [ "$dry" = 1 ]; then warn "$m"; else die "$m"; fi
  fi
  if [ "$dry" = 1 ]; then TTY=; fi
  ask_questions
  summary
  if [ "$dry" = 1 ]; then say "" "Dry run: nothing was changed (the answers above are the defaults or your PX_* presets)."; exit 0; fi
  if [ -n "${PX_YES:-}" ]; then PX_GO=${PX_GO:-yes}; fi
  yesno PX_GO "Remove PhotoX now? Your photos stay." no
  if [ "$PX_GO" != yes ]; then say "Nothing was changed. (Unattended: add --yes.)"; exit 0; fi

  STARTED=1
  step "Removing PhotoX"
  stop_services
  remove_containers
  close_db_volume
  remove_images
  network_cleanup
  remove_system_files
  remove_app
  undo_hardening
  remove_tailscale
  remove_docker
  report
}

main "$@"; exit $?
