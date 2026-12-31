#!/usr/bin/env bash
# PhotoX installer: one command on a fresh Debian 12/13 or Ubuntu 22.04/24.04 server (x86_64 or arm64).
#
#   sudo bash install.sh             new install, or update / reconfigure this server (safe to run again)
#   sudo bash install.sh --restore   rebuild after the operating system drive died
#   sudo bash install.sh --help
#
# It asks its questions first (photo storage, how you reach PhotoX from outside, GPU, virus scanner, server
# hardening), shows a summary, then installs Docker, builds PhotoX and starts it. It never formats a drive
# unless you type ERASE when it offers to mirror two empty drives, and it keeps the secrets of an existing .env.
# Log: /var/log/photox-install.log (secrets are never written to it).
#
# Unattended: set the answers as environment variables plus PX_YES=1 (everything else takes its default):
#   PX_MODE=install|restore   PX_INSTALL_DIR=/opt/photox   PX_ROOT=/srv/photox   PX_TZ=Europe/Berlin
#   PX_ACCESS=tunnel|caddy|tailscale|lan|local   PX_TUNNEL_TOKEN=...   PX_HOSTNAME=photos.example.com
#   PX_TAILSCALE_AUTHKEY=...   PX_LAN_IP=192.168.1.50   PX_GPU, PX_CLAMAV, PX_ENCRYPTED_DB (yes|no)
#   PX_SSH_KEYS_ONLY, PX_FIREWALL, PX_AUTO_UPDATES, PX_FAIL2BAN, PX_KERNEL, PX_ZRAM, PX_DOCKER_GROUP (yes|no)
#   PX_SSH_FROM=192.168.1.0/24   PX_SOURCE=<folder, .tar.gz URL or git URL> (when not run from the PhotoX folder)
#   PX_STORAGE_DEV=<number|none> (mount an unused drive)   PX_CREATE_RAID=ERASE|no (mirror two empty drives)
# Unattended --restore also needs: PX_PASSPHRASE (vault passphrase or recovery key), PX_BUNDLE (system backup
#   file, if not found on the photo drive), PX_RESTIC_REPO + PX_RESTIC_PASSWORD, and for B2/S3 repositories
#   PX_B2_ID + PX_B2_KEY or PX_S3_ID + PX_S3_KEY.
set -Eeuo pipefail
umask 022
export DEBIAN_FRONTEND=noninteractive
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

PHOTOX_VERSION=0.7.2
LOG=/var/log/photox-install.log
CONF=/etc/photox/install.conf
MIN_COMPOSE=2.24.0
# Docker's release signing key (https://docs.docker.com/engine/install/debian/)
DOCKER_FPR=9DC858229FC7DD38854AE2D88D81803C0EBFCD88

# ---------------------------------------------------------------- output and questions
if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; N=$'\033[0m'; else B=; G=; Y=; R=; N=; fi
logf() { printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG" 2>/dev/null || true; }
say() { printf '%s\n' "$*"; logf "$*"; }
# Hide user:password@ inside URLs (restic repositories may carry credentials) before anything is shown or logged.
redact() { printf '%s' "$1" | sed -E 's#(://)[^/@:[:space:]]+:[^@[:space:]]*@#\1***@#g'; }
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; logf "== $*"; }
ok() { printf '  %sok%s  %s\n' "$G" "$N" "$*"; logf "ok $*"; }
warn() { printf '  %s!!%s  %s\n' "$Y" "$N" "$*" >&2; logf "WARNING $*"; }
die() {
  printf '\n%sERROR:%s %s\n' "$R" "$N" "$*" >&2
  logf "ERROR $*"
  printf 'Details are in %s. Fix the problem and run the installer again; it continues where it stopped.\n' "$LOG" >&2
  exit 1
}
on_err() { trap - ERR; die "a command failed (exit $1) at line $2: $3"; }
trap 'on_err $? $LINENO "$BASH_COMMAND"' ERR
trap 'stty echo </dev/tty 2>/dev/null; printf "\nStopped. Run the installer again any time.\n" >&2; exit 130' INT TERM

# Noisy commands: output goes to the log only, the end of it is shown if they fail. Never pass secrets here.
quiet() {
  logf "\$ $*"
  if ! "$@" >> "$LOG" 2>&1; then
    tail -n 25 "$LOG" >&2
    die "failed: $*"
  fi
}
apt_update() { quiet apt-get -o DPkg::Lock::Timeout=600 update; }
apt_install() { quiet apt-get -y -o DPkg::Lock::Timeout=600 install --no-install-recommends "$@"; }
have() { command -v "$1" >/dev/null 2>&1; }

TTY=
if [ -z "${PX_YES:-}" ] && (exec 3<>/dev/tty) 2>/dev/null; then TTY=/dev/tty; fi
bad() { printf '    %s\n' "$*" > "${TTY:-/dev/stderr}"; return 1; }
tell() { if [ -n "$TTY" ]; then printf '%s\n' "$@" > "$TTY"; else printf '%s\n' "$@"; fi; }

# ask VAR "question" DEFAULT [check_function]. A preset VAR (environment) is used without asking.
ask() {
  local var=$1 q=$2 def=${3-} check=${4-} ans
  if [ -n "${!var:-}" ]; then
    ans=${!var}
    say "  $q: $(redact "$ans") (preset)"
    if [ -n "$check" ] && ! "$check" "$ans"; then die "$var=$ans is not a valid answer"; fi
    return 0
  fi
  if [ -z "$TTY" ]; then
    [ -n "$def" ] || die "no answer for \"$q\": set $var (unattended mode)"
    if [ -n "$check" ] && ! "$check" "$def"; then die "the default for $var ($def) is not valid here: set $var"; fi
    printf -v "$var" '%s' "$def"
    say "  $q: $def"
    return 0
  fi
  while :; do
    if [ -n "$def" ]; then printf '%s?%s %s [%s]: ' "$B" "$N" "$q" "$def" > "$TTY"; else printf '%s?%s %s: ' "$B" "$N" "$q" > "$TTY"; fi
    IFS= read -r ans < "$TTY" || die "no input"
    ans=${ans:-$def}
    ans=${ans#"${ans%%[![:space:]]*}"}; ans=${ans%"${ans##*[![:space:]]}"}
    if [ -z "$ans" ]; then bad "please type an answer" || true; continue; fi
    if [ -n "$check" ] && ! "$check" "$ans"; then continue; fi
    break
  done
  printf -v "$var" '%s' "$ans"
  logf "answer $var=$(redact "$ans")"
}

is_yesno() { case "$1" in y|Y|yes|Yes|YES|n|N|no|No|NO) return 0 ;; *) bad "answer yes or no" ;; esac; }
# yesno VAR "question" yes|no  ->  VAR is exactly "yes" or "no" afterwards
yesno() {
  ask "$1" "$2 (yes/no)" "$3" is_yesno
  case "${!1}" in y|Y|yes|Yes|YES) printf -v "$1" yes ;; *) printf -v "$1" no ;; esac
}

# ask_secret VAR "question" [check_function]: typed without echo, never logged.
ask_secret() {
  local var=$1 q=$2 check=${3-} ans
  if [ -n "${!var:-}" ]; then
    if [ -n "$check" ] && ! "$check" "${!var}"; then die "$var is not valid"; fi
    say "  $q: (preset)"
    return 0
  fi
  [ -n "$TTY" ] || die "no answer for \"$q\": set $var (unattended mode)"
  while :; do
    printf '%s?%s %s: ' "$B" "$N" "$q" > "$TTY"
    stty -echo < "$TTY" 2>/dev/null || true
    IFS= read -r ans < "$TTY" || ans=
    stty echo < "$TTY" 2>/dev/null || true
    printf '\n' > "$TTY"
    [ -n "$ans" ] || continue
    if [ -n "$check" ] && ! "$check" "$ans"; then continue; fi
    break
  done
  printf -v "$var" '%s' "$ans"
}

