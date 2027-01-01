# PhotoX: one image with the API server and the built web UI.
ARG BUN_VERSION=1

# ---- web UI ----
FROM oven/bun:${BUN_VERSION}-debian AS web
WORKDIR /app/web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ ./
# The photo editor preview shares its pixel maths with the server (web/src/lib/editmath.ts re-exports it).
COPY server/src/media/editmath.ts /app/server/src/media/editmath.ts
RUN bun x vite build

# ---- server dependencies (production only) ----
FROM oven/bun:${BUN_VERSION}-debian AS deps
WORKDIR /app/server
COPY server/package.json server/bun.lock ./
RUN bun install --frozen-lockfile --production
# onnxruntime-node ships prebuilt binaries for every platform (~290 MB); the image only ever runs
# the Linux ones, so drop the rest. Face grouping and Smart search are opt-in and download their models at runtime.
RUN rm -rf node_modules/onnxruntime-node/bin/napi-v6/darwin node_modules/onnxruntime-node/bin/napi-v6/win32

# ---- runtime ----
FROM oven/bun:${BUN_VERSION}-debian
# ffmpeg/ffprobe: video thumbnails, metadata and transcoding · mesa-va-drivers + vainfo:
# VAAPI hardware encoding on AMD (and older Intel) GPUs through /dev/dri · restic: backups ·
# pg_dump (from the PostgreSQL apt repo so it matches the server major version) · lsblk: drive list
# Newer Intel GPUs (Gen9+) want intel-media-va-driver from Debian's non-free component instead.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg; \
    install -d /usr/share/postgresql-common/pgdg; \
    curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc; \
    echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo $VERSION_CODENAME)-pgdg main" > /etc/apt/sources.list.d/pgdg.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends ffmpeg mesa-va-drivers vainfo restic postgresql-client-17 util-linux openssh-client tzdata tini fonts-dejavu-core; \
    apt-get purge -y gnupg; apt-get autoremove -y; rm -rf /var/lib/apt/lists/*

# PhotoX runs as an ordinary user (uid/gid 1000), not root. The host folders it writes to must belong to
# 1000:1000:  sudo chown -R 1000:1000 /srv/photox/data /srv/photox/library  (see README).
RUN set -eux; \
    if getent passwd bun >/dev/null; then userdel bun; fi; \
    if getent group bun >/dev/null; then groupdel bun; fi; \
    groupadd --gid 1000 photox; \
    useradd --uid 1000 --gid 1000 --home-dir /home/photox --create-home --shell /usr/sbin/nologin photox

WORKDIR /app/server
COPY --from=deps /app/server/node_modules ./node_modules
COPY server/package.json server/tsconfig.json ./
COPY server/src ./src
COPY server/drizzle ./drizzle
# Privacy Policy and Terms of Service text, served at /privacy and /terms (src/lib/legal.ts).
COPY shared/legal.json /app/shared/legal.json
# Disaster-recovery tools: vault-decrypt.ts (one file, or the disk key) and sysbundle.ts (the system backup
# made by deploy/host/photox-sysbackup)
COPY server/scripts/vault-decrypt.ts server/scripts/sysbundle.ts ./scripts/
COPY --from=web /app/web/dist /app/web/dist

USER 1000:1000
ENV NODE_ENV=production \
    HOME=/home/photox \
    PORT=3000 \
    HOST=0.0.0.0 \
    PHOTOX_DATA_DIR=/data \
    PHOTOX_TMP_DIR=/tmp/photox \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    RESTIC_CACHE_DIR=/data/cache/restic \
    XDG_CACHE_HOME=/data/cache \
    WEB_DIST=/app/web/dist
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/server/info').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bun", "src/index.ts"]
