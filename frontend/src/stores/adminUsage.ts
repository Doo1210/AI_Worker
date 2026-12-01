import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { assistantCatalogSampleIds, makeAssistantCatalogRunSamples } from './assistantCatalogSample'
import type { Assistant } from './platform'

export type RunKind = 'assistant' | 'workbench'
export type MeteringState = 'not-called' | 'uncollected' | 'unpriced' | 'priced'

export interface AdminUsageRecord {
  id: string
  userId: string
  targetId: string
  kind: RunKind
  operation: string
  status: '成功' | '失败' | '处理中'
  at: number
  modelId?: string
  metering?: MeteringState
  inputTokens: number
  outputTokens: number
  priced: boolean
  source: '预置演示' | '原型操作'
  note?: string
}

export const isWorkbenchAccess = (record: AdminUsageRecord) => record.kind === 'workbench' && record.operation === '打开工作台'

export function meteringState(record: AdminUsageRecord): MeteringState {
  if (record.metering) return record.metering
  if (record.modelId && (record.priced || record.inputTokens > 0 || record.outputTokens > 0)) {
    return record.priced ? 'priced' : 'unpriced'
  }
  return isWorkbenchAccess(record) ? 'not-called' : 'uncollected'
}

export const hasMeasuredUsage = (record: AdminUsageRecord) => {
  const state = meteringState(record)
  return state === 'priced' || state === 'unpriced'
}

export const usageCost = (record: AdminUsageRecord) => meteringState(record) === 'priced'
  ? (record.inputTokens * 2 + record.outputTokens * 3) / 1_000_000 : 0
export const usagePeriods = [{ value: '24h', label: '近 24 小时' }, { value: '7d', label: '近 7 天' }, { value: '30d', label: '近 30 天' }] as const
export type UsagePeriod = (typeof usagePeriods)[number]['value']
export interface RunFilters {
  period?: string
  department?: string
  member?: string
  target?: string
  model?: string
  kind?: string
  status?: string
  operation?: string
  metering?: string
}

export function filterUsage(records: AdminUsageRecord[], filters: RunFilters, members: { id: string; departmentId?: string }[], end = Date.now()) {
  const start = end - ({ '24h': 1, '7d': 7, '30d': 30 }[filters.period ?? '7d'] ?? 7) * 86_400_000
  return records.filter(item => item.at >= start && item.at <= end
    && (!filters.department || members.some(member => member.id === item.userId && member.departmentId === filters.department))
    && (!filters.target || item.targetId === filters.target) && (!filters.model || item.modelId === filters.model)
    && (!filters.member || item.userId === filters.member)
    && (!filters.kind || item.kind === filters.kind) && (!filters.status || item.status === filters.status)
    && (!filters.operation || (isWorkbenchAccess(item) ? 'access' : 'operation') === filters.operation)
    && (!filters.metering || (filters.metering === 'measured' ? hasMeasuredUsage(item) : meteringState(item) === filters.metering)))
}

