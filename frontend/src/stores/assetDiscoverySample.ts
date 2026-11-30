import { defaultWorkbenchIds, discoveryConnectorExamples, isAssetDiscoverable, type AssetAccessRequest } from '@/assetAccess'
import type { AdminConnection } from './organizationAdminData'
import type { Resource, Workbench, WorkbenchRecord } from './platform'

export const assetDiscoverySampleVersion = 7

export const previousSampleModelNames: ReadonlyMap<string, readonly string[]> = new Map([
  ['model-deepseek', ['DeepSeek 工作模型']],
  ['demo-model-long-document', ['长文档审阅模型', 'GLM-5.2']],
  ['demo-model-visual-document', ['图文资料理解模型', 'DeepSeek-V4-Flash-Vision-Exp']],
  ['demo-model-engineering-reasoning', ['工程推理模型', 'DeepSeek-V4-Pro-0813']],
  ['demo-model-table-analysis', ['数据表格推理模型']],
  ['demo-model-bilingual-document', ['中英双语写作模型', 'Qwen3.8-27B-FP8']],
  ['demo-model-code-review', ['代码审阅模型', 'MiMo-V2.6-Pro-RL']],
  ['demo-expanded-meeting-minutes', ['会议纪要模型', 'MiMo-V2.6-Flash-RL']],
  ['demo-expanded-specification-review', ['技术规范审阅模型', 'Sage-S2.1']],
  ['demo-expanded-operations-assistant', ['运营问答模型', 'Hy3']],
  ['demo-mine-personal-model-lin', ['日常写作模型', 'MiMo-V2.6-Distill-Qwen-9B']],
  ['demo-mine-personal-model-zhou', ['日常写作模型', 'MiMo-V2.6-Distill-Qwen-9B']],
  ['demo-mine-personal-model-song', ['日常写作模型', 'MiMo-V2.6-Distill-Qwen-9B']],
  ['demo-mine-shared-model', ['服务材料归纳模型']],
  ['demo-mine-assigned-model', ['项目材料摘要模型']],
])

const modelConnectionId = 'connection-demo-discovery-models'
const mcpConnectionId = 'connection-demo-discovery-mcp'
const serviceConnectionId = 'connection-demo-discovery-services'
const sampleDate = '2026-11-30T09:30:00+08:00'
const sampleMembers = ['lin', 'zhou', 'song'] as const

type ResourceExample = Pick<Resource, 'id' | 'name' | 'type' | 'description' | 'connectionId'>

