import type { AdminUsageRecord } from './adminUsage'
import type { Assistant, PlatformState } from './platform'

const sampleVersion = 2
const releaseTime = '2026-11-30T10:00:00+08:00'
const model = 'model-deepseek'

type AssistantSample = Omit<Assistant, 'scope' | 'userId'> & {
  workbenchId?: string
  recentRuns?: number
}

const examples: readonly AssistantSample[] = [
  {
    id: 'sample-assistant-project-delivery', name: '项目交付助理',
    description: '梳理交付材料、验收清单和待补事项。',
    instructions: '根据已授权的交付模板和成员提供的材料整理验收清单，标出缺项及责任人。',
    resourceIds: [model, 'demo-knowledge-project-templates', 'demo-skill-project-handover'],
    maintainerId: 'lin', publisherIds: ['lin'], allowedUserIds: ['lin', 'zhou'],
    workbenchId: 'demo-workbench-delivery-checklist', recentRuns: 27,
  },
  {
    id: 'sample-assistant-service-review', name: '售后工单复盘助理',
    description: '汇总服务工单，提炼高频问题、处置结果和待回访事项。',
    instructions: '依据成员授权的工单记录分类归纳问题，待核实的原因单列说明。',
    resourceIds: [model, 'demo-skill-incident-summary', 'demo-knowledge-service-handbook'],
    maintainerId: 'song', publisherIds: ['lin'], allowedUserIds: ['zhou', 'song'],
    workbenchId: 'demo-workbench-ticket-review', recentRuns: 21,
  },
  {
    id: 'sample-assistant-quality-review', name: '质量复核助理',
    description: '整理来料检验结果和异常处置意见，形成质检复核清单。',
    instructions: '逐项列出检验标准、实际结果和需要复核的差异。',
    resourceIds: [model, 'demo-knowledge-quality-manual', 'demo-mcp-quality-records'],
    maintainerId: 'song', publisherIds: ['lin', 'song'], allowedUserIds: ['lin', 'song'], recentRuns: 16,
  },
  {
    id: 'sample-assistant-cost-check', name: '工程造价复核助理',
    description: '核对工程量、单价口径和合计，标出需要确认的分项。',
    instructions: '保留台账原有计量单位与估算条件，逐项说明金额差异。',
    resourceIds: [model, 'tool-sheet', 'demo-tool-unit-conversion'],
    maintainerId: 'lin', publisherIds: ['lin'], allowedUserIds: ['lin'], recentRuns: 13,
  },
  {
    id: 'sample-assistant-project-weekly', name: '项目周会助理',
    description: '从周会材料提炼进展、风险、决议和下一周行动项。',
    instructions: '按项目列出已确认的决议、负责人和计划日期，缺少信息时标记待确认。',
    resourceIds: [model, 'skill-summary', 'demo-knowledge-project-casebook'],
    maintainerId: 'zhou', publisherIds: ['lin'], allowedUserIds: ['lin', 'zhou', 'song'],
    recentRuns: 10,
  },
  {
    id: 'sample-assistant-bilingual-reply', name: '双语交付沟通助理',
    description: '起草中英双语交付通知、验收说明和问题回复。',
    instructions: '保留编号、日期和专有名词，明确需要客户反馈的事项。',
    resourceIds: [model, 'demo-expanded-delivery-notice'],
    maintainerId: 'zhou', publisherIds: ['zhou'], allowedUserIds: ['zhou'], recentRuns: 7,
  },
  {
    id: 'sample-assistant-bom-diff', name: 'BOM 差异核对助理',
    description: '比对物料清单版本，汇总新增、移除和数量变化。',
    instructions: '用物料编码匹配明细，记录差异及对应版本。',
    resourceIds: [model, 'demo-service-bom-comparison'], maintainerId: 'lin', publisherIds: ['lin'],
    activeVersion: '1.0.0', availableVersions: ['1.0.0', '1.1.0'],
  },
  {
    id: 'sample-assistant-supplier-analysis', name: '供应商报价分析助理',
    description: '整理供应商报价、交期与服务条件，生成比对表。',
    instructions: '统一币种、税费和交付口径，标出无法直接比较的字段。',
    resourceIds: [model, 'demo-skill-procurement-comparison', 'demo-mcp-procurement-ledger'],
    maintainerId: 'song', publisherIds: ['lin'], allowedUserIds: ['song'], enabled: false,
    activeVersion: '1.2.0', availableVersions: ['1.0.0', '1.2.0'],
  },
  {
    id: 'sample-assistant-equipment-faq', name: '设备手册问答助理',
    description: '根据设备手册回答维护和操作问题，标出引用出处。',
    instructions: '仅根据授权手册回答，资料不足时说明需要补充的设备型号。',
    resourceIds: [model, 'demo-knowledge-service-handbook'],
    maintainerId: 'song', publisherIds: ['lin'], enabled: false,
  },
  {
    id: 'sample-assistant-contract-milestones', name: '合同履约助理',
    description: '整理交付、验收和付款节点，列出合同执行的待核对事项。',
    instructions: '提取合同条款中的明确节点和条件，保留条款编号。',
    resourceIds: [model, 'skill-summary'], maintainerId: 'lin', publisherIds: ['lin'],
    enabled: false, availableVersions: [],
  },
  {
    id: 'sample-assistant-process-instructions', name: '工艺指令编写助理',
    description: '按工序、质量要求和工艺规范整理指令草稿。',
    instructions: '保留工序依赖及关键检验点，未知参数交给工程人员确认。',
    resourceIds: [model, 'demo-knowledge-process-guides', 'demo-mcp-process-standards'],
    maintainerId: 'lin', publisherIds: ['lin'], enabled: false, availableVersions: [],
  },
  {
    id: 'sample-assistant-project-milestones', name: '项目里程碑核对助理',
    description: '核对项目系统中的交付排期与验收里程碑。',
    instructions: '按计划日期核对节点，标记阻塞原因和需要确认的调整。',
    resourceIds: [model, 'demo-mcp-project-search'], maintainerId: 'lin', publisherIds: ['lin'],
    connectionId: 'connection-business',
  },
]

