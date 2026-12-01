# 企业 AI 应用中台管理后台调研与独立原型复审

2026-11-30 · 调研以[治理设计](03_Admin_and_Governance_Design.md)为基线，采用本仓库参考项目的源码及外部产品的官方文档。原型独立位于 [prototypes/admin-governance](../prototypes/admin-governance/README.md)。下文涉及产品取舍的建议均为候选，正式规则仍以对应阶段 PRD 为准。

## 本仓库参考项目

| 项目 | 可核实机制 | 对本平台的启发 |
| --- | --- | --- |
| movo-main | 成员目录与岗位管理分开组织。运行时岗位策略读岗位分配、岗位配置和个人覆盖。配额策略分组织池、个人规则和有期限的额度覆盖，运行时有准入判断。另有离线交付包上传页面。部分岗位能力是粗粒度开关。 | 成员页必须解释每项有效权限的来源。离线登记与组织生效分步。部门及个人额度和 AI 员工的接单熔断要分别定义周期、计量与处置。 [成员目录](../related%20projects/movo-main/apps/admin-web/src/views/organizations/OrganizationUsersPage.vue) · [岗位策略](../related%20projects/movo-main/services/chat-api/app/governance/position_policy.py) · [配额策略](../related%20projects/movo-main/services/admin-api/app/core/quota_policy.py) · [离线包页面](../related%20projects/movo-main/apps/admin-web/src/views/offline-packages/OfflinePackagesPage.vue) |
| Octop-main | 管理员从共享模型页集中管理供应商。连接实例按用户取数、独立保存加密凭据，并支持凭据刷新和连接探测。身份提供方与存储配置各有入口。 | 分开建模供应商、模型用途、调用人和凭据引用。把探测结果、身份范围与可执行动作做成可下钻的证据。Octop 的存储管理也有浏览抽屉；本项目的后台空间页遵循治理设计的元数据边界。 [共享模型页](../related%20projects/Octop-main/dashboard/src/pages/Admin/SharedModels/index.tsx) · [连接服务](../related%20projects/Octop-main/src/octop/infra/connectors/service.py) · [连接探测](../related%20projects/Octop-main/src/octop/infra/connectors/probe.py) · [企业登录](../related%20projects/Octop-main/dashboard/src/pages/Admin/Users/SsoPanel.tsx) · [存储浏览抽屉](../related%20projects/Octop-main/dashboard/src/pages/Admin/Storage/StorageBrowseDrawer.tsx) |
| MonkeyCode-main | 审计通过团队成员 ID 收窄查询，支持操作人、动作和时间等筛选，并记录请求及响应字段。模型代理单独采集输入、输出、缓存命中和推理等 Token。不同供应商响应字段有差异。 | 本平台审计事件发生时冻结组织与对象范围，用字段差异追溯配置。运行账单保存供应商计量口径与参考价格快照。请求和响应原文不进入后台审计视图。 [团队审计查询](../related%20projects/MonkeyCode-main/backend/biz/team/repo/audit.go) · [模型用量采集](../related%20projects/MonkeyCode-main/backend/biz/llmproxy/usage_capture.go) |
| LoopForge-main | 运行详情用例覆盖流程定义快照、节点状态、执行尝试次数、遥测、人工审批等待及子运行。运营分析另有用量聚合。 | AI 员工任务与派工轮次分开建模，保留每轮版本、卡点和关联回执。工作空间和产物在组织管理控制台仅显示治理元数据。 [运行详情用例](../related%20projects/LoopForge-main/webtest/tests/runs-detail.test.mjs) · [运行存储](../related%20projects/LoopForge-main/internal/repo/runs.go) · [用量分析](../related%20projects/LoopForge-main/internal/repo/analytics_activity_usage.go) |
| dsh-superagent-prototype | 策略代码有 Off／Observe／Auto。Observe 记录会否接收的判断和建议，策略可对已有 Mandate 重新校验。 | 把准入事件、任务、派工和回执串起来。保留历史核准凭证，对当前授权失效或重试时的重新校验单列设计。 [接单策略源码](../related%20projects/dsh-superagent-prototype/src/policy.ts) |

核查范围为上述本地源码与测试。所列参考仓库未运行，也未据此推断其生产部署、具体授权或服务等级。

## 市面产品的同类机制