const resourceExamples: readonly ResourceExample[] = [
  { id: 'demo-model-long-document', name: 'Qwen3.8-2.4T-A95B', type: '模型', connectionId: modelConnectionId, description: '阅读长篇技术文档，汇总条款、关键结论和待核对事项。' },
  { id: 'demo-model-visual-document', name: 'Qwen3.8-27B-FP8', type: '模型', connectionId: modelConnectionId, description: '结合截图、表格和文字理解资料，提取版面中的关键信息。' },
  { id: 'demo-model-engineering-reasoning', name: 'GLM-5.3', type: '模型', connectionId: modelConnectionId, description: '分析工程问题的约束与假设，给出可复核的推理过程。' },
  { id: 'demo-skill-delivery-review', name: '设计交付复核', type: '技能', description: '按图纸、物料清单和评审意见组织交付复核，并汇总缺项。' },
  { id: 'demo-skill-procurement-comparison', name: '采购报价比对', type: '技能', description: '统一报价口径，逐项比较价格、交期和服务条款。' },
  { id: 'demo-skill-incident-summary', name: '售后问题归纳', type: '技能', description: '归纳工单中的问题类型、影响范围和下一步处理建议。' },
  { id: 'demo-tool-unit-conversion', name: '工程单位换算', type: '工具', description: '将长度、面积、体积和质量换算为指定单位。' },
  { id: 'demo-tool-file-name-check', name: '交付文件命名检查', type: '工具', description: '按约定格式检查文件名，指出不符合规则的项。' },
  { id: 'demo-tool-table-deduplication', name: '台账重复项检查', type: '工具', description: '按选定字段标出台账中的重复行，并输出行号。' },
  { id: 'demo-mcp-project-search', name: '项目资料检索 MCP', type: 'MCP', connectionId: mcpConnectionId, description: '提供项目资料检索和文档摘要读取工具。' },
  { id: 'demo-mcp-procurement-ledger', name: '采购台账 MCP', type: 'MCP', connectionId: mcpConnectionId, description: '提供采购订单、供应商和到货状态的查询工具。' },
  { id: 'demo-mcp-process-standards', name: '工艺规范 MCP', type: 'MCP', connectionId: mcpConnectionId, description: '提供工艺条目检索、规范版本查询和引用读取工具。' },
  { id: 'demo-knowledge-process-guides', name: '装配工艺知识库', type: '知识', description: '收录装配工序说明、常用检验要求及工艺指令示例。' },
  { id: 'demo-knowledge-service-handbook', name: '售后服务手册', type: '知识', description: '收录常见故障、处理流程和交付沟通示例。' },
  { id: 'demo-knowledge-project-templates', name: '项目交付模板库', type: '知识', description: '收录交付清单、阶段验收和项目复盘模板。' },
  { id: 'demo-service-drawing-check', name: 'CAD 图纸校核服务', type: '可调用服务', connectionId: serviceConnectionId, description: '输入图纸和校核规则，返回图层、编号和交付规范的检查结果。' },
  { id: 'demo-service-bom-comparison', name: 'BOM 差异比对服务', type: '可调用服务', connectionId: serviceConnectionId, description: '输入两个版本的物料清单，返回新增、移除和数量变更项。' },
  { id: 'demo-service-quantity-estimate', name: '工程量计算服务', type: '可调用服务', connectionId: serviceConnectionId, description: '输入构件尺寸和计量规则，返回工程量及分项计算明细。' },
  { id: 'demo-service-document-ocr', name: '扫描文档识别服务', type: '可调用服务', connectionId: serviceConnectionId, description: '输入扫描件或照片，返回识别文本及表格字段。' },
  { id: 'demo-service-delivery-package', name: '交付包完整性校验服务', type: '可调用服务', connectionId: serviceConnectionId, description: '输入交付文件及应交清单，返回缺件、版本差异和核验明细。' },
]

const additionalResourceExamples: readonly ResourceExample[] = [
  { id: 'demo-model-table-analysis', name: 'Qwen3.6-35B-A3B', type: '模型', connectionId: modelConnectionId, description: '理解表格结构，辅助核对指标口径并解释数据变化。' },
  { id: 'demo-model-bilingual-document', name: 'GLM-5.2', type: '模型', connectionId: modelConnectionId, description: '辅助编写双语邮件、产品说明和交付文档。' },
  { id: 'demo-model-code-review', name: 'Kimi-K2.7-Code', type: '模型', connectionId: modelConnectionId, description: '理解代码和改动记录，整理待复核的问题与建议。' },
  { id: 'demo-skill-meeting-actions', name: '评审纪要整理', type: '技能', description: '整理评审结论，将待办拆分为责任人、截止时间和验收要求。' },
  { id: 'demo-skill-quality-summary', name: '质量异常复盘', type: '技能', description: '按现象、影响范围、复核结论和纠正措施整理复盘材料。' },
  { id: 'demo-skill-project-handover', name: '项目交接准备', type: '技能', description: '汇总未结事项、文档清单和接手人员需要核对的内容。' },
  { id: 'demo-tool-document-checksum', name: '交付文件校验码', type: '工具', description: '生成文件校验码，供交付双方核对文件版本。' },
  { id: 'demo-tool-ledger-columns', name: '台账字段核验', type: '工具', description: '检查表格是否包含必填列，并列出缺失字段。' },
  { id: 'demo-tool-date-interval', name: '项目日程差计算', type: '工具', description: '用起止日期计算日程间隔，辅助检查交付排期。' },
  { id: 'demo-mcp-quality-records', name: '质检记录 MCP', type: 'MCP', connectionId: mcpConnectionId, description: '提供质检批次检索和检验异常读取工具。' },
  { id: 'demo-mcp-document-versions', name: '文档版本 MCP', type: 'MCP', connectionId: mcpConnectionId, description: '提供文档版本查询和变更记录读取工具。' },
  { id: 'demo-mcp-service-tickets', name: '服务工单 MCP', type: 'MCP', connectionId: mcpConnectionId, description: '提供售后工单状态、处理进度和回访结果查询工具。' },
  { id: 'demo-knowledge-quality-manual', name: '质量检验手册', type: '知识', description: '收录来料检验、异常隔离和复核流程的说明。' },
  { id: 'demo-knowledge-purchasing-policies', name: '采购制度知识库', type: '知识', description: '收录供应商准入、报价复核和采购审批的常用规则。' },
  { id: 'demo-knowledge-project-casebook', name: '项目复盘案例库', type: '知识', description: '收录项目交付复盘、延期处理和整改跟进的演示案例。' },
]

