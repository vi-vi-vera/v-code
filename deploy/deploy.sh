#!/usr/bin/env bash
# 一键部署：构建沙箱镜像 → 按清单启动所有容器 → 等健康检查通过。
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f .env ]]; then
  echo "缺少 deploy/.env，请先执行：cp .env.example .env 并填写真实值" >&2
  exit 1
fi
# shellcheck disable=SC1091
chmod 600 .env                 # 里面有模型 key、数据库密码和 OAuth secret
set -a; . ./.env; set +a
: "${POSTGRES_USER:?}" "${POSTGRES_PASSWORD:?}" "${POSTGRES_DB:?}" "${DATABASE_URL:?}"
: "${ANTHROPIC_BASE_URL:?}" "${ANTHROPIC_AUTH_TOKEN:?}" "${ANTHROPIC_MODEL:?}"
: "${SESSION_STORE_TOKEN_SECRET:?}" "${GITHUB_CLIENT_ID:?}" "${GITHUB_CLIENT_SECRET:?}"

for cmd in docker curl; do
  command -v "$cmd" >/dev/null || { echo "缺少命令：$cmd" >&2; exit 1; }
done
docker compose version >/dev/null || { echo "缺少 docker compose 插件" >&2; exit 1; }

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
HOST_IP=$(hostname -I | awk '{print $1}')
# 回调地址优先用 APP_BASE_URL；没配时按请求 Host 推导，容易和 GitHub 注册值不一致
CALLBACK_BASE=${APP_BASE_URL:-http://${HOST_IP}:${PORT}}
if [[ -z "${APP_BASE_URL:-}" ]]; then
  echo "提示：deploy/.env 未设置 APP_BASE_URL，OAuth 回调地址会随访问 Host 漂移，建议设成站点对外根地址" >&2
fi
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "部署完成：http://${HOST_IP}:${PORT} （用 GitHub 账号登录）"
    echo "确认 GitHub OAuth App 的回调地址是：${CALLBACK_BASE}/api/auth/github/callback"
    exit 0
  fi
  sleep 2
done

echo "健康检查没通过，请查看日志：docker compose logs --tail=100" >&2
exit 1
