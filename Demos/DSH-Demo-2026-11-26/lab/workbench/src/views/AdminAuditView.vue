<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { RefreshCw } from 'lucide-vue-next'
import { api } from '@/backend'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'

// GET /api/org/audit 的返回形状：企业服务已按租户过滤、按时间倒序写入审计，
// 网关再按当前会话的租户收窄并按成员/动作/条数过滤。
interface AuditRow {
  at: string
  action: string
  userId: string
  tenantId: string
  orgId?: string
  hostId?: string
  resourceType?: string
  resourceId?: string
  detail?: string
  result?: unknown
}

interface AuditResponse {
  total: number
  rows: AuditRow[]
}

const organization = useOrganizationAdminStore()
const actor = ref('')
const action = ref('')
const limit = ref(100)
const rows = ref<AuditRow[]>([])
const total = ref(0)
const loading = ref(true)
const loaded = ref(false)
const error = ref('')
// 连续切换筛选时以最后一次请求为准，旧响应不覆盖新条件的结果。
let loadSequence = 0

// 成员下拉来自组织治理接口的实时成员目录，后端已限定本租户；非管理员本来就进不来这个页面。
const members = computed(() => organization.visibleMembers)
const hasFilters = computed(() => Boolean(actor.value || action.value.trim()))
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' })

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date)
}

function memberName(userId: string) {
  return members.value.find(member => member.id === userId)?.name ?? userId
}

// 审计对象：企业服务记录的 resourceId（未带类型时不补造，直接显示原值）。
function objectOf(row: AuditRow) {
  if (row.resourceId) return row.resourceId
  if (row.resourceType) return row.resourceType
  return '—'
}

// 结果/详情：企业服务写的是 result（数字条数或 allowed/错误码等），兼容 detail 字段。
function resultOf(row: AuditRow) {
  const value = row.detail ?? row.result
  if (value === null || value === undefined || value === '') return '—'
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

async function load() {
  const sequence = ++loadSequence
  loading.value = true
  try {
    const params = new URLSearchParams({ limit: String(limit.value) })
    if (actor.value) params.set('actor', actor.value)
    const keyword = action.value.trim()
    if (keyword) params.set('action', keyword)
    const response = await api<AuditResponse>(`/api/org/audit?${params.toString()}`)
    if (sequence !== loadSequence) return
    rows.value = Array.isArray(response.rows) ? response.rows : []
    total.value = typeof response.total === 'number' ? response.total : rows.value.length
    error.value = ''
  } catch (cause) {
    if (sequence !== loadSequence) return
    const message = cause instanceof Error ? cause.message : String(cause)
    rows.value = []
    total.value = 0
    error.value = message
    ElMessage.error(message)
  } finally {
    if (sequence === loadSequence) {
      loading.value = false
      loaded.value = true
    }
  }
}

onMounted(load)
</script>

<template>
  <div class="page page-surface">
    <section aria-label="审计日志列表">
      <div class="page-toolbar page-tab-toolbar audit-filters">
        <div class="page-toolbar-filters">
          <el-select v-model="actor" popper-class="filter-options" aria-label="按成员筛选" placeholder="全部成员" clearable @change="load">
            <el-option v-for="member in members" :key="member.id" :label="member.name" :value="member.id" />
          </el-select>
          <el-input v-model="action" aria-label="按动作筛选" placeholder="动作包含…" clearable @change="load" />
          <el-select v-model="limit" popper-class="filter-options" aria-label="显示条数" @change="load">
            <el-option :value="100" label="最近 100 条" />
            <el-option :value="200" label="最近 200 条" />
            <el-option :value="500" label="最近 500 条" />
          </el-select>
        </div>
        <div class="page-toolbar-controls">
          <span class="results muted" aria-live="polite">{{ total }} 条记录</span>
          <el-button :icon="RefreshCw" :loading="loading" @click="load">刷新</el-button>
        </div>
      </div>

      <p v-if="loading && !rows.length" class="audit-loading muted">正在加载审计记录…</p>
      <div v-else-if="rows.length" class="audit-table-wrap">
        <table class="audit-table">
          <thead>
            <tr>
              <th scope="col">时间</th>
              <th scope="col">动作</th>
              <th scope="col">成员</th>
              <th scope="col">对象</th>
              <th scope="col">结果</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, index) in rows" :key="`${row.at}-${row.userId}-${row.action}-${index}`">
              <td class="audit-time"><time :datetime="row.at">{{ formatDate(row.at) }}</time></td>
              <td class="audit-action">{{ row.action }}</td>
              <td class="audit-actor">{{ memberName(row.userId) }}</td>
              <td class="audit-object">{{ objectOf(row) }}</td>
              <td class="audit-result">{{ resultOf(row) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <el-empty
        v-else-if="loaded"
        :image-size="84"
        :description="error ? `审计记录加载失败：${error}` : hasFilters ? '没有符合条件的审计记录' : '还没有审计记录'"
      />
    </section>
  </div>
</template>

<style scoped>
.audit-filters .el-select { width: 112px; }
.audit-filters .el-input { width: min(100%, 190px); }
.results { white-space: nowrap; font-size: 12px; }
.audit-loading { padding: 16px; }
.audit-table-wrap { overflow-x: auto; }
.audit-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
.audit-table th,
.audit-table td { padding: 10px 13px; border-top: 1px solid var(--line); vertical-align: top; }
.audit-table thead th { background: var(--canvas); color: var(--muted); font-size: 12px; font-weight: 600; white-space: nowrap; }
.audit-table td { color: var(--muted); }
.audit-time { white-space: nowrap; font-variant-numeric: tabular-nums; }
.audit-action { color: #3553a3; }
.audit-actor,
.audit-object,
.audit-result { overflow-wrap: anywhere; }
</style>
