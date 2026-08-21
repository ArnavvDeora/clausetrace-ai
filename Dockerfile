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
COPY pnpm-workspace.yaml package.json tsconfig.base.json .npmrc ./
COPY packages ./packages
COPY apps ./apps
COPY db ./db
COPY scripts ./scripts
COPY fixtures ./fixtures
RUN pnpm install --frozen-lockfile=false
RUN pnpm -r build
# Baked, not fetched at runtime: a HuggingFace download in front of the first search
# would blow the latency budget. The fixtures copy above is what finally gets the
# worker's keyterm file into the image too.
RUN node scripts/fetch-model.mjs

FROM node:20-slim
WORKDIR /app
RUN corepack enable
ENV NODE_ENV=production
COPY --from=build /app ./
EXPOSE 8080
CMD ["node", "apps/api/dist/index.js"]
