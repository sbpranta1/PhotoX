# PhotoX

A self-hosted, invite-only Google Photos replacement for a family, running on your own Debian server. Your photos stay on your disks; nobody can sign up unless you invite them.

**What it does today (v0.9.0)**
- **One-command install and rebuild**: `sudo bash install.sh` sets up a fresh Debian or Ubuntu server (drives, Docker, access from outside, server hardening) after asking a few questions, and `install.sh --restore` brings everything back after the system drive dies. See [Quick install](#quick-install-one-command).
- **Encrypted at rest**: every photo, video, thumbnail and backup dump is encrypted on disk (AES-256-GCM) with a key that only exists in memory after you type the passphrase. A stolen PC or copied drive gives nothing away. Uploads are checked by their real content and scanned for viruses (ClamAV). See [Security](#security-how-your-photos-are-protected).
- Upload from the browser with duplicate detection, a justified timeline, full-screen viewer, albums, favorites, archive, trash and zip downloads.
- Map of your photos (OpenStreetMap or **Google Maps**), search by text, date, place, camera and type (and, opt-in, by what is in a photo), an Explore page, "on this day" memories, and a near-duplicate finder.
- Videos play as they are; only when a device can't play one, or the connection is too slow, PhotoX converts it **while it is being watched** (HLS, several qualities), with GPU acceleration (VAAPI, Quick Sync, NVENC, AMF). Nothing is converted at upload. Each video (and each Live Photo's motion) gets a 3-second silent preview clip that big tiles in the phone app autoplay.
- Albums shared with family (view only, or can add photos) with comments and likes, and public links with password, expiry and download control.
- **Duo**: pair two accounts (for example you and your partner). Photos gets two tabs, **Me** and your partner's first name, and a file you both have shows in both libraries but is stored only once.
- Memories: "on this day", **Rediscover** (random days from your past) and automatically detected **Trips**.
- A PIN-protected **Locked folder**, and basic edits (crop, rotate, mirror, brightness, contrast, saturation, filters) that never touch the original file.
- An admin panel for users and invites, drives and RAID health, backups, sign-in security, video, maps and background jobs.
- A full REST API with an OpenAPI spec, and a Flutter phone app (Android, iOS) with **automatic backup** of the camera roll, a Google Photos-style grid and navigation, and autoplaying previews.

See [CHANGELOG.md](CHANGELOG.md) for what changed in each release.

```mermaid
flowchart LR
  B[Browser / future Flutter app] -->|HTTPS| CF[Cloudflare]
  CF -->|outbound tunnel, no open ports| T[cloudflared]
  T --> S[PhotoX server<br/>Bun + Hono<br/>keys in memory only]
  S -->|every upload| AV[ClamAV]
  S --> P[(PostgreSQL 17)]
  S --> L[/Library on RAID1<br/>encrypted files only/]
  S -->|restic, nightly| R[(Backup: external drive<br/>or Backblaze B2 / S3)]
  B -.->|map images only| M[OpenStreetMap or<br/>Google Maps]
```

| Part | Tech |
|---|---|
| API server | Bun, Hono, zod-openapi (spec at `/api/openapi.json`, docs at `/api/docs`), Drizzle ORM |
| Database | PostgreSQL (the job queue lives in Postgres too, so there is no Redis to run) |
| Media | sharp (thumbnails, WebP previews, HEIC), exifr (EXIF/GPS), ffmpeg (posters, H.264/HEVC conversion, optional GPU), thumbhash placeholders, perceptual hashes for near-duplicates |
| Maps | Leaflet with OpenStreetMap (or any XYZ tile server), or the Google Maps JavaScript API; offline place names from GeoNames |
| Web | React 19, Vite, Tailwind CSS 4, TanStack Query, client generated from the OpenAPI spec |
| Backups | restic (encrypted, deduplicated snapshots) |
| Security | AES-256-GCM file encryption, scrypt passphrase keys, ClamAV virus scanning, Cloudflare Tunnel |

## Contents
- [Quick install (one command)](#quick-install-one-command)
- [Installation guide (A to Z)](#installation-guide-a-to-z)
  - [0. What you need](#0-what-you-need)
  - [1. Prepare the machine](#1-prepare-the-machine)
  - [2. Install Debian 12](#2-install-debian-12)
  - [3. Create the RAID1 array for photos](#3-create-the-raid1-array-for-photos)
  - [4. Install Docker](#4-install-docker)
  - [5. Copy PhotoX to the server](#5-copy-photox-to-the-server)
  - [6. Configure .env](#6-configure-env)
  - [7. GPU for video (or turn it off)](#7-gpu-for-video-or-turn-it-off)
  - [8. Start PhotoX](#8-start-photox)
  - [9. Choose the vault passphrase and create the owner account](#9-choose-the-vault-passphrase-and-create-the-owner-account)
  - [9b. Encrypt the database too](#9b-encrypt-the-database-too)
  - [10. Invite the family](#10-invite-the-family)
  - [11. Access from outside the house (Cloudflare Tunnel)](#11-access-from-outside-the-house-cloudflare-tunnel)
  - [12. Backups (do this on day one)](#12-backups-do-this-on-day-one)
  - [13. Sign in with Google (optional)](#13-sign-in-with-google-optional)
  - [14. Google Maps (optional)](#14-google-maps-optional)
  - [15. Updating](#15-updating)
  - [16. Troubleshooting](#16-troubleshooting)
  - [17. Rebuilding after the OS drive dies](#17-rebuilding-after-the-os-drive-dies)
  - [18. Uninstalling](#18-uninstalling)
- [Security: how your photos are protected](#security-how-your-photos-are-protected)
- [Hardening the Debian server](#hardening-the-debian-server)
- [Admin panel configuration](#admin-panel-configuration)
- [Everyday use](#everyday-use)
- [Development](#development)
- [Roadmap](#roadmap)

---

## Quick install (one command)
On a freshly installed Debian 12/13 or Ubuntu 22.04/24.04 server (64-bit PC or ARM; installing Debian itself is [step 2](#2-install-debian-12)):

1. Copy the PhotoX folder to the server, for example from your PC: `scp -r PhotoX you@192.168.1.50:~/photox` (or see [step 5](#5-copy-photox-to-the-server)).
2. On the server:
   ```bash
   cd ~/photox
   sudo bash install.sh        # fresh Debian without sudo:  su -c 'bash install.sh'
   ```

It asks everything first and shows a summary before it changes anything:

| Question | What it does |
|---|---|
| Install or rebuild | Rebuild is [step 17](#17-rebuilding-after-the-os-drive-dies) |
| App folder | `/opt/photox` on the system drive (program files and `.env`) |
| Photo folder | `/srv/photox`. Finds unused drives and offers to mount one (encrypted ones too), or to mirror two empty drives as RAID1, only after you type ERASE. Warns if photos would land on the system drive |
| Time zone | Nightly backups and cleanup run at night in this zone |
| Access from outside | **Cloudflare Tunnel** (shows where to get the token, then asks for it and the hostname), **Tailscale**, your **domain with Caddy**, **LAN only**, or **nothing yet** |
| GPU, virus scanner, encrypted database | Detected defaults (ClamAV is off below 4 GB of RAM) |
| Server security | SSH keys only (offered only when your user already has a key and sudo, so you cannot lock yourself out), firewall, daily security updates, fail2ban, kernel hardening, RAM swap instead of disk swap, docker group (off by default) |

Then it installs Docker from Docker's own repository (the signing key is checked), writes `.env` with a random database password (readable by root only), builds and starts PhotoX, installs the nightly system backup ([step 17](#17-rebuilding-after-the-os-drive-dies)) and prints the address and the one-time setup code. Continue with [step 9](#9-choose-the-vault-passphrase-and-create-the-owner-account) (passphrase and owner account), then 9b, 10 and 12.

Run it again any time to update PhotoX or change an answer: the last answers are the defaults and `.env` keeps its secrets. Everything goes to `/var/log/photox-install.log` (never the secrets). For an unattended install, `sudo bash install.sh --help` lists the `PX_*` variables.

The guide below does the same by hand and explains each part.

## Installation guide (A to Z)

This walks through a fresh install on a home PC. The example machine is a Ryzen 5 3400G (Vega 11 graphics) with two 1 TB SSDs in RAID1 mounted at `/srv/photox`. Adjust names and sizes to your hardware.

### 0. What you need
- A 64-bit PC that can stay on: 4 or more CPU cores and 8 GB RAM are comfortable for a family (the virus scanner alone uses about 1.5 GB; 16 GB is better).
- A free [Cloudflare](https://dash.cloudflare.com) account and a domain name on it (a cheap one is fine), for access from outside without opening any port.
- Two drives of the same size for the photos (RAID1 keeps a mirror copy). The operating system can go on a separate small drive, or on the same two drives.
- A **third place for backups**: a USB drive, a second machine, or a cloud bucket (Backblaze B2, S3). RAID is not a backup.
- A wired network connection and access to your router (to give the server a fixed IP).
- A USB stick (2 GB or more) for the Debian installer.
- From another computer: an SSH client. Windows 10 and 11 already have `ssh` and `scp` in PowerShell.

### 1. Prepare the machine
In the BIOS/UEFI setup:
- Set **SATA mode to AHCI** (not RAID/RST; Linux software RAID handles the mirror).
- Integrated graphics: leave it **enabled** and set the frame buffer (UMA, "iGPU memory") to **1 or 2 GB**, even with no monitor attached. PhotoX uses it to convert videos.
- **Restore on AC power loss: Power On**, so the server comes back after a power cut.
- **Secure Boot: on** (Debian 12 boots with it; AMD graphics needs no extra drivers), and set a **BIOS/UEFI admin password** so nobody can change the boot order to start their own USB stick. See [Hardening the Debian server](#hardening-the-debian-server).

In your router, give the server a **DHCP reservation** (fixed IP), for example `192.168.1.50`. The rest of this guide calls it `<server-ip>`.

### 2. Install Debian 12
1. Download the "netinst" image from https://www.debian.org/distrib/ and write it to the USB stick (balenaEtcher or Rufus on Windows).
2. Boot from the stick and choose **Install** (the text installer is fine).
3. Hostname `photox`, set a root password (or leave it empty to use sudo), create your user.
4. Partitioning:
   - **Separate OS drive:** choose "Guided, use entire disk" for the OS drive only. Leave the two photo drives untouched; step 3 sets them up.
   - **OS on the same two drives:** choose "Manual", create a RAID1 (`md0`) from a partition on each drive, and mount it at `/`. Then `/srv/photox` is just a folder on it and you can skip step 3.
5. Software selection: untick the desktop environment. Tick **SSH server** and **standard system utilities** only.
6. Finish, remove the stick, reboot, and log in over SSH from your computer:
   ```bash
   ssh <you>@<server-ip>
   ```
7. Update and install a few tools:
   ```bash
   sudo apt update && sudo apt full-upgrade -y
   sudo apt install -y curl ca-certificates openssl nano restic mdadm smartmontools
   ```
   (If `sudo` is missing because you set a root password: `su -`, then `apt install sudo && usermod -aG sudo <you>`, log out and back in.)
8. Lock the server down (SSH keys only, firewall, automatic security updates): [Hardening the Debian server](#hardening-the-debian-server). It takes about 15 minutes and is worth doing before PhotoX holds any photos.

### 3. Create the RAID1 array for photos
Skip this if the OS installer already put everything on RAID1.

> **This erases both drives.** Double-check the names with `lsblk` before running `wipefs` or `mdadm --create`.

```bash
lsblk -o NAME,SIZE,MODEL,SERIAL,MOUNTPOINT        # find the two empty 1 TB drives, e.g. sdb and sdc (or nvme0n1 / nvme1n1)
sudo wipefs -a /dev/sdb /dev/sdc
sudo mdadm --create /dev/md0 --level=1 --raid-devices=2 /dev/sdb /dev/sdc
cat /proc/mdstat                                   # shows a "resync" in progress; you can keep going meanwhile
sudo mkfs.ext4 -L photox /dev/md0                  # or, recommended, LUKS first: see the box below
sudo mdadm --detail --scan | sudo tee -a /etc/mdadm/mdadm.conf
sudo update-initramfs -u                           # so the array is assembled at boot
sudo mkdir -p /srv/photox
echo "UUID=$(sudo blkid -s UUID -o value /dev/md0)  /srv/photox  ext4  defaults,noatime  0  2" | sudo tee -a /etc/fstab
sudo mount -a && findmnt /srv/photox               # should show /dev/md0 on /srv/photox
```

> **Recommended: full-disk encryption (LUKS) underneath.** PhotoX encrypts every photo and video itself, and [step 9b](#9b-encrypt-the-database-too) puts the database (file names, dates, GPS positions, album names, comments) on its own encrypted volume that opens with the PhotoX passphrase. Full-disk LUKS covers everything else as well: logs, swap, Docker's files, and deleted blocks on the SSDs. The cost: after every reboot you type the disk passphrase (at a screen, or over SSH) before PhotoX can start. `nofail` below keeps the server booting with the drive still locked, so SSH always comes up; then `sudo cryptsetup open /dev/md0 photox && sudo mount /srv/photox && sudo systemctl restart docker` (install.sh writes this as `sudo photox-unlock-drive`). Instead of the `mkfs.ext4` line above:
> ```bash
> sudo apt install -y cryptsetup
> sudo cryptsetup luksFormat /dev/md0                # choose a long passphrase, keep it in your password manager
> sudo cryptsetup open /dev/md0 photox
> sudo mkfs.ext4 -L photox /dev/mapper/photox
> echo "photox UUID=$(sudo blkid -s UUID -o value /dev/md0) none luks,nofail" | sudo tee -a /etc/crypttab
> ```
> and in the `fstab` line use `/dev/mapper/photox` instead of `UUID=...` and `defaults,noatime,nofail`. Without `nofail` a headless server waits at boot for the passphrase on its screen, before SSH starts. The easiest route is to tick "encrypted LVM" in the Debian installer (step 2) when the OS and photos share the same RAID.

Get an email when a drive fails (optional, needs a mail relay): set `MAILADDR you@example.com` in `/etc/mdadm/mdadm.conf`. PhotoX also shows a red warning on **Admin > Overview** when an array is degraded.

Backup drives (USB) are mounted separately, outside the RAID, under `/mnt` with `nofail` so the server still boots without them:
```bash
sudo mkdir -p /mnt/backup
lsblk -f                                           # note the UUID of the USB drive's partition
echo "UUID=<usb-uuid>  /mnt/backup  ext4  defaults,nofail  0  2" | sudo tee -a /etc/fstab
sudo mount -a
```
Anything mounted under `/mnt` or `/media` shows up in **Admin > Storage** and as an **External drive** backup target.

### 4. Install Docker
Use Docker's own repository (Debian's `docker.io` package does not include `docker compose`):
```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt update && sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER                      # then log out and back in
docker compose version                             # should print v2.24 or newer
```
Being in the `docker` group is as powerful as root. That is fine on a server only you log in to; for the strictest setup see [Hardening](#hardening-the-debian-server).

### 5. Copy PhotoX to the server
**From Windows** (PowerShell, in the folder that contains `PhotoX`), pack it without the bulky build folders and copy it over:
```powershell
tar -czf photox.tgz --exclude=node_modules --exclude=server/data --exclude=web/dist --exclude=mobile/build --exclude=mobile/.dart_tool PhotoX
scp photox.tgz <you>@<server-ip>:~
```
Then on the server:
```bash
tar -xzf ~/photox.tgz -C ~ && mv ~/PhotoX ~/photox && cd ~/photox
```
**From a git repository:** `git clone <your repo> ~/photox && cd ~/photox`.

### 6. Configure .env
```bash
cd ~/photox
cp .env.example .env
sed -i "s|^DB_PASSWORD=.*|DB_PASSWORD=$(openssl rand -hex 24)|" .env
nano .env
sudo mkdir -p /srv/photox/{library,postgres,data,clamav}
sudo chown 1000:1000 /srv/photox/library /srv/photox/data   # PhotoX runs as user 1000, not root
sudo chmod 700 /srv/photox/library /srv/photox/data
```

| Setting | What to put |
|---|---|
| `PHOTOX_ROOT` | Where everything lives, on the RAID: `/srv/photox` |
| `DB_PASSWORD` | Filled in by the `sed` line above (letters and digits only) |
| `APP_SECRET` | Leave it out on a new install. Only when upgrading from v0.4 or older: keep the old value for the first start |
| `CLOUDFLARE_TUNNEL_TOKEN`, `TRUST_CLOUDFLARE` | From step 11. Keep `TRUST_CLOUDFLARE=true` with the tunnel |
| `TZ` | Your time zone, e.g. `America/Los_Angeles`. Nightly backups and trash cleanup use it |
| `PHOTOX_HTTP_PORT` | Plain HTTP port, default `2283`, reachable from the server itself only (`127.0.0.1`) |
| `PHOTOX_DOMAIN`, `TRUST_PROXY` | Only for the HTTPS proxy in step 11 |
| `WORKER_CONCURRENCY` | Parallel thumbnail workers. `2` suits a 4-core CPU |
| `PHOTOX_TMPFS_SIZE` | RAM for temporary files, default `4g`. Videos converted while watching are kept here in 4-second pieces so no plain video ever lands on disk; each viewer needs roughly 50 to 300 MB. `2g` on an 8 GB machine |
| `PHOTOX_MAX_DECODE_MB` | Photos bigger than this (default `1024` MB) are stored and downloadable but get no thumbnail, so one giant file can't use up the RAM. Normal high-resolution photos and RAW files are far below it |
| `RENDER_GID`, `VIDEO_GID` | GPU group IDs, see step 7 |

**Save a copy of `.env` in your password manager.** The really important secret is not in it: it is the vault passphrase and recovery key you choose in step 9.

What ends up on the RAID:
```
/srv/photox/library    originals + thumbnails (all encrypted) + .photox-vault.json
/srv/photox/postgres   database (until step 9b moves it into db.luks)
/srv/photox/db.luks    encrypted database volume (after step 9b), mounted at /srv/photox/postgres-crypt while unlocked
/srv/photox/data       vault.json (the locked key file), map/place-name cache, encrypted DB dumps
/srv/photox/clamav     virus signatures (re-downloadable)
/srv/photox/caddy      HTTPS certificates (only with the Caddy proxy)
```

### 7. GPU for video (or turn it off)
Most videos play as they are. When a device can't play one (MKV/AVI, HEVC in Firefox, 10-bit HDR on older phones) or the connection is too slow for it, PhotoX converts it to H.264 **while it is being watched**, a few seconds ahead of the viewer, and throws the pieces away afterwards. Nothing is converted at upload, and the original is never touched. A GPU keeps that conversion fast and the CPU free. The 3400G's Vega 11 GPU can do this through **VAAPI** (what Jellyfin calls "Hardware acceleration: VAAPI", device `/dev/dri/renderD128`).

The 3400G can **encode H.264 and HEVC (8-bit)** and decode H.264, HEVC (8 and 10-bit) and VP9. It cannot encode AV1 or 10-bit; PhotoX converts to 8-bit automatically and tone-maps HDR on the CPU.

1. Install the AMD firmware (Debian keeps it in `non-free-firmware`; without it `/dev/dri/renderD128` never appears):
   ```bash
   sudo sed -i 's/main$/main contrib non-free non-free-firmware/' /etc/apt/sources.list   # if not there yet
   sudo apt update && sudo apt install -y firmware-amd-graphics mesa-va-drivers vainfo
   sudo reboot
   ```
2. Check it after the reboot:
   ```bash
   ls -l /dev/dri                                       # expect card0 and renderD128
   vainfo --display drm --device /dev/dri/renderD128    # expect VAEntrypointEncSlice for H264 and HEVCMain
   getent group render video                            # e.g. render:x:105  video:x:44
   ```
3. Put those two numbers in `.env` as `RENDER_GID` and `VIDEO_GID`.

**No GPU, or don't want to use it?** Add `COMPOSE_FILE=docker-compose.yml:deploy/compose.no-gpu.yml` to `.env` (install.sh does this for you). Otherwise Docker refuses to start because `/dev/dri` is missing. Videos are then converted on the CPU. Likewise `deploy/compose.no-clamav.yml` turns the virus scanner off on machines with little RAM; join several files with `:`.

**NVIDIA GPU (NVENC/NVDEC)?** `docker-compose.yml` only passes `/dev/dri` into the container (VAAPI, for an AMD or Intel GPU); it needs no NVIDIA driver or toolkit, so nothing reaches an NVIDIA card on its own. To use one:
```bash
sudo sed -i 's/main$/main contrib non-free non-free-firmware/' /etc/apt/sources.list   # if not there yet
sudo apt update && sudo apt install -y nvidia-driver nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
nvidia-smi   # confirm the host sees the card before touching Docker
```
Add `deploy/compose.nvidia.yml` to `COMPOSE_FILE` in `.env` (join with `:`, e.g. `COMPOSE_FILE=docker-compose.yml:deploy/compose.nvidia.yml`), then `docker compose up -d`. This is separate from the AMD/Intel case above: a machine with both an iGPU and an NVIDIA card keeps `/dev/dri` as well, and you pick the API afterwards in Admin > Video & GPU (Acceleration API: NVIDIA NVENC).

You switch the GPU on inside PhotoX after the first start ([Video & GPU](#video--gpu)).

### 8. Start PhotoX
```bash
cd ~/photox
docker compose --profile tunnel up -d --build   # the first build takes a few minutes
docker compose ps                   # db "healthy", photox and clamav "running"
docker compose logs photox          # look for "listening on http://0.0.0.0:3000" and the one-time setup code
```
No tunnel token yet? Run `docker compose up -d --build` (without `--profile tunnel`) and reach PhotoX over SSH for now: `ssh -L 2283:localhost:2283 <you>@<server-ip>`, then open `http://localhost:2283` on your computer.

Database migrations run automatically. The containers restart on their own after a reboot or crash, but **PhotoX starts locked**: see step 9. The first ClamAV start downloads its signatures (a few minutes, about 300 MB).

### 9. Choose the vault passphrase and create the owner account
Open PhotoX in a browser (your tunnel address, or `http://localhost:2283` through the SSH tunnel). The first visit shows **Protect your photos**:
1. **Setup code**: printed in `docker compose logs photox` (for example `LVTI-GDIB-ZPYD-MOTY`). It stops a stranger who opens the page before you from claiming the server.
2. **Passphrase**: at least 12 characters; four or five random words work well. It is not a sign-in password: it unlocks the encryption key, and you type it **after every restart** of the server.
3. **Save the recovery key** that appears next (copy it into your password manager and/or print it). It is the only other way in. **Lose both the passphrase and the recovery key and the photos cannot be recovered by anyone.**

Then comes **Welcome to PhotoX**: the account you create here is the **owner** (an admin that can't be deleted or demoted). Use a long password and keep it in a password manager; there is no "forgot password" email.

Right after setup:
1. **Settings > Two-step verification**: turn it on with any authenticator app and save the recovery codes.
2. **Admin > General**: set the server name, and the **Public URL** once you have one (step 11).
3. **Admin > Backup**: set up backups (step 12).

### 9b. Encrypt the database too
Photos and videos are already encrypted, but PostgreSQL keeps its data (file names, dates, GPS positions, album names, comments, who shares with whom) as ordinary files. This step moves it onto its own encrypted volume (LUKS2, a single file `/srv/photox/db.luks` on the RAID) that opens **with the same PhotoX passphrase**: when you unlock PhotoX, a small root-only helper on the host opens the volume and starts the database; **Lock now** or a restart closes it again. With the power off, or while PhotoX is locked, the database is unreadable. Skip this step if you used full-disk LUKS in step 3 (it is then already covered), or do it anyway for a second layer.

```mermaid
sequenceDiagram
  participant B as Browser
  participant P as PhotoX (container)
  participant H as photox-disk (host, root)
  participant D as Database
  B->>P: passphrase
  P->>P: unwrap master key, derive the disk key
  P->>H: OPEN key (unix socket, root and uid 1000 only)
  H->>H: cryptsetup open + mount db.luks
  H->>D: start the db container
  P->>D: connect, PhotoX is unlocked
```

1. Install the tools and the helper (from the PhotoX folder, with PhotoX running and unlocked):
   ```bash
   cd ~/photox
   sudo apt install -y cryptsetup rsync
   docker compose version                    # must be v2.24 or newer
   sudo du -sh /srv/photox/postgres          # current database size
   sudo deploy/host/photox-disk install      # copies the helper to /usr/local/sbin, enables the systemd socket
   ```
2. Create the volume and move the database onto it. The size is fixed, so be generous: at least 20G, or 5 times the size shown above.
   ```bash
   sudo photox-disk setup 20G
   ```
   It asks for the **vault passphrase or recovery key** (to derive the disk key), offers to add a **backup disk passphrase** (say yes, and store it with the recovery key: it lets you open the database by hand even if PhotoX won't start), stops PhotoX for a minute, copies the database, and adds two lines to `.env` (the old `.env` is kept as `.env.before-encrypted-db`).
3. Open PhotoX in the browser and unlock it as usual. Check your photos, albums and users are all there, then:
   ```bash
   sudo photox-disk status                   # volume present, open: yes, mounted: yes, database: running
   sudo photox-disk forget-plain             # deletes the old unencrypted copy /srv/photox/postgres.plain-old
   ```

From now on, `docker compose up -d` no longer starts the database by itself; unlocking does. Useful commands:

| Command | What it does |
|---|---|
| `sudo photox-disk status` | Is the volume there, open, mounted, and is the database running |
| `sudo photox-disk close` | Stop the database and close the volume (PhotoX then shows errors until unlocked again; normally use **Lock now** instead) |
| `sudo photox-disk open` | Emergency only: open with the backup disk passphrase, without PhotoX |

The nightly backups (step 12) keep working unchanged: the database dump inside them is encrypted by PhotoX either way.

The helper's socket accepts root and group 1000 (the user PhotoX runs as; on Debian that is usually your own login group too). Talking to it gets nobody anywhere: opening needs the key from your passphrase, and closing needs a random token the helper gives only to whoever opened the volume with that key (it lives in RAM at `/run/photox-disk.token`, readable by root only).

### 10. Invite the family
There is no public sign-up. In **Admin > Users & invites** either:
- **Create invite link**: optionally locked to one email, single-use, and expiring. Send the link; they pick their own password.
- **Add user**: create the account directly with a temporary password and "Require password change at first sign-in".

Give each person a **storage limit** if you like, and the **Admin** role only to people who should manage the server.

### 11. Access from outside the house (Cloudflare Tunnel)
**Recommended: Cloudflare Tunnel.** `cloudflared` makes an outgoing connection to Cloudflare, so no port is opened on your router and your home IP stays hidden. HTTPS is handled by Cloudflare.
1. Add your domain to Cloudflare (free plan). In the dashboard open **Zero Trust > Networks > Tunnels > Create a tunnel**, type **Cloudflared**, name it `photox`.
2. On the "install connector" screen copy the long token after `--token` into `.env` as `CLOUDFLARE_TUNNEL_TOKEN`. Ignore the install commands; the container does that.
3. **Public hostname**: subdomain `photos`, your domain, service type **HTTP**, URL `photox:3000`.
4. `docker compose --profile tunnel up -d`. Open `https://photos.example.com`.
5. **Admin > General > Public URL** = `https://photos.example.com`, and in **Admin > Sign-in & security** turn on **Require two-factor authentication**.
6. Check **Admin > Encryption & scanning**: "This connection uses HTTPS" and "Trusting Cloudflare for visitor IPs" should both be green.

Notes:
- Cloudflare's free plan refuses single requests over 100 MB. PhotoX uploads big files (long videos, huge photos) in 64 MB pieces that resume after a dropped connection, so 5 GB videos work.
- **What Cloudflare can see.** HTTPS ends at Cloudflare's edge and the traffic is encrypted again inside the tunnel, so Cloudflare's servers briefly handle it in plain form: the pages, photos while they are viewed or uploaded, and sign-in cookies. They never get the vault key, and the files on your disks, the database and the backups stay encrypted no matter what. For a family the realistic risk is small: it would take a Cloudflare insider, a breach at Cloudflare, or a legal order served on Cloudflare. Phishing, reused passwords and a stolen phone are far more likely, and two-step sign-in plus Access (next point) are what protect against those. If you want nobody in the middle at all, use Tailscale (end-to-end) or Caddy (HTTPS ends on your own server) below.
- **Recommended: Cloudflare Access** as a second wall. **Zero Trust > Access > Applications > Add an application > Self-hosted**, domain `photos.example.com`, one policy **Allow** with **Include: Emails** set to your family's addresses (login method: One-time PIN). It is free up to 50 users. Strangers then cannot even load the PhotoX sign-in page, so a guessed password or a PhotoX bug is not enough on its own. Two side effects: public share links only work for people on the list, and the phone app (Phase 5) will need its own setup, so you may turn Access off then.

**Alternative: [Tailscale](https://tailscale.com)** (free for families). Nothing is exposed to the internet at all, and traffic is end-to-end encrypted. install.sh sets it up when you pick `tailscale`; by hand:
```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale serve --bg 2283     # HTTPS on your tailnet name, passed to PhotoX on 127.0.0.1:2283
```
In `.env` set `TRUST_PROXY=true` and `TRUST_CLOUDFLARE=false` (the Tailscale proxy runs on this machine and the port stays on 127.0.0.1), and start PhotoX without the tunnel profile. If Tailscale asks, enable HTTPS certificates in its admin console (DNS page). Install the Tailscale app on each phone and laptop and sign in to the same account (or share the machine). PhotoX is then at `https://photox.<your-tailnet>.ts.net` from anywhere.

**Alternative: your own domain with HTTPS (Caddy).**
1. Point a DNS record (for example `photos.example.com`) at your home IP. With a changing IP, use a dynamic DNS service.
2. Forward ports **80 and 443** on the router to `<server-ip>`.
3. In `.env`: `PHOTOX_DOMAIN=photos.example.com`, `TRUST_PROXY=true` and `TRUST_CLOUDFLARE=false`.
4. `docker compose --profile https up -d`. Caddy gets a Let's Encrypt certificate automatically.
5. **Admin > General > Public URL** = `https://photos.example.com`, and in **Admin > Sign-in & security** turn on **Require two-factor authentication**.

### 12. Backups (do this on day one)
RAID1 survives a dead drive, but accidental deletion, ransomware or a corrupted filesystem hit both copies. In **Admin > Backup**:
1. Pick a destination:
   - **External drive**: e.g. `/mnt/backup/photox` (mounted as in step 3, not part of the RAID). Make the folder PhotoX's: `sudo mkdir -p /mnt/backup/photox && sudo chown 1000:1000 /mnt/backup/photox`.
   - **Backblaze B2**: a private bucket and an application key restricted to it; repository `b2:<bucket>:photox`, credentials `B2_ACCOUNT_ID` / `B2_ACCOUNT_KEY`.
   - **S3-compatible** (AWS S3, Wasabi, R2, MinIO), **SFTP**, or a restic **REST server**.
2. Set a repository password and **store it outside PhotoX**. Without it the backup cannot be decrypted.
3. Save, then **Initialize repository**, then **Back up now** for the first run.
4. Turn on **Automatic backups** (nightly at 03:00 by default, keeps 7 daily / 4 weekly / 12 monthly / 3 yearly snapshots).

Each run includes the originals and a database dump (albums, users, favorites, settings). Both are already encrypted by PhotoX before restic encrypts them again, so the backup also needs the **vault passphrase or recovery key** to be useful: the key file travels with it (`.photox-vault.json` in the library folder). To get one file out by hand without the server: `docker compose exec photox bun scripts/vault-decrypt.ts <encrypted file> <output>`. Thumbnails are left out by default because they can be regenerated. Restores are done from the server shell, using the commands shown on the Backup page, so a stolen web session can never wipe your backups. Do a test restore of a few files once, so you know it works.

**The server's own settings go along.** With install.sh (or `sudo bash deploy/host/photox-sysbackup install`), a sealed system backup (`.env`, drive and RAID settings, SSH and firewall settings, LUKS headers) is written to `data/backup/photox-system.pxs` every night, and every backup run includes it automatically. Only your vault passphrase or recovery key opens it. See [step 17](#17-rebuilding-after-the-os-drive-dies).

### 13. Sign in with Google (optional)
Lets family members press "Continue with Google" instead of typing a password. It needs HTTPS (step 11), because Google only redirects to `https://` addresses (or `localhost`).
1. In the [Google Cloud console](https://console.cloud.google.com/apis/credentials) create a project (the same one as for Maps is fine) and configure the **OAuth consent screen** (External, add your family as test users or publish it).
2. **Create credentials > OAuth client ID**, type **Web application**.
3. Under **Authorized redirect URIs** add the address shown on **Admin > Sign-in & security**: `<public URL>/api/auth/google/callback`.
4. Paste the client ID and secret in PhotoX, tick **Enable Google sign-in**, save.

Google sign-in never creates accounts on its own: the person needs an existing account (with **Link by email** on) or an invite. People can also link Google later under **Settings**.

### 14. Google Maps (optional)
The Map page uses OpenStreetMap by default, which needs no setup. To use Google Maps instead (Google's look, satellite and terrain views):
1. Open the [Google Cloud console](https://console.cloud.google.com/projectcreate) and create a project, for example "PhotoX".
2. **Turn on billing** for the project (Billing > Link a billing account). Google requires a card even for free use.
3. Enable the [Maps JavaScript API](https://console.cloud.google.com/apis/library/maps-backend.googleapis.com).
4. Go to [Keys & Credentials](https://console.cloud.google.com/google/maps-apis/credentials) and **Create credentials > API key**.
5. Edit the key:
   - **Application restrictions: Websites.** Add every address you open PhotoX at, each ending in `/*`. For example `http://192.168.1.50:2283/*`, `https://photox.<your-tailnet>.ts.net/*`, `https://photos.example.com/*`.
   - **API restrictions: Restrict key**, and tick only **Maps JavaScript API**.
6. In PhotoX, **Admin > Maps & sharing**: choose **Google Maps**, paste the key, pick the default map type, press **Test this key**, then **Save changes**.
7. Optional: **Map ID**. Only needed for a custom map style you design in Google Cloud (Map Management > Create Map ID, type JavaScript). Leave it empty for the standard map.

**Cost.** Each time someone opens the Map page counts as one "map load". Since March 2025 Google gives **10,000 free map loads per month** for the Maps JavaScript API and charges about $7 per 1,000 after that ([pricing overview](https://developers.google.com/maps/billing-and-pricing/overview)). A family won't come close, but set a **budget alert** (Billing > Budgets & alerts), and if you want a hard limit, lower the daily map-load quota of the Maps JavaScript API (APIs & Services > Maps JavaScript API > Quotas).

**Privacy and the key.** The key is sent to the browser of every signed-in person who opens the Map page; that is how Google Maps works, and it is why the website restriction matters. It is never shown on the sign-in page or to public-link visitors. Your photos and their GPS positions are not sent to Google; only the map area being viewed is, as with any map.

### 15. Updating
One command. Your `.env`, photos, database and settings stay as they are.

**A. You copy PhotoX to the server yourself** (scp, USB stick, zip download):
```bash
scp -r PhotoX you@server:~/photox-new          # from your PC; or unpack the new .zip/.tar.gz on the server
ssh you@server
sudo bash ~/photox-new/update.sh               # installs it into /opt/photox (or wherever install.sh put it)
rm -rf ~/photox-new                            # optional, afterwards
```
**B. The app folder is a git checkout:** `cd /opt/photox && sudo bash update.sh`

**C. From an archive or address:** `sudo bash /opt/photox/update.sh ~/photox-0.9.0.tar.gz` (a folder, `.tar.gz`, `.zip`, a download URL or a git URL all work).

`update.sh` shows the upgrade notes of every version you skip and asks once, then: copies `.env` aside (`.env.bak.<date>`, last 5), saves the current version to `/var/backups/photox-app/` (last 3), copies the new files, refreshes the database/proxy/tunnel images, rebuilds PhotoX, restarts it, waits until it runs and removes old images. Migrations run automatically at start-up. **After every update PhotoX is locked: open it and unlock it with the passphrase.**

- Something wrong after an update? `sudo bash /opt/photox/update.sh --rollback` puts the previous version back. The database is not rolled back; if the newer version changed it, restore the nightly backup too (step 12).
- `--yes` skips the question (for scripts), `--no-pull` keeps the current database/proxy/tunnel images, `--keep-images` skips the cleanup.
- By hand, if you prefer: copy the new files over the app folder without touching `.env`, then `cd /opt/photox && sudo docker compose build --pull photox && sudo docker compose up -d && sudo docker image prune -f`.
- Running `sudo bash install.sh` from the new version also updates (it keeps your answers), and is the way to change answers such as the GPU or access method.

Check [CHANGELOG.md](CHANGELOG.md) for anything to do by hand. **From 0.5.0 on the container runs as user 1000 instead of root**: when coming from 0.4 or older, run `sudo chown -R 1000:1000 /srv/photox/data /srv/photox/library` once (and any backup folder under `/mnt` or `/media`); upgrading from 0.4 to 0.5 needs a few more steps, listed there.

### 16. Troubleshooting
| Problem | What to check |
|---|---|
| `docker compose up` says `/dev/dri: no such file or directory` | No GPU visible: install the firmware (step 7), or add `deploy/compose.no-gpu.yml` to `COMPOSE_FILE` in `.env` (step 7) |
| NVENC test fails with `Cannot load libcuda.so.1`, even though `nvidia-smi` works on the host | The container itself has no path to the GPU yet: add `deploy/compose.nvidia.yml` to `COMPOSE_FILE` in `.env` and run `docker compose up -d` (step 7) |
| The page doesn't open | `docker compose ps` and `docker compose logs photox cloudflared`. In the Cloudflare dashboard the tunnel should be "Healthy" |
| `photox` keeps restarting with a `DB_PASSWORD` error | It must be set in `.env`, letters and digits only |
| The page says **PhotoX is locked** | Normal after every restart. Type the vault passphrase (or the recovery key). Several wrong tries make you wait a little longer each time |
| Lost the setup code | `docker compose logs photox \| grep -i "setup code"`. It changes on every start until the vault is created |
| "This database has no record of the vault" | You restored a database from before v0.5. Start once with `PHOTOX_ADOPT_DATABASE=1` in the `photox` environment, then remove it |
| Uploads refused with "virus scanner is not answering" | ClamAV is still loading (first start) or crashed: `docker compose logs clamav`. In **Admin > Encryption & scanning** switch to "Scan, keep the file if the scanner is down" meanwhile |
| A file is refused as "not a photo or video PhotoX can read" | Its content is not a real image or video (a renamed document, a web page, a program), or a format PhotoX doesn't support. That is deliberate |
| Big upload stops at 100 MB through Cloudflare | Hard-reload the page so the browser has the current version (it uploads big files in pieces) |
| Port 2283 doesn't open from another computer | By design it only listens on the server itself. Use the tunnel, Tailscale, `ssh -L 2283:localhost:2283 <you>@<server-ip>`, or set `PHOTOX_BIND` in `.env` to the server's LAN address and `docker compose up -d` (anyone on your network can then reach it over plain HTTP) |
| `photox` exits with "cannot write to /data" | The folders must belong to user 1000: `sudo chown -R 1000:1000 /srv/photox/data /srv/photox/library` (and any backup folder under `/mnt`), then `docker compose up -d` |
| A video stops while converting, and the log says "The temporary space (/tmp/photox) is full" | Raise `PHOTOX_TMPFS_SIZE` in `.env` (many people watching at once need more), or lower **Parallel conversions** in **Admin > Video & GPU**. Then `docker compose up -d` |
| A huge photo shows a grey tile | It is above `PHOTOX_MAX_DECODE_MB`. It is stored safely and downloads fine. Raise the limit in `.env` only if the server has plenty of RAM |
| Unlock says "The encrypted database disk could not be opened" | `sudo photox-disk status` and `sudo systemctl status photox-disk.socket`; the reason is in `journalctl -u 'photox-disk@*' -n 50`. Emergency: `sudo photox-disk open` with the backup disk passphrase (step 9b) |
| Changed `DB_PASSWORD` after the first start | Postgres keeps the old one. Put the old value back in `.env` |
| Map is grey or tiles fail | The server and browser need internet. Behind your own proxy, the `Referrer-Policy` must not be `same-origin` or `no-referrer` (the bundled Caddyfile is correct) |
| "Google Maps could not load" | Key typo, Maps JavaScript API not enabled, billing off, or the address you use is missing from the key's website list (it must match exactly, including `http`/`https` and the port). Ad blockers can block `maps.googleapis.com`. After changing the key, reload the page. Press **Show OpenStreetMap instead** to keep using the map meanwhile |
| Google sign-in says `redirect_uri_mismatch` | The redirect URI in Google Cloud must match the one on **Admin > Sign-in & security** exactly. Set the Public URL first |
| Smart search (or People) says `EACCES: permission denied, mkdir '/data/models/...'` | A folder under the data folder belongs to root, usually because it was made by hand with `sudo`. PhotoX runs as uid 1000: `sudo chown -R 1000:1000 <PHOTOX_ROOT>/data/models`, then **Index missing photos** (or switch the feature off and on) |
| GPU test says "Permission denied" | `RENDER_GID` / `VIDEO_GID` in `.env` don't match `getent group render video`. Fix and `docker compose up -d` |
| Videos don't play smoothly | **Admin > Video & GPU**: "When to convert" should not be "Never"; press **Test** to check the GPU. In the player, the gear menu picks a lower quality. **Admin > Overview > Live usage** shows the conversions running and how busy the GPU is |
| ffmpeg uses all CPU cores for hours after an import | That was 0.6.0 and earlier converting every video at upload. Update to 0.7.0 or later (step 15); videos are then only converted while someone watches |
| CPU near 100% while one 4K/120 fps iPhone video plays (NVIDIA) | Fixed in 0.7.1: decoding and scaling moved to the GPU and the stream is capped at 60 fps. **Admin > Overview > Live usage** should show "nvenc (GPU decode + encode)" with low CPU |
| Few iPhone photos show LIVE, or iPhone photo dates are hours off | Photos from iOS 18 on were stored without EXIF before 0.7.1. After updating it is repaired once by itself; **Admin > Jobs > Pair Live Photos** runs it again |
| An iPhone video (or Live Photo) converts instead of playing straight away, or plays slowly over a fast connection | Fixed in 0.7.2: the browser's own "can I play this?" check is unreliable for HEVC and said no even when the video actually played; PhotoX now tries the original first and only falls back if it genuinely fails or stalls. Picking **Original** from the quality menu always worked around it meanwhile |
| Place names missing | **Admin > Maps & sharing > Place names**: press **Download now**, then **Re-run place lookup for all photos** |
| Overview shows a RAID warning | `cat /proc/mdstat` and `sudo mdadm --detail /dev/md0`. Replace the failed drive: `sudo mdadm /dev/md0 --remove /dev/sdX`, swap the disk, `sudo mdadm /dev/md0 --add /dev/sdY`, and watch it resync |
| Someone forgot their password | An admin resets it in **Admin > Users & invites**. If they lost their authenticator phone and recovery codes, use **Reset 2-step** there too |
| install.sh stopped with an error | The reason is at the end of `/var/log/photox-install.log`. Fix it and run the installer again; it picks up where it was |
| `photox-sysbackup` says the key changed | You reset the vault (new passphrase setup). If that was you: `sudo photox-sysbackup trust-new-key` |

### 17. Rebuilding after the OS drive dies
The system drive only holds the operating system, Docker and the PhotoX app. Photos, database and settings live on the RAID, so a dead system drive means a reinstall, not a loss.

**What makes it quick: the system backup.** Every night at 02:30, `photox-sysbackup` (installed by install.sh) seals `.env` (database password, tunnel token), `/etc/photox`, `/etc/fstab`, `/etc/crypttab`, `/etc/mdadm/mdadm.conf`, the SSH, firewall, fail2ban and kernel settings, and the LUKS headers of encrypted drives into one file: `/srv/photox/data/backup/photox-system.pxs` (the one before is kept as `.pxs.prev`).
- It is encrypted to a public key PhotoX writes while unlocked (`data/system-backup.pub`), so it can be written while PhotoX is locked, but opening it needs the vault passphrase or recovery key.
- The first key is pinned in `/etc/photox/system-backup.pub`, so nobody can swap in their own key unnoticed. After a vault reset: `sudo photox-sysbackup trust-new-key`.
- It lives on the RAID (it survives the system drive) and the restic backup of step 12 carries a copy off the server. Copying it to a USB stick now and then does not hurt either.
- Run one by hand: `sudo photox-sysbackup run`. Look inside: `sudo photox-sysbackup open /srv/photox/data/backup/photox-system.pxs` (into RAM, `/run/photox-restore`).

**Rebuild:**
1. Install Debian on the new drive (step 2). Leave the photo drives alone in the Debian installer.
2. Copy the PhotoX folder over (step 5; the same or a newer version) and run `sudo bash install.sh --restore`.
3. It starts the RAID, offers to mount it (an encrypted drive asks for its disk passphrase), opens the system backup with your vault passphrase, puts `.env` and the settings back, asks the remaining questions with your old answers as defaults and starts PhotoX. The old fstab and crypttab are only shown for comparison, because device names change with new hardware.
4. Open PhotoX and unlock it. An encrypted database volume (step 9b) opens as before.

**If the photo drives are gone too**, the installer restores from your restic backup instead: it asks for the repository and its password, puts the library back at its old path, loads the database from the encrypted dump and takes the settings from the system backup inside the snapshot. Afterwards run `sudo photox-disk setup` again if you want the encrypted database volume. Without any backup the photos are gone, which is why step 12 matters.

**No system backup?** The rebuild still works: it writes a new `.env` from your answers, gives a plain database a new password, and asks for the Cloudflare tunnel token again (dashboard, your tunnel, the install command).

### 18. Uninstalling
`uninstall.sh` removes what install.sh put on the server and nothing else. **The photo folder and its drives are never touched.**

```bash
cd /opt/photox
sudo bash uninstall.sh --dry-run   # shows what would go and what stays, changes nothing
sudo bash uninstall.sh             # a few questions, a summary, then it asks before removing anything
```

**Removed:** the PhotoX containers and their Docker images, the app folder (`/opt/photox`, with `.env`), `/etc/photox`, the helpers `photox-disk`, `photox-sysbackup` and `photox-unlock-drive` with their systemd units and Docker drop-ins, the firewall rules opened for Caddy, Tailscale serve for PhotoX and `/var/log/photox-install.log`. An open encrypted database volume is unmounted and closed first.

**Always kept:** `/srv/photox` and everything in it (photos, database, the encrypted database volume `db.luks`, settings, the system backup), the RAID, LUKS and their lines in `/etc/fstab`, `/etc/crypttab` and `/etc/mdadm/mdadm.conf`, the LUKS header copies in `/root`, and `cryptsetup`/`mdadm`.

**Asked, default in brackets:**
- Keep a copy of `.env` in `/root` [yes]. It holds the database password and the tunnel token, so a reinstall carries on exactly where you left off.
- Undo the server hardening [no]: SSH keys-only, fail2ban jail, kernel settings, the no-reboot update rule and zram swap. Only files the installer marked as its own are removed; the firewall is reset only if every rule in it is a PhotoX rule.
- Remove Tailscale [no]. Skipped while your SSH session comes in over Tailscale.
- Remove Docker and `/var/lib/docker` [no]. Skipped while any other container or volume exists.

The app folder is only deleted when it clearly is a PhotoX folder and does not overlap the photo folder. If the photo drive is in fstab but not mounted, the uninstaller stops and asks you to mount it first. Unattended: `sudo PX_REMOVE_DOCKER=no bash uninstall.sh --yes` (also `PX_KEEP_ENV`, `PX_UNDO_HARDENING`, `PX_REMOVE_TAILSCALE`).

**Reinstall later:** copy the PhotoX folder over, put the saved `.env` in it as `.env`, run `sudo bash install.sh` and give the same photo folder. Without a `.env` copy, `sudo bash install.sh --restore` takes the settings from the system backup (step 17). The Cloudflare tunnel stays in your dashboard until you delete it there.

---

## Security: how your photos are protected

PhotoX assumes the worst: the PC gets stolen, someone copies the drives, or an attacker gets a shell on the server through some Linux bug. Here is what each layer does, and what it can't do.

```mermaid
flowchart TB
  P[Your passphrase<br/>or recovery key] -->|scrypt, ~0.2 s and 128 MB per try| W[Unwraps the master key<br/>held only in RAM]
  W --> F[files key]
  W --> I[integrity key]
  W --> S[secrets key]
  F -->|wraps a random key per file| E[Every photo, video, thumbnail,<br/>converted video and DB dump<br/>AES-256-GCM, 1 MB chunks]
  I --> R[Tamper seals on users,<br/>sessions, API keys, links]
  S --> X[2FA secrets, backup and<br/>Google credentials]
```

| Threat | What stops it |
|---|---|
| **Stolen PC or drives** | Files on disk are ciphertext. The key file (`vault.json`) only holds the master key wrapped by your passphrase. With the power off there is no key anywhere. The database sits on its own encrypted volume that opens with the same passphrase (step 9b), and full-disk LUKS (step 3) adds a layer under everything |
| **Reading or "decoding" the files** | AES-256-GCM per 1 MB chunk with a unique random key per file. Stored names are random IDs with no extension, so not even the file type shows. A flipped byte, swapped chunk or cut-off file is detected and refused, never served |
| **Editing the database to get in** (new password hash, make yourself admin, turn off 2FA, steal a session) | The rows that decide who can sign in carry a seal (HMAC) made with a key from the vault. A row changed outside PhotoX fails its seal and is treated as if it did not exist. 2FA secrets and stored credentials are encrypted with the vault too |
| **Running the app with a copied database** | PhotoX starts locked. Without the passphrase it serves nothing but the unlock page, and every guess costs scrypt time plus a growing wait after wrong tries |
| **Malicious uploads** (a PHP shell or HTML page renamed `.jpg`, an SVG with script, a program, an HLS playlist that makes ffmpeg read local files, image bombs) | Each upload is identified by its bytes, not its name or the browser's claim, and must be a real photo or video format that matches its extension. Then ClamAV scans it. Photos over the megapixel limit are refused. ffmpeg reads videos with a whitelist of formats and protocols. Media is served with `nosniff` and a sandboxing CSP, so even a crafted file can't run as a page |
| **Open ports and IP exposure** | None. The Cloudflare tunnel connects outward; PhotoX listens on 127.0.0.1 or the private Docker network only. Only the cloudflared container may tell PhotoX a visitor's IP, so nobody on your network can fake one to dodge the sign-in limits |
| **A bug in PhotoX, ffmpeg or an image library** | The app runs as an ordinary user (uid 1000) with every Linux capability dropped, a read-only system, no privilege escalation, and memory limits on how big a file it decodes. A converted video is built in RAM, never as a plain file on disk. Such a bug could still read what PhotoX itself can while unlocked, but it can't take over the host |
| **Web attacks** | Strict Content-Security-Policy, no framing, `nosniff`, no-cache on API answers, rate-limited sign-in and unlock, required 2FA (recommended), audit log of every security change |

**What it cannot protect against** (true for any self-hosted app):
- **Someone with root on the server while it is unlocked.** The key has to be in memory to show you your photos, so root can read that memory or ask the running app. [Hardening](#hardening-the-debian-server) makes getting root much harder (SSH keys only, firewall, automatic security updates, no core dumps, restricted debugging), and **Lock now** wipes the key if you suspect a break-in. A copied disk, an offline attack or a restarted machine gets nothing.
- **A weak passphrase.** scrypt slows guessing a lot, but "password123" is still guessed. Use four or five random words.
- **Losing both the passphrase and the recovery key.** There is no back door. The photos are gone for good.
- **Database metadata if you skip step 9b and LUKS.** File names, dates, GPS positions, album names and comments are then in PostgreSQL in the clear. Step 9b or LUKS (step 3) covers them.
- **Swap.** A converted video is built in RAM (`PHOTOX_TMPFS_SIZE`), and RAM can be swapped out to disk under memory pressure. Turn disk swap off or encrypt it ([Hardening](#hardening-the-debian-server), step 6), or use full-disk LUKS, which covers swap too.
- **Virus scanning has limits.** ClamAV only knows known malware and reads at most 2000 MB of each file (a longer video is scanned up to that point, and the audit log says so). The content check above is what actually keeps non-media files out.

## Hardening the Debian server

PhotoX's encryption protects a stolen or copied disk. These steps protect the **running** server, where the key is in memory once unlocked. install.sh does steps 1 to 6 when you say yes (and leaves step 9, the docker group, off unless you ask); this section explains them and shows how to do them by hand. Do them in order; each one is safe to repeat. Commands run on the server over SSH unless marked otherwise.

**1. SSH with keys only.** On your Windows computer (PowerShell), make a key and copy it over:
```powershell
ssh-keygen -t ed25519                                   # press Enter for the default file, choose a passphrase
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh <you>@<server-ip> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
ssh <you>@<server-ip>                                   # must log in without asking for the account password
```
Only once that works, turn passwords off on the server:
```bash
printf '%s\n' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PermitRootLogin no' \
  "AllowUsers $USER" 'X11Forwarding no' 'AllowAgentForwarding no' 'MaxAuthTries 3' \
  | sudo tee /etc/ssh/sshd_config.d/10-photox.conf
sudo sshd -t && sudo systemctl reload ssh
sudo -k; sudo -v && echo 'sudo works'                  # must print "sudo works" before the next line
sudo passwd -l root                                     # no root password login at all; you keep sudo
```
Keep the current SSH session open while you test a new login from a second window, so a typo can't lock you out. Keep `sudo` asking for your password (never add `NOPASSWD` to sudoers).

**2. Firewall: nothing comes in.** The tunnel is outgoing, so the only inbound service is SSH from your own network (change `192.168.1.0/24` to your home network; `ip -4 route` shows it, for example `192.168.0.0/24 dev enp3s0`):
```bash
sudo apt install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from 192.168.1.0/24 to any port 22 proto tcp
sudo ufw enable
sudo ufw status verbose
```
Docker writes its own firewall rules and **bypasses ufw for published ports**. That is why `docker-compose.yml` publishes PhotoX on `127.0.0.1` only and nothing else; keep it that way (the Tailscale and Caddy alternatives in step 11 are the deliberate exceptions). Check what listens: `sudo ss -tulpn` should show only `sshd` and `127.0.0.1:2283`.

**3. Automatic security updates.**
```bash
sudo apt install -y unattended-upgrades apt-listchanges
sudo dpkg-reconfigure -plow unattended-upgrades         # answer Yes
```
Leave automatic reboots off: after a reboot PhotoX stays locked until you type the passphrase. Reboot by hand when `/var/run/reboot-required` exists (kernel updates), then unlock. Update PhotoX's images too, about monthly: `docker compose pull && docker compose up -d --build`.

**4. Slow down guessing (optional with keys only).** fail2ban bans addresses that keep failing SSH logins. Debian 12 logs to the journal, so tell it so:
```bash
sudo apt install -y fail2ban
printf '[sshd]\nenabled = true\nbackend = systemd\n' | sudo tee /etc/fail2ban/jail.d/sshd.local
sudo systemctl restart fail2ban && sudo fail2ban-client status sshd
```

**5. Kernel settings that make a break-in less useful.** No core dumps (a crash dump of the unlocked server would contain the key), no debugging of other processes except by root, and kernel addresses hidden:
```bash
printf '%s\n' 'kernel.core_pattern=|/bin/false' 'fs.suid_dumpable=0' 'kernel.yama.ptrace_scope=2' \
  'kernel.kptr_restrict=2' 'kernel.dmesg_restrict=1' 'kernel.unprivileged_bpf_disabled=1' 'net.core.bpf_jit_harden=2' \
  'kernel.kexec_load_disabled=1' 'net.ipv4.conf.all.rp_filter=1' 'net.ipv4.conf.all.accept_redirects=0' \
  'net.ipv6.conf.all.accept_redirects=0' 'net.ipv4.conf.all.send_redirects=0' \
  | sudo tee /etc/sysctl.d/90-photox.conf
echo '* hard core 0' | sudo tee /etc/security/limits.d/90-nocore.conf
sudo sysctl --system
```
The PhotoX container already has core dumps off and no right to debug anything.

**6. Swap.** RAM (including a video being converted and the unlocked key) can be written to swap. With full-disk LUKS from step 3 swap is encrypted and you can skip this. Otherwise, with 16 GB of RAM, replace disk swap with compressed swap in RAM:
```bash
swapon --show                                           # anything listed here is on disk
sudo swapoff -a
sudo sed -i '/\sswap\s/s/^/#/' /etc/fstab               # keep it off after reboots
sudo apt install -y zram-tools                          # compressed swap in RAM instead
```

**7. Turn off what you don't use.** `systemctl list-units --type=service --state=running` should show little beyond `ssh`, `docker`, `containerd`, `cron`, `mdmonitor` and `systemd-*` services (the step 9b disk helper only runs for a moment per request). Disable leftovers, for example `sudo systemctl disable --now avahi-daemon cups bluetooth` if they exist. Don't install a desktop or a web browser on the server.

**8. Firmware and physical access.** In the BIOS/UEFI: an **admin password**, **Secure Boot on**, boot only from the internal drive, and USB boot off. That stops someone at the machine from booting their own system on it. Pulling the plug is harmless: with the power off everything is encrypted and the key is gone.

**9. The docker group (strict setups).** Membership of `docker` equals root, so someone who stole your SSH key would get root without knowing your sudo password. To close that: `sudo gpasswd -d $USER docker`, log out and in, and type `sudo docker compose ...` from then on.

**10. Watch it.** **Admin > Audit log** records unlocks, sign-ins, refused uploads and every security change. Wrong passphrases are tried while the database is closed, so they show up in `docker compose logs photox | grep 'wrong passphrase'` instead. On the server, `sudo journalctl -p warning -b` shows system warnings. If anything looks wrong, **Lock now** (in **Admin > Encryption & scanning**) wipes the key from memory at once.

## Admin panel configuration

Open it from the account menu (top right) > **Admin**. Only admins see it. Every page saves with its own **Save changes** button; **Discard** undoes unsaved edits. Every change is written to the audit log.

### Overview
Library and user counts, disk space, **RAID health** (red when an array is degraded), last backup, uploads per day over the last 30 days, and server facts (CPU, memory, uptime, whether ffmpeg and restic were found). **Live usage** refreshes every 2 seconds while the page is open: CPU load (total, every thread, temperature), RAM (used, PhotoX itself, its container, swap), every GPU PhotoX can see (NVIDIA: load, encoder, decoder, VRAM, temperature, watts; AMD/Intel: load, VRAM, temperature), with a two-minute history, and the videos being converted for viewers right now. Nothing to set; check it after the first start and now and then.

### Privacy Policy and Terms (General tab)
PhotoX ships a Privacy Policy and Terms of Service written for a self-hosted server, at `/privacy` and `/terms` (public pages, no sign-in, no JavaScript) and inside the mobile app. Every sign-in screen links to both. On **General**, fill in **Who runs this server** (for example "The Smith family") and a **Contact email for privacy requests**; both appear on the pages, so use an address you are happy to show. Left empty, the pages say "the owner of this server".

Before publishing the mobile app on Google Play or the App Store:
- Set `publisher.name` and `publisher.contact` in `shared/legal.json` to the name and email on your developer account, then run `bun tool/sync_legal.ts` in `mobile/` so the bundled copy matches.
- Use `https://<your server>/privacy` as the privacy policy URL in Play Console and App Store Connect. It must open without Cloudflare Access or any other sign-in in front of it.
- Account deletion is in the app (Settings > Account > Delete account); Google Play also asks for a web link, and `https://<your server>/login` followed by the same menu works.
- Data safety (Play) and App Privacy (Apple): exact answers, the privacy manifest and the review rules that can bite are in [docs/app-store.md](docs/app-store.md).
- Have a lawyer read the text if you publish to the public: it is written to be accurate for PhotoX, not as legal advice for your situation.

### Users & invites
| Setting | Recommendation |
|---|---|
| **Add user** | Name, email, temporary password, role, storage limit. Keep "Require password change at first sign-in" on |
| **Create invite link** | "Their email" locks the link to one address (recommended). Pick an expiry. Each link works once |
| Role | **User** for family; **Admin** only for people who manage the server |
| Storage limit (GB) | Empty = unlimited. Useful if the RAID is small |
| Per-user actions | Edit (including **Account enabled**: off blocks sign-in but keeps their photos), **Move photos to someone**, reset password, reset 2-step verification, sign out everywhere, delete (deletes their photos) |

**Move photos to someone** gives photos and videos from one account to another, for example pictures a child took on a parent's phone, or everything of someone who is leaving before you delete their account. The list shows only file names, types, dates and sizes: an admin never sees a thumbnail and can't open anyone else's photos, and items can't be moved into the admin's own account (or a disabled one). Search by file name, filter photos or videos, tick up to 500 items, pick the new owner and **Move**.

- Nothing on disk is copied; the new owner's storage quota counts the items from then on, and a move that would put them over their limit is refused as a whole.
- Dates, places, captions, favorites, edits and archived state come along; a Live Photo's video moves with its photo.
- Albums, shared links and face names belong to the old owner and stay with them: the items leave albums and links they don't own, and their faces are grouped again in the new owner's People.
- If the two people are a Duo, automatic keeping doesn't copy the items straight back to the old owner.
- Skipped, with the reason shown: items in the Locked folder or Trash (never listed), items already theirs, and files the new owner already has.
- Every move is in the audit log (**admin.assets.transferred**), as is opening someone's list.


### Storage
- **Storage locations**: folders photos are stored in, with free space. **Add storage location** to use another mounted drive (folder browser; can create the folder). **Use for new uploads** picks where new photos go.
- **Move library to another drive**: copies everything to a new location with progress, optionally deleting from the source afterwards. Use it when you outgrow the RAID.
- **Saved by deduplication**: how much disk space is saved because identical files (for example the same photo uploaded by both people in a Duo) are stored once, and how many identical files are still stored twice. **Merge identical files** fixes those, for example after an upgrade from 0.3. It only merges byte-for-byte identical files; resized or re-saved copies are left alone and shown under **Duplicates** instead.
- **RAID health**, **Mounted filesystems**, **Physical drives**: read-only views to spot problems.

### Backup
| Setting | Recommendation |
|---|---|
| Destination / Repository | External drive (`/mnt/backup/photox`) or B2/S3; see [step 12](#12-backups-do-this-on-day-one) |
| Repository password | Long and random; keep a copy outside PhotoX |
| Credentials | Only for cloud targets (for example `B2_ACCOUNT_ID`, `B2_ACCOUNT_KEY`) |
| Automatic backups | On |
| Schedule | Daily at a quiet hour (03:00 default). Weekly if the target is slow |
| Retention | Default 7 daily, 4 weekly, 12 monthly, 3 yearly |
| Include database | On (albums, users, favorites live there) |
| Include thumbnails | Off (they are rebuilt from the originals) |

Buttons: **Test connection**, **Initialize repository**, **Back up now**. **History** shows each run with its log, and **Snapshots in repository** lists what can be restored. **Restoring** shows the shell commands for your repository.

### Sign-in & security
| Setting | Recommendation |
|---|---|
| Open sign-up | **Off**. On means anyone who can reach the site can make an account |
| Require two-factor authentication | **On** if PhotoX is reachable from the internet; optional on LAN/Tailscale only |
| Password sign-in | On. Turn it off only if everyone uses Google sign-in |
| Stay signed in for (days) | 90 is fine for family devices; lower it on shared computers |
| Sign in with Google | Client ID, client secret, **Enable Google sign-in**, **Link by email** (lets an existing account sign in with the Google account that has the same email). See [step 13](#13-sign-in-with-google-optional) |

### Encryption & scanning
| Setting | Recommendation |
|---|---|
| Status | All four should be green when used through the tunnel. "Encrypting files from before v0.5" goes away once the one-time job in **Jobs** finishes |
| **Lock now** | Forgets the key at once: everyone is stopped and nothing can be read until someone types a passphrase. Use it if you think the server or an admin account is compromised |
| **Unlock keys** | Add a passphrase for your partner (**Add passphrase**) so each of you has your own. **Change** and remove them here. Every change asks for a current passphrase or the recovery key, so a stolen admin session alone can't do it |
| Recovery key > **Make a new one** | If the old one may have been seen. The old one stops working right away |
| Virus scanning | **Scan, refuse uploads while the scanner is down** (safest) once ClamAV shows "online". "Off" still checks that each file really is a photo or video |
| Scan up to (MB of each file) | `2000`. Must not exceed `StreamMaxLength` in `deploy/clamd.conf`. The rest of longer videos is not virus-scanned but is still checked to be a real video |
| Largest photo (megapixels) | `250`. Blocks "image bombs" (small files that unpack into billions of pixels). 250 fits every phone and camera (the biggest are 200 MP); raise it for giant stitched panoramas if you have the RAM (about 4 bytes per pixel while a thumbnail is made) |

### Video & GPU
Videos are **never converted at upload**. The player asks the server first: if the browser or phone can play the original and the connection keeps up, it plays the original. Otherwise PhotoX converts it while it is being watched (HLS, 4-second pieces, the best quality plus up to three lower ones). Seeking jumps the conversion to the new spot, and pieces are deleted when nobody watches. The player's gear menu offers Auto, Original or a fixed quality, and Auto switches to the converted stream by itself if the original stalls.

**Changes here apply right away**, also to videos uploaded long ago: saving restarts any conversion in progress with the new GPU and settings. There is nothing to re-encode.

| Setting | Recommendation (Ryzen 5 3400G, with or without a GTX 1660) |
|---|---|
| When to convert | **Only when needed**: the device can't play it, or the connection is too slow. "When needed or larger than the target" also converts very large videos for viewers; "Always while watching" converts everything |
| Parallel conversions | 1 for the iGPU, 2 to 4 for an NVIDIA card (one per person watching) |
| Hardware acceleration | **VAAPI** for the Vega iGPU, **NVIDIA NVENC** for a GeForce card (needs `deploy/compose.nvidia.yml`, step 7); Intel: Quick Sync; none: CPU |
| Graphics device | `/dev/dri/renderD128` (VAAPI/QSV only) |
| Hardware decoding | On |
| Fall back to CPU if the GPU fails | On |
| Video codec | Always H.264 (plays everywhere) |
| Target resolution | 1080p (the best quality offered; never scaled up) |
| Output quality | 23 is a good balance (lower = better and bigger) |
| Maximum bitrate / Audio bitrate | Empty / 128k |
| Preset, CPU threads | `medium`, 0 (automatic); only used on the CPU |
| HDR tone mapping | `hable` |

Press **Test** to encode a 3-second clip with the current settings and see the ffmpeg command and log. The Ryzen 3400G box has **Use these settings** to fill in the VAAPI values. **Detected on this server** lists what ffmpeg found. **Delete converted copies** removes the converted files 0.6.0 and older made at upload and gives their space back (originals are untouched). **Admin > Overview > Live usage** shows how busy the GPU is while someone watches.

### Maps, people & sharing
**Map**
| Setting | What it does |
|---|---|
| Show the Map page | Hides or shows the Map item in the menu |
| Provider: **OpenStreetMap** | Free, no key. **Tile server URL** must contain `{z}`, `{x}` and `{y}`; **Attribution** is the credit in the map corner. **Reset to OpenStreetMap** restores the defaults. For heavy use, a provider like MapTiler or Stadia (free key) is kinder to the OSM servers |
| Provider: **Google Maps** | **API key** (required), **Map ID** (optional, for a custom cloud style), **Default map type** (Map, Satellite, Satellite with labels, Terrain; people can still switch on the map). **Test this key** loads a small preview and says whether Google accepted the key. See [step 14](#14-google-maps-optional) |

The provider setting is shared by everyone. If Google rejects the key, people see an explanation on the Map page and a button to use OpenStreetMap instead.

**Place names**: turns GPS positions into "Reno, Nevada, United States" for search and the info panel. Uses the free GeoNames list, downloaded once (3 to 12 MB, depending on the detail level) and looked up offline. **Download now** fetches it; **Re-run place lookup for all photos** fills in older photos.

**People (face grouping)**: off until an admin switches it on, and nothing leaves the server either way.

| Setting | What it does |
|---|---|
| Find faces and group them into people | Off by default. Switching it on downloads the two models (about 39 MB, once) and then looks through the library in the background, one photo at a time at the lowest priority, so the server stays usable. Switching it off stops the sweep and hides People; what was already found is kept until you delete it |
| Look through the library again | Re-runs the sweep over anything that has not been looked at yet |
| Delete all face data | Removes every person, every face and every face crop, for everybody, and the model files with them. Irreversible |

How it works: a detector ([YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet), MIT) finds faces in the stored preview, and a recognition model ([SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface), Apache-2.0) turns each one into a list of 128 numbers. Faces that are very close together are the same person. Both models run on the CPU through ONNX Runtime, in this server, with no internet connection involved after the one-time download. The model files are verified against their published checksums; on a server with no outbound access, copy them into `data/models/` by hand and the status page will confirm them.

What is kept: the numbers (encrypted at rest with the vault, like everything else) and a small square crop of each face. No names unless somebody types one. Photos in the **Locked folder are never looked at**, and people are per account - a Duo partner's photos are never grouped into your People. Deleting or trashing a photo takes its faces with it.

**Sharing**: **Allow public links** (off stops every existing link until turned back on) and **Maximum link lifetime (days)** (empty = links may never expire).

**Smart search (find photos by what is in them)**: off until an admin switches it on, and nothing leaves the server either way. With it on, Explore finds photos by their content: `beach`, `food`, `screenshots`, `dog`, `sunset`, `birthday cake`, `snow in the mountains`. Plain words still match file names, captions and places as before; content matches are added after them, best match first.

| Setting | What it does |
|---|---|
| Find photos by what is in them | Off by default. Switching it on downloads the model (about 420 MB, once) and then indexes the library in the background at the lowest priority. On a Ryzen 5 CPU that is roughly 10 photos a second, so about half an hour per 20,000 photos. New uploads are indexed as they arrive |
| Use the NVIDIA GPU | Only helps if the server image was built with CUDA support for ONNX Runtime, which the standard image is not (it would add about 2 GB of CUDA libraries). Without it PhotoX quietly stays on the CPU and the status line says why. The CPU is fast enough for a family library |
| Index missing photos | Re-runs the sweep over anything not indexed yet |
| Delete all Smart search data | Removes every stored vector, for everybody (optionally the model files too). Irreversible, but a rescan rebuilds it |

How it works: [CLIP ViT-B/32](https://github.com/openai/CLIP) (OpenAI, MIT; the [Xenova ONNX export](https://huggingface.co/Xenova/clip-vit-base-patch32), pinned and checked against its SHA-256) turns each stored preview into a list of 512 numbers, and a search phrase into the same kind of list; photos whose numbers are close to the phrase are the matches. It runs in this server through ONNX Runtime. It understands scenes and objects, not text: it finds a screenshot but cannot read it, so searching for words inside receipts or documents is weak. English works best. On a server with no outbound access, copy the four files into `data/models/clip/` by hand.

What is kept: the numbers only, encrypted at rest with the vault. Photos in the **Locked folder are never indexed** (locking a photo deletes its vector), and nobody finds another account's photos by content, apart from a Duo partner's shared timeline.

**Creations (the Create tab in the phone app)**: on by default; everything is made on this server and saved as a new item in the person's own library.

| Setting | What it does |
|---|---|
| Let people make creations | Off hides collages, highlight videos, animations, cinematic photos and remixes in the app. Albums still work, and creations already made stay |
| AI creations | Off by default. Adds **cinematic photos** and the **Ink**, **Anime** and **Dreamy** remix styles. Switching it on downloads four small models once (about 49 MB in total), checked against their SHA-256. **Download the AI models again** appears if a download failed |

What each one is:
- **Collage**: 2 to 9 photos in one square picture (2400 px), from a choice of layouts per count, on white or black. Each photo is cropped around what matters most in it.
- **Highlight video**: up to 30 of the best shots of a person, a place, a Smart search subject or last month (or 3 to 50 photos you pick), with slow Ken Burns zooms, crossfades, a title card and music that is generated on the server (Calm, Upbeat or none). 1080p H.264, about 20 s to make for 6 photos on a Ryzen 5; it uses the GPU encoder when video conversion does.
- **Animation**: a burst (3 to 20 shots taken seconds apart) becomes a short forward-and-back loop.
- **Cinematic photo**: a depth model separates near from far, and a slow camera push gives the still a 3D feel (about 18 s).
- **Remix**: Pencil sketch and Watercolor are classic image filters and need no models; Ink, Anime and Dreamy run a small style model (3 to 6 s).

The models, all Apache-2.0 and run through ONNX Runtime on the CPU: [Depth Anything V2 Small](https://huggingface.co/onnx-community/depth-anything-v2-small) (cinematic), [AnimeGANv2 Hayao](https://huggingface.co/vumichien/AnimeGANv2_Hayao) and [Shinkai](https://huggingface.co/vumichien/AnimeGANv2_Shinkai) (Anime, Dreamy) and [AnimeGANv3 Portrait Sketch](https://huggingface.co/vumichien/AnimeGANv3_PortraitSketch) (Ink). On a server with no outbound access, copy the four files into `data/models/create/` by hand. There is no Stable Diffusion-style generation: nothing is invented, only redrawn. One creation is made at a time, and each person can have at most four waiting.

**Duplicate detection**: **Fingerprint photos that are missing one** for photos uploaded before the duplicate finder existed. With Smart search on, the Duplicates page also uses its vectors, so it finds cropped, filtered or brightened copies and burst shots that the fingerprint alone misses.

**Allow Duo (partner sharing)**: on by default. Off hides the Duo page and stops partner photos from showing in anyone's timeline. Existing pairs are kept, so turning it back on restores them; nothing is deleted either way.

### General
| Setting | Recommendation |
|---|---|
| Server name | Shown in the header and browser tab, for example "Family Photos" |
| Public URL | The address people use from outside, for example `https://photos.example.com`. Used for share links and Google sign-in. Leave empty on LAN only |
| Keep deleted items in trash for (days) | 30 |
| Default storage quota for new users (GB) | Empty = unlimited |

### Jobs
The background queue: thumbnails, metadata, place names, fingerprints, video conversion and backups. **Active** and **Failed** lists with errors. **Retry** or **Clear** failed jobs. **Maintenance** regenerates thumbnails (missing, failed or all).

### Audit log
Who did what and when: sign-ins, failed logins, two-step verification changes, invites, user changes, settings changes (secrets are masked), shares and backups. Use it to check for sign-in attempts you don't recognise.

---

## Everyday use
- **Upload**: the Upload button, or drag files onto the page. Exact duplicates are skipped.
- **Import from Google Photos or iCloud** (Upload menu > **Import from Google Photos** / **Import from iCloud**, or go to `/import`): neither service lets an app pull a library directly any more, so an import always starts with a copy of your own data.
  - **Google Photos**: at [takeout.google.com](https://takeout.google.com) press *Deselect all*, tick *Google Photos*, choose *Export once*, `.zip` and 50 GB parts. Google emails a link, usually within hours.
  - **iCloud Photos**: at [privacy.apple.com](https://privacy.apple.com) choose *Request a copy of your data*, tick *iCloud Photos* and pick the largest file size. Apple can take a week.
  - **Any old backup**: zip the folder and drop it in; dates come from each file's EXIF data.
  - Drop **every part** at once: a photo in one part often has its `.json` metadata in another. Parts upload in pieces and continue where they stopped if the connection drops, and the import itself carries on server-side if you close the tab. The progress screen shows the phase, the file in hand, live counters, speed and an estimate, and finishes with a summary plus a CSV of anything that could not be imported.
  - Dates, places, captions, favourites, archived items and album membership come across; `-edited` copies, items in Trash/Recently Deleted and exact duplicates are skipped. Google's face names are deliberately not imported.
  - Archives already on the server can be imported without uploading them: mount a folder into the container (see the commented `import` volume in `docker-compose.yml`), put the parts in `<folder>/<your user id>/`, and switch **Import from a folder on the server** on in Admin > General. It is read-only; PhotoX never deletes from it.
  - Uploaded parts don't stay forever: an import that was never started is deleted 7 days after its last upload. After a failed or cancelled import the parts are deleted 7 days after it ended, but the summary and CSV stay; to try again, upload the parts again.
- **Search**: by place, camera, file name or year, with filters for dates, photos or videos, and favorites. With Smart search on (an admin switch), also by what is in the photo: `beach`, `food`, `screenshots`, `dog at the park`. The Explore page groups by place, camera and year.
- **Map**: every photo with GPS. Click a group to zoom in; at street level it opens all the photos there. **View** opens everything in the visible area.
- **Memories**: "on this day" photos from earlier years on the home page. The Explore page also shows **Rediscover** (a few random days from more than two months ago with at least 3 photos, a new pick each day) and **Trips** (runs of days at least 100 km from home with 6 or more photos; "home" is where you take photos on the most days).
- **People** (menu > **People**, or the row at the top of Explore): photos grouped by who is in them, if an admin has switched face grouping on (Admin > Maps, people & sharing). Tap a face to see everything they are in, **Add a name** to name them (naming makes them searchable), and the menu to **Merge** two groups of the same person, **Hide** someone you would rather not see, or **Change the cover**. In a photo's info panel, **People in this photo** shows a chip per face: tap a name to open that person, **Who is this?** to name an unknown face, and the small remove icon to say "not them" - corrections stick, nothing puts that face back later. Locked folder photos are never looked at.
- **Duo** (menu > **Duo**): pair your library with one other person on the server. Pick them and choose what to share (everything, or only photos taken from a date on). They accept on their Duo page. Then:
  - The Photos page gets two tabs: **Me** (your own library, with memories) and your partner's first name (what they share). The **Whose** filter on Explore does the same for search.
  - A photo you both have (same file) shows in both tabs, in each of your libraries, but is stored on the server only once. Your storage quota only counts your own photos.
  - Partner photos are read-only. **Save to my library** (viewer, or select several) makes them yours to favorite, edit and add to albums, without storing another copy. **Automatically keep partner's photos** does this for every new one.
  - Archived, trashed and Locked folder items are never shared.
  - **End Duo** deletes nothing: photos either of you saved stay.
- **Locked folder** (menu > **Locked folder**): set a 4 to 12 digit PIN (setting it needs your account password; changing it needs the current PIN or the password, so a forgotten PIN can be replaced). Select photos and choose **Move to Locked folder** (lock icon). Locked photos are hidden from the timeline, search, map, memories, albums, links and your Duo partner. The folder opens for 10 minutes at a time on that device, and **Lock now** closes it at once. API keys can never open it.
- **Edit a photo**: open it and press **Edit** (or the E key). Crop (free or a fixed shape), rotate, mirror, brightness, contrast, saturation and filters (Vivid, Warm, Cool, Fade, Mono, Sepia). The original file is never changed: **Download original** always gives the untouched file, **Download edited** the edited one, and **Revert to original** removes the edit.
- **Comments and likes**: in an album shared with family, **Comments** opens the album's conversation; when you open a photo from that album, the viewer's comment button talks about that one photo. The album owner can delete any comment, others their own.
- **Duplicates**: near-identical shots, resized copies and re-saved JPEGs (with Smart search on, also cropped or edited copies and bursts), with the best copy (largest resolution, then file size) pre-selected to keep.
- **Sharing with family**: open an album, **Share**, pick people and give them **Can view** or **Can add photos**. It appears under their Albums as "Shared with me".
- **Public links**: select photos or open an album, **Share by link**. Options: password, expiry, allow downloads, show location and camera details. Manage and revoke links on the **Sharing** page. Anyone with a link can see those photos, so use an expiry and password for anything private.
- **Create** (phone app, Create tab): an album, a **collage**, a **highlight video** (pick a person, place, subject or last month, or the photos; then a title and the music), an **animation** from a burst, a **cinematic photo** or a **remix** of one photo (Pencil sketch, Watercolor, Ink, Anime, Dreamy). Your server makes it while you wait, or while you do something else (close the progress screen and it still lands in Photos), and the result opens in the viewer. Cinematic photos and the AI remix styles need **AI creations** switched on (Admin > Maps, people & sharing).
- **Settings** (every user): profile, password, two-step verification with recovery codes, link Google, active sessions (sign out other devices), API keys (for scripts and the future app), light/dark theme.

---

## Development
Works on Windows, macOS and Linux with only [Bun](https://bun.sh) installed. With no `DATABASE_URL`, the server uses an embedded PostgreSQL (PGlite) in `server/data/`, so you don't need Docker for development. Set `PHOTOX_DEV_PASSPHRASE` to have the dev server create and unlock its vault by itself (ignored in production).

```bash
cd server && bun install && PORT=8787 bun run dev     # API on :8787
cd web && bun install && bun run dev                  # UI on :5173, proxies /api to :8787
```

| Task | Command |
|---|---|
| Typecheck | `cd server && bun x tsc --noEmit -p .`  /  `cd web && bun x tsc --noEmit -p .` |
| Unit tests (71 checks: search parser, dHash, geocoder, encoder plans, trips, edits) | `cd server && bun scripts/unit.ts` |
| Encryption unit tests (75 checks: file format roundtrip and ranges, tampering, truncation, resumable staging and resent chunks, lock/unlock, file type detection). Uses its own temporary folder | `cd server && bun scripts/unit-crypto.ts` |
| Encrypted database volume (28 checks, with a fake host helper and a temporary database: nothing opens before unlock, helper errors, lock closes the disk, same key from passphrase and recovery key) | `cd server && bun scripts/disk-test.ts` |
| Trusted proxy (4 checks: only cloudflared may set the visitor IP) | `cd server && bun scripts/proxy-test.ts` |
| All of the four above, plus the memories, faces, Smart search and creations unit tests (the creations one renders real collages and short movies, so it needs `ffmpeg` on the PATH) | `cd server && bun run test:unit` |
| Run without the ML models | `PHOTOX_FACE_ENGINE=fake`, `PHOTOX_SMART_ENGINE=fake` and `PHOTOX_CREATE_ENGINE=fake` swap faces, Smart search and AI creations for small test engines (the smoke test uses all three) |
| API smoke test (201 checks, needs a fresh DB) | delete `server/data`, start the server with `PHOTOX_DEV_PASSPHRASE='dev passphrase 123' PORT=8787`, then `cd server && bun run smoke` |
| Security test (52 checks: spoofed uploads, virus scan with a fake ClamAV, resumable uploads, on-disk encryption, tampering, lock/unlock) | delete `server/data`, start with `CLAMAV_HOST=127.0.0.1 CLAMAV_PORT=3399 PHOTOX_DEV_PASSPHRASE='dev passphrase 123' PORT=8787`, then `cd server && bun scripts/security.ts` |
| Regenerate OpenAPI spec + web client types | `cd server && bun run openapi` then `cd web && bun run api` |
| New DB migration after editing `server/src/db/schema.ts` | `cd server && bun run db:generate` |
| Production web build | `cd web && bun run build` (the server serves `web/dist`) |

The OpenAPI spec in `openapi/openapi.json` is the contract for the Flutter app: generate the Dart client from it with `openapi-generator` (`dart-dio`). Map clients read the provider from `GET /api/map/config` (signed in only).

## Roadmap
- **Phase 1 (done):** core library, albums, admin panel, backups.
- **Phase 2 (done):** map, search, duplicate finder, video conversion with GPU, shared albums, public links, memories.
- **Phase 3 (done):** Google Maps as a map provider, full installation and admin guides, changelog.
- **Phase 4 (done):** memories and sharing: Rediscover, Trips, album comments and likes, Duo partner sharing with storage deduplication, Locked folder, basic edits.
- **v0.5 (done):** security: encryption at rest, passphrase unlock, content checks and virus scanning, resumable uploads, Cloudflare Tunnel deployment.
- **v0.6 (done):** one-command installer, sealed nightly system backup and rebuild after the system drive dies.
- **Phase 5:** Flutter app with automatic camera-roll backup on Android/iOS and folder sync on Windows. Duo works from the app too, since both phones back up into their own accounts.
- **v0.7:** People (face grouping, opt-in and fully local), memories, photo editor v2, passkeys and app lock.
- **v0.8:** Smart search (find photos by what is in them, opt-in and fully local) and smarter duplicates.
- **v0.10:** the Create tab: collages, highlight videos with music, animations, cinematic photos and remixes, all made on the server.
- **Later, maybe:** reading text inside photos (OCR, for receipts and documents), and "people highlights" memories.
