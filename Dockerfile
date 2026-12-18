# syntax=docker/dockerfile:1
# Production image: the API serves the built web app on one origin (spec §24.4).
# Build:  docker build -t boh-fame .
# Run:    see compose.prod.yml and docs/deploy.md. The same image runs the app and, with the
#         command `transcriber`, the service that hears TikTok videos (deploy/entrypoint.sh).

ARG NODE_VERSION=26.13.1
# whisper.cpp: built in the native stage and recorded in every heard recipe's provenance.
ARG WHISPER_VERSION=v1.9.6

# The build stage runs on the builder's own platform: its output is JavaScript plus the API's production
# dependencies, which have no native code, so an amd64 runner can build the arm64 image for Drago Nero
# without emulation (docs/deploy.md). The runtime stage only copies files.
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-bookworm-slim AS build
RUN npm install -g pnpm@12.29.0
WORKDIR /src
# Manifests first so the dependency layer is cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/db/package.json packages/db/
RUN pnpm install --frozen-lockfile
COPY . .
# The deployed folder keeps only the bundles and the API's production dependencies.
RUN pnpm build \
 && pnpm --filter @boh/api deploy --prod /deploy \
 && mkdir /out \
 && mv /deploy/dist /deploy/node_modules /deploy/package.json /out/ \
 && cp -r apps/web/dist /out/web \
 && cp -r packages/db/migrations /out/migrations \
 && cp -r packages/db/seed-data /out/seed-data

# Native tools of the `transcriber` service (docs/algoritmi/import.md §7.4): ffmpeg reduced to reading the
# audio of a phone video, and whisper.cpp. Cross-compiled on the builder's platform like the build stage, so
# the arm64 image needs no emulation. Every download is pinned by its sha256.
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS native
ARG TARGETARCH
ARG BUILDARCH
ARG FFMPEG_VERSION=9.1
ARG WHISPER_VERSION
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) triple=x86_64-linux-gnu; pkg=x86-64-linux-gnu ;; \
      arm64) triple=aarch64-linux-gnu; pkg=aarch64-linux-gnu ;; \
      *) echo "unsupported TARGETARCH $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    # The host compiler always: ffmpeg builds a few helper tools for the builder itself.
    compilers="gcc g++ libc6-dev"; \
    if [ "$TARGETARCH" != "$BUILDARCH" ]; then compilers="$compilers gcc-$pkg g++-$pkg"; fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates make cmake xz-utils $compilers; \
    rm -rf /var/lib/apt/lists/*; \
    echo "$triple" > /triple; \
    mkdir /work
ADD --checksum=sha256:1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433 \
    https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz /src/ffmpeg.tar.xz
ADD --checksum=sha256:7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445 \
    https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${WHISPER_VERSION}.tar.gz /src/whisper.tar.gz
# Only what reads the audio track of an MP4/MOV/WebM: no network, no devices, no video decoders,
# no external libraries. Output: 16 kHz mono PCM WAV.
RUN set -eu; triple=$(cat /triple); \
    case "$TARGETARCH" in amd64) arch=x86_64; extra=--disable-x86asm ;; arm64) arch=aarch64; extra= ;; esac; \
    mkdir /src/ffmpeg && tar -xJf /src/ffmpeg.tar.xz -C /src/ffmpeg --strip-components=1; \
    cd /src/ffmpeg; \
    ./configure --prefix=/opt/transcriber --enable-cross-compile --target-os=linux --arch=$arch --cross-prefix=$triple- \
      --extra-ldflags=-static-libgcc $extra \
      --disable-everything --disable-autodetect --disable-network --disable-doc --disable-debug --disable-ffplay \
      --disable-avdevice --disable-swscale \
      --enable-ffmpeg --enable-ffprobe --enable-swresample \
      --enable-protocol=file \
      --enable-demuxer=mov,matroska \
      --enable-decoder=aac,aac_fixed,aac_latm,mp3,mp3float,opus,vorbis,flac,alac,pcm_s16le,pcm_s16be,pcm_s24le,pcm_f32le \
      --enable-parser=aac,aac_latm,mpegaudio,opus,vorbis,flac \
      --enable-encoder=pcm_s16le --enable-muxer=wav \
      --enable-filter=aresample,aformat,anull,atrim; \
    make -j"$(nproc)"; \
    make install; \
    $triple-strip /opt/transcriber/bin/ffmpeg /opt/transcriber/bin/ffprobe
# whisper-cli on the CPU, one static binary. arm64 targets Ampere/Neoverse-N1 (Drago Nero) and newer.
RUN set -eu; triple=$(cat /triple); \
    case "$TARGETARCH" in \
      amd64) proc=x86_64; cpu="-DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON" ;; \
      arm64) proc=aarch64; cpu="-DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16" ;; \
    esac; \
    mkdir /src/whisper && tar -xzf /src/whisper.tar.gz -C /src/whisper --strip-components=1; \
    cmake -S /src/whisper -B /src/whisper/build -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=$proc \
      -DCMAKE_C_COMPILER=$triple-gcc -DCMAKE_CXX_COMPILER=$triple-g++ \
      -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc" \
      -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_CCACHE=OFF \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_SDL2=OFF -DWHISPER_CURL=OFF $cpu; \
    cmake --build /src/whisper/build --target whisper-cli -j"$(nproc)"; \
    install -m 755 /src/whisper/build/bin/whisper-cli /opt/transcriber/bin/whisper-cli; \
    $triple-strip /opt/transcriber/bin/whisper-cli

# The «small» multilingual model (Italian), at a fixed revision of the upstream repository. A stage of its
# own, so rebuilding the tools never downloads its 488 MB again.
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS model
ADD --checksum=sha256:1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.bin \
    /opt/transcriber/models/ggml-small.bin
# ADD keeps a downloaded file private to root: the node user must be able to read it.
RUN chmod 755 /opt/transcriber/models && chmod 644 /opt/transcriber/models/ggml-small.bin

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ARG WHISPER_VERSION
ENV NODE_ENV=production \
    PORT=3000 \
    WEB_DIST_DIR=/app/web \
    BOHFAME_MIGRATIONS_DIR=/app/migrations \
    BOHFAME_SEED_DATA_DIR=/app/seed-data \
    WHISPER_VERSION=${WHISPER_VERSION}
WORKDIR /app
# Used only when the image runs as the transcriber (command `transcriber`, compose.prod.yml).
COPY --from=native /opt/transcriber/bin/ffmpeg /opt/transcriber/bin/ffprobe /opt/transcriber/bin/whisper-cli /opt/transcriber/bin/
COPY --from=model /opt/transcriber/models /opt/transcriber/models
# Where the transcriber keeps a video for seconds and its audio for at most 2 hours (a volume in production).
COPY --from=native --chown=node:node /work /work
COPY --from=build --chown=node:node /out /app
COPY --chmod=755 deploy/entrypoint.sh /usr/local/bin/boh-fame-entrypoint
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["boh-fame-entrypoint"]
