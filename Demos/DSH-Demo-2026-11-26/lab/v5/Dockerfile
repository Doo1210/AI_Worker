# V5 验证镜像：网关、企业服务、租户调度器共用，按 command 区分角色。
FROM node:24.11.1-bookworm-slim
RUN corepack enable && corepack prepare pnpm@10.26.0 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
ENV DSH_TELEMETRY_DISABLED=1 BIND_HOST=0.0.0.0