# choose VAR "question" DEFAULT "key|description" ...
CHOICES=
is_choice() {
  local n; n=$(wc -w <<< "$CHOICES")
  if [[ $1 =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le "$n" ]; then return 0; fi
  case "$CHOICES" in *" $1 "*) return 0 ;; esac
  bad "pick a number or one of:$CHOICES"
}
choose() {
  local var=$1 q=$2 def=$3 o i=1 a
  shift 3
  local keys=()
  for o in "$@"; do keys+=("${o%%|*}"); done
  CHOICES=" ${keys[*]} "
  if [ -z "${!var:-}" ] && [ -n "$TTY" ]; then
    tell "" "$q"
    for o in "$@"; do tell "$(printf '    %d) %-10s %s' "$i" "${o%%|*}" "${o#*|}")"; i=$((i + 1)); done
  fi
  ask "$var" "Your choice" "$def" is_choice
  a=${!var}
  if [[ $a =~ ^[0-9]+$ ]]; then printf -v "$var" '%s' "${keys[$((a - 1))]}"; fi
}

# KEY=value files (install.conf, .env): read without running them.
conf_get() {
  [ -r "$2" ] || return 0
  local v
  v=$(grep -E "^$1=" "$2" 2>/dev/null | tail -n1) || true
  v=${v#*=}
  printf '%s' "$v" | tr -d '"'"'"'\r'
}

# ---------------------------------------------------------------- small checks
valid_path() {
  case "$1" in
    / | /etc* | /usr* | /bin* | /sbin* | /lib* | /boot* | /proc* | /sys* | /dev* | /run* | /var/lib/docker*) bad "not there: pick a folder of its own, like /srv/photox" ;;
    *) if [[ $1 =~ ^/[A-Za-z0-9._/-]+$ ]]; then return 0; fi; bad "use an absolute path with letters, digits, . _ - only (like /srv/photox)" ;;
  esac
}
valid_tz() { if [ -f "/usr/share/zoneinfo/$1" ]; then return 0; fi; bad "unknown time zone (examples: Europe/Berlin, America/Los_Angeles, Asia/Kolkata)"; }
valid_host() { if [[ $1 =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]; then return 0; fi; bad "type a host name like photos.example.com (no https://, no slash)"; }
valid_ipv4() {
  if [[ $1 =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] &&
     [ "${BASH_REMATCH[1]}" -le 255 ] && [ "${BASH_REMATCH[2]}" -le 255 ] && [ "${BASH_REMATCH[3]}" -le 255 ] && [ "${BASH_REMATCH[4]}" -le 255 ]; then return 0; fi
  bad "type an IPv4 address like 192.168.1.50"
}
valid_cidr() {
  local ip=${1%/*} bits=${1#*/}
  if [ "$ip" != "$1" ] && [[ $bits =~ ^[0-9]{1,2}$ ]] && [ "$bits" -le 32 ] && valid_ipv4 "$ip"; then return 0; fi
  bad "type a network like 192.168.1.0/24"
}
ip2int() { local a b c d; IFS=. read -r a b c d <<< "$1"; echo $(( (10#$a << 24) + (10#$b << 16) + (10#$c << 8) + 10#$d )); }
in_cidr() {
  local bits=${2#*/} mask
  mask=$(( bits == 0 ? 0 : (0xFFFFFFFF << (32 - bits)) & 0xFFFFFFFF ))
  [ $(( $(ip2int "$1") & mask )) -eq $(( $(ip2int "${2%/*}") & mask )) ]
}
ver_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }

# A Cloudflare tunnel token is base64 JSON with the account, tunnel id and secret. People often paste the
# whole install command, so the token is picked out of whatever was pasted.
TUNNEL_TOKEN=
pick_token() { grep -oE 'eyJ[A-Za-z0-9+/=_-]{40,}' <<< "$1" | head -n1 || true; }
valid_token() {
  local t d=''; t=$(pick_token "$1")
  # base64 -d complains about missing padding but still decodes, so its exit code is ignored
  if [ -n "$t" ]; then d=$(printf '%s' "$t" | base64 -d 2>/dev/null || true); fi
  if [ -n "$t" ] && [[ $d == *'"t"'* ]]; then TUNNEL_TOKEN=$t; return 0; fi
  bad "that is not a tunnel token: copy the install command (or the long text after --token) from the Cloudflare dashboard"
}

# ---------------------------------------------------------------- start
MODE_ARG=
for a in "$@"; do
  case "$a" in
    --restore) MODE_ARG=restore ;;
    --yes | -y) PX_YES=1; TTY= ;;
    -h | --help) awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "${BASH_SOURCE[0]:-install.sh}" 2>/dev/null; exit 0 ;;
    *) echo "unknown option: $a (try --help)" >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" != 0 ]; then
  if have sudo && [ -f "${BASH_SOURCE[0]:-}" ]; then exec sudo -E bash "${BASH_SOURCE[0]}" "$@"; fi
  echo "Run this as root:  sudo bash install.sh   (no sudo yet? su -c 'bash install.sh')" >&2
  exit 1
fi
mkdir -p "$(dirname "$LOG")"; touch "$LOG"; chmod 600 "$LOG"
logf "---- PhotoX installer $PHOTOX_VERSION, $*"

SCRIPT_DIR=
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); fi
is_photox_dir() { [ -f "$1/docker-compose.yml" ] && [ -f "$1/server/package.json" ] && [ -f "$1/deploy/host/photox-sysbackup" ]; }
ADMIN_USER=${SUDO_USER:-}
if [ -z "$ADMIN_USER" ] || [ "$ADMIN_USER" = root ]; then ADMIN_USER=$(getent passwd 1000 | cut -d: -f1 || true); fi

printf '\n%sPhotoX %s installer%s\n' "$B" "$PHOTOX_VERSION" "$N"
say "Questions first, then it installs everything by itself. Press Enter to take the [default]."

# ---------------------------------------------------------------- 1. the machine
preflight() {
  step "Checking this machine"
  [ -d /run/systemd/system ] || die "this system does not run systemd"
  [ -r /etc/os-release ] || die "unknown operating system (no /etc/os-release)"
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID=${ID:-}; OS_VER=${VERSION_ID:-}; OS_NAME=${PRETTY_NAME:-$OS_ID}
  CODENAME=${VERSION_CODENAME:-}
  case "$OS_ID" in
    debian) DOCKER_DIST=debian ;;
    ubuntu) DOCKER_DIST=ubuntu; CODENAME=${UBUNTU_CODENAME:-$CODENAME} ;;
    *) case " ${ID_LIKE:-} " in
         *" ubuntu "*) DOCKER_DIST=ubuntu; CODENAME=${UBUNTU_CODENAME:-$CODENAME} ;;
         *" debian "*) DOCKER_DIST=debian ;;
         *) die "PhotoX's installer needs Debian or Ubuntu; this is $OS_NAME" ;;
       esac ;;
  esac
  case "$OS_ID:$OS_VER" in
    debian:12 | debian:13 | ubuntu:22.04 | ubuntu:24.04 | ubuntu:24.10 | ubuntu:25.*) ok "$OS_NAME" ;;
    *)
      warn "tested on Debian 12/13 and Ubuntu 22.04/24.04; this is $OS_NAME"
      yesno PX_OTHER_OS "Continue anyway?" no
      [ "$PX_OTHER_OS" = yes ] || exit 1 ;;
  esac
  [ -n "$CODENAME" ] || die "could not tell the release code name from /etc/os-release"
  ARCH=$(dpkg --print-architecture)
  case "$ARCH" in amd64 | arm64) ok "CPU: $ARCH, $(nproc) cores" ;; *) die "needs a 64-bit PC (amd64 or arm64); this is $ARCH" ;; esac
  MEM_MB=$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)
  if [ "$MEM_MB" -lt 1800 ]; then die "needs at least 2 GB of RAM (found $MEM_MB MB)"; fi
  if [ "$MEM_MB" -lt 3800 ]; then warn "only $MEM_MB MB of RAM: the virus scanner will be off by default (it needs about 1.5 GB)"; else ok "RAM: $MEM_MB MB"; fi
  local free_mb; free_mb=$(df -Pm /var | awk 'NR==2 {print $4}')
  if [ "$free_mb" -lt 8000 ]; then warn "only $free_mb MB free on the system drive: Docker images need about 5 GB"; else ok "system drive: $free_mb MB free"; fi
  # A Debian installed from DVD keeps the DVD as a package source, which breaks apt once the disc is gone.
  if grep -qE '^[[:space:]]*deb[[:space:]]+cdrom:' /etc/apt/sources.list 2>/dev/null; then
    cp -p /etc/apt/sources.list "/etc/apt/sources.list.bak.$(date +%s)"
    sed -i 's|^\([[:space:]]*deb[[:space:]]\+cdrom:\)|# \1|' /etc/apt/sources.list
    ok "turned off the installation DVD as a package source (backup next to /etc/apt/sources.list)"
  fi
}

base_packages() {
  step "Installing basic tools"
  apt_update
  apt_install ca-certificates curl gnupg openssl rsync cryptsetup mdadm smartmontools pciutils iproute2 tar gzip util-linux e2fsprogs
  curl -fsS --max-time 20 -o /dev/null https://download.docker.com/ || die "no internet connection to download.docker.com"
  ok "tools installed, internet works"
}

# ---------------------------------------------------------------- 2. previous install, mode, files
load_old() {
  OLD_INSTALL_DIR=$(conf_get INSTALL_DIR "$CONF")
  OLD_ROOT=$(conf_get PHOTOX_ROOT "$CONF")
  OLD_ACCESS=$(conf_get ACCESS "$CONF")
  OLD_HOST=$(conf_get PUBLIC_HOST "$CONF")
  OLD_LAN_IP=$(conf_get LAN_IP "$CONF")
  OLD_CLAMAV=$(conf_get CLAMAV "$CONF")
  OLD_ENCRYPTED_DB=$(conf_get ENCRYPTED_DB "$CONF")
  OLD_SSH_FROM=$(conf_get SSH_FROM "$CONF")
  STORAGE_LUKS_UUID=$(conf_get STORAGE_LUKS_UUID "$CONF")
}

choose_mode() {
  [ -z "$MODE_ARG" ] || PX_MODE=${PX_MODE:-$MODE_ARG}
  if [ -n "$OLD_INSTALL_DIR" ] && [ -f "$OLD_INSTALL_DIR/.env" ]; then
    say "PhotoX is already installed in $OLD_INSTALL_DIR: running again updates it and lets you change the answers."
  fi
  choose PX_MODE "What do you want to do?" install \
    "install|Install PhotoX (or update / reconfigure this server)" \
    "restore|Rebuild after the operating system drive died (the photo drives or a backup survived)"
  MODE=$PX_MODE
}

