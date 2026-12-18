# syntax=docker/dockerfile:1
# Production image: the API serves the built web app on one origin (spec §24.4).
# Build:  docker build -t boh-fame .
# Run:    see compose.prod.yml and docs/deploy.md.

ARG NODE_VERSION=26.13.1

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

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    WEB_DIST_DIR=/app/web \
    BOHFAME_MIGRATIONS_DIR=/app/migrations \
    BOHFAME_SEED_DATA_DIR=/app/seed-data
WORKDIR /app
COPY --from=build --chown=node:node /out /app
COPY --chmod=755 deploy/entrypoint.sh /usr/local/bin/boh-fame-entrypoint
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["boh-fame-entrypoint"]
