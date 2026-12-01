# 02 · 代码功能包（Plugin/Bundle）与业务资产包（Package）架构设计

更新日期：2026-12-01

本文定义平台扩展与项目交付的双轨架构——**功能轨道：代码功能包（`Plugin / Bundle`）** 与 **资产轨道：业务资产包（`Package`）**，明确插件、功能包、能力服务实例与动态维度 Agent 实例的职责边界，并从底层源码层面阐述 `DeepSeek Harness (dsh)` 支撑该设计的内在机制。顶层架构见 [01_Product_Vision_and_Architecture.md](01_Product_Vision_and_Architecture.md)，后台管控界面见 [03_Admin_and_Governance_Design.md](03_Admin_and_Governance_Design.md)。

---

## 一、双轨分离总体设计

在研发演进与客户现场交付中，平台将**「需要编码编译的功能模块」**与**「声明式配置的业务实例」**解耦为两条独立轨道：

- **功能轨道 —— 代码功能包（`Plugin / Bundle`）**：只承载偏代码实现的功能模块，包括**业务工作台、连接器协议驱动、Agent 能力扩展引擎**（如知识管理、低代码工作流、业务本体引擎）。由研发团队编码构建，低频安装与版本升级。
- **资产轨道 —— 业务资产包（`Package`）**：只承载纯声明式的业务配置资产，包括**能力服务实例**与**Agent 实例**（不含可执行系统插件代码）。由交付工程师（FDE）或业务专家在平台上构建调优，支持跨客户环境零编译导出与导入。

```mermaid
flowchart TB
    subgraph Track1["轨道一：代码功能包（Plugin / Bundle · .tgz）"]
        B_Ext["Agent 能力扩展插件<br/>知识管理 · 工作流 · 业务本体等引擎<br/>（同时注册 Agent 实例的新配置维度）"]
        B_WB["业务工作台插件<br/>场景界面与协同交互代码"]
        B_Conn["连接器驱动插件<br/>系统通信协议与读写控制代码"]
        B_Ext ~~~ B_WB
        B_WB ~~~ B_Conn
    end

    subgraph Track2["轨道二：业务资产包（Package · .zip 声明式配置）"]
        P_Cap["能力服务实例定义<br/>岗位技能 · 工具/MCP 配置<br/>编排好的工作流 · 领域本体定义"]
        P_Agent["动态维度 Agent 实例定义<br/>AI 助理实例 · AI 员工实例<br/>（基础维度 + 已启用扩展能力对应的动态维度）"]
        P_Slot["现场环境抽象插槽声明<br/>所需模型槽位 · 连接器槽位 · 客户私有知识库槽位"]
        P_Cap ==>|包内引用自动关联| P_Agent
        P_Agent -.->|预留外部依赖| P_Slot
    end

    subgraph Runtime["客户现场平台与 DeepSeek Harness 运行时"]
        R_Install["1. 插件包中心安装 Bundle<br/>挂载功能模块并解锁对应 Agent 配置维度"]
        R_Import["2. 导入业务资产包 Package 并完成插槽映射<br/>包内实例关系自动还原，下拉勾选现场模型/连接器/私有知识库"]
        R_DSH["3. DeepSeek Harness 动态作用域执行<br/>按当前会话/任务实时组装隔离 Scope、注入工具与解析凭据"]
        R_Install --> R_Import
        R_Import --> R_DSH
    end

    Track1 ==> R_Install
    Track2 ==> R_Import

    style Track1 fill:#F2FAEB,stroke:#4D7C0F,stroke-width:1.5px,color:#1E293B
    style Track2 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A
    style Runtime fill:#F8FAFC,stroke:#64748B,stroke-width:1.5px,color:#0F172A
    classDef card fill:#FFFFFF,stroke:#CBD5E1,stroke-width:1px,color:#1E293B
    class B_Ext,B_WB,B_Conn,P_Cap,P_Agent,P_Slot,R_Install,R_Import,R_DSH card
```

---

## 二、核心对象边界与业务资产包（Package）装配规则

### 2.1 四类核心对象职责矩阵

