# 万悟 DSH Demo 交付包

2026-11-26 · Asia/Singapore · DSH 0.2.2-rc.1 · Cordis 4.1.0

这套 Demo 可以用来演示万悟工作台、个人助理、数字员工交办、组织管理、插件审核与分发，以及单独启动的 DSH 插件页面。包内有当前工作区的 `lab/` 源码、前端成品、依赖锁文件、合成数据和测试。首次打开时请解压整个目录，以便文档和构建路径能相互找到。

## 本机启动

推荐 Node 24.11.1 和 pnpm 10.26.0。首次装依赖需要访问 npm 仓库。工作台前端已经构建，直接运行即可。

```sh
cd lab
pnpm install --frozen-lockfile --ignore-scripts
pnpm devstack
```

打开终端打印的「工作台」地址，按 [演示与验收](docs/演示与验收.md) 操作。默认模型会回显收到的消息，可用来验证对话链路，无需模型 Key。按 Ctrl-C 停止，演示数据目录由终端打印。

## Docker 启动

需要 Docker Engine 和 Compose。首次构建需要拉取基础镜像和 npm 依赖。

```sh
cd lab
docker compose -p dsh-demo -f deploy/compose.yaml build gateway
docker compose -p dsh-demo -f deploy/compose.yaml up -d --no-build --wait
```

浏览器打开 [工作台](http://127.0.0.1:7000/workbench/)。停服务时执行 `docker compose -p dsh-demo -f deploy/compose.yaml down`，数据卷会保留。端口调整、数据说明、插件专项入口和真实模型配置见 [技术交接](docs/技术交接.md)。

## 演示账号

登录页选账号和所属组织即可。

| 账号 | 组织 | 可以看什么 |
| --- | --- | --- |
| 李工 `li` | 一号工厂 `factory-1` | 个人助理、AI 员工、工作台和资源库 |
| 林岚 `a-admin` | 云川集团 `group` | 组织、成员、权限和运行管理 |
| 周宁 `b-admin` | 星海装配厂 `plant-b` | 另一租户的管理视角 |
| 平台运营 `p-admin` | 平台运营 `platform-ops` | 租户管理、插件审核、用量和运维 |

默认配置用于本机演示，使用合成账号、公开的开发参数和本地替身。真实模型、带插件包的仓库和租户容器是可单独启动的验证路径。
