# 沙箱镜像：AI 和用户项目都运行在基于这个镜像的容器里。
# 构建上下文是 server/ 目录（见 package.json 的 sandbox:build）。

# 第一阶段：编译 runner，并只安装运行时依赖
FROM node:22-bookworm-slim AS runner-build
WORKDIR /build
RUN corepack enable
COPY runner/package.json runner/pnpm-lock.yaml ./runner/
RUN cd runner && pnpm install --frozen-lockfile
COPY src/agent-event.ts ./src/agent-event.ts
COPY runner/src ./runner/src
RUN cd runner && pnpm build && pnpm prune --prod

# 第二阶段：真正的沙箱镜像
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl procps ripgrep \
  && rm -rf /var/lib/apt/lists/*

# runner 放在 /opt，用户代码在 /workspace，两者分开，AI 改项目文件不会碰到 runner
COPY --from=runner-build /build/runner/dist /opt/vcode-runner/dist
COPY --from=runner-build /build/runner/node_modules /opt/vcode-runner/node_modules
COPY --from=runner-build /build/runner/package.json /opt/vcode-runner/package.json

# 工作目录预先建好并交给 node 用户，否则 Docker 自动创建的目录属于 root，node 用户无法写入
RUN mkdir -p /workspace && chown node:node /workspace

USER node
WORKDIR /workspace