const expandedModelExamples: readonly ResourceExample[] = [
  { id: 'demo-expanded-meeting-minutes', name: 'MiniMax-M3.1-Flash', type: '模型', connectionId: modelConnectionId, description: '识别会议中的讨论结论、行动项和责任人。' },
  { id: 'demo-expanded-specification-review', name: 'Kimi-K3', type: '模型', connectionId: modelConnectionId, description: '提炼规范条款和限制条件，标出需确认的差异。' },
  { id: 'demo-expanded-operations-assistant', name: 'MiniMax-M3', type: '模型', connectionId: modelConnectionId, description: '根据工作材料起草业务问答和操作说明。' },
]

const expandedDiscoveryExamples: Partial<Record<Resource['type'], readonly (readonly [id: string, name: string, description: string])[]>> = {
  技能: [
    ['delivery-triage', '交付异常分级', '按影响程度和紧急程度整理交付异常。'],
    ['review-comments', '评审意见归并', '将多轮评审意见按主题归并，标出仍待确认的项。'],
    ['process-instruction', '工序说明编写', '按输入材料、操作步骤和检验要求起草工序说明。'],
    ['drawing-review', '图纸会审准备', '整理会审资料、相互引用的图纸和待核对条目。'],
    ['deviation-report', '偏差单撰写', '梳理偏差现象、受影响范围和复核结论。'],
    ['ledger-definitions', '台账口径梳理', '整理来源不同的台账字段和统计口径。'],
    ['supplier-diligence', '供应商资料核对', '按准入清单梳理供应商资质和待补充材料。'],
    ['tender-brief', '招标要点提炼', '抽取公告中的资格条件、交付范围和截止日期。'],
    ['contract-milestones', '合同履约节点梳理', '整理合同约定的验收、交付及付款节点。'],
    ['customer-callback', '客户回访准备', '根据服务工单整理回访问题和需要确认的事项。'],
    ['site-service-record', '现场服务记录整理', '将维修和检验记录整理成可交接的工作说明。'],
    ['change-impact', '变更影响分析', '归纳变更对图纸、物料、排期和交付的影响。'],
    ['onboarding-handover', '岗位交接速览', '按职责、常用资料和待办事项整理入岗材料。'],
    ['delivery-notice', '交付通知撰写', '起草说明交付内容、验收方式和联系人信息的通知。'],
    ['iteration-demo', '迭代演示脚本', '整理演示情景、步骤和预期结果。'],
    ['data-quality-review', '数据质检复核', '按完整性、一致性和合理性整理质检问题。'],
    ['acceptance-report', '验收报告编写', '按验收范围、检查结果和遗留事项组织报告。'],
  ],
  工具: [
    ['csv-format', 'CSV 格式检查', '检查文件编码、分隔符和列数一致性。'],
    ['document-page-count', '文档页数统计', '汇总批量文档的页数和文件名称。'],
    ['bom-frequency', 'BOM 物料聚合', '按物料编码汇总出现次数及用量。'],
    ['amount-reconciliation', '金额合计核对', '核对明细合计和汇总栏是否一致。'],
    ['work-hours', '工时差异计算', '比较计划工时与实际工时，列出差异。'],
    ['tax-quote', '报价税额换算', '按输入税率计算含税价、未税价和税额。'],
    ['version-sort', '文档版本排序', '按版本号和归档日期排列文档。'],
    ['engineering-code', '工程编码校验', '按编码规则检查项目和构件编号。'],
    ['ledger-join', '台账关联比对', '用指定主键匹配两份台账并列出缺失项。'],
    ['image-size', '图片尺寸核对', '汇总图片分辨率并提示尺寸异常。'],
    ['dxf-layer-list', 'DXF 图层提取', '从图纸中提取图层名称和数量。'],
    ['dimension-tolerance', '尺寸容差检查', '比较测量值与指定容差范围。'],
    ['difference-filter', '明细差异过滤', '从比对结果中筛出达到给定阈值的条目。'],
    ['workday-counter', '工作日计算', '按指定日历计算两日期间的工作日。'],
    ['ocr-fields', '识别字段规整', '统一识别结果中的日期、数字和编号格式。'],
    ['table-mask', '表格字段脱敏', '按选定规则遮盖表格中的个人标识和联系方式。'],
    ['file-inventory', '文件目录清单导出', '整理文件名、版本和目录路径并导出清单。'],
  ],
  MCP: [
    ['simulation-jobs', '仿真任务 MCP', '查询仿真作业状态、计算批次和结果清单。'],
    ['material-master', '物料主数据 MCP', '查询物料编码、规格、单位和启停状态。'],
    ['supplier-credentials', '供应商资质 MCP', '读取供应商档案和资质有效期。'],
    ['contract-archive', '合同档案 MCP', '检索获授权的合同版本和归档条目。'],
    ['tender-notices', '招标公告 MCP', '检索招标公告、资格要求和公告变更。'],
    ['project-milestones', '项目里程碑 MCP', '读取项目关键节点及计划、实际日期。'],
    ['delivery-receipts', '交付签收 MCP', '查询签收记录、交付批次和待确认状态。'],
    ['equipment-inspection', '设备巡检 MCP', '读取巡检工单、记录和异常分类。'],
    ['engineering-changes', '工程变更 MCP', '查询变更状态及涉及的图纸和物料。'],
    ['standards-library', '企业标准 MCP', '检索企业标准目录和适用条款。'],
    ['stock-movements', '库存流水 MCP', '读取基于仓库和物料的出入库流水。'],
    ['price-history', '历史报价 MCP', '读取历史报价、供应商和有效期限。'],
    ['production-plans', '生产计划 MCP', '查询生产批次、工序排期和完成进度。'],
    ['drawing-index', '设计图纸索引 MCP', '检索图号、图纸版本和关联项目。'],
    ['meeting-archive', '会议档案 MCP', '查询相关项目的会议纪要及决议。'],
    ['site-photo-index', '现场照片索引 MCP', '查找已授权的现场照片条目和拍摄记录。'],
    ['acceptance-records', '验收记录 MCP', '查询阶段验收项目、结果和遗留事项。'],
  ],
  知识: [
    ['delivery-glossary', '设计交付术语库', '汇总设计、工艺和交付过程中常用术语。'],
    ['maintenance-guide', '设备维保知识库', '收录例行巡检、保养周期和维修记录规范。'],
    ['material-selection', '常用材料选型手册', '整理材料适用条件、常见规格及选型要点。'],
    ['drawing-standards', '图纸制图规范库', '收录图层、线型、标注和图纸编号规则。'],
    ['purchasing-contracts', '采购合同范本库', '收录常见采购条款和合同示例。'],
    ['callback-examples', '客户回访案例库', '收录回访提纲、典型问答和处理示例。'],
    ['tender-qualifications', '投标资格资料库', '整理常见资质要求及对应佐证材料。'],
    ['schedule-control', '项目进度管理手册', '收录里程碑管理、进度更新和延期复盘方法。'],
    ['ticket-priority', '工单分级指南', '说明服务工单的优先级及升级条件。'],
    ['site-work', '现场作业须知', '收录工地进场、设备检查和交接记录要求。'],
    ['quote-templates', '对外报价模板库', '汇总报价表、价格说明和交付范围模板。'],
    ['supplier-data', '供应商档案录入指南', '说明档案字段、资质附件及维护流程。'],
    ['cad-guide', 'CAD 作业知识库', '收录绘图界面、图层管理和格式转换的操作说明。'],
    ['sample-testing', '样品检验案例库', '整理样品检验记录、复核意见和整改示例。'],
    ['incoming-material', '来料异常处理指南', '介绍异常记录、隔离、复检和反馈流程。'],
    ['software-acceptance', '软件验收资料库', '收录验收场景、交付清单和结果记录模板。'],
    ['archive-policy', '企业档案管理制度', '整理文档分类、保存期限和归档权限要求。'],
  ],
}

