FROM node:24-bookworm-slim AS build

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/spatial-bot/package.json packages/spatial-bot/tsconfig.json \
  packages/spatial-bot/tsconfig.production.json packages/spatial-bot/
RUN pnpm install --frozen-lockfile --filter @manytowns/spatial-bot...
COPY packages/spatial-bot/src packages/spatial-bot/src
RUN pnpm --filter @manytowns/spatial-bot exec tsc \
  --project tsconfig.production.json

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/spatial-bot/package.json packages/spatial-bot/
RUN pnpm install --frozen-lockfile --prod --filter @manytowns/spatial-bot... \
  && pnpm store prune \
  && rm -rf /root/.cache
COPY --from=build /workspace/packages/spatial-bot/dist packages/spatial-bot/dist
COPY packages/spatial-bot/scenarios packages/spatial-bot/scenarios
USER node
CMD ["node", "packages/spatial-bot/dist/supervisor-main.js"]
