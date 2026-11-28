#!/usr/bin/env bash
# 给账本拍照：导出数据库并压缩，只保留最近 7 天。
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f .env ]]; then
  echo "缺少 deploy/.env" >&2
  exit 1
fi
# shellcheck disable=SC1091
set -a; . ./.env; set +a

mkdir -p backups
FILE="backups/vcode-$(date +%Y%m%d-%H%M%S).sql.gz"
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:?}" -d "${POSTGRES_DB:?}" | gzip > "$FILE"
find backups -name 'vcode-*.sql.gz' -mtime +7 -delete
echo "备份完成：$FILE"