| 产品 | 官方资料确认的机制 | 对本平台的启发 |
| --- | --- | --- |
| Microsoft Power Platform | Solutions 可以携带应用、流程、连接器等组件；目标环境通过连接引用和环境变量补齐。升级可先暂存，正式应用再合并层；不同组件有不同合并行为。 | Bundle 用独立的候选版本和生效版本表达升级。预览新增必填槽位、现场配置兼容性和资产依赖；现场值保留要由本平台规则明确。 [部署参数](https://learn.microsoft.com/en-us/power-platform/alm/conn-ref-env-variables-build-tools) · [解决方案分层](https://learn.microsoft.com/en-us/power-platform/alm/solution-layers-alm) |
| n8n | 实例角色与项目角色分层。项目可以限制凭据保险箱的引用范围。执行列表按有权查看的流程、项目、运行状态和起始时间筛选。部分能力取决于产品版本。 | 保留平台管理权和业务使用权的分级。连接测试的身份与资产使用资格分开显示。运营端按职责查看执行，业务重试在获授权的场景内完成。 [RBAC](https://docs.n8n.io/administer/manage-users-and-access/set-permissions-and-roles-rbac.md) · [凭据保险箱范围](https://docs.n8n.io/administer/manage-credentials/use-external-secret-stores.md) · [执行列表](https://docs.n8n.io/build/understand-workflows/understand-executions/view-all-executions.md) |
| Dify | 官方文档按工作区维护模型供应商、可用模型及供应商凭据，并在支持的配置下提供负载均衡凭据。 | 将供应商配置和模型管理放在一个入口，按用途筛选默认路由，显示每个模型的价格来源与部门允许范围。 [Dify 官方模型供应商文档](https://github.com/langgenius/dify-docs/blob/main/en/cloud/use-dify/workspace/model-providers.mdx) |
| LiteLLM | 虚拟密钥、团队和用户角色可用于限制模型、MCP 或 Agent；可归集消耗、配置预算，预算叠加规则取决于主体及路由。回退模型的计量标识须显式核查。 | 用量以有效模型请求归集，区分请求模型、实际服务、未计价私有模型及纯访问。额度页面说明阈值、作用对象和处置，后续再确定预算优先级。 [访问管理](https://docs.litellm.ai/docs/proxy/access_management/overview) · [预算窗口](https://docs.litellm.ai/docs/proxy/users) · [用量追踪](https://docs.litellm.ai/docs/proxy/cost_tracking) |
| LangSmith | SDK 支持入库前隐藏输入输出、清理元数据，或按请求脱敏。 | 后台采集只保留执行诊断所需字段。步骤、错误码、耗时和回执信息足以连接运行链路。 [敏感数据处理](https://docs.langchain.com/langsmith/mask-inputs-outputs) |

## 逐功能点对照与原型层级

P0 优先打通私有部署上线与运行追查，P1 将同类治理操作补齐，P2 涉及真实集成及生产策略。P0、P1 的本地覆盖见右列。

| 导航页面 | 治理设计需要明确或补强的点 | 原型中可操作的层级 |
| --- | --- | --- |
| 运行总览 | P0 将当前根因、待办与统计时段分开。与明细共用指标口径。 | 根因 → 连接器或任务筛选；统计卡 → 带筛选的流水、任务或账单。 |
| AI 员工任务监管 | P0 保留任务、授权凭证和轮次各自的状态与版本。展示写回回执，区分历史执行与当前可用性。 | 任务 → 触发／准入／派工／回执 → 轮次诊断、回执或检测详情。 |
| 助理与工作台日志 | P0 区分访问、推理与护栏拦截。只展示诊断元数据。 | 流水 → 请求元数据／分步诊断／依赖 → 能力、模型或连接。 |
| 用量计费与配额 | P1 明确部门、成员和 AI 员工的周期、计量和触发后果。价格缺失时保留未计价标识。 | 账单聚合 → 计量流水；配额策略 → 模拟熔断或解除 → 员工模式及审计。 |
| 业务工作台 | P0 将工作台配置、交付包版本与上线条件分开，展示停用影响。 | 工作台 → 配对、挂载、授权或拓扑 → Bundle、连接或能力。 |
| AI 员工 | P0 将候选稳定版本、正式版本、接单模式和执行身份分别治理。 | 员工 → 稳定版本差异 → 生效影响确认；模拟准入 → 新任务、人工复核或观察事件。 |
| 组织助理 | P1 晋升时复制个人样板，现场覆盖与交付默认值可追溯。 | 助理 → 设定与挂载／授权与宿主嵌入／依赖 → 修改、还原和审计。 |
| Agent 能力库 | P1 放置能力元数据、开放策略、就绪状态和引用反查。源模块继续负责内容维护。 | 类别 → 资产 → 引用拓扑或 Bundle；开放策略可修改。 |
| 部门与成员 | P0 用部门子树确定委派作用域。停用前一起处理资产责任和空间管理员交接。 | 部门树 → 成员 → 有效权限及来源／负责资产 → 交接确认。 |
| 角色与权限 | P0 确认角色模板变更对已绑定成员的影响，给出仍有效的独立授权来源。 | 角色 → 权限／成员 → 变更预览；管理预设 → 部门子树与能力白名单。 |
| 权限审批 | P1 预先检查资产和人员资格，给临时资格记录过期时间。 | 待办 → 单项或批量审批 → 期限、说明、通知和有效授权。 |
| 工作空间管理 | P1 统一查看容量、空缺管理员、协作数据与只读归档状态。 | 空间 → 成员与权限／容量 → 管理员交接或归档确认 → 审计。 |
| 插件包中心 | P0 将登记、候选版本、现场配置和正式生效分开，升级默认保留现场覆盖。 | 私有制品／本地演示包 → 三步开箱 → 能力与实例拓扑；升级差异 → 新槽位 → 正式生效。 |
| 模型服务 | P1 把协议、地址、密钥引用、模型能力和路由绑定放在同一治理入口。 | 供应商 → 配置／规格与价格／引用和检测 → 凭据与使用对象。 |
| 连接器与凭据 | P0 明确执行身份，允许查看动作风险、关联范围及检测历史。凭据轮换保持引用稳定。 | 连接器 → 动作、影响或检测详情；凭据保险箱 → 引用对象及轮换。 |
| 审计与系统设置 | P1 对象按稳定标识串起本地审计。设置变更提供字段对比。 | 审计 → 结构化字段和关联记录；SSO、护栏与留存设置 → 修改及本地回执。 |

## 初版后的整体复审

| 复审发现 | 后续完善与检查 |
| --- | --- |
| 版本升级若直接覆盖生效版本，新增必填项会误伤现有运行。 | 将候选版本暂存，补齐消息槽位再切换。回归覆盖旧版本保持生效、现场名称保留及新版本就绪。 |
| 轮次诊断必须保留原异常，连接恢复应独立表达。 | 轮次保留版本和诊断码，右侧关联当前健康及检测历史。复测连接恢复后历史失败依旧可查。 |
| 部门委派只控制菜单会泄露直链对象或越权授予。 | 列表、详情和变更均校验作用域。补充子树配置、能力白名单和部门专属审批队列。 |
| 只从角色模板推算收回会漏掉直接授权、其他角色和有效审批。 | 遍历所有有效来源，确认前显示关联人数及有效权限变化。临时审批到期后从权限视图扣除。 |
| 指标跳转丢失分页或合并的入口类型，容易误解统计含义。 | 对象路由保留搜索、筛选和页码，助理请求覆盖门户和内嵌，计量下钻排除纯访问，与账单使用同一账本。 |
| 写回护栏、主动接单和账单各自演示时无法验证关联。 | 新增 AI 员工模拟触发，按 Off／Observe／Auto 形成观察或派工记录。模拟写回命中护栏，进入待人工复核；熔断暂停后续主动接单。 |

目前原型存储在当前浏览器。连接检测与通知、模型探测、写回回执、组织目录、打包签名及运行结果均由模拟数据驱动。模型供应商目前每条记录呈现一个代表模型。真实运行时接入、加密存储、并发执行、上线过程回滚、日志保存任务以及生产权限校验列为 P2；额度计算包含演示请求量与单价，尚需确定多周期优先级、私有模型资源计量及实际结算口径。

本轮在浏览器完成 16 个主入口和 12 条代表性深层路由走查，另验证了制品三步开箱、升级候选暂存、凭据轮换不留明文、故障恢复保留历史、AI 员工版本与写回护栏、审批期限、角色影响预览、空间交接及配额熔断。复审追加部门白名单、越权直链、部门树、成员批量调整和筛选分页回跳验证。已实测 390 px 窄屏、真实文件下载和直接打开本地 HTML，原有前端的管理后台回归也已通过。

本轮展示调整暂隐藏 AI 员工任务监管及相关跳转，资产申请追加 8 项待审核样本，接入和统计页面使用简洁的业务文案。阶段二监管设计及此前复审记录用于后续恢复。
