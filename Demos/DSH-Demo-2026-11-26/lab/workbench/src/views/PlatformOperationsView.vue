<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Activity, RefreshCw } from 'lucide-vue-next'
import {
  errorMessage, loadPlatformHealth, loadPlatformMetrics,
  type PlatformHealth, type PlatformHealthCheck, type PlatformMetrics,
} from '@/stores/platformAdmin'

// 平台控制台 · 平台运维（P 切片）：健康检查与网关运行指标的即时快照。
// - 健康检查由网关逐项探测企业服务 / 模型网关 / 插件平台 / 网关自身（GET /api/platform/health）。
// - 运行指标来自网关进程（uptime、RSS）与内存中的 Host / 任务 / 租户计数（GET /api/platform/metrics）。
// 两者都不是历史曲线，页面默认每 30 秒自动刷新；刷新失败保留上一次的数据并显示后端 message，
// 定时器在组件卸载时清理。
const AUTO_REFRESH_MS = 30_000
// 健康检查项固定按这个顺序展示；后端返回未知名称时追加在后面，不隐藏。
const CHECK_ORDER = ['enterprise', 'model', 'plugins', 'gateway']
const CHECK_LABELS: Record<string, string> = {
  enterprise: '企业服务', model: '模型网关', plugins: '插件平台', gateway: '网关',
}

const health = ref<PlatformHealth>()
const metrics = ref<PlatformMetrics>()
const loading = ref(false)
const loaded = ref(false)
const healthError = ref('')
const metricsError = ref('')
const autoRefresh = ref(true)
const updatedAt = ref('')

const numbers = new Intl.NumberFormat('zh-CN')
const dateTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium' })

let timer: ReturnType<typeof setInterval> | undefined
// 首屏 load() 是异步的：如果加载过程中就离开页面，挂载完成的回调不能再起定时器。
let disposed = false

function checkLabel(name: string) {
  return CHECK_LABELS[name] ?? name
}

// 按固定顺序整理检查项：企业服务 → 模型网关 → 插件平台 → 网关。
const checks = computed<PlatformHealthCheck[]>(() => {
  const rows = health.value?.checks ?? []
  const known = CHECK_ORDER
    .map(name => rows.find(row => row.name === name))
    .filter((row): row is PlatformHealthCheck => Boolean(row))
  return [...known, ...rows.filter(row => !CHECK_ORDER.includes(row.name))]
})

const failedChecks = computed(() => checks.value.filter(row => !row.ok))
const healthSummary = computed(() => failedChecks.value.length ? '有异常' : '全部正常')

function formatTime(value: string | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date)
}

