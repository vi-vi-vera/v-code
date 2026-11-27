#!/usr/bin/env bash
# 本地开发用的 PostgreSQL：启动容器，并确保开发库 vcode 和测试库 vcode_test 都存在。
# 可重复执行：容器已存在就直接启动，库已存在就跳过。
set -euo pipefail

CONTAINER=vcode-postgres
PORT="${DB_PORT:-5433}"

if docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  docker start "$CONTAINER" > /dev/null
else
  docker run -d --name "$CONTAINER" \
    -p "$PORT:5432" \
    -e POSTGRES_USER=vcode \
    -e POSTGRES_PASSWORD=vcode \
    -e POSTGRES_DB=vcode \
    -v vcode-pgdata:/var/lib/postgresql/data \
    postgres:16-alpine > /dev/null
fi

# 首次初始化时 postgres 会先只在本地 socket 上临时启动、再重启；用 TCP 检测才能等到真正就绪
until docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U vcode -q; do sleep 1; done

docker exec "$CONTAINER" psql -U vcode -tAc "SELECT 1 FROM pg_database WHERE datname='vcode_test'" | grep -q 1 \
  || docker exec "$CONTAINER" createdb -U vcode vcode_test

echo "PostgreSQL ready on localhost:$PORT (databases: vcode, vcode_test)"