| 核心对象 | 所属轨道 | 职责边界与包含内容 | 生命周期与管理入口 |
| --- | --- | --- | --- |
| **1. 插件（Plugin）** | 功能轨道 | 单个实现 `Cordis Service` 的后端能力模块或前端视图组件（如某个连接器协议驱动、某个工作流引擎、某个 Agent 维度挂载器），不含客户实例数据。 | 研发编码实现，编译封入 `Bundle` 交付。 |
| **2. 代码功能包（Bundle）** | 功能轨道 | 打包 1～N 个功能 `Plugin` 的物理安装包（`.tgz`），聚焦承载**业务工作台、连接器驱动、Agent 能力扩展引擎**。每安装启用一个能力扩展 Bundle，自动为 Agent 实例解锁对应的配置维度。 | 后台「插件包中心」统一安装、版本兼容校验与升级。 |
| **3. 能力服务实例** | 资产轨道 | 基于内置基础能力或已安装的扩展引擎构建出的具体可调用业务资产，如岗位技能（`SKILL.md`）、工具与 MCP 配置模板、已编排工作流、领域业务本体、知识库实例。 | 可在平台界面创建维护，也可通过**业务资产包（Package）**导入导出。 |
| **4. Agent 实例** | 资产轨道 | 面向业务执行的智能体主体（分 `AI 助理` 与 `AI 员工`）。**其可配置维度不固定写死**，随平台已安装的内置基础能力与能力扩展 Bundle 动态生长，并引用绑定所需的能力服务实例与连接器。 | 可在平台界面创建微调，也可通过**业务资产包（Package）**导入导出。 |

### 2.2 业务资产包（Package）的导入与插槽映射机制

业务资产包支持**「整套业务资产打包」**与**「单品独立导出导入」**两种颗粒度，导入时区分**包内自带引用**与**包外现场环境插槽**：

```mermaid
flowchart TB
    subgraph InPkg["业务资产包（Package）自带内容"]
        P_Cap["包内能力服务实例<br/>岗位技能 · 工具与 MCP 模板 · 工作流定义 · 业务本体"]
    end

    subgraph SiteEnv["客户现场环境资产（包外已有配置）"]
        E_Model["现场模型服务<br/>（如内网 DeepSeek-R1）"]
        E_Conn["现场连接器与凭据<br/>（含真实内网地址与加密密钥）"]
        E_KB["客户自有私有知识库<br/>（如企业历史业绩与资质库）"]
    end

    subgraph TargetAgent["导入落库的 Agent 实例（AI 助理 / AI 员工）"]
        T_Auto["包内引用自动还原（免手动重勾）<br/>系统自动先落库能力实例，再还原包内原有绑定关系"]
        T_Slot["现场抽象插槽勾选（支持跳过存为待就绪）<br/>导入向导引导下拉勾选现场模型、连接器与私有知识库"]
    end

    P_Cap ==> T_Auto
    E_Model -.-> T_Slot
    E_Conn -.-> T_Slot
    E_KB -.-> T_Slot

    style InPkg fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A
    style SiteEnv fill:#F2FAEB,stroke:#4D7C0F,stroke-width:1.5px,color:#1E293B
    style TargetAgent fill:#F8FAFC,stroke:#475569,stroke-width:1.5px,color:#0F172A

    classDef card fill:#FFFFFF,stroke:#CBD5E1,stroke-width:1px,color:#1E293B
    class P_Cap,E_Model,E_Conn,E_KB,T_Auto,T_Slot card
```

1. **整包导入免手动重勾包内能力**：当能力服务实例与 Agent 实例打在同一个业务资产包（`Package`）中时，包内清单已记录确定性的内部引用 ID；平台导入时自动按依赖顺序先创建能力服务实例，再创建 Agent 实例并还原绑定关系，无需人工二次勾选包内自带的技能、工作流或本体。
2. **现场环境依赖走抽象插槽（Slot）**：客户现场的大模型服务、带真实内网 IP 与密钥凭据的连接器/远程 MCP、客户私有业务文档库不打入通用资产包，而是在 Agent 实例 YAML 中预留抽象插槽；导入时通过向导下拉勾选绑定客户现场实例。
3. **支持「先跳过、后补绑」防阻塞导入**：若导入时尚有某项现场连接器或知识库未配置完毕，允许跳过插槽先保存为 `待就绪` 状态；后续在后台补齐对应连接器后回到实例页勾选绑定即可启用。
4. **兼容单品分步导入**：若先单独导入了若干能力服务实例，再单独导入一个裸 Agent 实例文件，导入向导将该 Agent 声明的能力与连接插槽一并列出，供用户勾选平台已有能力实例完成装配。

---

## 三、`DeepSeek Harness (dsh)` 支撑该设计的核心源码机制

将「代码功能包（`Plugin / Bundle`）」与「业务资产包（`Package`）」双轨分离，并让 Agent 实例 YAML 配置维度随能力扩展包动态延展，无需侵入修改 `dsh` 核心执行循环（`agent-loop`）。`dsh` 底层源码在以下 **6 个方面**直接支撑了这一架构：

