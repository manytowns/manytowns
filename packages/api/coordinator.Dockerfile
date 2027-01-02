# Directory-only runtime. No GAME build argument, game folder, maps or avatar catalog.
FROM node:24-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@10.12.1
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/api/package.json packages/api/
COPY packages/db/package.json packages/db/
COPY packages/wa-maps/package.json packages/wa-maps/
RUN pnpm install --frozen-lockfile --filter @manytowns/api...
COPY packages/api/src packages/api/src
COPY packages/db/src packages/db/src
COPY packages/theme/src packages/theme/src
# Trace the coordinator's local import closure and copy only that code. Keep
# paths intact: theme and migration readers resolve relative to import.meta.url.
RUN pnpm --filter @manytowns/api exec esbuild src/coordinator/main.ts src/coordinator/start-database.ts \
      --bundle --packages=external --platform=node --format=esm \
      --outdir=/tmp/coordinator-closure --metafile=/tmp/coordinator-inputs.json && \
    cd packages/api && node --input-type=module -e \
      'import {readFileSync,mkdirSync,copyFileSync} from "node:fs"; import {resolve,dirname} from "node:path"; for(const file of Object.keys(JSON.parse(readFileSync("/tmp/coordinator-inputs.json")).inputs)){const source=resolve(file);const target="/runtime"+source;mkdirSync(dirname(target),{recursive:true});copyFileSync(source,target);}'

FROM node:24-alpine
WORKDIR /app
RUN npm install -g pnpm@10.12.1
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/api/node_modules packages/api/node_modules
COPY --from=build /app/packages/db/node_modules packages/db/node_modules
COPY --from=build /runtime/app/ /app/
COPY package.json pnpm-workspace.yaml ./
COPY packages/api/package.json packages/api/
COPY packages/db/package.json packages/db/
COPY packages/db/src packages/db/src
COPY packages/db/migrations/engine packages/db/migrations/engine
COPY packages/theme/manytowns packages/theme/manytowns
COPY ART-CREDITS.md THIRD-PARTY-NOTICES.txt ./
RUN find packages/api/src packages/db/src packages/db/migrations packages/theme \
      package.json pnpm-workspace.yaml packages/api/package.json packages/db/package.json \
      ART-CREDITS.md THIRD-PARTY-NOTICES.txt ! -type l -exec chmod a+rX {} +
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["pnpm", "--filter", "@manytowns/api", "start:coordinator"]
