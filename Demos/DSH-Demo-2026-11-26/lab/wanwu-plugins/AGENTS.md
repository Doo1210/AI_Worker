# 万悟平台插件仓库（原型）

平台团队维护的企业插件。每个插件是 `packages/` 下一个标准 DSH 插件包，独立版本、独立发布；规则见开发套件的 skill `wanwu-plugin-development`（`../devkit/skills/`）与设计仓库 `docs/` 下的《插件开发与发布指南》《企业服务接口》《插件清单与迁移计划》。

```sh
pnpm install --ignore-scripts
node scripts/each.mjs check test                  # 全部 6 包：本地检查＋各包测试（20 例）
node scripts/each.mjs check test --changed main   # 只跑相对 main 有改动的插件
cd packages/kb && npx wanwu-plugin dev            # 单个插件常驻开发 Host（平台模式）
```

- 4 个业务插件在平台模式下测试（`wanwu-dev.json`）：本机真实企业服务＋模拟万悟/DES，`{ as: { user, org } }` 切换身份。2 个身份源连接器用 Cordis 与身份服务替身测试；真实 OpenLDAP 互通需另设 `LDAP_REAL=1`。
- 调用万悟、DES 一律经 `ctx.wanwuEnterprise.upstream`；新用到的上游接口要先登记到适配层（lab 中 `../enterprise/upstreams.js`），并在合并请求中写明类别（read / write）。
- 不在插件里持有任何账号、JWT、Key，不自带身份头；可见性由上游判定，插件不按组织过滤。
- 改动必须升版本号；发布只由 CI 按标签 `<包名>@<版本>` 执行。
