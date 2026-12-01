# Agent 原型镜像：网关、企业服务、插件平台、模型网关、租户调度器共用，按 command 区分角色。
# 与 V5 的区别：pnpm 以真实可执行文件全局安装（不用 corepack 按用户下载），供用户 Host 内的 DSH 插件管理器离线安装插件。
FROM node:24.11.1-bookworm-slim
RUN npm install -g pnpm@10.26.0 && pnpm --version
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
ENV DSH_TELEMETRY_DISABLED=1 BIND_HOST=0.0.0.0
