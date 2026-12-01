<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElInputNumber, ElMessage, ElMessageBox, ElSwitch } from 'element-plus'
import { Play, Plus } from 'lucide-vue-next'
import {
  automationKindLabels,
  automationRunStatusLabels,
  automationRunStatusTones,
  automationTriggerLabels,
  rulesOfEmployee,
  runsOfEmployee,
  useEmployeeAutonomousTasks,
  type AutomationKind,
  type AutomationRun,
  type AutomationRule,
} from '@/stores/employeeAutonomousTasks'
import { usePlatformStore } from '@/stores/platform'

// 员工配置页的自动化区块：规则与运行记录都走服务端 /api/org/automations。
// mode=rules 管理规则（新建/编辑/启停/手动运行/删除），mode=runs 查看并复核该员工的运行记录。
const props = defineProps<{ employeeId: string; mode: 'rules' | 'runs' }>()
const emit = defineEmits<{ ran: [] }>()
const platform = usePlatformStore()
const { rules, runs, loadAutomations, saveRule, setRuleEnabled, deleteRule, runRule, reviewRun } = useEmployeeAutonomousTasks()
const employeeRules = computed(() => rulesOfEmployee(rules.value, props.employeeId))
const employeeRuns = computed(() => runsOfEmployee(runs.value, props.employeeId))

const loading = ref(false)
const panelError = ref('')
const saving = ref(false)
const busyRuleId = ref('')
const editingId = ref<string>()
const formFeedback = ref('')
const formOpen = computed({
  get: () => editingId.value !== undefined,
  set: (open: boolean) => { if (!open) closeForm() },
})
const ruleDraft = reactive({
  name: '',
  kind: 'schedule' as AutomationKind,
  intervalSeconds: 60,
  keyword: '',
  request: '',
  deliverable: '',
  enabled: true,
})

const selectedRunId = ref('')
const selectedRun = computed(() => employeeRuns.value.find(run => run.id === selectedRunId.value))
const runDetailOpen = computed({
  get: () => Boolean(selectedRun.value),
  set: (open) => { if (!open) selectedRunId.value = '' },
})
const reviewNote = ref('')
const reviewing = ref(false)

function errorMessage(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

async function load() {
  loading.value = true
  panelError.value = ''
  try {
    await loadAutomations()
  } catch (cause) {
    panelError.value = errorMessage(cause, '自动化规则加载失败')
  } finally {
    loading.value = false
  }
}

onMounted(() => { void load() })

watch(() => props.employeeId, () => {
  closeForm()
  selectedRunId.value = ''
})

function memberName(id: string) {
  return platform.users.find(member => member.id === id)?.name ?? id
}

function kindSummary(rule: AutomationRule) {
  return rule.kind === 'schedule'
    ? `${automationKindLabels.schedule} · 每 ${rule.intervalSeconds ?? 60} 秒`
    : `${automationKindLabels.record} · 关键词：${rule.keyword || '任意记录变更'}`
}

function openForm(rule?: AutomationRule) {
  Object.assign(ruleDraft, {
    name: rule?.name ?? '',
    kind: rule?.kind ?? 'schedule',
    intervalSeconds: rule?.intervalSeconds ?? 60,
    keyword: rule?.keyword ?? '',
    request: rule?.request ?? '',
    deliverable: rule?.deliverable ?? '',
    enabled: rule?.enabled ?? true,
  })
  formFeedback.value = ''
  editingId.value = rule?.id ?? ''
}

function closeForm() {
  editingId.value = undefined
  formFeedback.value = ''
}

// 提交前做与服务端一致的本地校验（名称 ≤40、任务要求 ≤2000、交付说明 ≤200、定时间隔 10–86400 秒）。
// 服务端仍会再校验一次，400 INVALID_* 的 message 由 ElMessage 原样提示。
async function submitRule() {
  const name = ruleDraft.name.trim()
  const request = ruleDraft.request.trim()
  const intervalSeconds = Number(ruleDraft.intervalSeconds)
  const keyword = ruleDraft.keyword.trim()
  if (!name) {
    formFeedback.value = '请填写规则名称。'
    return
  }
  if (name.length > 40) {
    formFeedback.value = '规则名称不超过 40 字。'
    return
  }
  if (!request) {
    formFeedback.value = '请填写任务要求。'
    return
  }
  if (request.length > 2000) {
    formFeedback.value = '任务要求不超过 2000 字。'
    return
  }
  if (ruleDraft.deliverable.trim().length > 200) {
    formFeedback.value = '期望交付不超过 200 字。'
    return
  }
  if (ruleDraft.kind === 'schedule' && (!Number.isInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 86400)) {
    formFeedback.value = '定时间隔为 10 秒到 24 小时（86400 秒）。'
    return
  }
  if (ruleDraft.kind === 'record' && keyword.length > 40) {
    formFeedback.value = '关键词不超过 40 字。'
    return
  }
  if (saving.value) return
  saving.value = true
  try {
    await saveRule({
      name,
      employeeId: props.employeeId,
      kind: ruleDraft.kind,
      ...(ruleDraft.kind === 'schedule' ? { intervalSeconds } : { keyword }),
      request,
      deliverable: ruleDraft.deliverable.trim(),
      enabled: ruleDraft.enabled,
    }, editingId.value || undefined)
    ElMessage.success(editingId.value ? '规则已保存' : '规则已创建')
    closeForm()
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '规则保存失败'))
  } finally {
    saving.value = false
  }
}

