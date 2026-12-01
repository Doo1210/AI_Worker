# {{titleZh}}（{{name}}）

万悟企业插件：标准 DSH 插件包，经平台私有仓库发布、依赖扫描、平台审核、租户按角色启用后，由用户在 DSH「插件 → 发现」中安装。

开发规则、`wanwuEnterprise` 接口与工作流程见 skill `wanwu-plugin-development`（`.agents/skills/` 与 `.claude/skills/` 下各一份，内容相同）。动手前先读它。

## 命令

```sh
npx wanwu-plugin check                 # 平台扫描规则＋本地检查；严重/高危必须清零
npm test                               # 本机真实 DSH＋模拟企业服务，经 DSH 工具管线调用工具
npx wanwu-plugin dev                   # 常驻开发 Host；另开终端：
npx wanwu-plugin invoke {{prefix}}_list '{}' [--subagent]
npx wanwu-plugin calls                 # 插件发出的企业服务请求
npx wanwu-plugin inspect               # 查询 DSH 运行时 API（不含企业服务）
npx wanwu-plugin pack                  # check 后打包
```

## 文件

| 文件 | 作用 |
| --- | --- |
| `package.json` | npm 包清单；`dsh` 为 DSH 声明，`wanwu` 为平台元数据（标题、分类、发布方、`capabilities`；只读工具从 `capabilities.tools` 的 `access=read` 派生） |
| `cordis.patch.yml` | 把本包的 Cordis 插件挂进 Host；行 id 与 `lib/index.js` 的 `name` 一致 |
| `lib/index.js` | 插件代码：`name`、`inject`、`apply(ctx, config)` |
| `locale/*.json` | 插件管理页的标题与描述 |
| `dev/fixtures.json` | 本地模拟的企业服务响应，每次请求重新读取 |
| `wanwu-dev.json` | 本地开发配置：`with`（一起加载的其他插件目录）、`fixtures`、`config`（按行 id 的插件配置） |
| `test/plugin.test.mjs` | `node --test` 用例 |

## 约束速记

- 只依赖平台作用域内的包；`@deepseek-ai/*` 只作可选对等依赖；不要安装脚本。
- 企业数据只经 `ctx.wanwuEnterprise`；不读环境变量里的凭证，不内嵌密钥。
- 所有注册包在 `ctx.effect` 里；`capabilities.tools` 的 `access=read` 才进入子 Agent 只读清单，写工具不要标 read。
- 每次改动升版本号；已发布版本不能覆盖。