type MyAssetDescription = Pick<Resource, 'name' | 'description'>
interface MyResourceExample {
  id: string
  type: Resource['type']
  connectionId?: string
  personal: MyAssetDescription
  shared: MyAssetDescription & { ownerId: (typeof sampleMembers)[number] }
  assigned: MyAssetDescription
}

const myResourceExamples: readonly MyResourceExample[] = [
  {
    id: 'model', type: '模型', connectionId: modelConnectionId,
    personal: { name: 'MiniMax-M3-MXFP8', description: '用于个人邮件、纪要和周报草稿。' },
    shared: { name: 'GLM-5.3-Flash', description: '用于梳理服务工单和客户反馈。', ownerId: 'zhou' },
    assigned: { name: 'Qwen3.8-27B', description: '汇总已授权项目文档的进度、风险和结论。' },
  },
  {
    id: 'skill', type: '技能',
    personal: { name: '个人待办提炼', description: '从当天的沟通纪要中提取个人下一步事项。' },
    shared: { name: '交付检查清单编写', description: '按约定顺序组织交付内容和检查项。', ownerId: 'lin' },
    assigned: { name: '周度项目回顾', description: '按里程碑和跟进事项整理项目周度回顾。' },
  },
  {
    id: 'tool', type: '工具',
    personal: { name: '个人表格汇总', description: '按选定列归并日常统计数据。' },
    shared: { name: '工单编号格式检查', description: '检查服务工单编号并标出格式异常。', ownerId: 'song' },
    assigned: { name: '交付明细编码检查', description: '核对交付台账中条目的必填编码。' },
  },
  {
    id: 'mcp', type: 'MCP', connectionId: mcpConnectionId,
    personal: { name: '个人资料目录 MCP', description: '查询已配置个人目录中的资料和文件清单。' },
    shared: { name: '项目协作目录 MCP', description: '查找获授权项目目录中的资料和交付记录。', ownerId: 'lin' },
    assigned: { name: '内部交付资料 MCP', description: '提供交付材料目录检索和清单读取工具。' },
  },
  {
    id: 'knowledge', type: '知识',
    personal: { name: '个人协作笔记', description: '收录会议模板、沟通步骤和常用参考资料。' },
    shared: { name: '服务复核知识卡片', description: '收录服务验收和回访中常见事项。', ownerId: 'zhou' },
    assigned: { name: '项目交付操作手册', description: '收录交付材料准备、复核和归档要求。' },
  },
]