async function toggleRule(rule: AutomationRule) {
  if (busyRuleId.value) return
  busyRuleId.value = rule.id
  try {
    const saved = await setRuleEnabled(rule.id, !rule.enabled)
    ElMessage.success(saved.enabled ? '规则已启用' : '规则已停用')
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '规则状态未能保存'))
  } finally {
    busyRuleId.value = ''
  }
}

// 手动运行只允许规则负责人调用：管理员能看到别人的规则，但手动触发会返回 404。
// 触发后服务端异步交办，运行记录先以「待复核」出现，任务 ID 稍后回填。
async function runNow(rule: AutomationRule) {
  if (busyRuleId.value) return
  busyRuleId.value = rule.id
  try {
    await runRule(rule.id)
    ElMessage.success('已手动触发，运行记录已创建')
    emit('ran')
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '手动触发失败'))
  } finally {
    busyRuleId.value = ''
  }
}

async function removeRule(rule: AutomationRule) {
  try {
    await ElMessageBox.confirm(`删除规则「${rule.name}」？已产生的运行记录会保留。`, '删除规则', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
  } catch {
    return
  }
  if (busyRuleId.value) return
  busyRuleId.value = rule.id
  try {
    await deleteRule(rule.id)
    ElMessage.success('规则已删除')
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '规则删除失败'))
  } finally {
    busyRuleId.value = ''
  }
}

function openRun(run: AutomationRun) {
  reviewNote.value = ''
  selectedRunId.value = run.id
}

async function submitReview(decision: 'accept' | 'reject') {
  const run = selectedRun.value
  if (!run || run.status !== 'submitted' || reviewing.value) return
  reviewing.value = true
  try {
    await reviewRun(run.id, decision, reviewNote.value)
    reviewNote.value = ''
    ElMessage.success(decision === 'accept' ? '已通过复核' : '已驳回运行结果')
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '复核失败'))
  } finally {
    reviewing.value = false
  }
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function formatDate(value: string | null) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date)
}

function taskIdText(run: AutomationRun) {
  if (run.taskId) return run.taskId
  return run.status === 'failed' ? '未生成' : '生成中'
}
</script>

