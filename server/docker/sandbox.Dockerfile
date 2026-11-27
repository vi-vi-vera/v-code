# 沙箱镜像：AI 和用户项目都运行在基于这个镜像的容器里。
# 先保持精简，只放写代码、跑项目最常用的工具；后续 runner 也会打包进来。
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl procps \
  && rm -rf /var/lib/apt/lists/*

# 工作目录预先建好并交给 node 用户，否则 Docker 自动创建的目录属于 root，node 用户无法写入
RUN mkdir -p /workspace && chown node:node /workspace

USER node
WORKDIR /workspace
