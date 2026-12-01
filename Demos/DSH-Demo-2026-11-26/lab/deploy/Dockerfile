# 万悟平台部署镜像（多阶段）：企业服务、造价/通用工作台业务域、插件平台、模型网关、
# 边缘网关（托管工作台前端）与两个开发桩共用一张镜像，角色由 compose 的 command 指定。
# 与 agent/Dockerfile 的区别：这里把工作台前端（Vue + Vite）也编进镜像，容器内不再需要源码构建。
#
# 构建上下文是 lab/（compose 里 build.context: ..，忽略清单见 deploy/Dockerfile.dockerignore）：
#   docker build -f deploy/Dockerfile -t wanwu-platform:dev ..        # 在 lab/deploy 下
#
# 阶段一装依赖并编译前端；阶段二只带运行期需要的源码、依赖与产物，以非 root 用户运行。

# ---- 构建阶段 ----------------------------------------------------------------
FROM node:24.11.1-bookworm-slim AS build
# 用真实 pnpm 可执行文件（不走 corepack 按用户下载），与 agent/Dockerfile 一致
RUN npm install -g pnpm@10.26.0 && pnpm --version
WORKDIR /app
# 先只拷清单：业务代码改动不会让依赖层失效
COPY package.json pnpm-lock.yaml ./
# 不跑安装脚本：这里只需要 @deepseek-ai/dsh 等运行时包，不允许 postinstall 联网/写系统
RUN pnpm install --ignore-scripts
# 工作台前端有独立的 package-lock.json，用 npm ci 保证可复现
COPY workbench/package.json workbench/package-lock.json ./workbench/
RUN cd workbench && npm ci --ignore-scripts
COPY workbench/ ./workbench/
RUN cd workbench && npm run build

# ---- 运行阶段 ----------------------------------------------------------------
FROM node:24.11.1-bookworm-slim AS runtime
ENV NODE_ENV=production \
    DSH_TELEMETRY_DISABLED=1 \
    BIND_HOST=0.0.0.0
WORKDIR /app
# 非 root 运行用户；数据目录先按运行用户建好，
# 这样命名卷首次创建时会继承镜像里该目录的属主，容器内不用 root 就能写。
# /data 是 LAB_HOME；另外三个是网关按 `${LAB_HOME}-xxx` 派生的同级目录
# （员工交办、自主任务、场景任务的状态文件），compose 也分别挂了卷。
RUN groupadd -g 10001 wanwu \
 && useradd -m -u 10001 -g wanwu -s /bin/bash wanwu \
 && mkdir -p /data /data-employee-work /data-automation /data-scenario \
 && chown -R wanwu:wanwu /data /data-employee-work /data-automation /data-scenario
# 依赖（pnpm 的 node_modules 含相对软链，整目录拷贝即可保留结构）
COPY --from=build --chown=wanwu:wanwu /app/node_modules ./node_modules
COPY --chown=wanwu:wanwu package.json pnpm-lock.yaml ./
# 运行期代码：服务入口、网关、平台适配层、Host bundle 与开发桩
COPY --chown=wanwu:wanwu enterprise ./enterprise
COPY --chown=wanwu:wanwu domain ./domain
COPY --chown=wanwu:wanwu gateway ./gateway
COPY --chown=wanwu:wanwu platform ./platform
COPY --chown=wanwu:wanwu identity ./identity
COPY --chown=wanwu:wanwu bundle ./bundle
COPY --chown=wanwu:wanwu devkit ./devkit
COPY --chown=wanwu:wanwu devstack ./devstack
# 边缘网关按 /app/workbench/dist 托管前端（gateway.js 的相对路径固定）
COPY --from=build --chown=wanwu:wanwu /app/workbench/dist ./workbench/dist
# 容器适配层：两个 devstack 桩在 compose 里要能被别的服务访问（见 deploy/container-bind.mjs）
COPY --chown=wanwu:wanwu deploy/container-bind.mjs ./deploy/container-bind.mjs
USER wanwu
# 默认角色是边缘网关；compose 会显式覆盖 command
CMD ["node", "gateway/gateway.js"]
