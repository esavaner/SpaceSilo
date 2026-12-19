FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists

FROM base AS workspace
RUN chown node:node /app
USER node
ENV PATH="/home/node/.local/bin:$PATH"
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node scripts/bootstrap-pnpm.mjs scripts/
RUN node scripts/bootstrap-pnpm.mjs
COPY --chown=node:node apps/core/package.json apps/core/
COPY --chown=node:node apps/native/package.json apps/native/
COPY --chown=node:node apps/shared/package.json apps/shared/prisma.config.ts apps/shared/
COPY --chown=node:node apps/shared/src/prisma/schema.prisma apps/shared/src/prisma/

FROM workspace AS production
# Rolldown bundles the shared source. Installing its UI dependencies would pull Expo into the server.
RUN pnpm --filter @repo/core install --prod --frozen-lockfile

FROM workspace AS build
RUN pnpm install --frozen-lockfile
COPY --chown=node:node tsconfig.json ./
COPY --chown=node:node apps/core/rolldown.config.js apps/core/tsconfig.json apps/core/
COPY --chown=node:node apps/core/src apps/core/src
COPY --chown=node:node apps/native/app.config.js apps/native/index.js apps/native/tsconfig.json apps/native/
COPY --chown=node:node apps/native/plugins apps/native/plugins
COPY --chown=node:node apps/native/modules apps/native/modules
COPY --chown=node:node apps/native/src apps/native/src
COPY --chown=node:node apps/shared/tsconfig.json apps/shared/
COPY --chown=node:node apps/shared/src apps/shared/src
RUN --network=none NODE_ENV=production pnpm build:core
RUN --network=none EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 pnpm --filter @repo/native export:web

FROM debian:trixie-slim@sha256:353279db7fe205451ab3aaf24621c31ce51c344b72fc8a1e9e8003dc03833747 AS debian

# Use Debian's signed source indexes and security patches, without the desktop and streaming stacks.
FROM debian AS media
RUN sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
    dpkg-dev gcc libc6-dev make nasm pkg-config libdav1d-dev zlib1g-dev
USER nobody
WORKDIR /tmp
RUN apt-get source ffmpeg
RUN --network=none cd ffmpeg-*/ && ./configure --prefix=/usr --disable-autodetect --enable-zlib --enable-libdav1d \
    --disable-doc --disable-debug --disable-network --disable-ffplay --disable-avdevice \
    --disable-protocols --enable-protocol=file --disable-demuxers --enable-demuxer=mov,matroska \
    --disable-encoders --enable-encoder=mjpeg --disable-muxers --enable-muxer=image2 \
    --disable-filters --enable-filter=scale,thumbnail,format,transpose,hflip,vflip,rotate,trim,null \
    && make -j"$(nproc)" ffmpeg ffprobe \
    && install -D -t /tmp/pkg/usr/bin ffmpeg ffprobe \
    && install -D -m644 debian/copyright /tmp/pkg/usr/share/doc/spacesilo-ffmpeg/copyright \
    && mkdir /tmp/pkg/DEBIAN \
    && printf '%s\n' 'Package: spacesilo-ffmpeg' 'Source: ffmpeg' "Version: $(dpkg-parsechangelog -SVersion)" \
       "Architecture: $(dpkg --print-architecture)" 'Maintainer: SpaceSilo' 'Depends: libdav1d7, zlib1g' \
       'Description: SpaceSilo video metadata and thumbnail tools' > /tmp/pkg/DEBIAN/control \
    && dpkg-deb --root-owner-group --build /tmp/pkg /tmp/media.deb

FROM debian AS runtime
WORKDIR /app
RUN --mount=type=bind,from=media,source=/tmp/media.deb,target=/tmp/media.deb \
    apt-get update && apt-get install -y --no-install-recommends \
    libatomic1 libstdc++6 openssl ca-certificates /tmp/media.deb libimage-exiftool-perl \
    && rm -rf /var/lib/apt/lists
COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY --from=production /app/node_modules node_modules
COPY --from=production /app/apps/core/node_modules apps/core/node_modules
COPY apps/core/package.json apps/shared/prisma.config.ts apps/core/
COPY apps/shared/src/prisma/schema.prisma apps/core/src/prisma/
COPY apps/shared/src/prisma/migrations apps/core/src/prisma/migrations
COPY --from=build /app/apps/core/build apps/core/build
COPY --from=build /app/apps/native/dist apps/native/dist
ENV NODE_ENV=production WEB_DIST_PATH=/app/apps/native/dist CHECKPOINT_DISABLE=1
USER 1000:1000

EXPOSE 3100

CMD ["sh", "-c", "(cd apps/core && node_modules/.bin/prisma migrate deploy) && exec node apps/core/build/main.js"]