const expandedMyResourceExamples: readonly MyResourceExample[] = [
  {
    id: 'skill-review', type: '技能',
    personal: { name: '本周事项复核', description: '检查个人待办的完成情况和跟进节点。' },
    shared: { name: '交付风险提示', description: '从协作记录里提炼交付风险和需协调事项。', ownerId: 'zhou' },
    assigned: { name: '阶段汇报整理', description: '将进展、问题和计划整理成阶段汇报。' },
  },
  {
    id: 'skill-document', type: '技能',
    personal: { name: '资料摘要草拟', description: '提取资料主题，形成简明的核对摘要。' },
    shared: { name: '复核结论编写', description: '按处理依据、问题和结论组织复核意见。', ownerId: 'song' },
    assigned: { name: '内部协作说明', description: '按企业模板说明各环节的协作分工。' },
  },
  {
    id: 'tool-files', type: '工具',
    personal: { name: '个人文件名整理', description: '为日常文件生成符合作业习惯的命名建议。' },
    shared: { name: '交付附件列表', description: '汇总交付附件的名称、数量和目录。', ownerId: 'lin' },
    assigned: { name: '归档目录检查', description: '核对提交材料是否使用指定归档目录。' },
  },
  {
    id: 'tool-tables', type: '工具',
    personal: { name: '常用日期格式换算', description: '把个人表格中的日期统一为约定格式。' },
    shared: { name: '报表行数核对', description: '检查多份表格有效数据行数的一致性。', ownerId: 'zhou' },
    assigned: { name: '单据编号提取', description: '从业务清单提取并汇总单据编号。' },
  },
  {
    id: 'mcp-collaboration', type: 'MCP', connectionId: mcpConnectionId,
    personal: { name: '个人任务清单 MCP', description: '从个人配置中查询待办和跟进状态。' },
    shared: { name: '交付协同 MCP', description: '查询共享交付清单和负责人。', ownerId: 'zhou' },
    assigned: { name: '团队工作计划 MCP', description: '查询获准查看的团队计划和里程碑。' },
  },
  {
    id: 'mcp-documents', type: 'MCP', connectionId: mcpConnectionId,
    personal: { name: '个人文档索引 MCP', description: '为个人配置的资料提供检索入口。' },
    shared: { name: '服务知识索引 MCP', description: '查询共享的服务案例和文档位置。', ownerId: 'song' },
    assigned: { name: '内部制度检索 MCP', description: '检索已授权查阅的制度和操作规范。' },
  },
  {
    id: 'knowledge-reference', type: '知识',
    personal: { name: '个人工作参考库', description: '收藏常用的工作要求、文档和参考示例。' },
    shared: { name: '团队复核经验库', description: '整理交付复核时发现的问题与处理案例。', ownerId: 'lin' },
    assigned: { name: '验收操作知识库', description: '收录验收材料、确认步骤和常见补件要求。' },
  },
  {
    id: 'knowledge-handover', type: '知识',
    personal: { name: '个人交接资料库', description: '保存日常交接的检查项和沟通记录。' },
    shared: { name: '文档协作知识卡', description: '收录成员共享的文档协作方法和版本约定。', ownerId: 'song' },
    assigned: { name: '企业资料检索指南', description: '说明资料分类、检索方式和引用要求。' },
  },
]