<template>
  <section class="automation-panel" :aria-label="mode === 'rules' ? '自动化规则' : '自动化运行记录'">
    <p v-if="panelError" class="form-feedback" role="alert">{{ panelError }}</p>

    <template v-if="mode === 'rules'">
      <div class="automation-toolbar">
        <el-button type="primary" :icon="Plus" :loading="loading" @click="openForm()">新建规则</el-button>
      </div>
      <ul v-if="employeeRules.length" class="automation-list" aria-label="自动化规则列表">
        <li v-for="rule in employeeRules" :key="rule.id" class="automation-card">
          <div class="automation-card-heading">
            <h3>{{ rule.name }}</h3>
            <el-tag size="small" :type="rule.enabled ? 'success' : 'info'">{{ rule.enabled ? '已启用' : '已停用' }}</el-tag>
          </div>
          <dl class="automation-fields rule-fields">
            <div><dt>触发方式</dt><dd>{{ kindSummary(rule) }}</dd></div>
            <div><dt>任务要求</dt><dd>{{ rule.request }}</dd></div>
            <div><dt>期望交付</dt><dd>{{ rule.deliverable || '未填写' }}</dd></div>
            <div><dt>规则负责人</dt><dd>{{ memberName(rule.ownerId) }}</dd></div>
            <div><dt>最近运行</dt><dd>{{ rule.lastRunAt ? formatDate(rule.lastRunAt) : '尚未运行' }}</dd></div>
          </dl>
          <div class="automation-actions">
            <el-button size="small" :disabled="busyRuleId === rule.id" @click="openForm(rule)">编辑</el-button>
            <el-button size="small" :loading="busyRuleId === rule.id" @click="toggleRule(rule)">{{ rule.enabled ? '停用' : '启用' }}</el-button>
            <el-button v-if="rule.ownerId === platform.currentUser.id" size="small" :icon="Play"
              :loading="busyRuleId === rule.id" @click="runNow(rule)">手动运行</el-button>
            <el-button size="small" type="danger" plain :disabled="busyRuleId === rule.id" @click="removeRule(rule)">删除</el-button>
          </div>
        </li>
      </ul>
      <el-empty v-else description="暂无自动化规则" :image-size="70" />

      <el-dialog v-model="formOpen" :title="editingId ? '编辑规则' : '新建规则'" width="min(520px, calc(100vw - 26px))" append-to-body>
        <el-form class="automation-form" label-position="top" @submit.prevent="submitRule">
          <el-form-item label="规则名称" required>
            <el-input v-model="ruleDraft.name" maxlength="40" show-word-limit placeholder="例如 造价日报" />
          </el-form-item>
          <el-form-item label="触发方式" required>
            <el-select v-model="ruleDraft.kind" aria-label="触发方式">
              <el-option v-for="(label, kind) in automationKindLabels" :key="kind" :value="kind" :label="label" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="ruleDraft.kind === 'schedule'" label="定时间隔（秒）" required>
            <ElInputNumber v-model="ruleDraft.intervalSeconds" :min="10" :max="86400" :step="10" step-strictly
              aria-label="定时间隔（秒）" />
            <span class="form-hint">10 秒到 86400 秒（24 小时）。</span>
          </el-form-item>
          <el-form-item v-else label="记录变更关键词">
            <el-input v-model="ruleDraft.keyword" maxlength="40" placeholder="留空时匹配任意记录变更" />
          </el-form-item>
          <el-form-item label="任务要求" required>
            <el-input v-model="ruleDraft.request" type="textarea" :rows="4" maxlength="2000" show-word-limit
              placeholder="交办给员工的具体要求，例如 汇总今天的造价记录并给出异常提示" />
          </el-form-item>
          <el-form-item label="期望交付">
            <el-input v-model="ruleDraft.deliverable" maxlength="200" placeholder="例如 每日造价日报（Markdown）" />
          </el-form-item>
          <el-form-item label="保存后启用">
            <ElSwitch v-model="ruleDraft.enabled" aria-label="保存后启用" />
          </el-form-item>
          <p v-if="formFeedback" class="form-feedback" role="alert">{{ formFeedback }}</p>
          <div class="automation-actions">
            <el-button @click="closeForm">取消</el-button>
            <el-button native-type="submit" type="primary" :loading="saving">保存规则</el-button>
          </div>
        </el-form>
      </el-dialog>
    </template>

    <template v-else>
      <ul v-if="employeeRuns.length" class="automation-list" aria-label="自动化运行记录列表">
        <li v-for="run in employeeRuns" :key="run.id" class="automation-card run-card">
          <div class="automation-card-heading">
            <h3>{{ run.ruleName }}</h3>
            <el-tag size="small" :type="automationRunStatusTones[run.status]">{{ automationRunStatusLabels[run.status] }}</el-tag>
          </div>
          <p class="run-copy">{{ run.detail }}</p>
          <p v-if="run.status === 'failed' && run.error" class="run-error">{{ run.error }}</p>
          <div class="run-footer">
            <time :datetime="run.createdAt">创建于 {{ formatDate(run.createdAt) }}</time>
            <el-button text type="primary" :aria-label="`查看详情 · ${run.ruleName}`" @click="openRun(run)">查看详情</el-button>
          </div>
        </li>
      </ul>
      <el-empty v-else description="暂无自动化运行记录" :image-size="70" />

      <el-dialog v-model="runDetailOpen" :title="selectedRun?.ruleName ?? '运行详情'" width="min(560px, calc(100vw - 26px))" append-to-body>
        <div v-if="selectedRun" class="run-detail">
          <div class="automation-card-heading">
            <h3>运行状态</h3>
            <el-tag size="small" :type="automationRunStatusTones[selectedRun.status]">{{ automationRunStatusLabels[selectedRun.status] }}</el-tag>
          </div>
          <dl class="automation-fields detail-fields">
            <div><dt>规则名称</dt><dd>{{ selectedRun.ruleName }}</dd></div>
            <div><dt>触发方式</dt><dd>{{ automationTriggerLabels[selectedRun.triggeredBy] }}</dd></div>
            <div><dt>触发说明</dt><dd>{{ selectedRun.detail || '—' }}</dd></div>
            <div><dt>交办任务 ID</dt><dd>{{ taskIdText(selectedRun) }}</dd></div>
            <div><dt>创建时间</dt><dd>{{ formatDate(selectedRun.createdAt) }}</dd></div>
            <div v-if="selectedRun.reviewedAt"><dt>复核时间</dt><dd>{{ formatDate(selectedRun.reviewedAt) }}</dd></div>
            <div v-if="selectedRun.review"><dt>复核备注</dt><dd>{{ selectedRun.review }}</dd></div>
          </dl>
          <div v-if="selectedRun.status === 'failed'" class="run-result">
            <h3>失败原因</h3>
            <p class="run-copy">{{ selectedRun.error || '交办失败，服务端未返回具体原因。' }}</p>
          </div>
          <div v-else-if="selectedRun.status === 'submitted'" class="run-result review-block">
            <h3>人工复核</h3>
            <p class="run-copy">通过后记为「已通过」，驳回后记为「已驳回」；复核只能提交一次。</p>
            <el-input v-model="reviewNote" type="textarea" :rows="3" maxlength="200" show-word-limit
              placeholder="复核备注（可选，最多 200 字）" aria-label="复核备注" />
            <div class="automation-actions">
              <el-button type="success" :loading="reviewing" @click="submitReview('accept')">通过</el-button>
              <el-button type="danger" :loading="reviewing" @click="submitReview('reject')">驳回</el-button>
            </div>
          </div>
        </div>
      </el-dialog>
    </template>
  </section>
