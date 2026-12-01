<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { ElDrawer } from 'element-plus'
import {
  ArrowRight, BadgeDollarSign, Bot, Boxes, ChevronRight, CircleAlert, ClipboardList,
  Clock3, Layers3, MessagesSquare, RefreshCw, UsersRound,
} from 'lucide-vue-next'
import PageHeader from '@/components/PageHeader.vue'
import { adminRunLocation, adminRunMenus, runKinds } from '@/adminRunRoutes'
import { useAdminOverviewStore, type OverviewDetailRow, type OverviewMetric, type OverviewPeriod } from '@/stores/adminOverview'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { usePlatformStore } from '@/stores/platform'

const overview = useAdminOverviewStore()
const organization = useOrganizationAdminStore()
const access = useAssetAccessStore()
const platform = usePlatformStore()
const route = useRoute()
const router = useRouter()
const periods: { value: OverviewPeriod; label: string }[] = [
  { value: '24h', label: '近 24 小时' }, { value: '7d', label: '近 7 天' }, { value: '30d', label: '近 30 天' },
]
const period = computed(() => periods.find(item => item.value === route.query.period)?.value ?? '7d')
const departmentId = computed(() => organization.departments.find(item => item.id === route.query.department)?.id ?? '')
const data = computed(() => overview.snapshot(period.value, departmentId.value))
const activityMetrics = computed(() => data.value.metrics.filter(item => item.id !== 'tokens' && item.id !== 'cost'))
const usageMetrics = computed(() => data.value.metrics.filter(item => item.id === 'tokens' || item.id === 'cost'))
const canReviewAssets = computed(() => organization.canVisitAdmin('admin-asset-requests'))
const pendingRequests = computed(() => canReviewAssets.value ? access.reviewQueue.filter(item => item.status === 'pending') : [])
const membersById = computed(() => new Map(platform.users.map(member => [member.id, member.name])))
const attentionHeading = ref<HTMLElement>()
const metricIcons = {
  members: UsersRound, assistant: MessagesSquare, workbench: Boxes, tasks: Bot, issues: CircleAlert, failures: CircleAlert, tokens: Layers3, cost: BadgeDollarSign,
}
const currentMetric = computed(() => [...data.value.metrics, { id: 'issues' as const, label: '当前需关注', value: String(data.value.details.issues.length), detail: '按依赖问题归并，受影响能力单独列示' }].find(item => item.id === route.query.metric))
const currentRows = computed(() => currentMetric.value ? data.value.details[currentMetric.value.id] : [])
const currentRecord = computed(() => currentRows.value.find(item => item.id === route.query.record))
const drawerOpen = computed({
  get: () => !!currentMetric.value,
  set: value => { if (!value) void router.replace({ query: { ...route.query, metric: undefined, record: undefined } }) },
})
const trendOptions = [
  { id: 'assistant', name: '助理请求' }, { id: 'workbench', name: '工作台活动' },
] as const
const trendType = computed(() => trendOptions.find(item => item.id === route.query.trend) ?? trendOptions[0])
const trendMaximum = computed(() => Math.max(1, ...data.value.trend.map(item => item[trendType.value.id])))
const trendTotal = computed(() => data.value.trend.reduce((total, item) => total + item[trendType.value.id], 0))
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function filterBy(key: 'period' | 'department', value: string) {
  void router.replace({ query: { ...route.query, [key]: value || undefined, metric: undefined, record: undefined } })
}

function showDependencies() {
  attentionHeading.value?.focus()
  attentionHeading.value?.scrollIntoView({ block: 'nearest' })
}

function metricLocation(id: OverviewMetric, record?: string) {
  return { name: 'admin-overview', query: { ...route.query, metric: id, record } }
}

function runListLocation(kind: 'assistant' | 'workbench') {
  return adminRunLocation(kind, { period: period.value, department: departmentId.value || undefined, returnTo: route.fullPath })
}