type WorkbenchExample = Pick<Workbench, 'id' | 'name' | 'description' | 'icon'> & {
  record: Omit<WorkbenchRecord, 'updatedAt' | 'status'>
}

const workbenchExamples: readonly WorkbenchExample[] = [
  {
    id: 'demo-workbench-delivery-checklist', name: '交付清单工作台', icon: 'clipboard-list',
    description: '集中核对交付材料、版本和验收状态。',
    record: { id: 'DEL-102', title: '机舱设计资料交付复核', category: '交付复核', detail: '校验图纸、物料清单和评审意见是否齐全，并确认版本。' },
  },
  {
    id: 'demo-workbench-ticket-review', name: '工单复核工作台', icon: 'list-checks',
    description: '检查待结案工单的处理记录和验收结论。',
    record: { id: 'SVC-208', title: '现场服务工单结案复核', category: '工单复核', detail: '核对现场处理记录、客户确认和备件交付情况。' },
  },
  {
    id: 'demo-workbench-material-reconciliation', name: '物料核对工作台', icon: 'package',
    description: '核对物料台账、供货清单和待处理差异。',
    record: { id: 'MAT-315', title: '试制批次物料差异核对', category: '物料差异', detail: '核对物料编号、计划数量及实际到货数量。' },
  },
]