export const assistantCatalogSampleIds = new Set(examples.map(item => item.id))

type SampleConfiguration = Pick<Assistant, 'instructions' | 'resourceIds'>

function configuration(role: string, steps: string, output: string, resourceIds: string[]): SampleConfiguration {
  return { instructions: `职责\n${role}\n\n工作步骤\n${steps}\n\n输出要求\n${output}`, resourceIds }
}

const configurations: Record<string, SampleConfiguration> = {
  'sample-assistant-project-delivery': configuration(
    '协助项目经理准备阶段验收，依据项目交付模板和本轮提供的材料核对交付范围。',
    '1. 识别项目编号、验收阶段和提交批次。\n2. 逐项比对应交清单，核对文件名与版本。\n3. 区分缺件、命名不符和需人工确认的文件。',
    '按「应交内容、实际文件、状态、跟进人」输出验收清单，并附模板或材料出处。责任人缺失时标记待认领。',
    ['demo-model-long-document', 'demo-skill-project-handover', 'demo-expanded-acceptance-report',
      'demo-tool-file-name-check', 'demo-tool-document-checksum', 'demo-knowledge-project-templates', 'demo-knowledge-project-casebook'],
  ),
  'sample-assistant-service-review': configuration(
    '协助售后主管复盘服务工单，识别重复问题与待回访事项。',
    '1. 以工单编号去重，按产品、故障分类和处理状态归并。\n2. 对照服务手册核对处理流程。\n3. 单列仍在处理、重开和缺少回访结果的工单。',
    '先给出复盘摘要，再按问题类型列出数量、代表工单及跟进建议。未经确认的原因标记为待查。',
    ['demo-expanded-operations-assistant', 'demo-skill-incident-summary', 'demo-expanded-customer-callback',
      'demo-tool-table-deduplication', 'demo-knowledge-service-handbook', 'demo-mcp-service-tickets'],
  ),
  'sample-assistant-quality-review': configuration(
    '协助质检员复核来料批次，整理测量结果与异常记录。',
    '1. 读取批次、供应商、抽样数和实测值。\n2. 对照适用的检验标准、单位与容差。\n3. 将超差、缺测和标准版本不一致的项目分开。',
    '逐项列出「检验项目、标准值、实测值、差异、记录出处」，给出复核建议，最终处置由质检人员确认。',
    ['demo-model-visual-document', 'demo-skill-quality-summary', 'demo-expanded-deviation-report',
      'demo-expanded-dimension-tolerance', 'demo-knowledge-quality-manual', 'demo-mcp-quality-records'],
  ),
  'sample-assistant-cost-check': configuration(
    '协助工程人员复核工程量和计价台账中的金额差异。',
    '1. 保留工程量、单价、税率及原始单位。\n2. 对有明确换算依据的明细统一单位。\n3. 核对分项金额与合计，标出缺少计量依据的行。',
    '输出差异台账，保留原始值、换算过程、差额和表格行号。估算值单独列示。',
    ['demo-model-engineering-reasoning', 'tool-sheet', 'demo-tool-unit-conversion', 'demo-expanded-amount-reconciliation'],
  ),
  'sample-assistant-project-weekly': configuration(
    '将项目例会纪要、进度表和本周问题整理为周报。',
    '1. 区分会上讨论、已确认决议与新风险。\n2. 对照上周行动项，补充完成情况与延期原因。\n3. 汇总下周行动项的责任人和截止日期。',
    '按「本周进展、决议、风险、下周行动」输出。责任人、日期或完成情况缺失时标记待确认。',
    ['demo-expanded-meeting-minutes', 'demo-skill-meeting-actions', 'skill-summary',
      'demo-knowledge-project-casebook', 'demo-knowledge-project-templates'],
  ),
  'sample-assistant-bilingual-reply': configuration(
    '为交付人员起草可供审核的中文和英文通知、验收说明及问题回复。',
    '1. 确认沟通对象、交付批次和需要回复的事项。\n2. 保留编号、产品名称和时区，检查两种语言的日期与承诺是否一致。',
    '先输出中文，再输出对应英文。两版均注明附件、回复时限和联系人，缺失信息用待确认标记。',
    ['demo-model-bilingual-document', 'demo-expanded-delivery-notice'],
  ),
  'sample-assistant-bom-diff': configuration(
    '协助物料工程师比对同一产品的两个 BOM 版本。',
    '1. 核对产品编号和新旧版本顺序。\n2. 按物料编码汇总用量。\n3. 标记新增、移除、数量或单位变化，并单列疑似替代件。',
    '输出差异类型、两版用量和对应行号。有多层引用时保留所在组件。',
    ['demo-model-table-analysis', 'demo-expanded-bom-frequency', 'demo-service-bom-comparison'],
  ),
  'sample-assistant-supplier-analysis': configuration(
    '协助采购员整理多个供应商的报价和交付条件。',
    '1. 核对规格、有效期、起订量和币种。\n2. 按提供的税率统一报价口径，保留原始值。\n3. 汇总价格、交期、付款和售后条款的差异。',
    '提供逐项比价表及待澄清事项。注明报价出处、日期及使用的换算依据。',
    ['demo-model-table-analysis', 'demo-skill-procurement-comparison', 'demo-expanded-supplier-diligence',
      'demo-expanded-tax-quote', 'demo-knowledge-purchasing-policies', 'demo-mcp-procurement-ledger'],
  ),
  'sample-assistant-equipment-faq': configuration(
    '从已授权的设备手册和售后服务手册中查找操作及维护说明。',
    '1. 先确认设备型号、版本和现象。\n2. 找到适用的手册条款。\n3. 手册覆盖不足或版本不明时，列出需要补充的资料。',
    '按「适用型号、答复、手册章节」输出。涉及停机或拆装的操作提示人员遵循设备安全规程。',
    ['demo-expanded-operations-assistant', 'demo-knowledge-service-handbook'],
  ),
  'sample-assistant-contract-milestones': configuration(
    '根据获授权的合同正文与补充协议，梳理履约时间表。',
    '1. 提取交付、验收、开票和付款节点。\n2. 记录节点的责任方、触发条件和所需凭证。\n3. 检查正文与补充协议有无冲突。',
    '按节点给出条款引用、责任方、日期和待核对事项。相对期限缺少起算日时保留原条款表述。',
    ['demo-model-long-document', 'demo-expanded-contract-milestones', 'demo-expanded-workday-counter',
      'demo-expanded-contract-archive'],
  ),
  'sample-assistant-process-instructions': configuration(
    '根据装配工艺规范和工程师提供的输入，起草工序说明。',
    '1. 确认产品型号、工序与适用规范版本。\n2. 依次整理前置条件、操作步骤、检验点和记录要求。\n3. 将未明确的公差、扭矩等参数列为待确认。',
    '为每道工序保留规范出处和验收条件，草稿由工程人员复核后使用。',
    ['demo-expanded-specification-review', 'demo-expanded-process-instruction', 'demo-expanded-dimension-tolerance',
      'demo-knowledge-process-guides', 'demo-mcp-process-standards'],
  ),
  'sample-assistant-project-milestones': configuration(
    '核对项目系统中的交付排期、验收要求和实际进展。',
    '1. 按项目编号匹配计划与实际节点。\n2. 计算延期天数，列出阻塞和依赖事项。\n3. 对照交付模板检查里程碑所需材料。',
    '以「计划日期、实际日期、差异、阻塞、跟进人」输出清单，缺失数据标记待核对。',
    ['demo-model-table-analysis', 'demo-skill-project-handover', 'demo-tool-date-interval',
      'demo-knowledge-project-templates', 'demo-mcp-project-search', 'demo-expanded-project-milestones'],
  ),
}