function withOverviewReturn(to: RouteLocationRaw | undefined) {
  if (to && typeof to === 'object' && 'name' in to && runKinds.some(kind => adminRunMenus[kind].route === to.name)) {
    return { ...to, query: { ...to.query, returnTo: route.fullPath } }
  }
  return to
}

function detailLocation(row: OverviewDetailRow) {
  return row.facts && currentMetric.value ? metricLocation(currentMetric.value.id, row.id) : withOverviewReturn(row.to)
}

function formatTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? timeFormat.format(date) : '—'
}

function statusTone(status: string) {
  if (/异常|失败|受阻/.test(status)) return 'danger'
  if (/复核|退回|暂停|待/.test(status)) return 'warning'
  if (/完成|成功/.test(status)) return 'success'
  return 'primary'
}
</script>

<template>
  <section class="page-surface page-with-control-inset overview-page" aria-labelledby="overview-title">
    <PageHeader title="运行总览" title-id="overview-title" />
    <template v-if="organization.canViewRuns">
      <div class="page-body overview-body">
        <div class="overview-hero">
          <div class="overview-intro">
            <p class="overview-description">查看组织助理与工作台的运行情况、用量和当前依赖。</p>
            <div class="overview-actions">
              <RouterLink v-if="canReviewAssets" :to="{ name: 'admin-asset-requests' }" class="el-button el-button--primary">
                <span>查看待办 <ArrowRight :size="16" aria-hidden="true" /></span>
              </RouterLink>
              <el-button :type="canReviewAssets ? 'default' : 'primary'" @click="showDependencies">查看依赖</el-button>
            </div>
            <div class="overview-filters">
              <el-select :model-value="period" aria-label="统计时间" class="period-filter" @update:model-value="filterBy('period', $event)">
                <el-option v-for="item in periods" :key="item.value" :value="item.value" :label="item.label" />
              </el-select>
              <el-select :model-value="departmentId" :empty-values="[null, undefined]" aria-label="统计部门" class="department-filter" @update:model-value="filterBy('department', $event)">
                <el-option value="" label="全部部门" />
                <el-option v-for="item in organization.departments" :key="item.id" :value="item.id" :label="item.name" />
              </el-select>
              <el-button :icon="RefreshCw" @click="overview.refresh">刷新</el-button>
            </div>
            <div class="metric-grid" role="group" aria-label="活动指标">
              <RouterLink v-for="metric in activityMetrics" :key="metric.id" class="metric-link"
                :class="'metric-' + metric.id" :to="metric.id === 'assistant' || metric.id === 'workbench' ? runListLocation(metric.id) : metricLocation(metric.id)" :aria-label="'查看' + metric.label + '明细'">
                <span class="metric-heading">
                  <component :is="metricIcons[metric.id]" :size="16" aria-hidden="true" />
                  <span>{{ metric.label }}</span><ChevronRight :size="14" class="metric-arrow" aria-hidden="true" />
                </span>
                <strong class="metric-value">{{ metric.value }}</strong>
                <span class="metric-note">{{ metric.detail }}</span>
              </RouterLink>
            </div>
          </div>

          <section class="panel overview-panel trend-panel" aria-labelledby="usage-trend-title">
            <header class="section-heading">
              <h2 id="usage-trend-title">使用趋势</h2>
              <time class="refresh-time" :datetime="overview.refreshedAt">更新于 {{ formatTime(overview.refreshedAt) }}</time>
            </header>
            <div class="trend-toolbar">
              <div class="page-segments" role="group" aria-label="趋势类型">
                <button v-for="item in trendOptions" :key="item.id" class="page-segment" type="button"
                  :aria-pressed="trendType.id === item.id"
                  @click="router.replace({ query: { ...route.query, trend: item.id } })">{{ item.name }}</button>
              </div>
              <span class="trend-total">{{ trendTotal.toLocaleString('zh-CN') }} 次</span>
            </div>
            <div class="trend-chart" role="img" :aria-label="trendType.name + '趋势，共 ' + trendTotal + ' 次。' + data.trend.map(item => item.label + ' ' + item[trendType.id] + ' 次').join('，')">
              <div class="chart-grid" aria-hidden="true"><span /><span /><span /><span /></div>
              <div v-for="item in data.trend" :key="item.label" class="chart-column">
                <span class="chart-value">{{ item[trendType.id] }}</span>
                <div class="chart-bar-track">
                  <div class="chart-bar" :style="{ height: item[trendType.id] / trendMaximum * 100 + '%' }"
                    :title="item.label + ' · ' + trendType.name + ' ' + item[trendType.id] + ' 次'" />
                </div>
                <span class="chart-label">{{ item.label }}</span>
              </div>
            </div>
            <div class="metric-grid usage-metrics" role="group" aria-label="用量指标">
              <RouterLink v-for="metric in usageMetrics" :key="metric.id" class="metric-link"
                :to="metricLocation(metric.id)" :aria-label="'查看' + metric.label + '明细'">
                <span class="metric-heading">
                  <component :is="metricIcons[metric.id]" :size="16" aria-hidden="true" />
                  <span>{{ metric.label }}</span><ChevronRight :size="14" class="metric-arrow" aria-hidden="true" />
                </span>
                <strong class="metric-value">{{ metric.value }}</strong>
                <span class="metric-note">{{ metric.detail }}</span>
              </RouterLink>
            </div>
          </section>
        </div>

        <div class="overview-columns" :class="{ 'wide-dependencies': !canReviewAssets }">
          <section class="panel overview-panel current-attention" aria-labelledby="current-attention-title">
            <header class="section-heading">
              <h2 id="current-attention-title" ref="attentionHeading" tabindex="-1">当前需关注 <span class="count-badge">{{ data.details.issues.length }}</span></h2>
              <span class="scope-note">全组织当前依赖</span>
            </header>
            <ul v-if="data.details.issues.length" class="attention-list">
              <li v-for="item in data.details.issues" :key="item.id">
                <RouterLink :to="item.to ?? metricLocation('issues', item.id)">
                  <CircleAlert :size="17" :class="item.severity" aria-hidden="true" />
                  <span class="attention-copy">
                    <strong>{{ item.title }}</strong>
                    <span class="attention-meta">
                      <small>{{ item.subtitle }}</small>
                      <small>{{ item.related ? item.related.length ? '影响 ' + item.related.length + ' 项启用能力' : '暂无启用能力受影响' : '进入能力详情核对依赖' }}</small>
                    </span>
                  </span>
                  <el-tag :type="item.severity === 'danger' ? 'danger' : 'warning'" size="small">{{ item.value }}</el-tag>
                </RouterLink>
              </li>
            </ul>
            <p v-else class="muted overview-empty">当前没有能力或依赖异常。</p>
          </section>
          <section v-if="canReviewAssets" class="panel overview-panel" aria-labelledby="pending-requests-title">
            <header class="section-heading">
              <h2 id="pending-requests-title">待审核申请 <span class="count-badge">{{ pendingRequests.length }}</span></h2>
              <RouterLink :to="{ name: 'admin-asset-requests' }" class="text-link">查看全部 <ArrowRight :size="14" aria-hidden="true" /></RouterLink>
            </header>
            <ul v-if="pendingRequests.length" class="run-list" aria-label="最近待审核申请">
              <li v-for="request in pendingRequests.slice(0, 3)" :key="request.id" class="request-preview">
                <span class="run-icon"><ClipboardList :size="17" aria-hidden="true" /></span>
                <span class="run-copy"><strong>{{ request.asset.name }}</strong><span>{{ request.asset.type }} · {{ membersById.get(request.memberId) ?? '已移除成员' }}</span></span>
                <time :datetime="request.submittedAt">{{ formatTime(request.submittedAt) }}</time>
              </li>
            </ul>
            <p v-else class="muted overview-empty">当前没有待审核申请。</p>
          </section>
        </div>

        <section class="panel overview-panel" aria-labelledby="recent-runs-title">
          <header class="section-heading">
            <h2 id="recent-runs-title">最近运行</h2>
            <div class="overview-run-links">
              <RouterLink v-for="kind in runKinds" :key="kind" :to="runListLocation(kind)" class="text-link">{{ adminRunMenus[kind].title }} <ArrowRight :size="14" aria-hidden="true" /></RouterLink>
            </div>
          </header>
          <ul v-if="data.runs.length" class="run-list" aria-label="最近运行">
            <li v-for="item in data.runs.slice(0, 5)" :key="item.id">
              <RouterLink :to="withOverviewReturn(item.to) ?? item.to" class="run-link" :aria-label="'查看运行 ' + item.title">
                <span class="run-icon"><Bot :size="17" aria-hidden="true" /></span>
                <span class="run-copy"><strong>{{ item.title }}</strong><span>{{ item.employee }} · {{ item.origin }}</span></span>
                <span class="run-trailing">
                  <span class="status-label" :class="statusTone(item.status)">{{ item.status }}</span>
                  <time :datetime="item.at">{{ formatTime(item.at) }}</time>
                </span>
                <ChevronRight :size="14" class="row-arrow" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
          <div v-else class="compact-empty"><Clock3 :size="24" aria-hidden="true" /><p>该范围内暂无运行记录</p></div>
        </section>

      </div>

      <ElDrawer v-model="drawerOpen" :title="currentRecord ? '记录详情' : (currentMetric?.label ?? '') + '明细'"
        size="min(580px, 100vw)" append-to-body destroy-on-close>
        <template v-if="currentMetric">
          <template v-if="currentRecord">
            <RouterLink class="text-link back-to-metric" :to="metricLocation(currentMetric.id)">返回{{ currentMetric.label }}明细</RouterLink>
            <h2 class="record-title">{{ currentRecord.title }}</h2>
            <p class="record-subtitle">{{ currentRecord.subtitle }}</p>
            <dl class="record-facts">
              <div v-for="fact in currentRecord.facts" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></div>
            </dl>
            <div v-if="currentRecord.related?.length" class="issue-related"><h3>受影响的启用能力</h3><RouterLink v-for="item in currentRecord.related" :key="item.id" :to="item.to">{{ item.title }}</RouterLink></div>
            <RouterLink v-if="currentRecord.to" class="el-button" :to="currentRecord.to">{{ currentMetric.id === 'issues' ? '查看依赖详情' : '查看管理对象' }}</RouterLink>
          </template>
          <template v-else>
            <div class="detail-summary"><strong>{{ currentMetric.value }}</strong><span>{{ currentMetric.detail }}</span></div>
            <ul v-if="currentRows.length" class="metric-details" :aria-label="currentMetric.label + '明细'">
              <li v-for="row in currentRows" :key="row.id">
                <component :is="detailLocation(row) ? 'RouterLink' : 'div'" :to="detailLocation(row)" class="metric-detail-row">
                  <span><strong>{{ row.title }}</strong><small>{{ row.subtitle }}</small></span>
                  <span class="detail-value">{{ row.value }}<ChevronRight v-if="detailLocation(row)" :size="14" aria-hidden="true" /></span>
                </component>
                <div v-if="currentMetric.id === 'members' && row.related?.length" class="overview-run-links member-run-links">
                  <RouterLink v-for="item in row.related" :key="item.id" :to="withOverviewReturn(item.to) ?? item.to" class="text-link">{{ item.title }} <ArrowRight :size="14" aria-hidden="true" /></RouterLink>
                </div>
              </li>
            </ul>
            <el-empty v-else description="该范围内暂无记录" :image-size="70" />
          </template>
        </template>
      </ElDrawer>
    </template>
    <el-empty v-else description="当前账号没有运行查看权限" />
  </section>
