# 企业 AI 应用中台 · 产品设计整理工作区

本目录用于沉淀本轮边讨论、边设计、边完善的产品文档体系。所有讨论中达成共识的产品定位、对象模型、核心规则、交互设计与阶段规划，都将实时更新至此目录下的对应文档中。

## 协作方式与状态约定

- **已确认**：双方讨论拍板的规则与设计，直接写入正文。
- **待确认 / 讨论中**：尚未拍板的分支方案，在对应章节明确标注选项与权衡点。
- **演进同步**：每次讨论产生结论或调整旧决定，同步更新对应文档正文及本页的「决策记录」。

## 文档规划与进度

| 序号 | 文档 | 主题内容 | 状态 |
| --- | --- | --- | --- |
| 00 | [00_Baseline_Analysis.md](00_Baseline_Analysis.md) | 原有四份资料的基线拆解、跨文档冲突与核心待决设计议题 | 已完成（基线起点） |
| 01 | [01_Product_Vision_and_Architecture.md](01_Product_Vision_and_Architecture.md) | 产品定位、边界原则、四层顶层架构与双轨交付总览 | 已完成 |
| 02 | [02_Plugin_Bundle_and_Package_Design.md](02_Plugin_Bundle_and_Package_Design.md) | 代码功能包（Plugin/Bundle）与业务资产包（Package）双轨设计、动态维度 Agent 实例及 `dsh` 源码支撑机制 | 已完成 |
| 03 | [03_Admin_and_Governance_Design.md](03_Admin_and_Governance_Design.md) | 企业组织管理与管理后台设计（单侧栏 4 组 16 页架构、模型与连接合一、安全护栏与逐页规格） | 已完成 |
| 04 | `04_WorkPortal_Design.md` | 工作门户详细设计（1 通用 + N 业务、会话、工作空间、智能助理、资产库、工作台） | 待讨论 |
| 05 | `05_AI_Worker_Collaboration.md` | 智能员工与跨岗位协同设计（触发、执行身份、人机交接与闭环） | 待讨论 |
| 06 | `06_Roadmap_and_MVP.md` | 分阶段落地路线、首批标杆场景与 MVP 验收边界 | 待讨论 |
| — | [Admin_Governance_Research.md](Admin_Governance_Research.md) | 参考源码与市场产品调研、逐功能对照、独立管理后台原型复审 | 已完成本轮 |

> 注：上述文档清单会随讨论进程按需合并、拆分或调整，仅在进入对应主题讨论后创建并持续迭代。

## 关键决策记录（Decision Log）

| 日期 | 议题 | 确认结论 | 关联文档 |
| --- | --- | --- | --- |
| 2026-11-28 | 建立产品整理工作区 | 创建 `docs/` 目录，作为本轮产品讨论与设计完善的统一沉淀地；每次修改文件前先输出审阅，确认后再落盘。 | [README.md](README.md) |
| 2026-11-30 | 确立产品边界与四层顶层架构 | 确立自下而上四层全中文架构（底层运行底座 → 智能体核心[含助理/员工/工作空间] + 企业组织管理与平台服务 → 智能体能力[基础内置 + 可扩展选配定制] + 连接器 → 业务工作台 + 企业已有系统），明确底层团队控盘标准交付、上层按项目选配定制的演进原则。 | [01_Product_Vision_and_Architecture.md](01_Product_Vision_and_Architecture.md) |
| 2026-11-30 | 重构管理后台导航与 16 页详细设计 | 取消顶栏切分，采用单左侧栏常驻「4 大组 × 每组 4 页 = 16 页」（运行与监管 / 业务与能力 / 组织与空间 / 平台与扩展底座）；确立模型服务合一、连接器与凭据合一、共享空间治理、离职全资产交接及 Token 异常熔断与外部写操作护栏规则。 | [03_Admin_and_Governance_Design.md](03_Admin_and_Governance_Design.md) |
| 2026-11-30 | 独立管理后台原型 | 基于本仓库参考项目和市场产品调研，从头建立多层交互原型；主入口下提供对象详情、执行证据、版本差异、权限与审计联查。 | [调研与复审](Admin_Governance_Research.md) · [原型](../prototypes/admin-governance/README.md) |
| 2026-12-01 | 确立功能轨道与资产轨道双轨分离及动态维度 Agent 机制 | 统一命名为「代码功能包（Plugin / Bundle，功能轨道，承载工作台、连接器驱动、能力扩展引擎）」与「业务资产包（Package，资产轨道，承载能力服务实例与 Agent 实例）」；Agent 实例 YAML 维度不固定写死，随已安装的能力扩展动态生长；整包导入自动还原包内引用，现场环境依赖通过抽象插槽勾选绑定。 | [02_Plugin_Bundle_and_Package_Design.md](02_Plugin_Bundle_and_Package_Design.md) |