function enrichSampleConfiguration(saved: SampleConfiguration, baseline: SampleConfiguration, next: SampleConfiguration) {
  if (saved.instructions === baseline.instructions) saved.instructions = next.instructions
  if (saved.resourceIds.length === baseline.resourceIds.length && saved.resourceIds.every((id, index) => id === baseline.resourceIds[index])) {
    saved.resourceIds = [...next.resourceIds]
  }
}

export function addAssistantCatalogSamples(state: PlatformState) {
  if (state.assistantCatalogSampleVersion >= sampleVersion) return false
  const activeMembers = new Set(state.users.filter(item => item.status !== 'disabled').map(item => item.id))
  const existing = new Map(state.assistants.map(item => [item.id, item]))
  const plugin = state.organizationPlugins.find(item => item.id === 'plugin-assistants')
  for (const { workbenchId, recentRuns: _recentRuns, ...sample } of examples) {
    const config = configurations[sample.id]!
    const saved = existing.get(sample.id)
    if (saved?.scope === 'organization') {
      enrichSampleConfiguration(saved, sample, config)
      for (const version of sample.availableVersions ?? ['1.0.0']) {
        const snapshot = saved.versionSnapshots?.[version]
        if (snapshot) enrichSampleConfiguration(snapshot, sample, config)
      }
    }
    if (saved || state.assistantCatalogSampleVersion >= 1) continue
    const allowedUserIds = sample.allowedUserIds?.filter(id => activeMembers.has(id)) ?? []
    const assistant: Assistant = {
      ...sample, scope: 'organization', userId: 'org', allowedUserIds, instructions: config.instructions,
      resourceIds: [...config.resourceIds], availableVersions: sample.availableVersions && [...sample.availableVersions],
      maintainerId: sample.maintainerId && activeMembers.has(sample.maintainerId) ? sample.maintainerId : undefined,
      publisherIds: sample.publisherIds?.filter(id => activeMembers.has(id)),
    }
    const publisher = state.users.find(member => member.id === assistant.publisherIds?.[0])
    if (assistant.activeVersion && publisher) {
      assistant.releases = [{ version: assistant.activeVersion, at: releaseTime, actor: publisher.name, notes: '发布组织配置。' }]
    }
    state.assistants.push(assistant)
    for (const id of allowedUserIds) {
      const grants = state.organizationDirectGrants[id]
      if (Array.isArray(grants) && !grants.includes(assistant.id)) grants.push(assistant.id)
    }
    if (plugin && !plugin.capabilityIds.includes(assistant.id)) plugin.capabilityIds.push(assistant.id)
    const workbench = workbenchId ? state.workbenches.find(item => item.id === workbenchId) : undefined
    if (workbench && workbench.pairedAssistantId === undefined) workbench.pairedAssistantId = assistant.id
  }
  state.assistantCatalogSampleVersion = sampleVersion
  return true
}

