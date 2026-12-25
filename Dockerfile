# The tag names an exact version, so that builds only change when this line does. To pin the very
# bytes as well, append the digest: node:24.24.0-bookworm-slim@sha256:...
ARG NODE_IMAGE=docker.io/library/node:24.24.0-bookworm-slim

# The web app is the same for every processor, so it is built only once, without emulation.
FROM --platform=$BUILDPLATFORM $NODE_IMAGE AS web
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/money/package.json packages/money/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
RUN npm ci --no-audit --no-fund
COPY packages/money packages/money
COPY apps/web apps/web
RUN npm run build -w @wg-app/web

# Only what the server needs to run. npm chooses the native packages for the target processor.
FROM $NODE_IMAGE AS server
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/money/package.json packages/money/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
RUN npm ci --omit=dev --workspace @wg-app/server --no-audit --no-fund

FROM $NODE_IMAGE
# The server needs none of the package managers; they would only add known vulnerabilities.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
LABEL org.opencontainers.image.title="Mitenand" org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production PORT=3000 UPLOAD_DIR=/data/uploads
# For glibc: hand large blocks back to the system at once. By default, converting photos leaves
# gaps in the memory, and the server grows with every upload, up to the limit in compose.yaml.
ENV MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=131072
WORKDIR /app
COPY LICENSE package.json ./
# Contains the link node_modules/@wg-app/money -> packages/money.
COPY --from=server /app/node_modules node_modules
COPY packages/money/package.json packages/money/
COPY packages/money/src packages/money/src
COPY apps/server/package.json apps/server/
COPY apps/server/src apps/server/src
COPY --from=web /app/apps/web/dist apps/web/dist
# A new volume takes over this owner.
RUN mkdir -p /data/uploads && chown 1000:1000 /data/uploads

# The user "node", as a number so that Kubernetes can tell that it is not root.
USER 1000:1000
WORKDIR /app/apps/server
# npm sometimes leaves out optional packages without an error, here the native code of these two.
RUN ["node", "--input-type=module", "--eval", "import sharp from 'sharp'; import { hash } from '@node-rs/argon2'; await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).webp().toBuffer(); await hash('x')"]
VOLUME /data/uploads
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s \
  CMD ["node", "--eval", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then((res) => process.exit(res.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--import", "tsx", "src/main.ts"]
