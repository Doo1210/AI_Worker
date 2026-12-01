<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import {
  errorMessage, loadPlatformSettings, loadPlatformUsage, loadTenants,
  type PlatformTenant, type PlatformUsage, type PlatformUsageRecord,
} from '@/stores/platformAdmin'

// 平台控制台 · 平台用量（P 切片）：模型网关按租户/成员聚合的全平台用量。
// 模型网关未启用时接口返回 available:false，只展示原因并允许刷新，不伪造数字。
// 「估算费用」= 输入与输出 Token 合计 × 平台配置的 BILLING_PRICE_PER_1K ÷ 1000，保留 4 位小数；
// 单价读不到只把该卡置为不可用，不影响其它统计。
const usage = ref<PlatformUsage>()
const available = ref(false)
const reason = ref('')
const loading = ref(true)
const loaded = ref(false)
const error = ref('')
const tenants = ref<PlatformTenant[]>([])
// 计费单价（元 / 千 Token）：undefined 表示未读到配置（网关未返回 billing 或请求失败）。
const billingPrice = ref<number>()

const numbers = new Intl.NumberFormat('zh-CN')
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' })
// 「估算费用」固定 4 位小数，金额小也要能看出差别。
const costFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
const priceFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })

const totals = computed(() => usage.value?.totals ?? [])
const recent = computed(() => usage.value?.recent ?? [])

// 四个总览数字在页面上直接合计，明细表仍按租户×成员列出。
const summary = computed(() => totals.value.reduce((acc, row) => ({
  requests: acc.requests + row.requests,
  inputTokens: acc.inputTokens + row.inputTokens,
  outputTokens: acc.outputTokens + row.outputTokens,
  delegated: acc.delegated + row.delegated,
}), { requests: 0, inputTokens: 0, outputTokens: 0, delegated: 0 }))

const estimatedCost = computed(() => {
  const price = billingPrice.value
  if (typeof price !== 'number' || !Number.isFinite(price)) return null
  return (summary.value.inputTokens + summary.value.outputTokens) * price / 1000
})

const estimatedCostText = computed(() => estimatedCost.value === null
  ? '不可用'
  : `${costFormat.format(estimatedCost.value)} 元`)

const priceText = computed(() => typeof billingPrice.value === 'number' && Number.isFinite(billingPrice.value)
  ? `${priceFormat.format(billingPrice.value)} 元 / 千 Token`
  : '')

function formatNumber(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? numbers.format(value) : '—'
}

function formatTime(value: string | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date)
}

function tenantName(tenantId: string) {
  return tenants.value.find(tenant => tenant.id === tenantId)?.name ?? tenantId
}

function formatMembers(record: PlatformUsageRecord) {
  return record.inputTokens === undefined && record.outputTokens === undefined
    ? '—'
    : `${formatNumber(record.inputTokens)} / ${formatNumber(record.outputTokens)}`
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const response = await loadPlatformUsage()
    available.value = response.available
    usage.value = response.available ? response.usage : undefined
    reason.value = response.available ? '' : (response.reason ?? '模型网关未启用')
  } catch (cause) {
    available.value = false
    usage.value = undefined
    reason.value = ''
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
    loaded.value = true
  }
}

// 租户名称来自平台租户目录；取不到时明细表退回显示租户 ID。
async function loadTenantOptions() {
  try {
    tenants.value = await loadTenants()
  } catch {
    tenants.value = []
  }
}

// 计费单价来自平台配置（GET /api/platform/settings 的 billing）。
// 读取失败只影响「估算费用」卡片，不覆盖用量的错误提示，也不阻断其它统计。
async function loadBilling() {
  try {
    const settings = await loadPlatformSettings()
    const price = settings.billing?.pricePer1kTokens
    billingPrice.value = typeof price === 'number' && Number.isFinite(price) ? price : undefined
  } catch {
    billingPrice.value = undefined
  }
}

async function refresh() {
  await Promise.all([load(), loadBilling()])
}

onMounted(async () => {
  await Promise.all([load(), loadTenantOptions(), loadBilling()])
})
</script>

