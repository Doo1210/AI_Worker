# 复杂插件页面的最小接入验证

2026-11-16：真实 DSH `0.2.2-rc.1` Web 壳，经企业工作台入口与网关加载 `@wanwu/resource-board` 和 `@wanwu/superagent-activity`。本机每用户独立 Host，使用 lab 企业服务与合成目录；不需要模型 Key，不连接桌面 Super Agent 或 DiPlay。

```sh
cd lab/workbench
npm run build
cd ..
npm run complex-plugins
```

打开 http://127.0.0.1:17000/workbench/，选择李工／一号工厂登录 → 同一浏览器打开 `http://127.0.0.1:17000/agent` → 选择「企业资源看板」。支持筛选、查看正文、返回列表和刷新。首次打开 DSH 时确认预览版说明；未配置模型时可能显示「开始使用」，关闭即可查看页面，无需登录模型账号。原生壳刷新后回到会话页，再选看板；本样例没有添加面板深链接。

同一侧栏选择「Super Agent 活动」可查看来源健康状态、Issue/PR/评论/CI 固定样本，支持类型筛选、搜索、详情和刷新。页面明确标注「固定事件样本 · 只读验证」，没有运行真实监听、评估、执行器或消息发送。

默认端口 17000，可通过 `GATEWAY_PORT` 改变。Ctrl-C 停止本验证服务。每次启动生成独立临时 home，不使用本机桌面的 `.dsh`；测试账号和资源见 `enterprise/fixture.js`。该入口用于本机验证，尚未放入租户容器或走市场发布。

## 接入契约

- 工作台登录后可通过同一地址的 `/agent` 进入 DSH。网关完成 DSH Cookie 转交，`/dsh/*` 的 HTTP 与 WebSocket 始终转到当前会话的本人 Host。本机 provider 补齐与租户调度器一致的 Web 转发接口。
- `plugins/resource-board/package.json` 声明 `dsh.client` 与 `./client`，由 DSH 发布模块；浏览器通过原生 `main`、`sidebar.panellist` 槽位加载页面。React 来自 DSH 已有模块表，未增加前端依赖或新的插件加载器。
- 插件把只读路由注册到 `ctx.connection.fetch` 的 `/api/wanwu/resource-board`，沿用 DSH 的 Host/Origin、Cookie 与 owner Peer 校验。浏览器请求使用相对应用目录的地址，实际为 `/dsh/api/wanwu/resource-board`。仅注册 GET，不提供写接口。
- Host 用 `wanwuEnterprise.whoami/list/read` 调用企业服务；身份与组织来自网关签发凭证，忽略浏览器伪造的身份参数。页面调用在工具链外，使用只读企业凭证。
- 停用通过 profile 补丁加重启验证；停用后旧 API 返回 404，重新启用恢复。组织切换回收旧 Host，旧地址下一次请求使用新组织；账号停用返回 401 `ACTOR_INACTIVE`；登出后回登录入口。已显示的内容不会被主动擦除，刷新重新取数。

## 验证

```sh
cd lab
npm run test:complex-plugins
```

`test/complex-plugins.test.mjs` 的 6 项集成测试无需 Docker 或模型，使用真实 DSH 进程，覆盖标准包检查、模块资源、双层登录、只读方法、伪造身份、跨账号/租户、WebSocket 握手、组织切换、Host 重启、账号/插件停用与登出。npm 缓存目录受限时可设置 `npm_config_cache=/private/tmp/dsh-plugin-fix-npm-cache`。

浏览器实测：从工作台点击入口、加载看板、6 项资源、筛选为巡检规程、打开正文、返回与刷新；接口地址包含 `/dsh/` 且返回 200。现有运行时、个人助理和开发套件 17 项相关测试通过，工作台生产构建通过。

未验证：iframe 承载、租户 Docker 路径、市场安装升级与即时停用、真实业务上游。Super Agent 的管理 API、组织监听和委托执行器仍需单独适配；本链路通过不代表其原包已可进入企业市场。

## Super Agent 只读活动验证

固定数据位于 `enterprise/superagent-fixture.js`，含 5 个来源、7 条事件。Trigger / Health 形状参考 Super Agent `8c32a9d`，由平台补充归属和可见范围；这是一份专用读取投影，没有导入原包或代理 `/orchestrator/api`。样本由启动脚本显式设置 `SUPERAGENT_FIXTURE=1`；普通企业服务默认返回 503 `SUPERAGENT_NOT_CONFIGURED`，真实 IAM 模式不加载样本。

调用链：原生 Client → `/dsh/api/wanwu/superagent-activity[?id=…]` → DSH Connection → `wanwuEnterprise.request` → `/v1/superagent/activity[/事件ID]`。

- 身份只取签名凭证，每次请求重新确认账号与组织成员关系。来源和事件分别复用 V1 资源授权，须同时可读；详情使用同一授权集合。统计仅计算可见集合，不返回隐藏记录总数。
- 返回字段逐项选择，不透出来源配置、原始 `meta`、写回 `channel`、私有链接、凭据、授权表或 Host ID。事件正文仅在授权详情中返回，React 按文字展示。
- 页面路由仅注册 GET；企业服务对整个 `/v1/superagent/*` 的非 GET 请求返回 405 `ACTIVITY_READ_ONLY`，即便是完整租户管理员凭证。未登记的 GET 管理路径返回 404。
- 读取与写入拒绝记入现有企业审计。账号停用返回 401，当前组织成员关系撤销返回 403；切组织后旧地址按新上下文读取。页面刷新、打开详情或返回列表会先清空旧数据，失败不保留上次结果；没有主动撤回已经显示内容的推送机制。

| 登录身份 | 可见来源 | 可见活动 |
| --- | ---: | ---: |
| 李工／一号工厂 | 3 | 5 |
| 王工／一号产线 | 2 | 2 |
| 赵工／二号工厂 | 2 | 2 |
| 赵工切至一号工厂 | 2 | 3 |
| 林岚／云川集团（租户管理员） | 4 | 6 |
| 周宁／星海装配厂 | 1 | 1 |

```sh
cd lab
npm run test:superagent-activity
# 本轮相关回归（22 项）
node --test --test-concurrency=1 test/superagent-activity.test.mjs test/complex-plugins.test.mjs test/policy.test.mjs
```

2026-11-16：新增 7 项专项测试＋既有 6 项复杂页面测试＋9 项授权策略测试，22/22 通过。浏览器从工作台进入并显示 3 个来源、5 条活动；类型与搜索筛选、空结果、文本详情、返回和刷新通过；通过当前页面调用退出接口后，刷新清空来源和活动并提示重新登录。

本页面实验只验证读取投影和企业权限边界；用户插件仍运行在本人 Host，与原生壳共用浏览器环境，不构成插件间沙箱。沿用的 V1 策略允许租户管理员读取本租户全部记录、所有者保留权限，不能据此视为组织员工的配置/发布/使用/自主执行权限已经确定。固定 Ticket 的 V14 执行器与任务 uid 随后已单独验证，见[执行器说明](../superagent/README.md)；真实监听、页面 Docker 路径和市场发布仍未验证。DiPlay 未改动，继续只观察。