### 3.1 `AgentPreset` 采用开放式子插件数组，天生支持 YAML 维度动态扩展
- **源码依据**：[`packages/preset/agent-preset/src/index.ts`](../related%20projects/deepseek-harness/packages/preset/agent-preset/src/index.ts#L16-L23)、[`agent-preset-registry/src/definition.ts`](../related%20projects/deepseek-harness/packages/preset/agent-preset-registry/src/definition.ts#L5-L11)。
- **支撑原因**：`dsh` 中的 `AgentPreset` 顶层仅定义身份元数据（`id / name / description / order`）及开放式的 **`plugins: z.array(z.any())` 数组**，并未在内核硬编码固定的能力字段。无论是基础的角色提示词（`@deepseek-ai/dsh-persona`）、技能（`@deepseek-ai/dsh-tool-skill`）、MCP（`@deepseek-ai/dsh-mcp-client`），还是后续新增的知识、工作流、业务本体维度，本质上都是数组中的一条子插件配置行。每条子配置的 YAML 字段结构由对应插件自身的 `Schemastery` Schema（`static Config = z.object(...)`）独立定义与校验，配合 `dsh-app-boot` 内置的 [`generateConfigSchema`](../related%20projects/deepseek-harness/packages/boot/app-boot/README.md#L79-L80)，每安装一个能力扩展 Bundle 即可自动为 Agent 实例扩充新的合法 YAML 维度与动态表单。

### 3.2 分层 `Scope` 作用域隔离，支撑单 Agent 实例独占挂载 MCP、技能与扩展工具
- **源码依据**：[`agent-preset-registry/src/index.ts`](../related%20projects/deepseek-harness/packages/preset/agent-preset-registry/src/index.ts#L120-L127)、[`dsh-skill/README.md`](../related%20projects/deepseek-harness/packages/skill/skill/README.md#L84)、[`dsh-mcp-client/README.md`](../related%20projects/deepseek-harness/packages/mcp/mcp-client/README.md#L127)。
- **支撑原因**：`dsh` 的 `ctx.tools`、`ctx.skills` 与 `ctx.systemPrompt` 均采用 **「Host 全局层 + Agent 独立 Scope 层」** 的分层合并模型。挂载在特定 Agent 实例作用域下的 MCP 客户端、专属技能以及由知识/工作流/本体转换生成的工具，仅对该 Agent 的会话可见，不会泄漏或污染其他 Agent 实例（不同 Agent 实例甚至可挂载同名 `serverName` 的不同 MCP 服务）。
- **实现规范**：遵循 [`mount.ts`](../related%20projects/deepseek-harness/packages/preset/agent-preset-registry/src/mount.ts#L213) 的根域隔离校验规则（`Preset services require isolate realms`），能力扩展 Bundle 将重型引擎 Service 挂载于平台全局主树，而在 Agent 实例 YAML 中仅挂载轻量的消费端注入插件（负责向当前 `agent.ctx` 注入提示词段落或注册受控工具），兼顾高性能与严密隔离。

### 3.3 `auditRows` 子树自检与依赖等待机制，原生支撑「缺功能包诊断」与「待就绪状态」
- **源码依据**：[`agent-preset-registry/src/mount.ts`](../related%20projects/deepseek-harness/packages/preset/agent-preset-registry/src/mount.ts#L134-L158)。
- **支撑原因**：`dsh` 在加载 Agent 子树时通过 `auditRows()` 逐行审计模块可导入性与 `fiber.inject` 服务依赖。若导入的业务资产包（`Package`）中某个 Agent 使用了「业务本体」扩展维度，而当前客户环境尚未安装业务本体 `Bundle` 或连接服务未就绪，宿主进程不会崩溃，而是精确返回该行的 `failed`（未安装模块）或 `pending: waiting for <service>`（等待服务就绪）。平台可直接将其映射为导入前置提示与卡片上的「上线就绪度检查条」。

### 3.4 `dsh-credentials` 引用与密文分离，原生支撑业务资产包脱敏跨环境迁移
- **源码依据**：[`packages/credentials/credentials/README.md`](../related%20projects/deepseek-harness/packages/credentials/credentials/README.md#L113-L115)。
- **支撑原因**：`dsh` 贯彻“配置只携带引用标识（`CredentialRef`），不存储任何明文密钥”，且所有消费方在**每次调用时实时向凭据存储解析密钥（无跨操作静态缓存）**。因此导出的业务资产包（`Package`）天然不含任何敏感凭据；导入目标客户平台并将插槽绑定至现场连接器与凭据保险箱后即刻生效，后续密钥轮换无需修改任何实例 YAML。

### 3.5 全插件微内核与 `dsh-plugin-manager`，原生支撑代码功能包（Bundle）安装升级
- **源码依据**：[`packages/boot/plugin-manager/README.md`](../related%20projects/deepseek-harness/packages/boot/plugin-manager/README.md#L40-L58)、[`docs/cordis-primer.md`](../related%20projects/deepseek-harness/docs/cordis-primer.md#L13)。
- **支撑原因**：业务工作台、连接器驱动与能力扩展引擎等纯代码模块完全遵循 `dsh` 标准 `Bundle` 规范（`package.json` 声明 `dsh.bundle.patch` 與 `engines.dsh`），直接复用 `dsh` 的离线/私有源包安装、底座版本兼容性预检、模块解析表热更新与可逆卸载机制。

### 3.6 原生包替换与全量覆盖机制的物理边界，决定了实例必须拆入业务资产包独立托管
- **源码依据**：[`app-boot/README.md`](../related%20projects/deepseek-harness/packages/boot/app-boot/README.md#L208)、[`plugin-manager/README.md`](../related%20projects/deepseek-harness/packages/boot/plugin-manager/README.md#L58)、[`dsh-superagent/docs/006-deployment.md`](../related%20projects/dsh-superagent-prototype/docs/006-deployment.md#L91-L96)。
- **支撑原因**：
  1. `dsh` 升级 `Bundle` 时会物理卸载删除旧版 npm 包目录再重装新版；
  2. 原生 `cordis.patch.yml` 按行 ID 覆盖 Preset 时采用整行 `plugins` 数组**全量替换**而非字段增量合并；
  3. 原生主配置树无企业多部门角色权限隔离，且 `dsh-superagent` 原型本身即将动态业务规则独立存储于外部 SQLite 数据库而非 Bundle 内。
  - 因此，把「能力服务实例与 Agent 实例」拆离代码 `Bundle`、收敛为独立的**业务资产包（`Package`）**导入企业平台数据库统一托管，并在每次发起会话或任务派工时由平台做完组织权限校验后**动态装配为内存 `Scope / Preset` 投射给 `dsh` 执行**，既完整发挥了第 3.1–3.5 节的原生内核能力，又彻底避免了代码升级冲掉现场业务配置的问题。

---

## 四、动态维度 Agent 实例 YAML 声明示意

以下示例展示业务资产包（`Package`）中一个 Agent 实例的声明式结构——顶层仅保留元数据与现场环境插槽，具体能力维度完全随已安装的插件自由组合：

```yaml
kind: EnterpriseAgentInstance
version: 1
metadata:
  id: bidding-specialist
  type: assistant                  # assistant（AI 助理） | worker（AI 员工）
  name: 投标核查专业助理
  description: 辅助投标专员核查招标公告资质门槛、业绩要求与废标条款

# 预留的现场环境抽象插槽（导入客户平台时由向导引导下拉勾选绑定）
slots:
  primaryModel:
    type: model
    label: 主推理模型
    required: true
  biddingSystemConn:
    type: connector
    connectorKind: bidding-erp
    label: 客户招采系统连接器
    required: true
  corpQualificationKB:
    type: capability:knowledge
    label: 企业资质与历史业绩知识库
    required: false

# 开放式能力维度列表（随平台已安装的基础能力与扩展 Bundle 自然延展）
capabilities:
  - plugin: '@deepseek-ai/dsh-persona'
    config:
      prefix: 你是资深招投标审核助理，所有结论须附带招标文件原文条款位置...

  - plugin: '@company/agent-skills'
    config:
      skills: ['bid-qualification-check', 'bid-risk-scan']   # 同业务资产包内自带技能自动关联

  - plugin: '@deepseek-ai/dsh-mcp-client'
    config:
      fromConnectorSlot: biddingSystemConn
      allowedTools: ['query_tender_notice', 'get_company_cert']

  # 以下扩展维度仅在安装了对应的 Agent 能力扩展 Bundle 时启用生效
  - plugin: '@company/agent-knowledge'
    config:
      knowledgeSlot: corpQualificationKB
      requireCitation: true

  - plugin: '@company/agent-workflow'
    config:
      workflows: ['bid-approval-precheck']                   # 同业务资产包内自带工作流自动关联

  - plugin: '@company/agent-ontology'
    config:
      ontologies: ['bidding-domain-model']                   # 同业务资产包内自带本体自动关联
```

---

## 五、外部云服务与客户本地部署服务的接入边界

在实际交付中，平台对接的服务按来源和轻重程度存在明显差异：**外部云端服务通常为轻量接口（不提供 `Bundle`），而部署在客户本地的自研服务则分为「轻量接口型微服务」与「重度全栈型能力引擎」两类。**

平台按**「是否需要在中台扩展管理界面与 Agent 新配置维度」**划定清晰边界，保持物理容器部署与平台内双轨装配解耦：

### 5.1 外部云服务与两类本地部署服务的接入路径图

```mermaid
flowchart LR
    subgraph SvcTypes["三类外部或本地后端服务来源"]
        S1["1. 外部云端轻量服务<br/>第三方云 API · 远程云端 MCP<br/>（无 Bundle，直接暴露标准接口）"]
        S2["2. 客户本地部署 · 轻量接口微服务<br/>定制算量接口 · 本地独立 MCP 容器<br/>（Docker 部署，无独立管理 UI，无 Bundle）"]
        S3["3. 客户本地部署 · 重度全栈引擎<br/>知识库 · 工作流 · 时序 · 业务本体引擎<br/>（Docker/K8s 部署后端 + 配套提供接入 Bundle）"]
    end

    subgraph PlatformIn["企业 AI 中台接入与装配方式"]
        P_Conn["直接登记为能力服务实例 / 连接器<br/>在后台填入云端或本地内网地址与加密凭据"]
        P_Bundle["插件包中心安装引擎配套 Bundle (.tgz)<br/>挂载专属管理界面、解锁 Agent 新配置维度<br/>并绑定本地引擎容器内网地址"]
        P_Pkg["导入业务资产包 Package<br/>自动还原包内资产，下拉勾选上述服务插槽完成装配"]

        P_Conn --> P_Pkg
        P_Bundle --> P_Pkg
    end

    S1 -->|填云端地址与密钥| P_Conn
    S2 -->|填本地内网地址与密钥| P_Conn
    S3 ==>|安装配套 Bundle + 连内网引擎| P_Bundle

    style SvcTypes fill:#F8FAFC,stroke:#64748B,stroke-width:1.5px,color:#0F172A
    style PlatformIn fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#1E3A8A
    classDef lightCard fill:#FFFFFF,stroke:#CBD5E1,stroke-width:1px,color:#1E293B
    classDef heavyCard fill:#FFFBEB,stroke:#D97706,stroke-width:1.5px,color:#78350F
    class S1,S2,P_Conn,P_Pkg lightCard
    class S3,P_Bundle heavyCard
```

### 5.2 分类接入与交付规则对照

| 服务与扩展类型 | 典型场景示例 | 是否提供 Bundle？ | 标准部署与平台接入流程 |
| --- | --- | --- | --- |
| **1. 外部云端轻量服务** | 企查查/招标网云 API、公有远程 MCP 服务、第三方轻量 SaaS 工具 | **否** | **直接作为能力服务实例 / 连接器接入**：无需任何本地部署或安装 Bundle，管理员在后台填入云端 URL 与 `CredentialRef` 密钥测通；导入 `业务资产包（Package）` 时在插槽中勾选绑定即可。 |
| **2. 客户本地轻量接口服务**<br/>*(仅暴露接口，无中台管理 UI)* | 项目组用 Python/Go 开发的 CAD 几何计算微服务、本地独立部署的行业 MCP 容器 | **否** | **① 前置运维部署**：通过 Docker 在客户内网拉起该微服务容器；<br/>**② 平台直接连接**：与外部云服务完全一致，直接在后台登记本地内网地址与密钥，作为能力服务实例或连接器供 `Package` 插槽勾选绑定。 |
| **3. 客户本地重度全栈引擎**<br/>*(自研或内部共建，含重后端 + 管理 UI + Agent 新维度)* | **知识库引擎、低代码工作流引擎、时序引擎、业务本体引擎** | **是（随引擎成对提供配套 Bundle）** | **① 前置运维部署**：通过 Docker / K8s 在客户本地独立部署重型后端引擎与存储（隔离重计算与 GPU/向量库负载）；<br/>**② 安装配套 Bundle**：中台安装该引擎提供的配套 `Bundle (.tgz)`，挂载管理界面、解锁 Agent 新配置维度，并连接本地引擎内网地址（联装时支持部署脚本通过 `dsh plugin` 自动完成预装与地址注入）；<br/>**③ 导入业务资产包（Package）**：载入运行在该引擎上的具体工作流、时序规则、本体模型与 Agent 实例。 |
| *(附) 纯平台内嵌功能插件* | 常规业务工作台界面、标准连接器协议驱动 | **是（仅单个 Bundle）** | **无独立后端服务**：全部代码直接封入 `Bundle (.tgz)`，上传至「插件包中心」即随平台进程运行。 |