// 运行时长转成 Xh Ym；一天以上也只按小时累计（网关通常不会长期运行数百天）。
function formatUptime(seconds: number | undefined) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m`
}

function formatMemory(bytes: number | undefined) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatCount(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? numbers.format(value) : '—'
}

// 单项检查耗时：缺失时显示「—」，不写 0 ms 冒充。
function formatCheckLatency(check: PlatformHealthCheck) {
  return typeof check.latencyMs === 'number' && Number.isFinite(check.latencyMs) ? `${check.latencyMs} ms` : '—'
}

// 健康与指标各自独立成败：一个失败不影响另一个展示，失败时保留旧数据。
async function load() {
  if (loading.value) return
  loading.value = true
  const [healthResult, metricsResult] = await Promise.allSettled([loadPlatformHealth(), loadPlatformMetrics()])
  if (healthResult.status === 'fulfilled') {
    health.value = healthResult.value
    healthError.value = ''
  } else {
    healthError.value = errorMessage(healthResult.reason)
  }
  if (metricsResult.status === 'fulfilled') {
    metrics.value = metricsResult.value
    metricsError.value = ''
  } else {
    metricsError.value = errorMessage(metricsResult.reason)
  }
  loading.value = false
  loaded.value = true
  if (healthResult.status === 'fulfilled' || metricsResult.status === 'fulfilled') {
    updatedAt.value = dateTime.format(new Date())
  }
}

function stopTimer() {
  if (timer !== undefined) {
    clearInterval(timer)
    timer = undefined
  }
}

function startTimer() {
  stopTimer()
  timer = setInterval(() => { void load() }, AUTO_REFRESH_MS)
}

// 自动刷新开关：关掉后立即清除定时器，重新打开时按整 30 秒重新计时。
watch(autoRefresh, enabled => {
  if (enabled) startTimer()
  else stopTimer()
})

onMounted(async () => {
  await load()
  if (!disposed && autoRefresh.value) startTimer()
})

// 离开页面必须清掉定时器，避免后台继续请求接口。
onUnmounted(() => {
  disposed = true
  stopTimer()
})
</script>

<template>
  <div class="page page-surface">
    <div class="page-toolbar platform-toolbar">
      <div class="platform-heading">
        <h1>平台运维</h1>
        <p class="muted">企业服务、模型网关、插件平台与网关的健康检查，以及网关进程的运行指标。默认每 30 秒自动刷新。</p>
      </div>
      <div class="page-toolbar-controls">
        <span v-if="updatedAt" class="platform-count muted">上次更新 {{ updatedAt }}</span>
        <el-switch v-model="autoRefresh" active-text="自动刷新" aria-label="每 30 秒自动刷新" />
        <el-button :icon="RefreshCw" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <p v-if="healthError" class="platform-alert" role="alert">
      健康检查刷新失败：{{ healthError }}<template v-if="health">（显示的是上一次结果）</template>
    </p>
    <p v-if="metricsError" class="platform-alert" role="alert">
      运行指标刷新失败：{{ metricsError }}<template v-if="metrics">（显示的是上一次结果）</template>
    </p>

    <p v-if="!loaded" class="platform-note muted">正在检查平台健康状态…</p>
    <template v-else>
      <!-- 健康检查：四项分别是企业服务 / 模型网关 / 插件平台 / 网关。 -->
      <section class="platform-section" aria-labelledby="ops-health-title">
        <div class="ops-section-head">
          <h2 id="ops-health-title" class="platform-section-title ops-title">
            <Activity :size="16" :stroke-width="1.8" aria-hidden="true" />健康检查
          </h2>
          <span class="ops-section-meta muted">
            <template v-if="health">
              检查时间 {{ formatTime(health.at) }} · 总耗时 {{ health.latencyMs }} ms ·
            </template>
            <el-tag v-if="health" size="small" :type="health.ok ? 'success' : 'danger'" effect="light">
              {{ healthSummary }}
            </el-tag>
          </span>
        </div>

        <div v-if="checks.length" class="ops-health-grid">
          <article
            v-for="check in checks"
            :key="check.name"
            class="ops-health-card"
            :class="{ 'is-down': !check.ok }"
          >
            <header class="ops-health-head">
              <span class="ops-health-name">{{ checkLabel(check.name) }}</span>
              <el-tag size="small" :type="check.ok ? 'success' : 'danger'" effect="light">
                {{ check.ok ? '正常' : '异常' }}
              </el-tag>
            </header>
            <p class="ops-health-latency">耗时 {{ formatCheckLatency(check) }}</p>
            <p v-if="!check.ok" class="ops-health-error">{{ check.error || '检查未通过' }}</p>
          </article>
        </div>
        <p v-else class="platform-note muted">还没有健康检查结果：可点「刷新」重试。</p>
      </section>

      <!-- 运行指标：网关进程与内存计数的即时值，不是区间统计。 -->
      <section class="platform-section" aria-labelledby="ops-metrics-title">
        <div class="ops-section-head">
          <h2 id="ops-metrics-title" class="platform-section-title ops-title">运行指标</h2>
        </div>

        <div v-if="metrics" class="platform-stats">
          <div class="platform-stat">
            <span class="platform-stat-label">运行时长</span>
            <strong class="platform-stat-value">{{ formatUptime(metrics.uptimeSeconds) }}</strong>
          </div>
          <div class="platform-stat">
            <span class="platform-stat-label">内存（RSS）</span>
            <strong class="platform-stat-value">{{ formatMemory(metrics.memoryBytes) }}</strong>
          </div>
          <div class="platform-stat">
            <span class="platform-stat-label">会话数</span>
            <strong class="platform-stat-value">{{ formatCount(metrics.sessions) }}</strong>
          </div>
          <div class="platform-stat">
            <span class="platform-stat-label">在线 Host</span>
            <strong class="platform-stat-value">{{ formatCount(metrics.hosts.online) }}</strong>
            <span class="platform-stat-note">共 {{ formatCount(metrics.hosts.total) }} 个 Host</span>
          </div>
          <div class="platform-stat">
            <span class="platform-stat-label">待执行任务</span>
            <strong class="platform-stat-value">{{ formatCount(metrics.tasks.scheduled) }}</strong>
          </div>
          <div class="platform-stat">
            <span class="platform-stat-label">运行中任务</span>
            <strong class="platform-stat-value">{{ formatCount(metrics.tasks.running) }}</strong>
          </div>
          <div class="platform-stat">
            <span class="platform-stat-label">租户总数</span>
            <strong class="platform-stat-value">{{ formatCount(metrics.tenants.total) }}</strong>
          </div>
          <div class="platform-stat">
            <span class="platform-stat-label">停用租户</span>
            <strong class="platform-stat-value">{{ formatCount(metrics.tenants.disabled) }}</strong>
          </div>
        </div>
        <p v-else class="platform-note muted">还没有运行指标：可点「刷新」重试。</p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.platform-count { white-space: nowrap; font-size: 12px; }
.ops-section-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.platform-section-title { margin: 0; font-size: 15px; font-weight: 660; }
.ops-title { display: inline-flex; align-items: center; gap: 6px; }
.ops-section-meta { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
.platform-section { padding: 0 16px 18px; }
.platform-section + .platform-section { border-top: 1px solid var(--line); padding-top: 16px; }

/* 健康检查卡片：正常绿边、异常红边，错误信息原样展示。 */
.ops-health-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); gap: 10px; }
.ops-health-card { border: 1px solid var(--line); border-left: 3px solid #1c7a4c; border-radius: 10px; padding: 12px 14px; background: var(--canvas); }
.ops-health-card.is-down { border-left-color: #b42318; background: #fff4f2; }
.ops-health-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ops-health-name { font-weight: 620; font-size: 13px; }
.ops-health-latency { margin: 8px 0 0; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.ops-health-error { margin: 6px 0 0; color: #b42318; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }

/* 运行指标沿用平台统计卡样式。 */
.platform-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap: 10px; }
.platform-stat { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; background: var(--canvas); }
.platform-stat-label { display: block; color: var(--muted); font-size: 12px; }
.platform-stat-value { display: block; margin-top: 6px; font-size: 21px; font-weight: 700; font-variant-numeric: tabular-nums; }
.platform-stat-note { display: block; margin-top: 4px; color: var(--muted); font-size: 11px; }

@media (max-width: 700px) {
  .platform-section { padding-inline: 12px; }
}
</style>
