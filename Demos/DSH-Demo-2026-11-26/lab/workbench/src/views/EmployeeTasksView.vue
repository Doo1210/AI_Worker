<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ArrowLeft, ArrowRight, ChatLineRound, CircleCheck, Clock, Close, Document, Tickets } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { api } from '@/backend'
import EmployeeTaskViewTabs from '@/components/EmployeeTaskViewTabs.vue'
import { assignedTasksLabel, employeeRunsLocation, taskOverviewLocation } from '@/employeeTaskRoutes'
import { usePlatformStore, type Task } from '@/stores/platform'
import { scenarioNextStep, scenarioProgress, scenarioStatusLabels, useScenarioTaskStore, type ScenarioTask } from '@/stores/scenarioTasks'

const store = usePlatformStore()
const scenario = useScenarioTaskStore()
const route = useRoute()
const statusLabels = {
  '待补充': { label: '待我补充', tone: 'waiting' },
  '进行中': { label: '进行中', tone: 'running' },
  '已完成': { label: '已完成', tone: 'done' },
  '待审批': { label: '待我审批', tone: 'waiting' },
  '执行失败': { label: '执行失败', tone: 'waiting' },
  '已取消': { label: '已取消', tone: 'done' },
  '已中断': { label: '已中断', tone: 'waiting' },
} satisfies Record<Task['status'], { label: string; tone: string }>
const statusFilters = ['全部', '待补充', '待审批', '进行中', '已完成', '执行失败', '已中断', '已取消'] as const
const statusFilter = ref<typeof statusFilters[number]>('全部')
const employees = computed(() => new Map(store.visibleEmployees.map(employee => [employee.id, employee])))
const employeeFilter = computed(() => typeof route.query.employee === 'string' ? employees.value.get(route.query.employee) : undefined)
const taskQuery = computed(() => ({ ...taskOverviewLocation(route.query).query, employee: employeeFilter.value?.id }))
const fromOverview = computed(() => route.query.from === 'overview')
const fromRuns = computed(() => route.query.from === 'employee-runs')
const taskListLink = computed(() => fromRuns.value ? employeeRunsLocation(route.query)
  : fromOverview.value ? taskOverviewLocation(route.query) : { name: 'employee-tasks', query: taskQuery.value })
const taskListLabel = computed(() => fromRuns.value ? '运行监管' : fromOverview.value ? '任务总览' : assignedTasksLabel)
const scopedTasks = computed(() => employeeFilter.value
  ? store.myTasks.filter(item => item.employeeId === employeeFilter.value?.id)
  : store.myTasks)
const scopedScenarioTasks = computed(() => scenario.assignedTasks.filter(task =>
  !employeeFilter.value || task.employeeId === employeeFilter.value.id))

function scenarioFilter(task: ScenarioTask): Task['status'] {
  if (task.status === 'completed') return '已完成'
  if (task.status === 'returned') return '待补充'
  return '进行中'
}

const counts = computed(() => Object.fromEntries(statusFilters.map(status => [status,
  status === '全部'
    ? scopedTasks.value.length + scopedScenarioTasks.value.length
    : scopedTasks.value.filter(task => task.status === status).length
      + scopedScenarioTasks.value.filter(task => scenarioFilter(task) === status).length,
])))
const filteredScenarioTasks = computed(() => scopedScenarioTasks.value.filter(task =>
  statusFilter.value === '全部' || statusFilter.value === scenarioFilter(task)))
const filteredTasks = computed(() => scopedTasks.value
  .filter(item => statusFilter.value === '全部' || item.status === statusFilter.value)
  .sort((a, b) => Number(b.status === '待补充') - Number(a.status === '待补充'))
  .map(task => ({ task, employee: employees.value.get(task.employeeId) })))

const taskId = computed(() => typeof route.params.taskId === 'string' ? route.params.taskId : '')
const selectedTask = computed(() => store.myTasks.find(item => item.id === taskId.value))
const selectedEmployee = computed(() => selectedTask.value && employees.value.get(selectedTask.value.employeeId))
const linkedThread = computed(() => store.employeeThreads.find(item =>
  item.id === selectedTask.value?.threadId && item.employeeId === selectedTask.value?.employeeId,
))
const conversationLink = computed(() => selectedTask.value && linkedThread.value ? {
  name: 'employee-contact',
  params: { id: selectedTask.value.employeeId },
  query: { thread: linkedThread.value.id, task: selectedTask.value.id },
} : undefined)