export function makeAssistantCatalogRunSamples(assistants: readonly Pick<Assistant, 'id' | 'allowedUserIds' | 'resourceIds'>[], activeMembers: ReadonlySet<string>, modelIds: readonly string[], base: number): AdminUsageRecord[] {
  return examples.flatMap(({ id, recentRuns }) => {
    const assistant = assistants.find(item => item.id === id)
    const members = assistant?.allowedUserIds?.filter(member => activeMembers.has(member)) ?? []
    if (!recentRuns || !members.length) return []
    const modelId = assistant?.resourceIds.find(id => modelIds.includes(id))
    return Array.from({ length: recentRuns }, (_, index): AdminUsageRecord => {
      const failed = index === 5
      const priced = !!modelId && index % 6 !== 4
      return {
        id: `run-catalog-${id}-${index}`, userId: members[index % members.length]!, targetId: id,
        kind: 'assistant', operation: '助理请求', status: failed ? '失败' : '成功',
        at: base - (Math.floor(index * 6 / recentRuns) * 1440 + 20 + index * 13) * 60_000,
        modelId, priced, metering: !modelId ? 'uncollected' : priced ? 'priced' : 'unpriced',
        inputTokens: modelId ? 420 + index * 39 : 0,
        outputTokens: modelId && !failed ? 90 + index * 17 : 0,
        source: '预置演示', note: failed ? '模型响应超时。' : '处理完成。',
      }
    })
  })
}
