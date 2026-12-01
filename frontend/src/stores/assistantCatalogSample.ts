import type { AdminUsageRecord } from './adminUsage'
import type { Assistant, PlatformState } from './platform'

const sampleVersion = 1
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

export function addAssistantCatalogSamples(state: PlatformState) {
  if (state.assistantCatalogSampleVersion >= sampleVersion) return false
  const activeMembers = new Set(state.users.filter(item => item.status !== 'disabled').map(item => item.id))
  const existingIds = new Set(state.assistants.map(item => item.id))
  const plugin = state.organizationPlugins.find(item => item.id === 'plugin-assistants')
  for (const { workbenchId, recentRuns: _recentRuns, ...sample } of examples) {
    if (existingIds.has(sample.id)) continue
    const allowedUserIds = sample.allowedUserIds?.filter(id => activeMembers.has(id)) ?? []
    const assistant: Assistant = {
      ...sample, scope: 'organization', userId: 'org', allowedUserIds,
      resourceIds: [...sample.resourceIds], availableVersions: sample.availableVersions && [...sample.availableVersions],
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

export function makeAssistantCatalogRunSamples(assistants: readonly Pick<Assistant, 'id' | 'allowedUserIds'>[], activeMembers: ReadonlySet<string>, modelIds: readonly string[], base: number): AdminUsageRecord[] {
  const modelId = modelIds.includes(model) ? model : undefined
  return examples.flatMap(({ id, recentRuns }) => {
    const assistant = assistants.find(item => item.id === id)
    const members = assistant?.allowedUserIds?.filter(member => activeMembers.has(member)) ?? []
    if (!recentRuns || !members.length) return []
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