const originalMessage = computed(() => {
  const task = selectedTask.value
  const messages = linkedThread.value?.messages ?? []
  if (!task) return undefined
  const firstUpdateIndex = messages.findIndex(message => message.taskId === task.id && message.role === 'assistant' && !message.taskProposal)
  const beforeUpdates = firstUpdateIndex < 0 ? messages : messages.slice(0, firstUpdateIndex)
  const linked = beforeUpdates.find(message => message.role === 'user' && message.taskId === task.id)
  if (linked) return linked

  // Older demo data linked only the employee's updates to the task.
  if (firstUpdateIndex < 0) return undefined
  const matching = [...beforeUpdates].reverse().find(message => message.role === 'user' && !message.taskId
    && message.text.trim().replace(/\s+/g, ' ').slice(0, 32) === task.title)
  const preceding = beforeUpdates.at(-1)
  return matching ?? (preceding?.role === 'user' && !preceding.taskId ? preceding : undefined)
})
const requestText = computed(() => selectedTask.value?.request || originalMessage.value?.text)
const requestedAt = computed(() => selectedTask.value?.createdAt || originalMessage.value?.createdAt)
const activity = computed(() => linkedThread.value?.messages.filter(message =>
  message.taskId === selectedTask.value?.id && message.id !== originalMessage.value?.id && !message.taskProposal,
) ?? [])
const supplementText = ref('')
const resultPanel = ref<HTMLElement>()
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

watch(taskId, () => { supplementText.value = '' })
watch(() => employeeFilter.value?.id, () => { statusFilter.value = '全部' })

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date)
}

function focusResult() {
  void nextTick(() => resultPanel.value?.focus())
}

const acting = ref(false)
async function sendSupplement() {
  const task = selectedTask.value
  if (!task || !supplementText.value.trim() || acting.value) return
  acting.value = true
  try { await store.supplementEmployeeTask(task.id, supplementText.value); supplementText.value = ''; focusResult() }
  catch (error) { ElMessage.error((error as Error).message) }
  finally { acting.value = false }
}

async function act(action: 'cancel' | 'retry' | 'approval', body = {}) {
  if (!selectedTask.value || acting.value) return
  acting.value = true
  try { await store.actOnEmployeeTask(selectedTask.value.id, action, body) }
  catch (error) { ElMessage.error((error as Error).message) }
  finally { acting.value = false }
}

