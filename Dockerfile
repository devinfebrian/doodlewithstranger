# syntax=docker/dockerfile:1

FROM oven/bun:1.5.0 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM deps AS build
COPY . .
RUN bun --bun run build

FROM oven/bun:1.5.0 AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY --from=build /app/build ./build
COPY --from=build /app/docker-entrypoint.ts ./docker-entrypoint.ts
COPY --from=build /app/server ./server
COPY --from=build /app/src/lib ./src/lib

RUN mkdir -p /data

EXPOSE 3000 8788

ENV HOST=0.0.0.0 \
    PORT=3000 \
    DOODLE_HOST=0.0.0.0 \
    DOODLE_PORT=8788 \
    DOODLE_DB_PATH=/data/doodle.db

CMD ["bun", "docker-entrypoint.ts"]