</template>

<style scoped>
.overview-page {
  --warning-text: #805000;
  --warning-fill: #fcf3e4;
  --danger-text: #a1332b;
  --danger-fill: #fff0ed;
}
.overview-body { display: grid; gap: 20px; padding-block-end: 32px; }
.overview-hero, .overview-columns { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.23fr); gap: 20px; }
.overview-hero { gap: clamp(20px, 3cqi, 44px); }
.overview-columns { grid-template-columns: minmax(0, 1.23fr) minmax(0, 1fr); align-items: start; }
.overview-columns.wide-dependencies { grid-template-columns: minmax(0, 1fr); }
.overview-intro { min-width: 0; }
.overview-description { margin: 0; color: var(--text-secondary); font-size: 15px; line-height: 1.65; }
.overview-actions, .overview-filters { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.overview-actions { margin: 12px 0; }
.overview-actions .el-button { min-height: 39px; padding-inline: 16px; }
.overview-actions .el-button > span { display: inline-flex; align-items: center; gap: 6px; }
.overview-actions .el-button, .overview-filters .el-button { margin: 0; }
.overview-filters { margin-bottom: 12px; }
.period-filter { width: 119px; }
.department-filter { width: 146px; }
.metric-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.metric-link {
  display: grid; gap: 5px; align-content: start; min-width: 0; padding: 10px 12px;
  border: 1px solid var(--line); border-radius: var(--radius-surface); background: var(--surface);
}
.metric-link:hover { border-color: var(--admin-control-border); background: var(--surface-muted); }
.metric-link:hover .metric-heading { color: var(--accent); }
.metric-heading { display: flex; align-items: center; gap: 6px; color: var(--text-secondary); font-size: 13px; }
.metric-heading svg { flex: none; }
.metric-failures .metric-heading svg:first-child { color: var(--danger-text); }
.metric-arrow { margin-inline-start: auto; color: var(--muted); }
.metric-value { font-size: clamp(22px, 2.5cqi, 30px); font-weight: 680; line-height: 1.15; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.metric-note { color: var(--muted); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
.overview-panel { min-width: 0; padding: clamp(12px, 1.8cqi, 24px); }
.trend-panel { display: flex; flex-direction: column; justify-content: space-between; background: var(--surface-muted); }
.section-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 12px; }
.section-heading h2 { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 17px; font-weight: 650; }
.scope-note, .refresh-time { color: var(--muted); font-size: 12px; }
.text-link { display: inline-flex; align-items: center; gap: 4px; color: var(--accent); font-size: 13px; white-space: nowrap; }
.text-link:hover { text-decoration: underline; }
.overview-run-links { display: flex; flex-wrap: wrap; gap: 6px 12px; }
.member-run-links { padding: 0 0 10px; }
.count-badge { min-width: 20px; padding: 2px 6px; border-radius: var(--radius-pill); background: var(--surface-muted); color: var(--muted); font-size: 12px; text-align: center; }
.current-attention .count-badge { background: var(--warning-fill); color: var(--warning-text); }
.trend-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.trend-toolbar .page-segments { background: var(--surface); }
.trend-total { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.trend-chart { position: relative; display: flex; align-items: stretch; gap: 8px; height: clamp(150px, 17cqi, 225px); margin: 16px 0; }
.chart-grid { position: absolute; inset: 21px 0 22px; display: flex; flex-direction: column; justify-content: space-between; pointer-events: none; }
.chart-grid span { border-top: 1px solid var(--line); }
.chart-column { position: relative; display: flex; flex: 1; flex-direction: column; align-items: center; gap: 6px; min-width: 0; }
.chart-value, .chart-label { color: var(--muted); font-size: 12px; line-height: 1.3; font-variant-numeric: tabular-nums; }
.chart-label { text-align: center; }
.chart-bar-track { display: flex; flex: 1; align-items: flex-end; justify-content: center; width: 100%; min-height: 0; }
.chart-bar { width: min(42px, 78%); border-radius: 4px 4px 0 0; background: var(--accent); }
.attention-list, .run-list, .metric-details { list-style: none; padding: 0; margin: 0; }
.attention-list li + li, .run-list li + li, .metric-details li + li { border-top: 1px solid var(--line); }
.attention-list a {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start;
  gap: 5px 9px; padding: 10px 0; font-size: 13px; line-height: 1.5;
}
.attention-list a:hover strong, .run-link:hover strong { color: var(--accent); }
.attention-list a > svg { color: var(--warning-text); margin-top: 2px; }
.attention-list svg.danger { color: var(--danger-text); }
.attention-copy { min-width: 0; overflow-wrap: anywhere; }
.attention-meta { display: flex; flex-wrap: wrap; gap: 2px 12px; margin-top: 3px; }
.attention-meta small { color: var(--muted); font-size: 12px; }
.attention-list :deep(.el-tag) { justify-self: start; border-radius: var(--radius-pill); }
.attention-list :deep(.el-tag--warning) { color: var(--warning-text); }
.attention-list :deep(.el-tag--danger) { color: var(--danger-text); }
.overview-empty { margin: 8px 0 4px; font-size: 13px; }
.run-link, .request-preview { display: flex; align-items: center; gap: 9px; padding: 9px 0; }
.run-icon { display: grid; flex: none; place-items: center; width: 32px; height: 32px; border-radius: var(--radius-surface); background: var(--surface-muted); color: var(--text-secondary); }
.run-copy { display: grid; flex: 1; gap: 4px; min-width: 0; overflow-wrap: anywhere; }
.run-copy strong { font-size: 13px; font-weight: 620; }
.run-copy > span, .run-list time { color: var(--muted); font-size: 12px; }
.run-list time { font-variant-numeric: tabular-nums; }
.run-trailing { display: grid; flex: none; justify-items: end; gap: 4px; }
.row-arrow { flex: none; color: var(--muted); }
.status-label { padding: 2px 6px; border-radius: var(--radius-pill); background: var(--soft); color: var(--accent-active); font-size: 12px; }
.status-label.success { color: #296241; background: #ebf6f0; }
.status-label.warning { color: var(--warning-text); background: var(--warning-fill); }
.status-label.danger { color: var(--danger-text); background: var(--danger-fill); }
.compact-empty { display: grid; justify-items: center; padding: 30px 0; color: var(--muted); }
.issue-related { display: grid; gap: 10px; margin: 16px 0; font-size: 14px; }
.issue-related h3 { font-size: 14px; }
.issue-related a { color: var(--accent); }
.detail-summary { display: grid; gap: 8px; padding: 12px 0 20px; }
.detail-summary strong { font-size: 30px; font-weight: 650; }
.detail-summary span, .record-subtitle { color: var(--muted); font-size: 13px; line-height: 1.6; }
.metric-detail-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 13px 2px; }
.metric-detail-row > span:first-child { display: grid; gap: 5px; min-width: 0; }
.metric-detail-row strong { font-size: 14px; font-weight: 550; overflow-wrap: anywhere; }
.metric-detail-row small { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.detail-value { display: inline-flex; align-items: center; flex: none; gap: 6px; font-size: 13px; white-space: nowrap; }
a.metric-detail-row:hover { color: var(--accent); }
.record-title { margin: 20px 0 8px; font-size: 19px; font-weight: 650; }
.record-facts { display: grid; gap: 0; margin: 18px 0; }
.record-facts div { display: grid; grid-template-columns: 90px minmax(0, 1fr); gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 13px; line-height: 1.7; }
.record-facts dt { color: var(--muted); }
.record-facts dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
@container (max-width: 850px) {
  .overview-hero, .overview-columns { grid-template-columns: minmax(0, 1fr); }
}
@container (max-width: 440px) {
  .overview-filters { gap: 6px; }
  .overview-filters :deep(.el-select__wrapper) { gap: 4px; padding-inline: 7px; }
  .period-filter { width: 98px; }
  .department-filter { width: 110px; }
  .overview-filters .el-button { padding-inline: 8px; }
  .attention-list a { grid-template-columns: auto minmax(0, 1fr); }
  .attention-list :deep(.el-tag) { grid-column: 2; }
  .metric-link { padding-inline: 9px; }
  .chart-value, .chart-label { font-size: 11px; }
  .trend-chart { gap: 4px; }
  .run-trailing { max-width: 96px; }
  .row-arrow { display: none; }
}
</style>