async function artifact(id: string, save: boolean) {
  if (!selectedTask.value || acting.value) return
  acting.value = true
  try {
    if (save) {
      await store.saveEmployeeArtifact(selectedTask.value.id, id)
      ElMessage.success('已保存到个人工作空间')
    } else {
      const file = await api<{ name: string; content: string; dataUrl?: string }>(`/api/employees/tasks/${selectedTask.value.id}/artifacts/${id}`)
      const blob = file.dataUrl ? await (await fetch(file.dataUrl)).blob() : new Blob([file.content], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url; link.download = file.name; link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
  } catch (error) { ElMessage.error((error as Error).message) }
  finally { acting.value = false }
}
</script>

<template>
  <section class="page page-surface employee-tasks-page" :aria-label="selectedTask?.title ?? assignedTasksLabel">
    <template v-if="!taskId">
      <header class="page-controls">
        <EmployeeTaskViewTabs />
        <div class="page-toolbar page-tab-toolbar">
          <div class="page-segments task-status-filters" role="group" aria-label="按任务状态筛选">
            <button v-for="filter in statusFilters" :key="filter" class="page-segment" type="button" :aria-pressed="statusFilter === filter" @click="statusFilter = filter">
              {{ filter === '全部' ? filter : statusLabels[filter].label }} <span class="status-count">{{ counts[filter] }}</span>
            </button>
          </div>
          <div v-if="employeeFilter" class="page-toolbar-filters">
            <RouterLink class="employee-filter" :to="{ name: 'employee-tasks' }" :aria-label="`清除员工筛选：${employeeFilter.name}`">
              {{ employeeFilter.name }} <el-icon aria-hidden="true"><Close /></el-icon>
            </RouterLink>
          </div>
        </div>
      </header>

      <ul v-if="filteredTasks.length || filteredScenarioTasks.length" class="page-body task-grid" aria-label="交办任务">
        <li v-for="task in filteredScenarioTasks" :key="task.id">
          <RouterLink class="panel task-card" :to="{ name: 'scenario-task', params: { taskId: task.id }, query: { ...taskQuery, from: 'assigned' } }">
            <div class="task-card-heading">
              <h2>{{ task.title }}</h2>
              <span class="task-status" :class="statusLabels[scenarioFilter(task)].tone">{{ scenarioStatusLabels[task.status] }}</span>
            </div>
            <span class="task-employee">{{ employees.get(task.employeeId)?.name ?? 'AI 员工' }}</span>
            <p class="task-card-summary">{{ scenarioNextStep(task) }}</p>
            <el-progress class="task-card-progress" aria-label="任务进度" :percentage="scenarioProgress(task)" :stroke-width="4" :status="task.status === 'completed' ? 'success' : undefined" />
            <div class="task-card-footer">
              <time class="task-date" :datetime="task.updatedAt">更新于 {{ formatDate(task.updatedAt) }}</time>
              <span class="task-card-action">查看任务 <el-icon aria-hidden="true"><ArrowRight /></el-icon></span>
            </div>
          </RouterLink>
        </li>
        <li v-for="{ task, employee } in filteredTasks" :key="task.id">
          <RouterLink class="panel task-card" :to="{ name: 'employee-task', params: { taskId: task.id }, query: taskQuery }" :aria-labelledby="`task-card-${task.id}`">
            <div class="task-card-heading">
              <h2 :id="`task-card-${task.id}`">{{ task.title }}</h2>
              <span class="task-status" :class="statusLabels[task.status].tone">{{ statusLabels[task.status].label }}</span>
            </div>
            <span v-if="employee" class="task-employee">
              <span class="employee-avatar" :style="{ '--employee-color': employee.color }" aria-hidden="true">{{ employee.name.slice(0, 1) }}</span>
              {{ employee.name }}
            </span>
            <p class="task-card-summary">{{ task.detail }}</p>
            <el-progress v-if="task.status === '已完成'" class="task-card-progress" aria-label="任务进度" :percentage="task.progress" :stroke-width="4" :status="task.status === '已完成' ? 'success' : undefined" />
            <div class="task-card-footer">
              <time class="task-date" :datetime="task.updatedAt">更新于 {{ formatDate(task.updatedAt) }}</time>
              <span class="task-card-action">{{ task.status === '已完成' ? '查看结果' : '查看进度' }} <el-icon aria-hidden="true"><ArrowRight /></el-icon></span>
            </div>
          </RouterLink>
        </li>
      </ul>
      <el-empty v-else :description="counts['全部'] ? '此状态暂无任务' : employeeFilter ? '还没有向这位 AI 员工交办任务' : '还没有交办过任务'" :image-size="88">
        <RouterLink v-if="!counts['全部'] && store.visibleEmployees.length" class="task-link" :to="employeeFilter ? { name: 'employee-contact', params: { id: employeeFilter.id } } : { name: 'employee-directory' }">
          <el-icon><ChatLineRound /></el-icon> 联系 AI 员工
        </RouterLink>
      </el-empty>
    </template>

    <template v-else>
      <div class="page-controls page-toolbar page-tab-toolbar">
        <RouterLink class="task-back" :to="taskListLink"><el-icon><ArrowLeft /></el-icon> {{ taskListLabel }}</RouterLink>
        <div v-if="conversationLink" class="page-toolbar-controls">
          <RouterLink class="task-link" :to="conversationLink"><el-icon><ChatLineRound /></el-icon> 返回原会话</RouterLink>
        </div>
      </div>
      <template v-if="selectedTask">
        <div class="page-body task-detail-layout">
          <section class="panel detail-panel progress-panel" aria-labelledby="task-progress-heading">
            <div class="progress-heading">
              <h2 id="task-progress-heading" class="section-title">当前进度</h2>
              <span class="task-status" :class="statusLabels[selectedTask.status].tone" aria-live="polite">{{ statusLabels[selectedTask.status].label }}</span>
            </div>
            <el-progress v-if="selectedTask.status === '已完成'" :percentage="selectedTask.progress" :stroke-width="6" :status="selectedTask.status === '已完成' ? 'success' : undefined" />
            <p class="task-copy">{{ selectedTask.detail }}</p>
            <time class="task-date" :datetime="selectedTask.updatedAt">更新于 {{ formatDate(selectedTask.updatedAt) }}</time>

            <form v-if="selectedTask.status === '待补充' && linkedThread" class="supplement-form" @submit.prevent="sendSupplement">
              <label for="task-supplement">补充信息</label>
              <el-input id="task-supplement" v-model="supplementText" type="textarea" :rows="3" placeholder="填写 AI 员工需要的信息或交付要求" />
              <div class="supplement-actions">
                <el-button type="primary" native-type="submit" size="small" :loading="acting" :disabled="acting || !supplementText.trim()">提交补充</el-button>
              </div>
            </form>
            <p v-else-if="selectedTask.status === '待补充'" class="task-copy muted">原会话不可用，无法提交补充信息。</p>
            <div v-for="approval in selectedTask.approvals" :key="approval.id" class="supplement-form">
              <p>{{ approval.toolName }}：{{ approval.reason }}</p>
              <el-button :disabled="acting" @click="act('approval', { id: approval.id, allow: false })">拒绝</el-button>
              <el-button :disabled="acting" type="primary" @click="act('approval', { id: approval.id, allow: true })">仅允许本次</el-button>
            </div>
            <el-button v-if="['进行中','待审批','待补充'].includes(selectedTask.status)" :disabled="acting" @click="act('cancel')">取消任务</el-button>
            <el-button v-if="['执行失败','已中断','已取消'].includes(selectedTask.status)" :disabled="acting" @click="act('retry')">重试任务</el-button>
            <p v-if="store.employeeError" role="alert">{{ store.employeeError }}</p>
          </section>

          <div class="task-detail-content">
            <section class="panel detail-panel">
              <h2 class="section-title detail-title"><el-icon><Document /></el-icon> 交办内容</h2>
              <p class="detail-task-name">{{ selectedTask.title }}</p>
              <div v-if="selectedEmployee || requestedAt" class="detail-meta">
                <span v-if="selectedEmployee" class="task-employee">
                  <span class="employee-avatar" :style="{ '--employee-color': selectedEmployee.color }" aria-hidden="true">{{ selectedEmployee.name.slice(0, 1) }}</span>
                  {{ selectedEmployee.name }}
                </span>
                <span v-if="requestedAt">交办于 <time :datetime="requestedAt">{{ formatDate(requestedAt) }}</time></span>
              </div>
              <p class="task-copy" :class="{ muted: !requestText }">{{ requestText || '暂无原始交办内容' }}</p>
              <template v-if="selectedTask.deliverable">
                <h3 class="detail-subtitle">期望交付</h3>
                <p class="task-copy">{{ selectedTask.deliverable }}</p>
              </template>
            </section>

            <section v-if="selectedTask.result" ref="resultPanel" class="panel detail-panel result-panel" tabindex="-1" aria-labelledby="task-result-heading">
              <h2 id="task-result-heading" class="section-title detail-title"><el-icon><CircleCheck /></el-icon> 交付结果</h2>
              <p class="task-copy">{{ selectedTask.result }}</p>
              <ul>
                <li v-for="file in selectedTask.artifacts" :key="file.id">
                  {{ file.name }}
                  <el-button text :disabled="acting" @click="artifact(file.id, false)">下载</el-button>
                  <el-button text :disabled="acting || !!file.savedFileId" @click="artifact(file.id, true)">{{ file.savedFileId ? '已保存' : '保存到工作空间' }}</el-button>
                </li>
              </ul>
            </section>

            <section class="panel detail-panel" aria-labelledby="task-activity-heading">
              <h2 id="task-activity-heading" class="section-title detail-title"><el-icon><Clock /></el-icon> 进展记录</h2>
              <ol v-if="activity.length" class="activity-list">
                <li v-for="message in activity" :key="message.id" :class="{ 'user-activity': message.role === 'user' }">
                  <div class="activity-meta">
                    <strong>{{ message.role === 'user' ? '我补充的信息' : selectedEmployee?.name }}</strong>
                    <time :datetime="message.createdAt">{{ formatDate(message.createdAt) }}</time>
                  </div>
                  <p class="task-copy">{{ message.text }}</p>
                </li>
              </ol>
              <p v-else class="task-copy muted">暂无进展记录</p>
            </section>
          </div>
        </div>
      </template>
      <el-empty v-else description="当前账号无法查看这项任务" :image-size="88">
        <RouterLink class="task-link" :to="taskListLink"><el-icon><Tickets /></el-icon> 查看{{ taskListLabel }}</RouterLink>
      </el-empty>
    </template>
  </section>
</template>

<style scoped>
.employee-tasks-page { container-type: inline-size; }
.status-count { padding: 1px 5px; border-radius: 5px; background: #eef1f6; color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.task-status-filters button[aria-pressed="true"] .status-count { background: var(--soft); color: var(--accent); }
.employee-filter {
  display: inline-flex; align-items: center; gap: 6px; flex: none; max-width: 100%; min-height: 28px; padding: 4px 8px;
  border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--muted); font-size: 12px; overflow-wrap: anywhere;
}
.employee-filter:hover { color: var(--accent); border-color: #ccd8fa; }
.task-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 265px), 1fr));
  gap: 12px; margin: 0; list-style: none;
}
.task-grid li { min-width: 0; }
.task-card { display: flex; flex-direction: column; align-items: stretch; gap: 10px; height: 100%; min-width: 0; padding: 14px; }
.task-card:hover { border-color: #a8baf1; }
.task-card:focus-visible { outline-offset: 2px; }
.task-card-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.task-card-heading h2 { min-width: 0; margin: 0; font-size: 15px; line-height: 1.5; overflow-wrap: anywhere; }
.task-card-heading .task-status { flex: none; }
.task-card-summary {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
  min-height: 3.2em; margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere;
}
.task-card-progress { margin-top: auto; }
.task-card-progress :deep(.el-progress__text) { min-width: 3em; font-variant-numeric: tabular-nums; text-align: right; }
.task-card-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 5px 8px; padding-top: 9px; border-top: 1px solid var(--line); }
.task-card-action { display: inline-flex; align-items: center; gap: 4px; color: var(--accent); font-size: 12px; font-weight: 600; white-space: nowrap; }
.task-employee { display: inline-flex; align-items: center; gap: 7px; min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
.employee-avatar {
  display: grid; place-items: center; flex: 0 0 24px; height: 24px; border-radius: 50%;
  background: color-mix(in srgb, var(--employee-color, var(--accent)) 12%, var(--surface));
  color: var(--employee-color, var(--accent)); font-size: 11px; font-weight: 650;
}
.task-status { justify-self: start; padding: 3px 7px; border-radius: 6px; white-space: nowrap; font-size: 12px; font-weight: 600; }
.task-status.waiting { background: #fff3db; color: #825012; }
.task-status.running { background: var(--soft); color: var(--accent); }
.task-status.done { background: #e9f5ed; color: #246744; }
.task-date { color: var(--muted); font-size: 12px; }
.task-date, .activity-meta time { font-variant-numeric: tabular-nums; }
.task-back, .task-link { display: inline-flex; align-items: center; justify-content: center; gap: 7px; color: var(--accent); font-size: 13px; font-weight: 600; }
.task-back:hover, .task-link:hover { text-decoration: underline; }
.task-link { min-height: 34px; padding: 5px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); white-space: nowrap; }
.detail-task-name { margin: 0 0 6px; font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }
.detail-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-bottom: 8px; color: var(--muted); font-size: 13px; }
.task-detail-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(245px, 330px); gap: 14px; align-items: start; }
.progress-panel { grid-area: 1 / 2; }
.task-detail-content { grid-area: 1 / 1; display: grid; gap: 14px; }
.detail-panel { min-width: 0; padding: 16px; }
.detail-title, .progress-heading { display: flex; align-items: center; gap: 8px; }
.detail-title .el-icon { flex: 0 0 auto; color: var(--accent); }
.progress-heading { justify-content: space-between; margin-bottom: 12px; }
.progress-heading h2 { margin: 0; }
.task-copy { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.65; }
.progress-panel .task-copy { margin: 9px 0 6px; }
.detail-subtitle { margin: 12px 0 4px; font-size: 13px; }
.supplement-form { display: grid; gap: 8px; margin-top: 13px; padding-top: 13px; border-top: 1px solid var(--line); }
.supplement-form label { font-size: 13px; font-weight: 650; }
.supplement-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; margin-top: 7px; }
.supplement-actions .el-button + .el-button { margin-left: 0; }
.result-panel .detail-title .el-icon { color: #246744; }
.activity-list { margin: 0; padding: 0 0 0 7px; list-style: none; }
.activity-list li { position: relative; padding: 0 0 14px 14px; border-left: 1px solid var(--line); }
.activity-list li:last-child { border-color: transparent; padding-bottom: 0; }
.activity-list li::before { content: ''; position: absolute; left: -4px; top: 4px; width: 7px; height: 7px; border-radius: 50%; background: #829ce8; }
.activity-list li.user-activity::before { background: #a7b1c2; }
.activity-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 9px; margin-bottom: 4px; font-size: 12px; }
.activity-meta time { color: var(--muted); }
@media (max-width: 850px) {
  .task-detail-layout { grid-template-columns: 1fr; }
  .progress-panel, .task-detail-content { grid-area: auto; }
}
@container (max-width: 420px) {
  .task-status-filters .page-segment { padding-inline: 4px; }
  .status-count { padding-inline: 2px; }
}
</style>
