<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { ArrowLeft, ArrowRight, ListChecks, RefreshCw } from 'lucide-vue-next'
import { taskOverviewLocation } from '@/employeeTaskRoutes'
import {
  automationRunStatusLabels, automationTriggerLabels, groupRunsByStatus, runsOfEmployee,
  useEmployeeAutonomousTasks, type AutomationRun,
} from '@/stores/employeeAutonomousTasks'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'
import { usePlatformStore } from '@/stores/platform'

const route = useRoute()
const platform = usePlatformStore()
const organization = useOrganizationAdminStore()
const { runs, loading, loadAutomations, reviewRun } = useEmployeeAutonomousTasks()

// 员工先按个人工作区可见范围查找，管理员再从组织员工目录里补一份（服务端已按组织边界过滤）。
const employee = computed(() => platform.visibleEmployees.find(item => item.id === route.params.id)
  ?? organization.employees.find(item => item.id === route.params.id))
// 运行记录来自 GET /api/org/automations：服务端只返回本租户且我是负责人或管理员的规则产生的记录。
const employeeRuns = computed(() => employee.value ? runsOfEmployee(runs.value, employee.value.id) : [])
const groups = computed(() => groupRunsByStatus(employeeRuns.value))
const selectedRun = computed(() => employeeRuns.value.find(run => run.id === route.query.task))
const hasTaskSelection = computed(() => route.query.task !== undefined)
const directorySearch = computed(() => typeof route.query.q === 'string' ? route.query.q : undefined)
const directoryLink = computed(() => ({ name: 'employee-directory', query: { q: directorySearch.value } }))
const fromOverview = computed(() => route.query.from === 'overview')
const overviewLink = computed(() => taskOverviewLocation(route.query))
const reviewNote = ref('')
const reviewing = ref(false)

function runLink(id?: string) {
  return {
    name: 'employee-autonomous-tasks',
    params: { id: employee.value?.id },
    query: { q: directorySearch.value, task: id },
  }
}

function errorMessage(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

async function reload() {
  try {
    await loadAutomations()
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '运行记录加载失败'))
  }
}

