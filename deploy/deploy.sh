#!/usr/bin/env bash
# 一键部署：生成访问密码文件 → 构建沙箱镜像 → 按清单启动所有容器 → 等健康检查通过。
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f .env ]]; then
  echo "缺少 deploy/.env，请先执行：cp .env.example .env 并填写真实值" >&2
  exit 1
fi
# shellcheck disable=SC1091
chmod 600 .env                 # 里面有模型 key 和数据库密码
set -a; . ./.env; set +a
: "${POSTGRES_USER:?}" "${POSTGRES_PASSWORD:?}" "${POSTGRES_DB:?}" "${DATABASE_URL:?}"
: "${ANTHROPIC_BASE_URL:?}" "${ANTHROPIC_AUTH_TOKEN:?}" "${ANTHROPIC_MODEL:?}"
: "${SESSION_STORE_TOKEN_SECRET:?}" "${WEB_USER:?}" "${WEB_PASSWORD:?}"

for cmd in docker openssl curl; do
  command -v "$cmd" >/dev/null || { echo "缺少命令：$cmd" >&2; exit 1; }
done
docker compose version >/dev/null || { echo "缺少 docker compose 插件" >&2; exit 1; }

# 网页访问密码文件：只在运行时生成，不进仓库、不进镜像。
# 里面只有用户名和 apr1 哈希（不是明文），但要让容器里的 nginx 用户能读到，所以用 644。
umask 077
printf '%s:%s\n' "$WEB_USER" "$(openssl passwd -apr1 "$WEB_PASSWORD")" > .htpasswd
chmod 644 .htpasswd

# 沙箱容器是 dockerode 在宿主机 Docker 上创建的，所以镜像也必须由宿主机构建，
# 不能放进平台镜像里。runner 有改动时加 --rebuild-sandbox。
IMAGE=v-code-sandbox:dev
if [[ "${1:-}" == "--rebuild-sandbox" ]] || ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "构建沙箱镜像 $IMAGE …"
  (cd ../server && docker build -t "$IMAGE" -f docker/sandbox.Dockerfile .)
else
  echo "沙箱镜像 $IMAGE 已存在，跳过构建（runner 改动后运行 ./deploy.sh --rebuild-sandbox）"
fi

echo "构建并启动平台容器 …"
docker compose up -d --build

PORT=${WEB_PORT:-8080}
for _ in $(seq 1 60); do
  if curl -fsS -u "$WEB_USER:$WEB_PASSWORD" "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "部署完成：http://$(hostname -I | awk '{print $1}'):${PORT} （用户名 $WEB_USER，密码是 deploy/.env 里的 WEB_PASSWORD）"
    exit 0
  fi
  sleep 2
done

echo "健康检查没通过，请查看日志：docker compose logs --tail=100" >&2
exit 1
