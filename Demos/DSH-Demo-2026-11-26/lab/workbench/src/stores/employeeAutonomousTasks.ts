import { computed, ref } from 'vue'
import { defineStore, storeToRefs } from 'pinia'
import { api } from '../backend'

// 自主任务（S4）：规则与运行记录都来自企业服务 /api/org/automations（网关按会话转发）。
// 运行状态语义：submitted = 已交办、待人工复核；accepted / rejected = 复核结果；
// failed = 交办失败（例如员工不可见），失败原因在 error。服务端没有进度百分比：
// 运行是异步交办，前端只展示状态、触发说明和结果，不再用 setTimeout 推进进度。
export type AutomationKind = 'schedule' | 'record'
export type AutomationTrigger = 'schedule' | 'record' | 'manual'
export type AutomationRunStatus = 'submitted' | 'accepted' | 'rejected' | 'failed'
export type AutomationDecision = 'accept' | 'reject'

export interface AutomationRule {
  id: string
  name: string
  kind: AutomationKind
  intervalSeconds?: number
  keyword?: string
  employeeId: string
  request: string
  deliverable: string
  enabled: boolean
  ownerId: string
  lastRunAt: string | null
  createdAt: string
}

export interface AutomationRun {
  id: string
  ruleId: string
  ruleName: string
  employeeId: string
  status: AutomationRunStatus
  triggeredBy: AutomationTrigger
  detail: string
  taskId: string | null
  createdAt: string
  reviewedAt: string | null
  review: string | null
  error?: string
}

// 新建/编辑规则的请求体：与服务端 POST /api/org/automations/rules 的字段一致。
// 负责人由服务端按会话写入，前端不再选择。
export interface AutomationRuleDraft {
  name: string
  employeeId: string
  kind: AutomationKind
  intervalSeconds?: number
  keyword?: string
  request: string
  deliverable?: string
  enabled?: boolean
}

export const automationKindLabels: Record<AutomationKind, string> = {
  schedule: '定时触发',
  record: '记录变更',
}

export const automationTriggerLabels: Record<AutomationTrigger, string> = {
  schedule: '定时触发',
  record: '记录变更',
  manual: '手动触发',
}

// 运行状态文案：待复核 / 已通过 / 已驳回 / 交办失败。
export const automationRunStatusLabels: Record<AutomationRunStatus, string> = {
  submitted: '待复核',
  accepted: '已通过',
  rejected: '已驳回',
  failed: '交办失败',
}

// 列表分组顺序与 Element Plus 标签配色。
export const automationRunStatusOrder: readonly AutomationRunStatus[] = ['submitted', 'accepted', 'rejected', 'failed']

export const automationRunStatusTones = {
  submitted: 'warning',
  accepted: 'success',
  rejected: 'info',
  failed: 'danger',
} as const satisfies Record<AutomationRunStatus, 'success' | 'info' | 'warning' | 'danger'>

function byRecentCreated<T extends { createdAt: string }>(left: T, right: T) {
  return Date.parse(right.createdAt) - Date.parse(left.createdAt)
}

export function rulesOfEmployee(rules: readonly AutomationRule[], employeeId: string) {
  return rules.filter(rule => rule.employeeId === employeeId)
}

export function runsOfEmployee(runs: readonly AutomationRun[], employeeId: string) {
  return runs.filter(run => run.employeeId === employeeId)
}

// 按状态分组（待复核 / 已通过 / 已驳回 / 交办失败），空分组不展示。
export function groupRunsByStatus(runs: readonly AutomationRun[]) {
  return automationRunStatusOrder
    .map(status => ({
      status,
      label: automationRunStatusLabels[status],
      tone: automationRunStatusTones[status],
      runs: runs.filter(run => run.status === status),
    }))
    .filter(group => group.runs.length > 0)
}

// 纯匹配辅助：记录变更类规则按关键词匹配事件描述（关键词留空表示匹配任意记录变更）。
// 服务端的记录事件由业务域推送（/internal/domain-event），这里只用于本地展示与模拟场景。
export function matchingEnabledRules(
  rules: readonly AutomationRule[],
  employeeId: string,
  kind: AutomationKind,
  description: string,
) {
  const text = description.toLocaleLowerCase()
  return rules.filter(rule => rule.employeeId === employeeId && rule.enabled && rule.kind === kind
    && (!rule.keyword || text.includes(rule.keyword.toLocaleLowerCase())))
}

function failureMessage(cause: unknown) {
  return cause instanceof Error && cause.message ? cause.message : '请求失败，请稍后重试'
}

