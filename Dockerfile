# One build, three images: `api`, `worker` and `web` (Caddy serving the dashboard).
#   docker build --target api .     docker build --target worker .     docker build --target web .
# deploy/compose.yml builds all three.
FROM node:20-slim AS build
WORKDIR /app
RUN corepack enable
# @discordjs/opus ships no prebuilt binary for this Node ABI, so node-gyp compiles it
# from source and node:20-slim carries no toolchain — without these the image cannot
# be built at all. Build stage only: the compiled .node travels to the runtime stage
# inside node_modules, and nothing there needs a compiler.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json .npmrc ./
COPY packages ./packages
COPY apps ./apps
COPY db ./db
COPY scripts ./scripts
COPY fixtures ./fixtures
RUN pnpm install --frozen-lockfile
# Empty, not unset: the dashboard is served from the same origin as the api, so every
# request is relative and the bundle works under whatever domain Caddy is given.
RUN VITE_API_URL= pnpm -r build
# Baked, not fetched at runtime: a HuggingFace download in front of the first search
# would blow the latency budget. The fixtures copy above is what finally gets the
# worker's keyterm file into the image too.
RUN node scripts/fetch-model.mjs

FROM node:20-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./

FROM runtime AS worker
CMD ["node", "apps/ingest-worker/dist/index.js"]

FROM caddy:2.8.4-alpine AS web
COPY --from=build /app/apps/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile

# Last, so a plain `docker build .` still produces the api, as it always has.
FROM runtime AS api
EXPOSE 8080
CMD ["node", "apps/api/dist/index.js"]