const key = 'ai-worker-admin-usage-v1'
const sampleVersion = 3
const workbenchOperations: Record<string, readonly string[]> = {
  'workbench-design': ['校核图纸要素', '生成图纸检查清单', '确认并保存图纸检查清单'],
  'workbench-cost': ['打开造价台账', '测算项目造价', '保存造价台账'],
  'workbench-tender': ['筛选招标机会', '生成机会评估', '保存机会复核意见'],
  'workbench-trade': ['更新货物明细', '完成装柜计算', '导出装箱单'],
  'workbench-project': ['更新项目任务', '生成项目工作梳理', '确认项目排期'],
  'workbench-design-studio': ['保存页面布局', '生成界面设计建议', '导出设计配置'],
  'workbench-ao': ['确认工序序列', '生成工序草稿', '导出工艺指令'],
  'workbench-eid': ['保存电气布局', '生成电气检查结果', '导出电气元件清单'],
  'workbench-coding': ['应用代码改动', '编程助理问答', '运行项目规则检查'],
}
export const useAdminUsageStore = defineStore('admin-usage', () => {
  let saved: { version?: number; records?: AdminUsageRecord[] } = {}
  try { saved = JSON.parse(localStorage.getItem(key) ?? '{}') } catch { /* Browser storage is optional. */ }
  const records = ref<AdminUsageRecord[]>(Array.isArray(saved.records) ? saved.records : [])
  const version = ref(saved.version ?? 0)
  function seed(members: { id: string; status?: string }[], assistants: Pick<Assistant, 'id' | 'allowedUserIds' | 'resourceIds'>[], workbenches: { id: string }[], modelIds: string[]) {
    if (version.value >= sampleVersion) return
    const base = Date.now()
    const activeMembers = members.filter(item => item.status !== 'disabled').slice(0, 8)
    const baselineAssistants = assistants.filter(item => !assistantCatalogSampleIds.has(item.id))
    const baselineModels = modelIds.slice(0, 4)
    const savedIds = new Set(records.value.map(item => item.id))
    const samples: AdminUsageRecord[] = []
    const baselineDays = version.value < 2 ? 30 : 0
    for (let daysAgo = 0; daysAgo < baselineDays; daysAgo += 1) {
      for (const [index, member] of activeMembers.entries()) {
        for (let slot = 0; slot < 10; slot += 1) {
          const kind = slot < 4 ? 'assistant' : 'workbench'
          const offset = daysAgo * 7 + index * 3 + slot
          const targets = kind === 'assistant' ? baselineAssistants : workbenches
          const target = targets[offset % targets.length]
          const id = `run-v2-${daysAgo}-${member.id}-${slot}`
          if (!target || savedIds.has(id)) continue
          const access = slot === 4 || slot === 7
          const actions = workbenchOperations[target.id] ?? ['保存业务配置', '生成业务检查结果', '导出业务结果']
          const actionIndex = slot > 4 ? (slot + daysAgo + index) % actions.length : 0
          const wantsModel = kind === 'assistant' || !access && actionIndex === 1
          const failed = !access && (daysAgo + index * 2 + slot) % 11 === 0
          const processing = daysAgo === 0 && index === 0 && (slot === 2 || slot === 8)
          const blocked = failed && (daysAgo + slot) % 2 === 0
          const modelId = wantsModel && !blocked ? baselineModels[(daysAgo + index + Math.floor(slot / 2)) % baselineModels.length] : undefined
          const metering: MeteringState = !wantsModel || blocked ? 'not-called'
            : !modelId || processing || offset % 9 === 0 ? 'uncollected'
            : offset % 5 === 0 ? 'unpriced' : 'priced'
          const measured = metering === 'priced' || metering === 'unpriced'
          samples.push({
            id, userId: member.id, targetId: target.id, kind,
            operation: kind === 'assistant' ? '助理请求' : access ? '打开工作台' : actions[actionIndex],
            status: processing ? '处理中' : failed ? '失败' : '成功',
            at: base - daysAgo * 86_400_000 - (index * 48 + slot * 13 + 5) * 60_000,
            modelId, metering, inputTokens: measured ? 490 + (offset % 23) * 137 : 0,
            outputTokens: measured && !failed ? 120 + (offset % 11) * 73 : 0,
            priced: metering === 'priced', source: '预置演示',
            note: processing ? '正在等待执行结果。' : blocked ? '执行前依赖检查未通过。' : failed
              ? (wantsModel ? '模型响应超时。' : '工作台未能保存业务结果。')
              : access ? '已打开工作台。' : wantsModel ? '处理完成。' : '业务操作完成。',
          })
        }
      }
    }
    const activeMemberIds = new Set(activeMembers.map(item => item.id))
    samples.push(...makeAssistantCatalogRunSamples(assistants, activeMemberIds, modelIds, base).filter(item => !savedIds.has(item.id)))
    records.value.push(...samples)
    version.value = sampleVersion
  }
  function record(draft: Omit<AdminUsageRecord, 'id' | 'at'>) {
    records.value.unshift({ ...draft, id: `run-${crypto.randomUUID()}`, at: Date.now() })
  }
  watch([records, version], () => {
    try { localStorage.setItem(key, JSON.stringify({ version: version.value, records: records.value })) } catch { /* Keep the current session usable. */ }
  }, { deep: true })
  return { records, seed, record }
})