const useAutonomousTaskStore = defineStore('employee-autonomous-tasks', () => {
  const rules = ref<AutomationRule[]>([])
  const runs = ref<AutomationRun[]>([])
  const loading = ref(false)
  const error = ref('')

  function replaceRules(next: readonly AutomationRule[]) {
    rules.value = [...next].sort(byRecentCreated)
  }

  function replaceRuns(next: readonly AutomationRun[]) {
    runs.value = [...next].sort(byRecentCreated)
  }

  function upsertRule(rule: AutomationRule) {
    rules.value = [rule, ...rules.value.filter(row => row.id !== rule.id)].sort(byRecentCreated)
  }

  function upsertRun(run: AutomationRun) {
    runs.value = [run, ...runs.value.filter(row => row.id !== run.id)].sort(byRecentCreated)
  }

  async function fetchAll() {
    const data = await api<{ rules?: AutomationRule[]; runs?: AutomationRun[] }>('/api/org/automations')
    replaceRules(data.rules ?? [])
    replaceRuns(data.runs ?? [])
    error.value = ''
    return data
  }

  // 进入页面时加载全量规则与运行记录；失败时把后端 message 留在 error，由页面提示。
  async function loadAutomations() {
    loading.value = true
    try {
      return await fetchAll()
    } catch (cause) {
      error.value = failureMessage(cause)
      throw cause
    } finally {
      loading.value = false
    }
  }

  // 写成功后先用返回值更新本地数组（界面立即生效），再静默拉一次全量。
  // 交办在服务端异步进行，手动触发后稍后再拉一次，拿回任务 ID 或失败原因。
  function refreshQuietly(delayMs = 0) {
    const reload = () => {
      void fetchAll().catch(() => {
        // 静默刷新失败时保留当前数据，用户可从页面手动刷新。
      })
    }
    if (delayMs > 0) window.setTimeout(reload, delayMs)
    else reload()
  }

  async function saveRule(draft: AutomationRuleDraft, id?: string) {
    const path = id
      ? `/api/org/automations/rules/${encodeURIComponent(id)}`
      : '/api/org/automations/rules'
    const saved = await api<AutomationRule>(path, draft)
    upsertRule(saved)
    refreshQuietly()
    return saved
  }

  // 启停只提交 enabled 字段，服务端按部分更新合并其余字段。
  async function setRuleEnabled(id: string, enabled: boolean) {
    const saved = await api<AutomationRule>(`/api/org/automations/rules/${encodeURIComponent(id)}`, { enabled })
    upsertRule(saved)
    refreshQuietly()
    return saved
  }

  async function deleteRule(id: string) {
    await api<{ ok: boolean }>(`/api/org/automations/rules/${encodeURIComponent(id)}`, undefined, 'DELETE')
    rules.value = rules.value.filter(rule => rule.id !== id)
    refreshQuietly()
  }

  // 手动触发：服务端只允许规则负责人调用，返回值是一条 submitted 的运行记录。
  async function runRule(id: string) {
    const run = await api<AutomationRun>(`/api/org/automations/rules/${encodeURIComponent(id)}/run`, undefined, 'POST')
    upsertRun(run)
    refreshQuietly(2500)
    return run
  }

  // 人工复核：accept / reject，可附备注；只有 submitted 状态可复核（否则 409 RUN_NOT_REVIEWABLE）。
  async function reviewRun(id: string, decision: AutomationDecision, note?: string) {
    const reviewed = await api<AutomationRun>(`/api/org/automations/runs/${encodeURIComponent(id)}/review`, {
      decision,
      ...(note?.trim() ? { note: note.trim() } : {}),
    })
    upsertRun(reviewed)
    refreshQuietly()
    return reviewed
  }

  // 本地场景模拟仍需要按事件找规则（例如图纸发布），继续复用同一份服务端规则数据。
  function matchingRules(employeeId: string, kind: AutomationKind, description: string) {
    return matchingEnabledRules(rules.value, employeeId, kind, description)
  }

  const pendingRuns = computed(() => runs.value.filter(run => run.status === 'submitted'))

  return {
    rules,
    runs,
    loading,
    error,
    pendingRuns,
    loadAutomations,
    saveRule,
    setRuleEnabled,
    deleteRule,
    runRule,
    reviewRun,
    matchingRules,
  }
})

export function useEmployeeAutonomousTasks() {
  const store = useAutonomousTaskStore()
  const { rules, runs, loading, error, pendingRuns } = storeToRefs(store)
  return {
    rules,
    runs,
    loading,
    error,
    pendingRuns,
    loadAutomations: store.loadAutomations,
    saveRule: store.saveRule,
    setRuleEnabled: store.setRuleEnabled,
    deleteRule: store.deleteRule,
    runRule: store.runRule,
    reviewRun: store.reviewRun,
    matchingRules: store.matchingRules,
  }
}
