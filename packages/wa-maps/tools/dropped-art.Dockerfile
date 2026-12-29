# Makes props of the pictures in dropped-art, for hosts who have only Docker (docs/art.md). The build
# context is the top of the repository, and what of it comes along is in the file of this name with
# .dockerignore after it.
FROM node:24-bookworm-slim AS node
WORKDIR /app
RUN npm install -g pnpm@10.12.1
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/db/package.json packages/db/
COPY packages/wa-maps/package.json packages/wa-maps/
RUN pnpm install --frozen-lockfile --filter @manytowns/wa-maps...

FROM python:3.12-slim-bookworm
WORKDIR /app
COPY services/avatar/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /app ./
COPY packages packages
# It runs as whoever owns the folder, so that they can change the files it writes there.
RUN mkdir -p dropped-art games/dropped-art && chmod -R a+rX packages
ENV PYTHONDONTWRITEBYTECODE=1
WORKDIR /app/packages/wa-maps
CMD ["node", "--import", "tsx", "tools/dropped-art.ts"]
