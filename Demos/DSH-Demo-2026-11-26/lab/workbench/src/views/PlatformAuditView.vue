<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { usePlatformStore } from '@/stores/platform'
import {
  errorMessage, loadPlatformAudit, loadTenants, type PlatformAuditRow, type PlatformTenant,
} from '@/stores/platformAdmin'

// 平台控制台 · 平台审计（P 切片）：跨租户的审计记录，按时间倒序，可按租户筛选。
// 记录来自企业服务审计（网关转发），平台管理员因此能看到全部租户的调用，而租户管理员只能看本租户。
const store = usePlatformStore()

const tenants = ref<PlatformTenant[]>([])
const tenantId = ref('')
const limit = ref(200)
const rows = ref<PlatformAuditRow[]>([])
const total = ref(0)
const loading = ref(true)
const loaded = ref(false)
const error = ref('')

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' })
const hasFilter = computed(() => Boolean(tenantId.value))

function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date)
}

function tenantName(id: string) {
  return tenants.value.find(tenant => tenant.id === id)?.name ?? id
}

// 成员名优先用登录账号目录；查不到时显示原始 userId，不隐藏审计主体。
function memberName(userId: string) {
  return store.users.find(user => user.id === userId)?.name ?? userId
}

// 审计对象：企业服务记录的 resourceId；没有时退回组织或 Host，避免空白列。
function objectOf(row: PlatformAuditRow) {
  return row.resourceId || row.orgId || row.hostId || '—'
}

function resultOf(row: PlatformAuditRow) {
  const value = row.result
  if (value === null || value === undefined || value === '') return '—'
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

async function load() {
  loading.value = true
  try {
    const response = await loadPlatformAudit({ tenantId: tenantId.value || undefined, limit: limit.value })
    rows.value = Array.isArray(response.rows) ? response.rows : []
    total.value = typeof response.total === 'number' ? response.total : rows.value.length
    error.value = ''
  } catch (cause) {
    rows.value = []
    total.value = 0
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
    loaded.value = true
  }
}

// 租户下拉来自平台租户目录；失败时只影响筛选选项，审计记录本身照常展示。
async function loadTenantOptions() {
  try {
    tenants.value = await loadTenants()
  } catch {
    tenants.value = []
  }
}

onMounted(async () => {
  await loadTenantOptions()
  await load()
})
</script>

<template>
  <div class="page page-surface">
    <div class="page-toolbar page-tab-toolbar platform-toolbar platform-audit-filters">
      <div class="platform-heading">
        <h1>平台审计</h1>
        <p class="muted">跨租户的调用审计，按时间倒序。可按租户收窄，便于定位某个客户的动作记录。</p>
      </div>
      <div class="page-toolbar-controls">
        <el-select v-model="tenantId" placeholder="全部租户" aria-label="按租户筛选" clearable class="platform-tenant-select" @change="load">
          <el-option v-for="tenant in tenants" :key="tenant.id" :label="tenant.name" :value="tenant.id" />
        </el-select>
        <el-select v-model="limit" aria-label="显示条数" class="platform-limit-select" @change="load">
          <el-option :value="100" label="最近 100 条" />
          <el-option :value="200" label="最近 200 条" />
        </el-select>
        <span class="platform-count muted" aria-live="polite">{{ total }} 条记录</span>
        <el-button :icon="RefreshCw" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <p v-if="error" class="platform-alert" role="alert">审计记录加载失败：{{ error }}</p>

    <p v-if="loading && !rows.length" class="platform-note muted">正在加载审计记录…</p>
    <div v-else-if="rows.length" class="platform-table-wrap">
      <table class="platform-table">
        <thead>
          <tr>
            <th scope="col">时间</th>
            <th scope="col">租户</th>
            <th scope="col">成员</th>
            <th scope="col">动作</th>
            <th scope="col">对象</th>
            <th scope="col">结果</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in rows" :key="`${row.at}-${row.userId}-${row.action}-${index}`">
            <td class="platform-nowrap"><time :datetime="row.at">{{ formatTime(row.at) }}</time></td>
            <td class="platform-wrap">{{ tenantName(row.tenantId) }}</td>
            <td class="platform-wrap">{{ memberName(row.userId) }}</td>
            <td class="platform-action">{{ row.action }}</td>
            <td class="platform-wrap"><code>{{ objectOf(row) }}</code></td>
            <td class="platform-wrap">{{ resultOf(row) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <el-empty
      v-else-if="loaded"
      :image-size="84"
      :description="error ? '审计记录加载失败，请刷新重试' : hasFilter ? '该租户还没有审计记录' : '还没有审计记录'"
    />
  </div>
</template>

<style scoped>
.platform-audit-filters .platform-heading { flex: 1 1 260px; }
.platform-tenant-select { width: 170px; }
.platform-limit-select { width: 130px; }
.platform-count { white-space: nowrap; font-size: 12px; }
.platform-nowrap { white-space: nowrap; font-variant-numeric: tabular-nums; }
.platform-wrap { overflow-wrap: anywhere; }
.platform-action { color: #3553a3; }

@media (max-width: 700px) {
  .platform-tenant-select,
  .platform-limit-select { width: 100%; }
}
</style>
