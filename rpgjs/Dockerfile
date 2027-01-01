# Build context is the repo root: the game shares a few files with other packages, copied one by one.
FROM node:24-bookworm-slim AS build
WORKDIR /repo/rpgjs
COPY rpgjs/package.json rpgjs/package-lock.json ./
RUN npm ci
COPY packages/spatial-bot/src/npc-words.ts /repo/packages/spatial-bot/src/npc-words.ts
COPY packages/spatial-bot/src/room-map.ts /repo/packages/spatial-bot/src/room-map.ts
COPY packages/spatial-bot/src/bot-context.ts /repo/packages/spatial-bot/src/bot-context.ts
COPY packages/spatial-bot/src/town-lights.ts /repo/packages/spatial-bot/src/town-lights.ts
COPY packages/api/src/chat/rp-lurk-view.ts /repo/packages/api/src/chat/rp-lurk-view.ts
COPY packages/api/src/chat/rp-moves.ts /repo/packages/api/src/chat/rp-moves.ts
COPY packages/api/src/seat-list.ts /repo/packages/api/src/seat-list.ts
COPY packages/theme/src/index.ts /repo/packages/theme/src/index.ts
COPY packages/theme/src/letters.ts /repo/packages/theme/src/letters.ts
COPY packages/theme/src/table.ts /repo/packages/theme/src/table.ts
COPY packages/theme/src/tarot.ts /repo/packages/theme/src/tarot.ts
COPY THIRD-PARTY-NOTICES.txt /repo/THIRD-PARTY-NOTICES.txt
COPY rpgjs ./
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=3000 NPC_ADDRESS=0.0.0.0:50051 STATE_FILE=/data/rooms.state.json
WORKDIR /app
COPY --from=build /repo/rpgjs/package.json ./
COPY --from=build /repo/rpgjs/node_modules node_modules
COPY --from=build /repo/rpgjs/dist dist
# The look of the game this image is for. A checkout may keep its files to its owner.
ARG THEME=packages/theme/manytowns
COPY packages/theme/manytowns /theme/base
COPY ${THEME} /theme/game
ENV THEME_BASE=/theme/base THEME_DIR=/theme/game
RUN chmod -R a+rX /theme package.json && mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "dist/server/node.js"]