</template>

<style scoped>
.automation-panel { display: grid; gap: 12px; min-width: 0; }
.automation-toolbar, .automation-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.automation-toolbar .el-button, .automation-actions .el-button { margin-left: 0; }
.automation-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 295px), 1fr)); gap: 10px; margin: 0; padding: 0; list-style: none; }
.automation-card { display: grid; align-content: start; gap: 10px; min-width: 0; padding: 13px; border: 1px solid var(--line); border-radius: 9px; }
.automation-card-heading, .run-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; }
.automation-card-heading h3, .run-result h3 { margin: 0; font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }
.automation-fields { display: grid; gap: 7px; margin: 0; font-size: 13px; line-height: 1.6; }
.automation-fields > div { display: grid; grid-template-columns: 6em minmax(0, 1fr); gap: 7px; }
.automation-fields dt, .run-footer time { color: var(--muted); }
.automation-fields dd, .run-copy { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.run-copy { color: var(--muted); font-size: 13px; line-height: 1.65; }
.run-error { margin: 0; color: #a12c20; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.automation-actions { justify-content: flex-end; }
.rule-fields + .automation-actions { padding-top: 8px; border-top: 1px solid var(--line); }
.automation-form .el-select { width: 100%; }
.form-hint { margin-left: 8px; color: var(--muted); font-size: 12px; }
.form-feedback { margin: 0 0 12px; padding: 7px 10px; border-radius: 7px; background: #fff3db; color: #825012; font-size: 13px; line-height: 1.5; }
.run-card { grid-template-rows: auto 1fr auto auto; }
.run-footer { padding-top: 2px; border-top: 1px solid var(--line); }
.run-footer time { font-size: 12px; font-variant-numeric: tabular-nums; }
.run-footer .el-button { padding-inline: 4px; }
.run-detail { display: grid; gap: 11px; }
.detail-fields { padding: 10px; border-radius: 8px; background: var(--canvas); }
.run-result { display: grid; gap: 6px; padding-top: 10px; border-top: 1px solid var(--line); }
.review-block .automation-actions { margin-top: 4px; }
</style>