const additionalWorkbenchExamples: readonly WorkbenchExample[] = [
  { id: 'demo-workbench-quality-followup', name: '质量整改工作台', icon: 'list-checks', description: '跟进质量异常、整改措施和复核结论。', record: { id: 'QF-012', title: '装配检验异常整改', category: '质量整改', detail: '核对异常明细、整改负责人和复检结果。' } },
  { id: 'demo-workbench-supplier-review', name: '供应商评审工作台', icon: 'clipboard-list', description: '核对供应商资料、报价和阶段评审结论。', record: { id: 'SUP-061', title: '辅材供应商评审', category: '供应商评审', detail: '核对资质、样品检验结果和报价有效期。' } },
  { id: 'demo-workbench-acceptance-review', name: '阶段验收工作台', icon: 'package', description: '记录验收材料、验收意见和补交事项。', record: { id: 'ACPT-108', title: '设计资料阶段验收', category: '阶段验收', detail: '复核图纸版本、审批记录和验收结论。' } },
]

const expandedWorkbenchExamples: readonly WorkbenchExample[] = [
  { id: 'demo-workbench-engineering-change', name: '工程变更复核工作台', icon: 'list-checks', description: '汇总变更条目、受影响资料和复核状态。', record: { id: 'EC-032', title: '材料替换变更复核', category: '工程变更', detail: '核对替换物料、受影响的图纸和交付变更记录。' } },
]

function makeMyResourceExamples(examples: readonly MyResourceExample[]): Resource[] {
  return examples.flatMap(({ id, type, connectionId, personal, shared, assigned }): Resource[] => {
    const { ownerId, ...sharedDetails } = shared
    return [
      { ...assigned, id: `demo-mine-assigned-${id}`, type, connectionId, scope: 'organization', ownerId: 'org', allowedUserIds: [...sampleMembers], status: '可用' },
      { ...sharedDetails, id: `demo-mine-shared-${id}`, type, connectionId, scope: 'shared', ownerId, allowedUserIds: sampleMembers.filter(memberId => memberId !== ownerId), status: '可用' },
      ...sampleMembers.map((memberId): Resource => ({
        ...personal, id: `demo-mine-personal-${id}-${memberId}`, type, scope: 'personal', ownerId: memberId, allowedUserIds: [], status: type === 'MCP' ? '未连接' : '可用',
      })),
    ]
  })
}

export function makeAssetDiscoverySamples(previousVersion = 0) {
  const openResourceExamples = [
    ...(previousVersion < 1 ? resourceExamples : []),
    ...(previousVersion < 2 ? additionalResourceExamples : []),
  ]
  // Some saved versions report the earlier upgrade without the expanded resources.
  if (previousVersion < 6) {
    for (const type of Object.keys(expandedDiscoveryExamples) as Resource['type'][]) {
      const examples = expandedDiscoveryExamples[type] ?? []
      openResourceExamples.push(...examples.map(([id, name, description]) => ({
        id: `demo-expanded-${id}`, type, name, description, connectionId: type === 'MCP' ? mcpConnectionId : undefined,
      })))
    }
  }
  if (previousVersion < 5) openResourceExamples.push(...expandedModelExamples)
  const resources: Resource[] = openResourceExamples.map(example => ({
    ...example, scope: 'organization', ownerId: 'org', allowedUserIds: [], status: '可用', discoverable: true,
  }))
  if (previousVersion < 2) resources.push(...makeMyResourceExamples(myResourceExamples))
  if (previousVersion < 6) resources.push(...makeMyResourceExamples(expandedMyResourceExamples))
  if (previousVersion < 5) resources.push({
    id: 'demo-mine-assigned-model-kimi', name: 'Kimi-K3.1-Pro', type: '模型',
    description: '组织分配的多模态模型演示配置。', connectionId: modelConnectionId,
    scope: 'organization', ownerId: 'org', allowedUserIds: [...sampleMembers], status: '可用',
  })
  const workbenches: Workbench[] = [
    ...(previousVersion < 1 ? workbenchExamples : []),
    ...(previousVersion < 2 ? additionalWorkbenchExamples : []),
    ...(previousVersion < 3 ? expandedWorkbenchExamples : []),
  ].map(({ record, ...example }) => ({
    ...example, status: 'active', allowedUserIds: [], discoverable: true, color: '#365a96',
    records: [{ ...record, status: '待处理', updatedAt: sampleDate }],
  }))
  const gatewayConnections: AdminConnection[] = [
    { id: modelConnectionId, name: '资产演示模型网关', type: '模型', endpoint: 'https://asset-models.example.com/v1', status: '正常', lastCheckedAt: sampleDate },
    { id: mcpConnectionId, name: '资产演示 MCP 网关', type: 'MCP', endpoint: 'https://asset-mcp.example.com/mcp', status: '正常', lastCheckedAt: sampleDate },
    { id: serviceConnectionId, name: '工程服务网关（演示）', type: '业务 API', endpoint: 'https://engineering-services.example.com/api', status: '正常', lastCheckedAt: sampleDate },
  ]
  const connectorExamples = discoveryConnectorExamples.filter(example => example.sampleVersion > previousVersion)
  const connections: AdminConnection[] = [
    ...(previousVersion < 1 ? gatewayConnections : []),
    ...connectorExamples.map(({ connectionId, connectionName, type, endpoint }): AdminConnection => ({
      id: connectionId, name: connectionName, type, endpoint, status: '正常', lastCheckedAt: sampleDate,
    })),
  ]
  const approvals = connectorExamples.filter(example => example.preapproved).flatMap(({ id, name }) =>
    ['zhou', 'song'].map((memberId): AssetAccessRequest => ({
      id: `demo-connector-approval-${id}-${memberId}`, asset: { id, kind: 'connector', type: '连接器', name }, memberId,
      purpose: '用于部门日常工作。', submittedAt: '2026-11-30T09:15:00+08:00', status: 'approved', reviewedAt: sampleDate, reviewerId: 'lin',
    })))
  return { resources, workbenches, connections, approvals }
}

