# Build context is the REPO ROOT (see docker-compose.yml) — the image needs the
# pnpm workspace with @manytowns/db alongside this package.
# What the packages of the game this image is for are made of, wherever in its folder they are.
FROM node:24-alpine AS game-packages
ARG GAME
COPY games/${GAME} /games/${GAME}
RUN find /games -type f ! -name package.json -delete && find /games -mindepth 1 -type d -empty -delete

FROM node:24-alpine
WORKDIR /app

RUN npm install -g pnpm@10.12.1

# Install with only manifests first so Docker layer-caches node_modules
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/db/package.json packages/db/
COPY packages/wa-maps/package.json packages/wa-maps/
COPY packages/api/package.json packages/api/
# The game this image is for, by its folder.
ARG GAME
COPY --from=game-packages /games games
# The lockfile knows only the games in this repository. One put here by its own setup.sh gets the
# versions the lockfile has for everybody else.
RUN frozen=--frozen-lockfile; \
    grep -q "^  games/${GAME}:" pnpm-lock.yaml || frozen=--no-frozen-lockfile; \
    pnpm install "$frozen" --filter "{./games/${GAME}}..."

COPY packages/db packages/db
COPY packages/spatial-bot/src/npc-schedule.ts packages/spatial-bot/src/npc-schedule.ts
COPY packages/spatial-bot/src/room-client.ts packages/spatial-bot/src/room-client.ts
COPY packages/spatial-bot/src/room-map.ts packages/spatial-bot/src/room-map.ts
COPY packages/spatial-bot/src/scenario-keys.ts packages/spatial-bot/src/scenario-keys.ts
COPY packages/spatial-bot/src/scenario-studio.ts packages/spatial-bot/src/scenario-studio.ts
COPY packages/api packages/api
# Shared soundscape validation and the homepage's spatial voice model are also used by the API.
COPY rpgjs/package.json rpgjs/package.json
COPY rpgjs/src/shared/placed-figures.ts rpgjs/src/shared/placed-figures.ts
COPY rpgjs/src/shared/soundscape.ts rpgjs/src/shared/soundscape.ts
COPY rpgjs/src/shared/spatial-audio.ts rpgjs/src/shared/spatial-audio.ts
COPY rpgjs/src/shared/sound-paths.ts rpgjs/src/shared/sound-paths.ts
COPY rpgjs/src/world/paths.ts rpgjs/src/world/paths.ts
# The game the server runs, which starts the engine.
COPY games/${GAME} games/${GAME}
# The props of the setting it is played in, by their folder. Most games have none.
ARG SETTING_PROPS
COPY games/${SETTING_PROPS:-$GAME} games/${SETTING_PROPS:-$GAME}
# The engine's packs of props, which a game turns on in its code.
COPY themes themes
# What was made of the pictures its host dropped in dropped-art, if there are any.
COPY game[s]/dropped-art games/dropped-art/
COPY packages/avatar-media/generated/lpc-catalog.json packages/avatar-media/generated/lpc-catalog.json
COPY packages/avatar-media/generated/lpc-swatches.json packages/avatar-media/generated/lpc-swatches.json
# The api imports the map compiler through the workspace symlink; every VALUE
# import in that graph must be copied here (type-only imports are erased).
# The merge gate resolves the full module graph inside this image to enforce it.
COPY packages/wa-maps/client packages/wa-maps/client
COPY packages/wa-maps/packs packages/wa-maps/packs
COPY packages/wa-maps/schemas/wam.schema.json packages/wa-maps/schemas/wam.schema.json
COPY packages/wa-maps/src packages/wa-maps/src
COPY packages/wa-maps/studio packages/wa-maps/studio
COPY packages/wa-maps/tools/merge-overlays.ts packages/wa-maps/tools/merge-overlays.ts
COPY packages/wa-maps/tools/reconcile-plot-claims.ts packages/wa-maps/tools/reconcile-plot-claims.ts
COPY packages/wa-maps/generated/prop-asset-manifest.json packages/wa-maps/generated/prop-asset-manifest.json
COPY packages/wa-maps/generated/prop-presentation-taxonomy.json packages/wa-maps/generated/prop-presentation-taxonomy.json
# Action mode shows a game's own figures with the pictures the avatar service checked.
COPY asset[s]/generated/characters/*.png assets/generated/characters/
COPY asset[s]/generated/vehicles/*.png asset[s]/generated/vehicles/*.webp assets/generated/vehicles/
COPY runtime-data/world/lpc-collection.json runtime-data/world/lpc-collection.json

# The same image keeps the maps (src/map-store), as this user.
RUN mkdir /maps && chown node:node /maps
# The map store runs as the node user. A checkout made under a strict umask has files only its
# owner may read, and they arrive here just so.
RUN mkdir -p assets && find package.json pnpm-lock.yaml pnpm-workspace.yaml packages games assets rpgjs ! -perm -004 ! -type l -exec chmod a+rX {} +

# The look of the game this image is for.
ARG THEME=packages/theme/manytowns
COPY packages/theme packages/theme
COPY ${THEME} /theme
RUN chmod -R a+rX packages/theme /theme
ENV THEME_DIR=/theme

# Resolve production game and engine imports before this image can run database startup.
# This builds in memory and never executes the game's entrypoint.
RUN pnpm --filter ./packages/api exec tsx src/check-game-source.ts "/app/games/${GAME}"

ENV NODE_ENV=production
EXPOSE 3000
ENV GAME=${GAME}
CMD ["sh", "-c", "exec pnpm --filter \"./games/$GAME\" start"]