// 人工复核：accept / reject，可附备注；只有 submitted 可复核，重复复核会收到 409。
async function review(decision: 'accept' | 'reject') {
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

watch(() => route.query.task, () => { reviewNote.value = '' })
onMounted(() => { void reload() })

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
  <section class="page page-surface autonomous-page" :aria-label="selectedRun?.ruleName ?? '自主任务'">
    <nav class="page-controls page-toolbar page-tab-toolbar autonomous-navigation" aria-label="页面位置">
      <RouterLink :to="fromOverview ? overviewLink : directoryLink" class="back-link"><ArrowLeft :size="15" aria-hidden="true" /> {{ fromOverview ? '任务总览' : '员工目录' }}</RouterLink>
      <template v-if="!fromOverview && employee && hasTaskSelection">
        <span aria-hidden="true">/</span>
        <RouterLink :to="runLink()" class="back-link">自主任务</RouterLink>
      </template>
      <span class="autonomous-toolbar-end">
        <el-button size="small" :icon="RefreshCw" :loading="loading" @click="reload">刷新</el-button>
      </span>
    </nav>

    <el-empty v-if="!employee" description="当前账号无法查看这位员工的自主任务" :image-size="88" />

    <template v-else-if="hasTaskSelection">
      <template v-if="selectedRun">
        <div class="page-body autonomous-detail">
          <section class="panel detail-panel" aria-labelledby="autonomous-status-heading">
            <div class="task-card-heading">
              <h2 id="autonomous-status-heading" class="section-title">运行状态</h2>
              <span class="task-status" :class="selectedRun.status">{{ automationRunStatusLabels[selectedRun.status] }}</span>
            </div>
            <p class="detail-copy">{{ selectedRun.detail || '暂无触发说明' }}</p>
            <time class="updated-at" :datetime="selectedRun.createdAt">创建于 {{ formatDate(selectedRun.createdAt) }}</time>
          </section>
          <section class="panel detail-panel" aria-labelledby="autonomous-source-heading">
            <h2 id="autonomous-source-heading" class="section-title">任务来源</h2>
            <dl class="task-metadata">
              <div><dt>规则名称</dt><dd>{{ selectedRun.ruleName }}</dd></div>
              <div><dt>触发方式</dt><dd>{{ automationTriggerLabels[selectedRun.triggeredBy] }}</dd></div>
              <div><dt>触发说明</dt><dd>{{ selectedRun.detail || '—' }}</dd></div>
              <div><dt>执行员工</dt><dd>{{ employee.name }}</dd></div>
              <div><dt>交办任务 ID</dt><dd>{{ taskIdText(selectedRun) }}</dd></div>
              <div><dt>运行编号</dt><dd>{{ selectedRun.id }}</dd></div>
            </dl>
          </section>
          <section v-if="selectedRun.status === 'failed'" class="panel detail-panel result-panel" aria-labelledby="autonomous-error-heading">
            <h2 id="autonomous-error-heading" class="section-title">失败原因</h2>
            <p class="detail-copy">{{ selectedRun.error || '交办失败，服务端未返回具体原因。' }}</p>
          </section>
          <section v-else-if="selectedRun.reviewedAt" class="panel detail-panel result-panel" aria-labelledby="autonomous-result-heading">
            <h2 id="autonomous-result-heading" class="section-title">复核结果</h2>
            <dl class="task-metadata">
              <div><dt>复核结论</dt><dd>{{ automationRunStatusLabels[selectedRun.status] }}</dd></div>
              <div><dt>复核时间</dt><dd>{{ formatDate(selectedRun.reviewedAt) }}</dd></div>
              <div><dt>复核备注</dt><dd>{{ selectedRun.review || '未填写' }}</dd></div>
            </dl>
          </section>
          <section v-if="selectedRun.status === 'submitted'" class="panel detail-panel result-panel" aria-labelledby="autonomous-review-heading">
            <h2 id="autonomous-review-heading" class="section-title">人工复核</h2>
            <p class="detail-copy review-hint">运行结果交办后等待人工复核。通过后记为「已通过」，驳回后记为「已驳回」，复核只能提交一次。</p>
            <el-input v-model="reviewNote" type="textarea" :rows="3" maxlength="200" show-word-limit
              class="review-note" placeholder="复核备注（可选，最多 200 字）" aria-label="复核备注" />
            <div class="review-actions">
              <el-button type="success" :loading="reviewing" @click="review('accept')">通过</el-button>
              <el-button type="danger" :loading="reviewing" @click="review('reject')">驳回</el-button>
            </div>
          </section>
        </div>
      </template>
      <el-empty v-else description="当前账号无法查看这条运行记录" :image-size="88">
        <RouterLink :to="fromOverview ? overviewLink : runLink()" class="back-link">{{ fromOverview ? '返回任务总览' : '返回自主任务' }}</RouterLink>
      </el-empty>
    </template>

    <div v-else-if="employeeRuns.length" class="page-body autonomous-groups">
      <section v-for="group in groups" :key="group.status" class="autonomous-group" :aria-labelledby="`autonomous-group-${group.status}`">
        <header class="autonomous-group-heading">
          <h2 :id="`autonomous-group-${group.status}`" class="section-title">{{ group.label }}</h2>
          <span class="group-count muted">{{ group.runs.length }} 条</span>
        </header>
        <ul class="task-list" aria-label="自主任务运行记录">
          <li v-for="run in group.runs" :key="run.id">
            <RouterLink :to="runLink(run.id)" class="panel task-card" :aria-labelledby="`autonomous-task-${run.id}`">
              <div class="task-card-heading">
                <h3 :id="`autonomous-task-${run.id}`">{{ run.ruleName }}</h3>
                <span class="task-status" :class="run.status">{{ automationRunStatusLabels[run.status] }}</span>
              </div>
              <p class="task-summary">{{ run.detail }}</p>
              <p v-if="run.status === 'failed' && run.error" class="task-error">{{ run.error }}</p>
              <div class="task-card-footer">
                <time class="updated-at" :datetime="run.createdAt">创建于 {{ formatDate(run.createdAt) }}</time>
                <span class="task-action">查看详情 <ArrowRight :size="13" aria-hidden="true" /></span>
              </div>
            </RouterLink>
          </li>
        </ul>
      </section>
    </div>

    <el-empty v-else-if="loading" description="正在加载运行记录…" :image-size="88" />
    <el-empty v-else description="暂无自主任务运行记录" :image-size="88">
      <template #image><ListChecks :size="44" class="empty-icon" aria-hidden="true" /></template>
      <p class="muted empty-hint">在员工配置页的「自动化规则」里新建规则后，运行记录会出现在这里。</p>
    </el-empty>
  </section>
</template>

<style scoped>
.autonomous-navigation { justify-content: flex-start; color: var(--muted); font-size: 13px; }
.autonomous-toolbar-end { margin-left: auto; }
.back-link { display: inline-flex; align-items: center; gap: 6px; color: var(--accent); }
.back-link:hover { text-decoration: underline; }
.autonomous-groups { display: grid; gap: 18px; }
.autonomous-group { min-width: 0; }
.autonomous-group-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 9px; }
.autonomous-group-heading .section-title { margin: 0; font-size: 14px; }
.group-count { font-size: 12px; }
.task-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 275px), 1fr)); gap: 12px; margin: 0; list-style: none; padding: 0; }
.task-card { display: flex; flex-direction: column; height: 100%; min-width: 0; gap: 12px; padding: 15px; }
.task-card:hover { border-color: #a8baf1; }
.task-card-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.task-card-heading h2, .task-card-heading h3 { min-width: 0; margin: 0; font-size: 15px; line-height: 1.5; overflow-wrap: anywhere; }
.detail-panel .task-card-heading { margin-bottom: 10px; }
.task-status { flex: none; border-radius: 6px; padding: 3px 7px; font-size: 12px; font-weight: 600; white-space: nowrap; }
.task-status.submitted { background: #fff3db; color: #825012; }
.task-status.accepted { background: #e9f5ed; color: #216841; }
.task-status.rejected { background: #f4eefb; color: #5c3a86; }
.task-status.failed { background: #fdecea; color: #a12c20; }
.task-summary, .detail-copy { margin: 0; font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
.task-summary { flex: 1; color: var(--muted); }
.task-error { margin: 0; color: #a12c20; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.task-card-footer { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 5px 8px; border-top: 1px solid var(--line); padding-top: 9px; }
.task-action { display: inline-flex; align-items: center; gap: 4px; color: var(--accent); font-size: 12px; font-weight: 600; }
.updated-at { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.autonomous-detail { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 295px), 1fr)); gap: 12px; }
.detail-panel { min-width: 0; padding: 16px; }
.detail-panel .updated-at { display: block; margin-top: 10px; }
.result-panel { grid-column: 1 / -1; }
.task-metadata { display: grid; gap: 11px; margin: 0; font-size: 13px; line-height: 1.6; }
.task-metadata dt { margin-bottom: 2px; color: var(--muted); }
.task-metadata dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.review-note { margin: 12px 0; max-width: 560px; }
.review-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.review-actions .el-button { margin-left: 0; }
.empty-icon { color: var(--muted); }
.empty-hint { margin: 0; font-size: 13px; }
</style>