const pendingRequestExamples = [
  ['zhou', 'resource', 'demo-model-long-document', '汇总客户合同与技术附件，逐项标出需要业务确认的条款。'],
  ['song', 'resource', 'demo-skill-incident-summary', '按产品、工单类型和处理进度整理本周售后问题。'],
  ['zhou', 'resource', 'demo-tool-file-name-check', '核对待交付文档的命名、版本和目录结构。'],
  ['song', 'resource', 'demo-mcp-process-standards', '查询返修工单涉及的装配标准和当前有效版本。'],
  ['zhou', 'resource', 'demo-knowledge-project-templates', '准备项目阶段验收清单和交付复盘模板。'],
  ['song', 'workbench', 'workbench-eid', '协助定位客户反馈的舱室设备和关联电气布置。'],
  ['zhou', 'connector', 'demo-connector-contract-archive', '按合同编号核对归档状态和最新签署版本。'],
  ['song', 'connector', 'demo-connector-ticket-alerts', '接收负责工单的待复核和结案提醒。'],
] as const

export function makePendingAssetRequests(
  resources: readonly Resource[], workbenches: readonly Workbench[], connections: readonly AdminConnection[],
): AssetAccessRequest[] {
  return pendingRequestExamples.flatMap(([memberId, kind, id, purpose], index) => {
    let asset: AssetAccessRequest['asset']
    if (kind === 'resource') {
      const item = resources.find(item => item.id === id)
      if (!item || item.scope !== 'organization' || item.status !== '可用'
        || !isAssetDiscoverable(item) || item.allowedUserIds.includes(memberId)
        || (item.connectionId && !connections.some(connection => connection.id === item.connectionId && connection.status === '正常'))) return []
      asset = { id, kind, type: item.type, name: item.name }
    } else if (kind === 'workbench') {
      const item = workbenches.find(item => item.id === id)
      if (!item || !defaultWorkbenchIds.has(id) || item.status !== 'active'
        || !isAssetDiscoverable(item) || item.allowedUserIds.includes(memberId)) return []
      asset = { id, kind, type: '工作台', name: item.name }
    } else {
      const item = discoveryConnectorExamples.find(item => item.id === id)
      if (!item || !connections.some(connection => connection.id === item.connectionId)) return []
      asset = { id, kind, type: '连接器', name: item.name }
    }
    return [{
      id: `sample-pending-${memberId}-${id}`,
      asset, memberId, purpose, submittedAt: `2026-11-30T${index < 3 ? '15' : '10'}:${String(55 - index * 5).padStart(2, '0')}:00+08:00`,
      status: 'pending',
    }]
  })
}