<template>
  <div class="page page-surface">
    <div class="page-toolbar platform-toolbar">
      <div class="platform-heading">
        <h1>平台用量</h1>
        <p class="muted">模型网关记录的全平台调用：按租户×成员汇总请求与 Token，另列最近调用；估算费用按平台配置的单价折算。</p>
      </div>
      <div class="page-toolbar-controls">
        <el-button :icon="RefreshCw" :loading="loading" @click="refresh">刷新</el-button>
      </div>
    </div>

    <p v-if="error" class="platform-alert" role="alert">平台用量加载失败：{{ error }}</p>

    <p v-if="loading && !loaded" class="platform-note muted">正在加载平台用量…</p>
    <div v-else-if="!available && !error" class="platform-message">
      <p>{{ reason || '模型网关未启用' }}</p>
      <el-button :icon="RefreshCw" :loading="loading" @click="load">刷新</el-button>
    </div>

    <template v-else-if="available && usage">
      <section class="platform-stats" aria-label="用量总览">
        <div class="platform-stat">
          <span class="platform-stat-label">总请求</span>
          <strong class="platform-stat-value">{{ formatNumber(summary.requests) }}</strong>
        </div>
        <div class="platform-stat">
          <span class="platform-stat-label">输入 Token</span>
          <strong class="platform-stat-value">{{ formatNumber(summary.inputTokens) }}</strong>
        </div>
        <div class="platform-stat">
          <span class="platform-stat-label">输出 Token</span>
          <strong class="platform-stat-value">{{ formatNumber(summary.outputTokens) }}</strong>
        </div>
        <div class="platform-stat">
          <span class="platform-stat-label">委托次数</span>
          <strong class="platform-stat-value">{{ formatNumber(summary.delegated) }}</strong>
        </div>
        <!-- 估算费用：只有单价可读时才计算；旁边标注单价与「非账单」口径。 -->
        <div class="platform-stat platform-stat-cost">
          <span class="platform-stat-label">估算费用</span>
          <strong class="platform-stat-value">{{ estimatedCostText }}</strong>
          <span v-if="estimatedCost !== null" class="platform-stat-note">单价 {{ priceText }}</span>
          <span class="platform-stat-note">按平台配置估算，非账单</span>
          <span v-if="estimatedCost === null" class="platform-stat-note muted">计费单价不可用，无法估算</span>
        </div>
      </section>

      <template v-if="totals.length">
        <h2 class="platform-section-title">按租户 / 成员</h2>
        <div class="platform-table-wrap">
          <table class="platform-table">
            <thead>
              <tr>
                <th scope="col">租户</th>
                <th scope="col">成员</th>
                <th scope="col" class="platform-num">请求</th>
                <th scope="col" class="platform-num">输入 Token</th>
                <th scope="col" class="platform-num">输出 Token</th>
                <th scope="col" class="platform-num">缓存读取</th>
                <th scope="col" class="platform-num">委托</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in totals" :key="`${row.tenantId}/${row.userId}`">
                <th scope="row">{{ tenantName(row.tenantId) }}</th>
                <td><code>{{ row.userId }}</code></td>
                <td class="platform-num">{{ formatNumber(row.requests) }}</td>
                <td class="platform-num">{{ formatNumber(row.inputTokens) }}</td>
                <td class="platform-num">{{ formatNumber(row.outputTokens) }}</td>
                <td class="platform-num">{{ formatNumber(row.cacheReadTokens) }}</td>
                <td class="platform-num">{{ formatNumber(row.delegated) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
      <el-empty v-else :image-size="84" description="暂无用量" />

      <template v-if="recent.length">
        <h2 class="platform-section-title">最近调用</h2>
        <div class="platform-table-wrap">
          <table class="platform-table">
            <thead>
              <tr>
                <th scope="col">时间</th>
                <th scope="col">租户</th>
                <th scope="col">成员</th>
                <th scope="col" class="platform-num">状态</th>
                <th scope="col" class="platform-num">耗时</th>
                <th scope="col" class="platform-num">输入 / 输出 Token</th>
                <th scope="col">委托</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in recent" :key="`${row.at}-${row.userId}-${index}`">
                <td><time :datetime="row.at">{{ formatTime(row.at) }}</time></td>
                <td>{{ tenantName(row.tenantId) }}</td>
                <td><code>{{ row.userId }}</code></td>
                <td class="platform-num">{{ row.status ?? '—' }}</td>
                <td class="platform-num">{{ row.ms === undefined ? '—' : `${formatNumber(row.ms)} ms` }}</td>
                <td class="platform-num">{{ formatMembers(row) }}</td>
                <td>{{ row.delegation ? '委托' : '本人' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.platform-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap: 10px; padding: 0 16px 16px; }
.platform-stat { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; background: var(--canvas); }
.platform-stat-label { display: block; color: var(--muted); font-size: 12px; }
.platform-stat-value { display: block; margin-top: 6px; font-size: 21px; font-weight: 700; font-variant-numeric: tabular-nums; }
/* 估算费用卡多两行口径说明：单价与「非账单」提示。 */
.platform-stat-note { display: block; margin-top: 4px; color: var(--muted); font-size: 11px; line-height: 1.5; }
.platform-section-title { margin: 0; padding: 0 16px 8px; font-size: 14px; font-weight: 660; }

@media (max-width: 700px) {
  .platform-stats { padding-inline: 12px; }
  .platform-section-title { padding-inline: 12px; }
}
</style>