get_source() {
  if [ -n "$SCRIPT_DIR" ] && is_photox_dir "$SCRIPT_DIR"; then SRC_DIR=$SCRIPT_DIR; return 0; fi
  if [ -z "${PX_SOURCE:-}" ] && [ -n "$OLD_INSTALL_DIR" ] && is_photox_dir "$OLD_INSTALL_DIR"; then SRC_DIR=$OLD_INSTALL_DIR; return 0; fi
  tell "This script is not inside the PhotoX folder. Copy the folder to the server first (README, Quick install)," \
       "or give a download address."
  ask PX_SOURCE "Where are the PhotoX files? (folder, .tar.gz URL or git URL)" ""
  local tmp; tmp=$(mktemp -d /var/tmp/photox-src.XXXXXX)
  SRC_DIR=
  case "$PX_SOURCE" in
    http://* | https://*)
      if [[ $PX_SOURCE == *.tar.gz || $PX_SOURCE == *.tgz ]]; then
        quiet curl -fL --proto '=https,http' -o "$tmp/src.tgz" "$PX_SOURCE"
        quiet tar -xzf "$tmp/src.tgz" -C "$tmp"
      else
        have git || apt_install git
        quiet git clone --depth 1 "$PX_SOURCE" "$tmp/photox"
      fi ;;
    git@* | *.git) have git || apt_install git; quiet git clone --depth 1 "$PX_SOURCE" "$tmp/photox" ;;
    /*) [ -d "$PX_SOURCE" ] || die "no folder $PX_SOURCE"; SRC_DIR=$PX_SOURCE ;;
    *) die "not a folder or an address: $PX_SOURCE" ;;
  esac
  if [ -z "$SRC_DIR" ]; then
    SRC_DIR=$(find "$tmp" -maxdepth 3 -name docker-compose.yml | head -n1)
    SRC_DIR=$(dirname "${SRC_DIR:-$tmp/none/x}")
  fi
  is_photox_dir "$SRC_DIR" || die "no PhotoX found in $PX_SOURCE"
}

ask_install_dir() {
  ask PX_INSTALL_DIR "Folder for the PhotoX app (program files and .env, on the system drive)" "${OLD_INSTALL_DIR:-/opt/photox}" valid_path
  INSTALL_DIR=$PX_INSTALL_DIR
  ENV_FILE=$INSTALL_DIR/.env
}

copy_app() {
  if [ "$SRC_DIR" = "$INSTALL_DIR" ]; then return 0; fi
  mkdir -p "$INSTALL_DIR"
  # --delete keeps the folder identical to the new version; the protect rules keep your settings.
  quiet rsync -a --no-owner --no-group --chmod=go-w --delete \
    --filter='protect /.env' --filter='protect /.env.before-encrypted-db' --filter='protect /.env.bak.*' \
    --exclude=/.env --exclude=/.env.before-encrypted-db --exclude='/.env.bak.*' \
    --exclude=node_modules/ --exclude=/server/data/ --exclude=/web/dist/ --exclude=/mobile/build/ --exclude=/mobile/.dart_tool/ --exclude=/.git/ \
    "$SRC_DIR/" "$INSTALL_DIR/"
  if [ ! -f "$ENV_FILE" ] && [ -f "$SRC_DIR/.env" ]; then install -m 0600 "$SRC_DIR/.env" "$ENV_FILE"; fi
  chmod 0755 "$INSTALL_DIR"
  ok "app files copied to $INSTALL_DIR"
}

dc() { (cd "$INSTALL_DIR" && docker compose "$@"); }

# ---------------------------------------------------------------- 3. storage
list_unmounted_fs() {
  local dev t
  while read -r dev; do
    case "$dev" in /dev/loop* | /dev/zram* | /dev/sr*) continue ;; esac
    t=$(blkid -p -o value -s TYPE "$dev" 2>/dev/null || true)
    case "$t" in ext4 | xfs | btrfs | crypto_LUKS) ;; *) continue ;; esac
    if [ "$t" = crypto_LUKS ] && [ "$(lsblk -nro TYPE "$dev" | grep -c crypt || true)" -gt 0 ]; then continue; fi
    if findmnt -rn -S "$dev" > /dev/null 2>&1; then continue; fi
    printf '%s %s %s\n' "$dev" "$t" "$(lsblk -dnro SIZE "$dev" | head -n1)"
  done < <(lsblk -rnpo NAME)
}

# Whole disks with nothing on them: no partitions, no signatures, not removable, not mounted, 16 GB or more.
list_empty_disks() {
  local name size rm type
  while read -r name size rm type; do
    [ "$type" = disk ] && [ "$rm" = 0 ] || continue
    case "$name" in /dev/loop* | /dev/zram* | /dev/ram*) continue ;; esac
    [ "$size" -ge $((16 * 1024 * 1024 * 1024)) ] || continue
    [ "$(lsblk -nro NAME "$name" | wc -l)" -eq 1 ] || continue
    [ -z "$(wipefs -n "$name" 2>/dev/null)" ] || continue
    printf '%s %s\n' "$name" "$size"
  done < <(lsblk -dbrnpo NAME,SIZE,RM,TYPE)
}

fstab_has() { grep -qsE "^[^#]*[[:space:]]$1[[:space:]]" /etc/fstab; }
add_fstab() { # add_fstab "line" mountpoint
  if fstab_has "$2"; then
    warn "/etc/fstab already has an entry for $2; left it alone"
  else
    printf '%s\n' "$1" >> /etc/fstab
    systemctl daemon-reload
    ok "added to /etc/fstab: $1"
  fi
}

mount_storage() { # mount_storage DEVICE TYPE [SIZE]
  local dev=$1 t=$2 fsdev=$1 uuid
  if [ "$t" = crypto_LUKS ]; then
    [ -n "$TTY" ] || die "$dev is encrypted: open it first (cryptsetup open $dev photox) and run again"
    STORAGE_LUKS_UUID=$(blkid -s UUID -o value "$dev")
    if [ ! -e /dev/mapper/photox ]; then
      tell "  $dev is encrypted (LUKS): type its disk passphrase."
      cryptsetup open "$dev" photox < "$TTY" > "$TTY" 2>&1 || die "could not open $dev"
    fi
    fsdev=/dev/mapper/photox
    t=$(blkid -o value -s TYPE "$fsdev" || true)
    case "$t" in ext4 | xfs | btrfs) ;; *) die "no file system inside $dev (found: ${t:-nothing})" ;; esac
  fi
  mkdir -p "$PHOTOX_ROOT"
  mount -o defaults,noatime "$fsdev" "$PHOTOX_ROOT" || die "could not mount $fsdev on $PHOTOX_ROOT"
  ok "mounted $fsdev on $PHOTOX_ROOT"
  if [ -n "${STORAGE_LUKS_UUID:-}" ] && [ "$fsdev" = /dev/mapper/photox ]; then
    if ! grep -qs "UUID=$STORAGE_LUKS_UUID" /etc/crypttab; then
      # nofail: the server always finishes booting (so SSH comes up) even while the photo drive is still locked.
      printf 'photox UUID=%s none luks,nofail\n' "$STORAGE_LUKS_UUID" >> /etc/crypttab
      ok "added to /etc/crypttab (after a reboot: type the disk passphrase at the screen, or SSH in and run  sudo photox-unlock-drive)"
    fi
    install_unlock_drive
    add_fstab "/dev/mapper/photox  $PHOTOX_ROOT  $t  defaults,noatime,nofail  0  2" "$PHOTOX_ROOT"
  else
    uuid=$(blkid -s UUID -o value "$fsdev")
    add_fstab "UUID=$uuid  $PHOTOX_ROOT  $t  defaults,noatime  0  2" "$PHOTOX_ROOT"
  fi
}

# After a reboot with an encrypted photo drive: open it over SSH, mount it, then start Docker (and so PhotoX).
install_unlock_drive() {
  cat > /usr/local/sbin/photox-unlock-drive <<UNLOCKEOF
#!/bin/sh
# Written by the PhotoX installer: unlock the encrypted photo drive after a reboot, then start PhotoX.
set -e
[ "\$(id -u)" = 0 ] || { echo "run it with sudo" >&2; exit 1; }
[ -e /dev/mapper/photox ] || cryptsetup open "/dev/disk/by-uuid/$STORAGE_LUKS_UUID" photox
mountpoint -q "$PHOTOX_ROOT" || mount "$PHOTOX_ROOT"
systemctl restart docker
echo "Photo drive open on $PHOTOX_ROOT. Now open PhotoX in the browser and unlock it with your PhotoX passphrase."
UNLOCKEOF
  chmod 0755 /usr/local/sbin/photox-unlock-drive
}

save_mdadm_conf() {
  [ -n "$(mdadm --detail --scan 2>/dev/null)" ] || return 0
  mkdir -p /etc/mdadm
  local line uuid added=0
  while read -r line; do
    uuid=$(grep -oE 'UUID=[0-9a-f:]+' <<< "$line" || true)
    if [ -n "$uuid" ] && ! grep -qs "$uuid" /etc/mdadm/mdadm.conf; then printf '%s\n' "$line" >> /etc/mdadm/mdadm.conf; added=1; fi
  done < <(mdadm --detail --scan)
  if [ "$added" = 1 ]; then
    quiet update-initramfs -u
    ok "RAID arrays saved in /etc/mdadm/mdadm.conf, so they start at every boot"
  fi
}

create_raid() { # create_raid DISK1 DISK2
  local md=/dev/md/photox uuid
  say "  creating the mirror (the first sync runs in the background for a few hours; PhotoX works meanwhile)"
  mdadm --create "$md" --run --level=1 --raid-devices=2 --metadata=1.2 --name=photox "$1" "$2" < /dev/null >> "$LOG" 2>&1 || die "mdadm --create failed"
  quiet udevadm settle
  quiet mkfs.ext4 -q -L photox "$md"
  save_mdadm_conf
  mkdir -p "$PHOTOX_ROOT"
  uuid=$(blkid -s UUID -o value "$md")
  add_fstab "UUID=$uuid  $PHOTOX_ROOT  ext4  defaults,noatime  0  2" "$PHOTOX_ROOT"
  mount -o defaults,noatime "$md" "$PHOTOX_ROOT" || die "could not mount the new mirror"
  ok "RAID1 $md ($1 + $2) mounted on $PHOTOX_ROOT"
}

storage_setup() {
  step "Storage for photos"
  local found running
  found=$(mdadm --examine --scan 2>/dev/null | grep -c '^ARRAY' || true)
  running=$(grep -c '^md' /proc/mdstat 2>/dev/null || true)
  found=${found:-0}; running=${running:-0}
  if [ "$found" -gt "$running" ]; then
    yesno PX_ASSEMBLE "There are RAID arrays on the drives that are not running. Start them now?" yes
    if [ "$PX_ASSEMBLE" = yes ]; then
      mdadm --assemble --scan >> "$LOG" 2>&1 || true
      ok "arrays: $({ grep '^md' /proc/mdstat 2>/dev/null || true; } | cut -d' ' -f1,3,4 | tr '\n' ' ')"
    fi
  fi
  save_mdadm_conf

  ask PX_ROOT "Folder for photos, database and settings (the RAID)" "${OLD_ROOT:-/srv/photox}" valid_path
  PHOTOX_ROOT=$PX_ROOT
  if mountpoint -q "$PHOTOX_ROOT"; then
    ok "$PHOTOX_ROOT is its own drive ($(findmnt -rno SOURCE "$PHOTOX_ROOT"), $(df -h --output=avail "$PHOTOX_ROOT" | tail -n1 | tr -d ' ') free)"
    return 0
  fi

  local cands line
  cands=$(list_unmounted_fs)
  if [ -n "$cands" ]; then
    local i=1 opts=()
    while read -r line; do
      opts+=("$i|$line")
      i=$((i + 1))
    done <<< "$cands"
    opts+=("none|do not mount anything")
    choose PX_STORAGE_DEV "Drives with a file system that are not in use. Mount one on $PHOTOX_ROOT? (on a rebuild: your photo drive)" none "${opts[@]}"
    if [ "$PX_STORAGE_DEV" != none ]; then
      line=$(sed -n "${PX_STORAGE_DEV}p" <<< "$cands")
      [ -n "$line" ] || die "no drive number $PX_STORAGE_DEV"
      if [ -d "$PHOTOX_ROOT" ] && [ -n "$(ls -A "$PHOTOX_ROOT" 2>/dev/null)" ]; then die "$PHOTOX_ROOT is not empty: move its contents away before mounting a drive there"; fi
      # shellcheck disable=SC2086
      mount_storage $line
      return 0
    fi
  fi

  if [ "$MODE" = install ]; then
    local disks d1='' d2='' name size i j a b names=() sizes=()
    disks=$(list_empty_disks)
    while read -r name size; do
      [ -n "$name" ] || continue
      names+=("$name"); sizes+=("$size")
    done <<< "$disks"
    for ((i = 0; i < ${#names[@]}; i++)); do
      [ -z "$d2" ] || break
      for ((j = i + 1; j < ${#names[@]}; j++)); do
        a=${sizes[i]}; b=${sizes[j]}
        if [ $(( (a > b ? a - b : b - a) * 50 )) -le "$(( a < b ? a : b ))" ]; then d1=${names[i]}; d2=${names[j]}; break; fi
      done
    done
    if [ -n "$d1" ] && [ -n "$d2" ]; then
      tell "" "Two empty drives of about the same size were found:" \
           "    $d1  $(lsblk -dnro SIZE,MODEL,SERIAL "$d1")" "    $d2  $(lsblk -dnro SIZE,MODEL,SERIAL "$d2")" \
           "PhotoX can turn them into a RAID1 mirror (every photo on both drives) mounted on $PHOTOX_ROOT." \
           "This ERASES both drives. Type ERASE to do it, or no to skip."
      ask PX_CREATE_RAID "Create the mirror on $d1 and $d2?" no
      if [ "$PX_CREATE_RAID" = ERASE ]; then
        [ -z "$(ls -A "$PHOTOX_ROOT" 2>/dev/null)" ] || die "$PHOTOX_ROOT is not empty"
        fstab_has "$PHOTOX_ROOT" && die "/etc/fstab already has an entry for $PHOTOX_ROOT: remove it first (nothing was erased)"
        create_raid "$d1" "$d2"
        return 0
      fi
    fi
  fi

  mkdir -p "$PHOTOX_ROOT"
  if [ "$(findmnt -rno SOURCE -T "$PHOTOX_ROOT")" = "$(findmnt -rno SOURCE /)" ]; then
    warn "$PHOTOX_ROOT is on the system drive. If that drive dies the photos are only in your backups."
    warn "Recommended: a RAID1 of two drives mounted there (README step 3), then run this again."
    yesno PX_ROOT_ON_OS "Use $PHOTOX_ROOT on the system drive anyway?" no
    [ "$PX_ROOT_ON_OS" = yes ] || die "stopped so you can set up the photo drives first (README step 3)"
  fi
}

# ---------------------------------------------------------------- 4. Docker
install_docker() {
  step "Docker"
  local v=
  if have docker && docker compose version > /dev/null 2>&1; then v=$(docker compose version --short 2>/dev/null | tr -d 'v'); fi
  if [ -n "$v" ] && ver_ge "$v" "$MIN_COMPOSE"; then ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?'), Compose $v"; return 0; fi
  local old; old=$(dpkg-query -W -f='${binary:Package} ${Status}\n' docker.io docker-compose docker-doc podman-docker containerd runc 2>/dev/null | awk '/ installed$/ {print $1}' | tr '\n' ' ' || true)
  if [ -n "${old// /}" ]; then
    warn "these packages clash with Docker's own: $old"
    yesno PX_REMOVE_OLD_DOCKER "Remove them? (containers and images in /var/lib/docker are kept)" yes
    [ "$PX_REMOVE_OLD_DOCKER" = yes ] || die "remove $old first, or install Docker from download.docker.com yourself"
    # shellcheck disable=SC2086
    quiet apt-get -y -o DPkg::Lock::Timeout=600 remove $old
  fi
  install -m 0755 -d /etc/apt/keyrings
  local key=/etc/apt/keyrings/docker.asc
  quiet curl -fsSL -o "$key.new" "https://download.docker.com/linux/$DOCKER_DIST/gpg"
  if ! gpg --show-keys --with-colons "$key.new" 2>/dev/null | grep -q "^fpr:*$DOCKER_FPR:"; then
    rm -f "$key.new"; die "Docker's signing key did not have the expected fingerprint; not trusting it"
  fi
  mv -f "$key.new" "$key"; chmod 0644 "$key"
  printf 'deb [arch=%s signed-by=%s] https://download.docker.com/linux/%s %s stable\n' "$ARCH" "$key" "$DOCKER_DIST" "$CODENAME" > /etc/apt/sources.list.d/docker.list
  apt_update
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  quiet systemctl enable --now docker
  v=$(docker compose version --short | tr -d 'v')
  ver_ge "$v" "$MIN_COMPOSE" || die "Docker Compose $v is too old (needs $MIN_COMPOSE)"
  ok "Docker installed (Compose $v)"
}

build_image() {
  step "Building PhotoX (5 to 15 minutes the first time)"
  logf "\$ docker build -t photox:latest $INSTALL_DIR"
  if ! docker build -t photox:latest "$INSTALL_DIR" >> "$LOG" 2>&1; then tail -n 30 "$LOG" >&2; die "the PhotoX image did not build"; fi
  ok "image photox:latest built"
}

# ---------------------------------------------------------------- 5. rebuild after the OS drive died
PASSPHRASE_SET=0
ask_passphrase() {
  if [ "$PASSPHRASE_SET" = 1 ]; then return 0; fi
  PX_PASSPHRASE=${PX_PASSPHRASE:-${PHOTOX_PASSPHRASE:-}}
  ask_secret PX_PASSPHRASE "PhotoX vault passphrase or recovery key"
  export PHOTOX_PASSPHRASE=$PX_PASSPHRASE
  PASSPHRASE_SET=1
}
forget_passphrase() { unset PHOTOX_PASSPHRASE PX_PASSPHRASE; PASSPHRASE_SET=0; }

RESTIC_RESTORED=0
restore_from_restic() {
  step "Restoring the photos from your PhotoX backup (restic)"
  tell "The repository is what you set in Admin > Backup, for example:" \
       "    /mnt/backup/photox (USB drive: mount it first, see README step 3)" \
       "    b2:my-bucket:photox    s3:s3.amazonaws.com/my-bucket/photox    sftp:user@host:/backups/photox"
  apt_install restic
  ask PX_RESTIC_REPO "Backup repository" ""
  export RESTIC_REPOSITORY=$PX_RESTIC_REPO
  case "$RESTIC_REPOSITORY" in
    b2:*) ask PX_B2_ID "B2 application key ID" ""; ask_secret PX_B2_KEY "B2 application key"; export B2_ACCOUNT_ID=$PX_B2_ID B2_ACCOUNT_KEY=$PX_B2_KEY ;;
    s3:*) ask PX_S3_ID "S3 access key ID" ""; ask_secret PX_S3_KEY "S3 secret access key"; export AWS_ACCESS_KEY_ID=$PX_S3_ID AWS_SECRET_ACCESS_KEY=$PX_S3_KEY ;;
    sftp:*) tell "  (SFTP uses root's SSH key in /root/.ssh)" ;;
  esac
  ask_secret PX_RESTIC_PASSWORD "Backup repository password"
  export RESTIC_PASSWORD=$PX_RESTIC_PASSWORD
  local snaps
  snaps=$(restic snapshots --tag photox --latest 1 2>> "$LOG") || die "could not open the repository (wrong address or password?)"
  printf '%s\n' "$snaps"
  logf "$snaps"
  if ! grep -q "$PHOTOX_ROOT/library" <<< "$snaps"; then
    warn "the latest snapshot does not list $PHOTOX_ROOT/library; its files go back to the folders shown above"
  fi
  yesno PX_RESTIC_GO "Restore the latest snapshot now? (hours for a big library over the internet)" yes
  [ "$PX_RESTIC_GO" = yes ] || die "stopped before restoring"
  local tmp; tmp=$(mktemp -d "$PHOTOX_ROOT/.restore.XXXXXX")
  # Inside the container the data folder is /data; on this machine it is PHOTOX_ROOT/data.
  restic restore latest --tag photox --target "$tmp" --include /data/backup >> "$LOG" 2>&1 || warn "no /data/backup in the snapshot (database dump and system backup)"
  if [ -d "$tmp/data/backup" ]; then
    mkdir -p "$PHOTOX_ROOT/data/backup"
    cp -a "$tmp/data/backup/." "$PHOTOX_ROOT/data/backup/"
  fi
  rm -rf "$tmp"
  say "  restoring the photos (progress is in $LOG)"
  restic restore latest --tag photox --target / --exclude /data/backup >> "$LOG" 2>&1 || die "restic restore failed"
  unset RESTIC_PASSWORD B2_ACCOUNT_KEY AWS_SECRET_ACCESS_KEY PX_RESTIC_PASSWORD PX_B2_KEY PX_S3_KEY
  RESTIC_RESTORED=1
  ok "photos restored"
}

find_vault_file() {
  local c
  for c in "$PHOTOX_ROOT/data/vault.json" "$PHOTOX_ROOT/library/.photox-vault.json"; do
    if [ -f "$c" ]; then printf '%s' "$c"; return 0; fi
  done
  return 1
}

BUNDLE_DIR=/run/photox-restore
BUNDLE_OPENED=0
restore_prepare() {
  step "Looking for your PhotoX data on $PHOTOX_ROOT"
  if find_vault_file > /dev/null; then
    ok "found the vault: $(find_vault_file)"
    return 0
  fi
  warn "no PhotoX vault on $PHOTOX_ROOT (neither data/vault.json nor library/.photox-vault.json)"
  yesno PX_USE_RESTIC "Are the photo drives gone? Restore everything from your PhotoX backup instead" yes
  [ "$PX_USE_RESTIC" = yes ] || die "mount the photo drive on $PHOTOX_ROOT first (lsblk shows the drives), then run again"
  mkdir -p "$PHOTOX_ROOT"
  restore_from_restic
  find_vault_file > /dev/null || die "the restored files contain no PhotoX vault"
}

open_bundle() {
  local b='' c tries=0
  for c in "$PHOTOX_ROOT/data/backup/photox-system.pxs" "$PHOTOX_ROOT/data/backup/photox-system.pxs.prev"; do
    if [ -f "$c" ]; then b=$c; break; fi
  done
  if [ -z "$b" ]; then
    warn "no system backup (data/backup/photox-system.pxs) found: the settings are rebuilt from your answers instead"
    ask PX_BUNDLE "Path to a photox-system.pxs file (for example on a USB stick), or none" none
    [ "$PX_BUNDLE" != none ] || return 0
    b=$PX_BUNDLE
    [ -f "$b" ] || die "no file $b"
  fi
  step "Opening the system backup $b"
  # photox-sysbackup reads the folders from here until the restored install.conf replaces it
  mkdir -p /etc/photox
  [ -f "$CONF" ] || printf 'INSTALL_DIR=%s\nPHOTOX_ROOT=%s\n' "$INSTALL_DIR" "$PHOTOX_ROOT" > "$CONF"
  rm -rf "$BUNDLE_DIR"
  while :; do
    ask_passphrase
    if bash "$INSTALL_DIR/deploy/host/photox-sysbackup" open "$b" "$BUNDLE_DIR" "$(find_vault_file)" 2>> "$LOG"; then break; fi
    forget_passphrase
    tries=$((tries + 1))
    if [ "$tries" -ge 3 ] || [ -z "$TTY" ]; then die "could not open the system backup (wrong passphrase?)"; fi
    warn "that did not work, try again"
  done
  BUNDLE_OPENED=1
  ok "system backup opened into $BUNDLE_DIR (RAM only, deleted at the end)"
  if [ -f "$BUNDLE_DIR/info/manifest.txt" ]; then sed 's/^/    /' "$BUNDLE_DIR/info/manifest.txt"; fi
  # The old answers become the defaults for the questions that follow.
  local old=$BUNDLE_DIR/files/etc/photox/install.conf
  if [ -f "$old" ]; then
    OLD_ACCESS=$(conf_get ACCESS "$old"); OLD_HOST=$(conf_get PUBLIC_HOST "$old")
    OLD_LAN_IP=$(conf_get LAN_IP "$old"); OLD_CLAMAV=$(conf_get CLAMAV "$old")
    OLD_ENCRYPTED_DB=$(conf_get ENCRYPTED_DB "$old"); OLD_SSH_FROM=$(conf_get SSH_FROM "$old")
    [ -n "$STORAGE_LUKS_UUID" ] || STORAGE_LUKS_UUID=$(conf_get STORAGE_LUKS_UUID "$old")
  fi
}

apply_bundle() {
  [ "$BUNDLE_OPENED" = 1 ] || return 0
  step "Putting back the settings from the system backup"
  local f=$BUNDLE_DIR/files l
  if [ -f "$BUNDLE_DIR/app/.env" ]; then
    if [ -f "$ENV_FILE" ]; then cp -p "$ENV_FILE" "$ENV_FILE.bak.$(date +%s)"; fi
    install -m 0600 "$BUNDLE_DIR/app/.env" "$ENV_FILE"
    if [ -f "$BUNDLE_DIR/app/.env.before-encrypted-db" ]; then install -m 0600 "$BUNDLE_DIR/app/.env.before-encrypted-db" "$INSTALL_DIR/.env.before-encrypted-db"; fi
    ok ".env (database password, tunnel token and the rest)"
  fi
  mkdir -p /etc/photox
  if [ -f "$f/etc/photox/system-backup.pub" ]; then install -m 0644 "$f/etc/photox/system-backup.pub" /etc/photox/system-backup.pub; ok "pinned vault key for system backups"; fi
  if [ -f "$f/etc/photox/disk.conf" ] && [ "$RESTIC_RESTORED" = 0 ]; then
    sed -e "s|^COMPOSE_DIR=.*|COMPOSE_DIR=$INSTALL_DIR|" "$f/etc/photox/disk.conf" > /etc/photox/disk.conf
    chmod 0644 /etc/photox/disk.conf
    ok "encrypted database settings (/etc/photox/disk.conf)"
  fi
  if [ -d "$BUNDLE_DIR/luks" ]; then
    mkdir -p /root/photox-luks-headers; chmod 0700 /root/photox-luks-headers
    cp -a "$BUNDLE_DIR/luks/." /root/photox-luks-headers/
    ok "LUKS header backups kept in /root/photox-luks-headers (only needed if a disk header gets damaged)"
  fi
  for l in fstab crypttab; do
    if [ -f "$f/etc/$l" ]; then
      say "  The old /etc/$l had these entries (compare with the new one; nothing was changed):"
      grep -vE '^[[:space:]]*(#|$)' "$f/etc/$l" | sed 's/^/      /' || true
    fi
  done
  if [ "$RESTIC_RESTORED" = 1 ]; then
    # The photo drives were lost, so the encrypted database volume is gone too: start with a plain database
    # (filled from the dump below); run photox-disk setup again afterwards.
    sed -i -e 's|:deploy/compose\.encrypted-db\.yml||' -e '/^PHOTOX_DISK_SOCKET=/d' "$ENV_FILE"
  fi
}

# Firewall, SSH, kernel and fail2ban settings of the old server, after asking.
apply_bundle_hardening() {
  [ "$BUNDLE_OPENED" = 1 ] || return 0
  local f=$BUNDLE_DIR/files any=0 p
  for p in /etc/ssh/sshd_config.d/10-photox.conf /etc/sysctl.d/90-photox.conf /etc/fail2ban/jail.d/sshd.local /etc/ufw/user.rules; do
    if [ -f "$f$p" ]; then any=1; fi
  done
  [ "$any" = 1 ] || return 0
  yesno PX_RESTORE_HARDENING "Secure this server the way the old one was (firewall, SSH, kernel settings)?" yes
  [ "$PX_RESTORE_HARDENING" = yes ] || return 0
  if [ -f "$f/etc/sysctl.d/90-photox.conf" ]; then PX_KERNEL=${PX_KERNEL:-yes}; fi
  if [ -f "$f/etc/fail2ban/jail.d/sshd.local" ]; then PX_FAIL2BAN=${PX_FAIL2BAN:-yes}; fi
  if [ -f "$f/etc/ufw/user.rules" ]; then PX_FIREWALL=${PX_FIREWALL:-yes}; fi
  if [ -f "$f/etc/ssh/sshd_config.d/10-photox.conf" ]; then
    if ssh_keys_ok; then PX_SSH_KEYS_ONLY=${PX_SSH_KEYS_ONLY:-yes}
    else warn "not turning on 'SSH keys only' yet: ${ADMIN_USER:-your user} has no SSH key on this new system (you would be locked out)"; fi
  fi
  ok "the old settings are applied below (they are the same commands the installer always uses)"
}

# ---------------------------------------------------------------- 6. questions
detect_net() {
  NET_DEV=$(ip -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}' || true)
  LAN_IP_DETECTED=; LAN_NET=
  if [ -n "$NET_DEV" ]; then
    LAN_IP_DETECTED=$(ip -4 -o addr show dev "$NET_DEV" scope global 2>/dev/null | awk '{print $4; exit}' | cut -d/ -f1 || true)
    LAN_NET=$(ip -4 route show dev "$NET_DEV" scope link 2>/dev/null | awk '$1 ~ /\// {print $1; exit}' || true)
  fi
}

# "SSH keys only" is safe only when the admin user can log in with a key and become root with sudo.
ssh_keys_ok() {
  [ -n "$ADMIN_USER" ] && [ "$ADMIN_USER" != root ] || return 1
  local home; home=$(getent passwd "$ADMIN_USER" | cut -d: -f6 || true)
  [ -n "$home" ] || return 1
  grep -qE '(^|[[:space:]])(ssh-|ecdsa-|sk-)' "$home/.ssh/authorized_keys" 2>/dev/null || return 1
  id -nG "$ADMIN_USER" 2>/dev/null | tr ' ' '\n' | grep -qxE 'sudo|wheel'
}

detect_gpu() {
  GPU_NODE=; RENDER_GID_DETECTED=
  local n
  for n in /dev/dri/renderD*; do
    if [ -e "$n" ]; then GPU_NODE=$n; break; fi
  done
  if [ -n "$GPU_NODE" ]; then RENDER_GID_DETECTED=$(stat -c %g "$GPU_NODE"); fi
  VIDEO_GID_DETECTED=$(getent group video | cut -d: -f3 || true)
  VIDEO_GID_DETECTED=${VIDEO_GID_DETECTED:-44}
}

ENC_DB_ACTIVE=0
ask_config() {
  step "A few questions"
  detect_net
  detect_gpu
  case "$(conf_get COMPOSE_FILE "$ENV_FILE")" in *encrypted-db*) ENC_DB_ACTIVE=1 ;; esac
  # The database lives in db.luks: never start PostgreSQL on the (empty or old) plain folder instead.
  if [ "$ENC_DB_ACTIVE" = 0 ] && [ -e "$PHOTOX_ROOT/db.luks" ] && [ "$RESTIC_RESTORED" = 0 ]; then
    ENC_DB_ACTIVE=1
    warn "$PHOTOX_ROOT/db.luks exists: the database stays in the encrypted volume"
  fi

  local tz_def; tz_def=$(conf_get TZ "$ENV_FILE")
  [ -n "$tz_def" ] || tz_def=$(timedatectl show -p Timezone --value 2>/dev/null || true)
  if [ -z "$tz_def" ] || [ ! -f "/usr/share/zoneinfo/$tz_def" ]; then tz_def=UTC; fi
  ask PX_TZ "Time zone (nightly backups and cleanup run at night in this zone)" "$tz_def" valid_tz

  choose PX_ACCESS "How will you and your family reach PhotoX when you are not at home?" "${OLD_ACCESS:-tunnel}" \
    "tunnel|Cloudflare Tunnel with your own domain: no router ports, free (recommended)" \
    "tailscale|Tailscale: a private network app on every phone, end-to-end encrypted, no domain needed" \
    "caddy|Your domain with HTTPS on this server: opens router ports 80 and 443" \
    "lan|Only at home, on this server's LAN address (plain HTTP)" \
    "local|Not yet: only on this machine (SSH port forwarding); choose later by running this again"
  ACCESS=$PX_ACCESS
  PUBLIC_HOST=; LAN_IP=
  local host_def=$OLD_HOST
  if [ -z "$host_def" ]; then
    host_def=$(conf_get PHOTOX_DOMAIN "$ENV_FILE")
    [ "$host_def" != photos.example.com ] || host_def=
  fi
  case "$ACCESS" in
    tunnel)
      if [ -n "$(pick_token "$(conf_get CLOUDFLARE_TUNNEL_TOKEN "$ENV_FILE")")" ]; then
        yesno PX_KEEP_TOKEN "Keep the Cloudflare tunnel token that is already in .env?" yes
      else
        PX_KEEP_TOKEN=no
      fi
      if [ "$PX_KEEP_TOKEN" != yes ]; then
        tell "" "Cloudflare Tunnel (about 5 minutes; needs a free Cloudflare account with your domain added to it):" \
          "  1. dash.cloudflare.com > Zero Trust > Networks > Tunnels > Create a tunnel > Cloudflared, name it photox." \
          "  2. The next page shows an install command that contains the token. Copy it (any of them) and paste it" \
          "     below; nothing shows while you paste. You do not run that command: PhotoX brings its own cloudflared." \
          "  3. Next, Public hostname: subdomain (for example photos) and your domain, Service: HTTP, URL: photox:3000" \
          "  The token works like a password for the tunnel. It is stored only in $ENV_FILE, readable by root."
        ask_secret PX_TUNNEL_TOKEN "Tunnel token (or the whole install command)" valid_token
        [ -n "$TUNNEL_TOKEN" ] || valid_token "$PX_TUNNEL_TOKEN" || die "PX_TUNNEL_TOKEN is not a tunnel token"
      fi
      ask PX_HOSTNAME "The public hostname from step 3 (like photos.example.com)" "$host_def" valid_host
      PUBLIC_HOST=$PX_HOSTNAME ;;
    caddy)
      tell "" "Before PhotoX can get its certificate: point your domain's DNS A record to your home's public IP" \
        "and forward router ports 80 and 443 (TCP) and 443 (UDP) to this server (${LAN_IP_DETECTED:-its LAN address})."
      ask PX_HOSTNAME "Domain for PhotoX (like photos.example.com)" "$host_def" valid_host
      PUBLIC_HOST=$PX_HOSTNAME ;;
    tailscale)
      tell "" "Tailscale gets installed at the end. You sign in once with the link it shows (free for personal use);" \
        "every family member installs the Tailscale app and joins your tailnet (share the machine or invite them)." ;;
    lan)
      ask PX_LAN_IP "This server's LAN address for PhotoX" "${OLD_LAN_IP:-$LAN_IP_DETECTED}" valid_ipv4
      LAN_IP=$PX_LAN_IP
      if ! ip -4 -o addr show 2>/dev/null | grep -q " $LAN_IP/"; then warn "$LAN_IP is not an address of this machine; PhotoX will not start until it is"; fi
      warn "plain HTTP: anyone on your Wi-Fi could read passwords in transit. Give the server a fixed address in your router." ;;
  esac

  if [ -n "$GPU_NODE" ]; then
    yesno PX_GPU "Use the graphics chip ($GPU_NODE) to convert videos faster?" yes
  else
    if [ "${PX_GPU:-no}" = yes ]; then warn "PX_GPU=yes but there is no /dev/dri/renderD*: no GPU"; fi
    PX_GPU=no
    if lspci 2>/dev/null | grep -iE 'vga|display' | grep -qiE 'amd|ati'; then
      warn "an AMD graphics chip is present but has no driver device: install firmware-amd-graphics (non-free-firmware), reboot, run this again"
    fi
  fi

  local clam_def=$OLD_CLAMAV
  if [ -z "$clam_def" ]; then if [ "$MEM_MB" -ge 3800 ]; then clam_def=yes; else clam_def=no; fi; fi
  yesno PX_CLAMAV "Scan every upload for viruses with ClamAV? (needs about 1.5 GB of RAM)" "$clam_def"

  if [ "$ENC_DB_ACTIVE" = 1 ]; then
    PX_ENCRYPTED_DB=yes
    ok "the database is on the encrypted volume (photox-disk); it stays there"
  else
    local edb_def=${OLD_ENCRYPTED_DB:-yes}
    if [ -e "$PHOTOX_ROOT/db.luks" ]; then edb_def=yes; fi
    tell "" "Encrypted database: the database files sit in an encrypted volume that only opens when you unlock PhotoX" \
      "(photos and videos are always encrypted). You finish it after creating the vault: sudo photox-disk setup"
    yesno PX_ENCRYPTED_DB "Prepare the encrypted database volume? (recommended)" "$edb_def"
  fi

  tell "" "Securing the server (recommended for anything reachable from the internet; nothing here opens a port):"
  if ssh_keys_ok; then
    yesno PX_SSH_KEYS_ONLY "SSH: keys only, no passwords, no root login, only $ADMIN_USER may log in?" yes
  else
    if [ "${PX_SSH_KEYS_ONLY:-no}" = yes ]; then warn "PX_SSH_KEYS_ONLY=yes ignored: it would lock you out"; fi
    PX_SSH_KEYS_ONLY=no
    tell "  SSH keys only: skipped, because ${ADMIN_USER:-no normal user} has no key in ~/.ssh/authorized_keys or is not in the" \
         "  sudo group (it would lock you out). From your PC run  ssh-copy-id ${ADMIN_USER:-you}@${LAN_IP_DETECTED:-server}  and run this again."
  fi
  yesno PX_FIREWALL "Firewall: block everything coming in except SSH from your home network?" yes
  if [ "$PX_FIREWALL" = yes ]; then
    ask PX_SSH_FROM "Network that may use SSH" "${OLD_SSH_FROM:-${LAN_NET:-192.168.1.0/24}}" valid_cidr
  fi
  yesno PX_AUTO_UPDATES "Install security updates automatically every day? (never reboots by itself)" yes
  yesno PX_FAIL2BAN "fail2ban: block addresses that keep failing to log in over SSH?" yes
  yesno PX_KERNEL "Kernel hardening: no crash dumps (they could contain keys), stricter process isolation?" yes

  local s plain=0
  while read -r s; do
    [ -n "$s" ] || continue
    case "$s" in /dev/zram*) continue ;; esac
    if ! lsblk -nso TYPE "$s" 2>/dev/null | grep -q crypt; then plain=1; fi
  done < <(swapon --noheadings --show=NAME 2>/dev/null || true)
  if [ "$plain" = 1 ] && [ "$MEM_MB" -ge 6000 ]; then
    yesno PX_ZRAM "Swap is on an unencrypted disk, where keys of the unlocked server could end up. Use compressed RAM swap (zram) instead?" yes
  else
    if [ "$plain" = 1 ]; then warn "swap is on an unencrypted disk; with this little RAM it stays (encrypted swap: README Hardening)"; fi
    PX_ZRAM=${PX_ZRAM:-no}
  fi

  if [ -n "$ADMIN_USER" ] && [ "$ADMIN_USER" != root ]; then
    tell "  Docker group: lets $ADMIN_USER run docker without sudo, which is the same as full root access."
    yesno PX_DOCKER_GROUP "Add $ADMIN_USER to the docker group?" no
  else
    PX_DOCKER_GROUP=no
  fi
}

access_text() {
  case "$ACCESS" in
    tunnel) echo "Cloudflare Tunnel, https://$PUBLIC_HOST" ;;
    caddy) echo "HTTPS on this server (Caddy), https://$PUBLIC_HOST, router ports 80/443" ;;
    tailscale) echo "Tailscale (private, end-to-end)" ;;
    lan) echo "home network only, http://$LAN_IP:$(env_or PHOTOX_HTTP_PORT 2283)" ;;
    local) echo "this machine only (SSH port forwarding)" ;;
  esac
}

confirm() {
  step "Summary"
  say "  Mode:              $MODE"
  say "  App folder:        $INSTALL_DIR"
  say "  Photos and data:   $PHOTOX_ROOT on $(findmnt -rno SOURCE -T "$PHOTOX_ROOT" 2>/dev/null || echo '?')"
  say "  Access:            $(access_text)"
  say "  Time zone:         $PX_TZ"
  say "  GPU video:         $PX_GPU    virus scanner: $PX_CLAMAV    encrypted database: $PX_ENCRYPTED_DB"
  say "  SSH keys only:     $PX_SSH_KEYS_ONLY    firewall: $PX_FIREWALL${PX_SSH_FROM:+ (SSH from $PX_SSH_FROM)}"
  say "  Auto updates:      $PX_AUTO_UPDATES    fail2ban: $PX_FAIL2BAN    kernel: $PX_KERNEL    zram: $PX_ZRAM    docker group: $PX_DOCKER_GROUP"
  say "  Answering no does not undo settings an earlier run made."
  yesno PX_GO "Go ahead?" yes
  if [ "$PX_GO" != yes ]; then say "Stopped. Run the installer again any time."; exit 0; fi
}

# ---------------------------------------------------------------- 7. settings files
# set_env KEY VALUE: replace or add KEY=VALUE in .env (values travel through the environment, never the command line)
set_env() {
  local f=$ENV_FILE
  (
    umask 077
    K=$1 V=$2 awk 'BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; done = 0 }
      index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next }
      { print }
      END { if (!done) print k "=" v }' "$f" > "$f.tmp"
  )
  mv -f "$f.tmp" "$f"
  chmod 0600 "$f"
}
env_or() { local v; v=$(conf_get "$1" "$ENV_FILE"); printf '%s' "${v:-$2}"; }

NEW_DB_PASSWORD=0
PG_EXISTED=0
write_env() {
  step "Writing the settings ($ENV_FILE)"
  local fresh=0
  if [ ! -f "$ENV_FILE" ]; then
    (umask 077; grep -E '^[A-Z_]+=' "$INSTALL_DIR/.env.example" | grep -vE '^(DB_PASSWORD|CLOUDFLARE_TUNNEL_TOKEN)=' > "$ENV_FILE")
    fresh=1
    ok "new .env made from .env.example"
  else
    cp -p "$ENV_FILE" "$ENV_FILE.bak.$(date +%Y%m%d-%H%M%S)"
    # keep the last 3 copies (they hold secrets)
    find "$INSTALL_DIR" -maxdepth 1 -name '.env.bak.*' -printf '%T@ %p\n' | sort -rn | tail -n +4 | cut -d' ' -f2- | xargs -r rm -f
    ok "kept your .env (previous copy saved as .env.bak.*)"
  fi
  if [ -f "$PHOTOX_ROOT/postgres/PG_VERSION" ]; then PG_EXISTED=1; fi

  local pw; pw=$(conf_get DB_PASSWORD "$ENV_FILE")
  if [ -z "$pw" ] || [ "$pw" = change-me ]; then
    set_env DB_PASSWORD "$(openssl rand -hex 24)"
    NEW_DB_PASSWORD=1
    ok "made a random database password"
  fi
  set_env PHOTOX_ROOT "$PHOTOX_ROOT"
  set_env TZ "$PX_TZ"
  HTTP_PORT=$(env_or PHOTOX_HTTP_PORT 2283)
  set_env PHOTOX_HTTP_PORT "$HTTP_PORT"

  local profiles='' cf=false tp=false
  BIND=127.0.0.1
  case "$ACCESS" in
    tunnel) cf=true; profiles=tunnel ;;
    caddy) tp=true; profiles=https ;;
    # tailscale serve is a proxy on this machine; nothing else can reach the 127.0.0.1 port
    tailscale) tp=true ;;
    lan) BIND=$LAN_IP ;;
  esac
  if [ "$ACCESS" = tunnel ]; then
    if [ "$PX_KEEP_TOKEN" != yes ]; then set_env CLOUDFLARE_TUNNEL_TOKEN "$TUNNEL_TOKEN"; fi
  else
    set_env CLOUDFLARE_TUNNEL_TOKEN ""
  fi
  TUNNEL_TOKEN=
  set_env TRUST_CLOUDFLARE "$cf"
  set_env TRUST_PROXY "$tp"
  set_env PHOTOX_BIND "$BIND"
  set_env COMPOSE_PROFILES "$profiles"
  if [ -n "$PUBLIC_HOST" ]; then set_env PHOTOX_DOMAIN "$PUBLIC_HOST"; fi

  if [ "$fresh" = 1 ]; then
    local cores wc=1 tmpfs=1g
    cores=$(nproc)
    if [ "$cores" -ge 8 ]; then wc=4; elif [ "$cores" -ge 4 ]; then wc=2; fi
    if [ "$MEM_MB" -ge 32000 ]; then tmpfs=8g; elif [ "$MEM_MB" -ge 12000 ]; then tmpfs=4g; elif [ "$MEM_MB" -ge 6000 ]; then tmpfs=2g; fi
    set_env WORKER_CONCURRENCY "$wc"
    set_env PHOTOX_TMPFS_SIZE "$tmpfs"
  fi
  set_env PHOTOX_MAX_DECODE_MB "$(env_or PHOTOX_MAX_DECODE_MB 1024)"

  local files=docker-compose.yml
  if [ "$PX_GPU" = yes ]; then
    set_env RENDER_GID "$RENDER_GID_DETECTED"
    set_env VIDEO_GID "$VIDEO_GID_DETECTED"
  else
    files+=:deploy/compose.no-gpu.yml
  fi
  if [ "$PX_CLAMAV" != yes ]; then files+=:deploy/compose.no-clamav.yml; fi
  if [ "$ENC_DB_ACTIVE" = 1 ]; then
    files+=:deploy/compose.encrypted-db.yml
    set_env PHOTOX_DISK_SOCKET /run/photox-disk/photox.sock
  fi
  set_env COMPOSE_FILE "$files"
  chown root:root "$ENV_FILE"; chmod 0600 "$ENV_FILE"
  ok "settings saved (readable by root only)"
}

write_conf() {
  mkdir -p /etc/photox
  local tmp; tmp=$(mktemp /etc/photox/.install.conf.XXXXXX)
  cat > "$tmp" <<CONFEOF
# Written by the PhotoX installer $PHOTOX_VERSION on $(date '+%F %T'). Used by install.sh and photox-sysbackup.
# No secrets in here.
INSTALL_DIR=$INSTALL_DIR
PHOTOX_ROOT=$PHOTOX_ROOT
STORAGE_LUKS_UUID=${STORAGE_LUKS_UUID:-}
ACCESS=$ACCESS
PUBLIC_HOST=$PUBLIC_HOST
LAN_IP=$LAN_IP
CLAMAV=$PX_CLAMAV
ENCRYPTED_DB=$PX_ENCRYPTED_DB
SSH_FROM=${PX_SSH_FROM:-}
VERSION=$PHOTOX_VERSION
CONFEOF
  chmod 0644 "$tmp"
  mv -f "$tmp" "$CONF"
}

make_folders() {
  local d
  for d in data library postgres clamav caddy; do mkdir -p "$PHOTOX_ROOT/$d"; done
  # PhotoX runs as user 1000 inside its container
  for d in data library; do
    if [ "$RESTIC_RESTORED" = 1 ] || [ "$(stat -c %u:%g "$PHOTOX_ROOT/$d")" != 1000:1000 ]; then chown -R 1000:1000 "$PHOTOX_ROOT/$d"; fi
    chmod 0700 "$PHOTOX_ROOT/$d"
  done
  if mountpoint -q "$PHOTOX_ROOT"; then
    mkdir -p /etc/systemd/system/docker.service.d
    printf '[Unit]\nRequiresMountsFor=%s\n' "$PHOTOX_ROOT" > /etc/systemd/system/docker.service.d/photox-storage.conf
    systemctl daemon-reload
    ok "Docker waits for $PHOTOX_ROOT at boot, so PhotoX never starts on an empty folder"
  fi
  ok "folders ready in $PHOTOX_ROOT"
}

# ---------------------------------------------------------------- 8. securing the server
harden() {
  step "Securing the server"
  local pkgs=()
  if [ "$PX_AUTO_UPDATES" = yes ]; then pkgs+=(unattended-upgrades apt-listchanges); fi
  if [ "$PX_FAIL2BAN" = yes ]; then pkgs+=(fail2ban python3-systemd); fi
  if [ "$PX_FIREWALL" = yes ]; then pkgs+=(ufw); fi
  if [ "$PX_ZRAM" = yes ]; then pkgs+=(zram-tools); fi
  if [ "${#pkgs[@]}" -gt 0 ]; then apt_install "${pkgs[@]}"; fi

  if [ "$PX_SSH_KEYS_ONLY" = yes ]; then
    if [ -d /etc/ssh/sshd_config.d ] && have sshd; then
      local sf=/etc/ssh/sshd_config.d/10-photox.conf
      printf '%s\n' '# PhotoX installer: SSH with keys only' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' \
        'PermitRootLogin no' "AllowUsers $ADMIN_USER" 'X11Forwarding no' 'AllowAgentForwarding no' 'MaxAuthTries 3' > "$sf"
      chmod 0644 "$sf"
      if sshd -t >> "$LOG" 2>&1; then
        systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
        if sshd -T 2>/dev/null | grep -qx 'passwordauthentication no'; then ok "SSH: keys only, no root login, only $ADMIN_USER"
        else warn "SSH: another file in /etc/ssh/sshd_config.d still allows passwords (check sshd -T)"; fi
      else
        rm -f "$sf"
        warn "SSH settings were rejected by sshd -t (see the log); left SSH as it was"
      fi
    else
      warn "no OpenSSH server installed; SSH settings skipped"
    fi
  fi

  if [ "$PX_FIREWALL" = yes ]; then
    local port ports line peer added=
    ports=$(sshd -T 2>/dev/null | awk '$1 == "port" {print $2}' | sort -un | tr '\n' ' ' || true)
    ports=${ports:-22}
    quiet ufw default deny incoming
    quiet ufw default allow outgoing
    for port in $ports; do
      quiet ufw allow from "$PX_SSH_FROM" to any port "$port" proto tcp comment 'PhotoX: SSH from home'
    done
    # Never cut off the SSH session this installer runs in.
    for port in $ports; do
      while read -r line; do
        peer=${line%:*}; peer=${peer#[}; peer=${peer%]}; peer=${peer#::ffff:}
        [ -n "$peer" ] || continue
        if [[ $peer =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && in_cidr "$peer" "$PX_SSH_FROM"; then continue; fi
        case " $added " in *" $peer:$port "*) continue ;; esac
        if ufw allow from "$peer" to any port "$port" proto tcp comment 'PhotoX: SSH of the installer session' >> "$LOG" 2>&1; then
          added="$added $peer:$port"
          warn "also allowed SSH from $peer (your current session); remove later with: sudo ufw status numbered"
        fi
      done < <(ss -Htn state established "( sport = :$port )" 2>/dev/null | awk '{print $4}' || true)
    done
    if [ "$ACCESS" = caddy ]; then
      quiet ufw allow 80/tcp comment 'PhotoX: Caddy'
      quiet ufw allow 443 comment 'PhotoX: Caddy'
    fi
    if [ "$ACCESS" = tailscale ]; then
      quiet ufw allow in on tailscale0 comment 'PhotoX: Tailscale'
      quiet ufw allow 41641/udp comment 'PhotoX: Tailscale direct connections'
    fi
    quiet ufw --force enable
    ok "firewall on: SSH (port ${ports% }) from $PX_SSH_FROM, everything else coming in is blocked"
    if [ "$ACCESS" = lan ]; then say "  (Docker opens the PhotoX port on $LAN_IP itself; ufw does not filter Docker ports)"; fi
  fi

  if [ "$PX_AUTO_UPDATES" = yes ]; then
    printf '%s\n' 'APT::Periodic::Update-Package-Lists "1";' 'APT::Periodic::Unattended-Upgrade "1";' > /etc/apt/apt.conf.d/20auto-upgrades
    # No automatic reboot: after a reboot PhotoX stays locked until you unlock it.
    printf '%s\n' '// PhotoX installer' 'Unattended-Upgrade::Automatic-Reboot "false";' 'Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";' \
      > /etc/apt/apt.conf.d/52photox-unattended
    quiet systemctl enable --now unattended-upgrades
    ok "daily security updates (reboot yourself when /var/run/reboot-required exists, then unlock PhotoX)"
  fi

  if [ "$PX_FAIL2BAN" = yes ]; then
    mkdir -p /etc/fail2ban/jail.d
    printf '%s\n' '# PhotoX installer' '[sshd]' 'enabled = true' 'backend = systemd' 'maxretry = 5' 'findtime = 10m' 'bantime = 1h' \
      > /etc/fail2ban/jail.d/sshd.local
    quiet systemctl enable fail2ban
    quiet systemctl restart fail2ban
    ok "fail2ban watches SSH logins"
  fi

  if [ "$PX_KERNEL" = yes ]; then
    printf '%s\n' '# PhotoX installer' 'kernel.core_pattern=|/bin/false' 'fs.suid_dumpable=0' 'kernel.yama.ptrace_scope=2' \
      'kernel.kptr_restrict=2' 'kernel.dmesg_restrict=1' 'kernel.unprivileged_bpf_disabled=1' 'net.core.bpf_jit_harden=2' \
      'kernel.kexec_load_disabled=1' 'net.ipv4.conf.all.rp_filter=1' 'net.ipv4.conf.all.accept_redirects=0' \
      'net.ipv6.conf.all.accept_redirects=0' 'net.ipv4.conf.all.send_redirects=0' > /etc/sysctl.d/90-photox.conf
    mkdir -p /etc/security/limits.d
    printf '%s\n' '# PhotoX installer: no core dumps' '* hard core 0' > /etc/security/limits.d/90-nocore.conf
    if sysctl --system >> "$LOG" 2>&1; then ok "kernel hardening on"; else warn "some kernel settings were not accepted (see the log)"; fi
  fi

  if [ "$PX_ZRAM" = yes ]; then
    local zc=/etc/default/zramswap s
    if [ -f "$zc" ] && ! grep -q '^# PhotoX' "$zc"; then printf '%s\n' '# PhotoX installer' 'ALGO=zstd' 'PERCENT=25' >> "$zc"; fi
    while read -r s; do
      case "$s" in /dev/zram* | "") continue ;; esac
      swapoff "$s" >> "$LOG" 2>&1 || warn "could not turn off swap on $s (not enough free RAM?)"
    done < <(swapon --noheadings --show=NAME 2>/dev/null || true)
    cp -p /etc/fstab "/etc/fstab.bak.$(date +%s)"
    sed -i -E 's/^([^#[:space:]][^[:space:]]*[[:space:]]+[^[:space:]]+[[:space:]]+swap[[:space:]].*)$/# PhotoX installer, zram instead: \1/' /etc/fstab
    quiet systemctl enable zramswap
    quiet systemctl restart zramswap
    ok "swap is now compressed RAM (zram); the disk swap is off (old line kept as a comment in /etc/fstab)"
  fi

  if [ "$PX_DOCKER_GROUP" = yes ]; then
    usermod -aG docker "$ADMIN_USER"
    ok "$ADMIN_USER is in the docker group (log out and in again)"
  fi
}

# ---------------------------------------------------------------- 9. start
TS_URL=
setup_tailscale() {
  step "Tailscale"
  if ! have tailscale; then
    install -m 0755 -d /usr/share/keyrings
    quiet curl -fsSL -o /usr/share/keyrings/tailscale-archive-keyring.gpg "https://pkgs.tailscale.com/stable/$DOCKER_DIST/$CODENAME.noarmor.gpg"
    quiet curl -fsSL -o /etc/apt/sources.list.d/tailscale.list "https://pkgs.tailscale.com/stable/$DOCKER_DIST/$CODENAME.tailscale-keyring.list"
    apt_update
    apt_install tailscale
  fi
  quiet systemctl enable --now tailscaled
  if ! tailscale status > /dev/null 2>&1; then
    if [ -n "${PX_TAILSCALE_AUTHKEY:-}" ]; then
      tailscale up --auth-key="$PX_TAILSCALE_AUTHKEY" > /dev/null 2>> "$LOG" || { warn "tailscale up failed (see the log)"; return 0; }
    elif [ -n "$TTY" ]; then
      tell "  Open the link below on your phone or PC and sign in to Tailscale:"
      timeout 600 tailscale up < "$TTY" > "$TTY" 2>&1 || { warn "Tailscale sign-in did not finish: run  sudo tailscale up  then  sudo tailscale serve --bg $HTTP_PORT"; return 0; }
    else
      warn "Tailscale needs a sign-in: run  sudo tailscale up  then  sudo tailscale serve --bg $HTTP_PORT"
      return 0
    fi
  fi
  tell "  Turning on HTTPS for PhotoX inside your tailnet (if Tailscale shows a link to enable HTTPS, open it)."
  if timeout 300 tailscale serve --bg "$HTTP_PORT" < "${TTY:-/dev/null}" > "${TTY:-/dev/stdout}" 2>&1; then
    ok "tailscale serve: HTTPS inside your tailnet goes to PhotoX"
  else
    warn "tailscale serve did not finish: enable HTTPS in the Tailscale admin console (DNS page), then  sudo tailscale serve --bg $HTTP_PORT"
  fi
  TS_URL=$(tailscale status --json 2>/dev/null | awk '/"Self":/ {s = 1} s && /"DNSName":/ {gsub(/.*"DNSName": *"|\.?",?[[:space:]]*$/, ""); print; exit}' || true)
}

wait_db() {
  local i
  for i in $(seq 1 90); do
    if dc exec -T db pg_isready -h 127.0.0.1 -U photox -d photox > /dev/null 2>&1; then return 0; fi
    sleep 2
  done
  dc logs --tail 30 db >&2 || true
  die "the database did not start"
}

# A lost .env with the database still there: give the database the new password.
sync_db_password() {
  if [ "$NEW_DB_PASSWORD" != 1 ] || [ "$PG_EXISTED" != 1 ]; then return 0; fi
  if [ "$ENC_DB_ACTIVE" = 1 ]; then
    warn "the .env was lost and the database is in the encrypted volume, so it still has the old password. After unlocking PhotoX run:"
    warn "  cd $INSTALL_DIR && sudo docker compose exec db psql -U photox -c \"ALTER USER photox PASSWORD '<DB_PASSWORD from .env>'\" && sudo docker compose restart photox"
    return 0
  fi
  step "Giving the existing database the new password"
  quiet dc up -d db
  wait_db
  local pw; pw=$(conf_get DB_PASSWORD "$ENV_FILE")
  printf "ALTER USER photox PASSWORD '%s';\n" "$pw" | dc exec -T db psql -q -v ON_ERROR_STOP=1 -U photox -d photox >> "$LOG" 2>&1 ||
    die "could not set the database password"
  ok "database password updated"
}

db_tables() { dc exec -T db psql -tA -U photox -d photox -c "select count(*) from pg_tables where schemaname = 'public'" 2>> "$LOG" | tr -d '[:space:]' || true; }

# After a restore from restic the database comes back from the encrypted dump in data/backup.
restore_database() {
  [ "$RESTIC_RESTORED" = 1 ] || return 0
  local dump=$PHOTOX_ROOT/data/backup/photox-db.dump.pxe
  if [ ! -f "$dump" ]; then
    warn "the backup has no database dump: PhotoX starts with an empty database (albums, users and tags are lost; the photos are back)"
    return 0
  fi
  quiet dc up -d db
  wait_db
  local n; n=$(db_tables)
  if [ "${n:-0}" != 0 ]; then ok "the database already has data; the dump was not restored"; return 0; fi
  step "Restoring the database from the backup"
  ask_passphrase
  local rc=0
  # Decrypted into the container's RAM-only /tmp (PHOTOX_TMPFS_SIZE must hold it), never onto a disk.
  # shellcheck disable=SC2016
  dc run --rm --no-deps -T -e PHOTOX_PASSPHRASE -e "PHOTOX_VAULT_COPY_DIR=$PHOTOX_ROOT/library" photox \
    sh -c 'bun scripts/vault-decrypt.ts /data/backup/photox-db.dump.pxe /tmp/db.dump && pg_restore --no-owner -d "$DATABASE_URL" /tmp/db.dump; s=$?; rm -f /tmp/db.dump; exit $s' \
    >> "$LOG" 2>&1 || rc=$?
  n=$(db_tables)
  if [ "${n:-0}" = 0 ]; then tail -n 20 "$LOG" >&2; die "the database dump could not be restored (wrong passphrase, or PHOTOX_TMPFS_SIZE too small?)"; fi
  if [ "$rc" != 0 ]; then warn "pg_restore reported warnings (see the log); the database was restored"; else ok "database restored"; fi
}

# The encrypted database volume is opened through this helper when you unlock PhotoX, so it comes first.
install_disk_helper() {
  if [ "$PX_ENCRYPTED_DB" = yes ] || [ "$ENC_DB_ACTIVE" = 1 ] || [ -e "$PHOTOX_ROOT/db.luks" ]; then
    quiet bash "$INSTALL_DIR/deploy/host/photox-disk" install
    ok "photox-disk helper installed (encrypted database volume)"
  fi
}

VAULT_STATE=
start_photox() {
  sync_db_password
  restore_database
  step "Starting PhotoX (the first start downloads the database, scanner and tunnel images)"
  # The encrypted database runs in the encrypted-db profile (started by photox-disk once its volume is open);
  # --remove-orphans could treat that running container as an orphan and remove it.
  if [ "$ENC_DB_ACTIVE" = 1 ]; then quiet dc up -d; else quiet dc up -d --remove-orphans; fi
  local url="http://$BIND:$HTTP_PORT/api/server/info" info='' i
  for i in $(seq 1 90); do
    info=$(curl -fsS --max-time 3 "$url" 2>/dev/null || true)
    if [ -n "$info" ]; then break; fi
    sleep 2
  done
  if [ -z "$info" ]; then
    dc ps >> "$LOG" 2>&1 || true
    dc logs --tail 40 photox >&2 || true
    die "PhotoX did not answer on $url"
  fi
  VAULT_STATE=$(grep -oE '"vaultState": *"[a-z]+"' <<< "$info" | grep -oE '[a-z]+"$' | tr -d '"' || true)
  ok "PhotoX is running (vault: ${VAULT_STATE:-unknown})"
}

install_sysbackup() {
  step "Backup of this server's own settings (for when the system drive dies)"
  quiet bash "$INSTALL_DIR/deploy/host/photox-sysbackup" install
  if [ -f "$PHOTOX_ROOT/data/system-backup.pub" ]; then
    if bash "$INSTALL_DIR/deploy/host/photox-sysbackup" run >> "$LOG" 2>&1; then ok "system backup written to $PHOTOX_ROOT/data/backup/photox-system.pxs"
    else warn "the first system backup failed (see the log); it runs again every night"; fi
  else
    ok "nightly system backup installed; it starts working once the vault is set up and unlocked"
  fi
}

finish() {
  rm -rf "$BUNDLE_DIR"
  BUNDLE_OPENED=0
  forget_passphrase
  local url code=''
  case "$ACCESS" in
    tunnel | caddy) url="https://$PUBLIC_HOST" ;;
    tailscale) if [ -n "$TS_URL" ]; then url="https://$TS_URL (from a device in your tailnet)"; else url="http://127.0.0.1:$HTTP_PORT (Tailscale not finished yet)"; fi ;;
    lan) url="http://$LAN_IP:$HTTP_PORT" ;;
    *) url="http://localhost:$HTTP_PORT after  ssh -L $HTTP_PORT:127.0.0.1:$HTTP_PORT ${ADMIN_USER:-you}@${LAN_IP_DETECTED:-server}  on your PC" ;;
  esac
  if [ "$VAULT_STATE" = uninitialized ]; then
    code=$(dc logs --no-log-prefix photox 2>/dev/null | grep -oiE 'setup code: [A-Z0-9-]+' | tail -n1 | awk '{print $3}' || true)
  fi
  step "Done"
  printf '  PhotoX:     %s\n' "$url"
  if [ "$VAULT_STATE" = uninitialized ]; then
    printf '  Setup code: %s   (also in: sudo docker compose -f %s/docker-compose.yml logs photox)\n' "${code:-see the logs}" "$INSTALL_DIR"
    local n=3
    printf '%s\n' "" "Next:" \
      "  1. Open PhotoX, enter the setup code, choose the vault passphrase and create the admin account." \
      "     Write the recovery key on paper. Without the passphrase or the recovery key nothing can be decrypted." \
      "  2. Admin > Users: turn on \"require two-step sign-in\". Admin > Backup: set up a backup off this server."
    if [ "$PX_ENCRYPTED_DB" = yes ] && [ "$ENC_DB_ACTIVE" != 1 ]; then
      printf '%s\n' "  $n. Move the database into its encrypted volume:  sudo photox-disk setup"
      n=$((n + 1))
    fi
    printf '%s\n' "  $n. The system backup then runs every night; run it once now:  sudo photox-sysbackup run"
  else
    printf '%s\n' "" "Next:" "  1. Open PhotoX and unlock it with your passphrase. Check a few photos and albums."
    if [ "$RESTIC_RESTORED" = 1 ] && [ "$PX_ENCRYPTED_DB" = yes ]; then
      printf '%s\n' "  2. After unlocking, put the database back into an encrypted volume:  sudo photox-disk setup"
    fi
  fi
  if [ "$ACCESS" = tunnel ]; then
    printf '%s\n' "" "Cloudflare: the public hostname must point to  HTTP  photox:3000 . Recommended: Zero Trust > Access >" \
      "Applications, add $PUBLIC_HOST with an Allow policy for your family's e-mail addresses (one-time e-mail code," \
      "free up to 50 users). Then strangers never even reach the PhotoX sign-in page (README step 11 explains the details)."
  fi
  if [ -x /usr/local/sbin/photox-unlock-drive ]; then
    printf '%s\n' "" "After every reboot the photo drive is locked: SSH in and run  sudo photox-unlock-drive  (or type its passphrase at the screen)."
  fi
  if [ "$PX_SSH_KEYS_ONLY" = yes ]; then
    printf '%s\n' "" "SSH now takes keys only. Before closing this session, open a second one and check that you can log in."
  fi
  printf '%s\n' "" "Settings: $ENV_FILE (root only)   Answers: $CONF   Log: $LOG" \
    "Update later: copy the new PhotoX folder to this server and run  sudo bash install.sh  in it (your answers become the defaults)."
  logf "finished"
}

# ---------------------------------------------------------------- main
cleanup() { if [ "$BUNDLE_OPENED" = 1 ]; then rm -rf "$BUNDLE_DIR"; fi; }
trap cleanup EXIT

preflight
base_packages
load_old
choose_mode
get_source
ask_install_dir
storage_setup
if [ "$MODE" = restore ]; then
  restore_prepare
  install_docker
  copy_app
  build_image
  open_bundle
  apply_bundle
  apply_bundle_hardening
fi
ask_config
confirm
install_docker
copy_app
write_env
write_conf
make_folders
harden
if [ "$MODE" != restore ]; then build_image; fi
install_disk_helper
start_photox
if [ "$ACCESS" = tailscale ]; then setup_tailscale; fi
install_sysbackup
finish
