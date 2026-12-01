<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, RefreshCw } from 'lucide-vue-next'
import {
  createTenant, errorMessage, loadTenantMembers, loadTenants, renewTenant, setTenantStatus, updateTenantQuota,
  type PlatformTenant, type PlatformTenantStatus, type TenantMember, type TenantQuota,
} from '@/stores/platformAdmin'

// 平台控制台 · 租户管理（P 切片）：与其他租户管理页不同，这里看的是平台目录级信息
// （租户、组织数、成员数、启用状态），不涉及客户租户的业务数据。
// 状态停用后该租户登录返回 403 TENANT_DISABLED，已登录会话的后续请求返回 401 TENANT_DISABLED；
// 每行支持查看只读成员目录、修改配额、续期（确认后顺延 12 个月）与停用/启用（须二次确认）。
const tenants = ref<PlatformTenant[]>([])
const loading = ref(true)
const loaded = ref(false)
const error = ref('')

const dialogOpen = ref(false)
const name = ref('')
const nameError = ref('')
const creating = ref(false)

// 按租户记录状态切换/续期中的行，避免重复提交。
const statusBusy = reactive<Record<string, boolean>>({})
const renewBusy = reactive<Record<string, boolean>>({})

const statusLabels: Record<PlatformTenantStatus, string> = { active: '已启用', disabled: '已停用' }
const statusTagTypes: Record<PlatformTenantStatus, 'success' | 'danger'> = { active: 'success', disabled: 'danger' }
// 成员账号状态：企业服务里停用的成员保留在目录中，但不计入可用成员。
const memberStatusLabels: Record<string, string> = { active: '正常', disabled: '已停用' }
// 组织角色沿用企业服务的四种取值；未知取值原样显示，不隐藏。
const roleLabels: Record<string, string> = { viewer: '查看', editor: '编辑', 'org-admin': '组织管理员' }

const numbers = new Intl.NumberFormat('zh-CN')

// 成员目录抽屉
const membersOpen = ref(false)
const membersTenant = ref<PlatformTenant>()
const members = ref<TenantMember[]>([])
const membersLoading = ref(false)
const membersError = ref('')

// 配额弹窗：成员上限与月 Token 都用字符串暂存，提交前统一做整数与范围校验。
const quotaOpen = ref(false)
const quotaTenant = ref<PlatformTenant>()
const quotaMembers = ref('')
const quotaTokens = ref('')
const quotaError = ref('')
const quotaSaving = ref(false)

// 后端一定会返回 status；旧数据缺失时按启用处理，避免误显示为已停用。
function tenantStatus(tenant: PlatformTenant): PlatformTenantStatus {
  return tenant.status === 'disabled' ? 'disabled' : 'active'
}

// 配额字段在旧数据里可能缺失，缺字段直接显示「—」，不臆造默认配额。
function quotaOf(tenant: PlatformTenant): TenantQuota | null {
  return tenant.quota ?? null
}

function formatNumber(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? numbers.format(value) : '—'
}

// 到期日只到天：按本地日期算「距今天数」，避免把时间部分算进天数导致当天显示成 1 天。
function daysUntil(date: string | undefined) {
  if (!date) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return null
  const target = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (Number.isNaN(target.getTime())) return null
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target.getTime() - today.getTime()) / 86_400_000)
}

// ≤0 已到期（红）、≤30 天（橙）、其余中性。
function renewalTagType(date: string | undefined): 'danger' | 'warning' | 'info' {
  const days = daysUntil(date)
  if (days === null) return 'info'
  if (days <= 0) return 'danger'
  return days <= 30 ? 'warning' : 'info'
}

function renewalBadge(date: string | undefined) {
  const days = daysUntil(date)
  if (days === null) return ''
  return days <= 0 ? '已到期' : `${days} 天`
}

function memberStatusLabel(status: string) {
  return memberStatusLabels[status] ?? status
}

// 组织与角色只显示 orgId：平台目录不持有客户组织名，也不替客户猜测名称。
function membershipText(member: TenantMember) {
  if (!member.memberships?.length) return '未分配组织'
  return member.memberships
    .map(row => `${row.orgId} · ${roleLabels[row.role] ?? row.role}`)
    .join('；')
}

async function load() {
  loading.value = true
  try {
    tenants.value = await loadTenants()
    error.value = ''
  } catch (cause) {
    // 失败时保留原有列表，避免刷新失败把已看到的数据清空。
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
    loaded.value = true
  }
}

function openCreate() {
  name.value = ''
  nameError.value = ''
  dialogOpen.value = true
}

// 名称规则与后端一致：去空格后必填、不超过 30 字；后端仍会再校验一次（400 INVALID_NAME）。
async function submit() {
  if (creating.value) return
  const trimmed = name.value.trim()
  if (!trimmed) {
    nameError.value = '请填写租户名称'
    return
  }
  if (trimmed.length > 30) {
    nameError.value = '租户名称不超过 30 字'
    return
  }
  creating.value = true
  nameError.value = ''
  try {
    const created = await createTenant(trimmed)
    dialogOpen.value = false
    ElMessage.success(`已创建租户「${created.name}」`)
    await load()
  } catch (cause) {
    // 名称空/超长（400 INVALID_NAME）或租户已存在（409 TENANT_EXISTS）都直接展示后端说明。
    nameError.value = errorMessage(cause)
  } finally {
    creating.value = false
  }
}

// 停用/启用都要二次确认：停用会立刻挡住该租户的登录与已登录会话的下一次请求。
async function toggleStatus(tenant: PlatformTenant) {
  if (statusBusy[tenant.id]) return
  const next: PlatformTenantStatus = tenantStatus(tenant) === 'disabled' ? 'active' : 'disabled'
  const disabling = next === 'disabled'
  try {
    await ElMessageBox.confirm(
      disabling
        ? '停用后该租户成员无法登录，已登录会话的后续请求会被拒绝；可随时重新启用。'
        : '启用后该租户成员可以重新登录并继续使用平台。',
      disabling ? `停用租户「${tenant.name}」？` : `启用租户「${tenant.name}」？`,
      { confirmButtonText: disabling ? '停用' : '启用', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  statusBusy[tenant.id] = true
  try {
    const result = await setTenantStatus(tenant.id, next)
    // 状态以下次读取的租户目录为准：这里只提示结果，再刷新列表。
    ElMessage.success(result.status === 'disabled'
      ? `已停用租户「${tenant.name}」`
      : `已启用租户「${tenant.name}」`)
    await load()
  } catch (cause) {
    ElMessage.error(errorMessage(cause))
  } finally {
    statusBusy[tenant.id] = false
  }
}

// 整数校验：只接受十进制整数串，避免 "1e3"、"1.5" 这类值绕过前端检查。
function parseInteger(value: string) {
  const trimmed = value.trim()
  if (!/^-?\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function openQuota(tenant: PlatformTenant) {
  const quota = quotaOf(tenant)
  quotaTenant.value = tenant
  quotaMembers.value = quota ? String(quota.members) : ''
  quotaTokens.value = quota ? String(quota.tokensPerMonth) : ''
  quotaError.value = ''
  quotaOpen.value = true
}

// 提交配额：成员 1–10000 的整数、月 Token ≥0 的整数（后端仍会按同规则再校验一次）。
async function submitQuota() {
  const tenant = quotaTenant.value
  if (!tenant || quotaSaving.value) return
  const members = parseInteger(quotaMembers.value)
  if (members === null || members < 1 || members > 10_000) {
    quotaError.value = '成员上限需为 1–10000 的整数'
    return
  }
  const tokensPerMonth = parseInteger(quotaTokens.value)
  if (tokensPerMonth === null || tokensPerMonth < 0) {
    quotaError.value = '月 Token 需为不小于 0 的整数'
    return
  }
  quotaSaving.value = true
  quotaError.value = ''
  try {
    const result = await updateTenantQuota(tenant.id, { members, tokensPerMonth })
    // 以接口回传的配额为准更新该行，不本地拼默认值。
    const current = tenants.value.find(row => row.id === tenant.id)
    if (current) current.quota = result.quota
    quotaOpen.value = false
    ElMessage.success(`已更新「${tenant.name}」的配额`)
  } catch (cause) {
    // 400 INVALID_QUOTA / 404 TENANT_NOT_FOUND 直接展示后端说明。
    quotaError.value = errorMessage(cause)
  } finally {
    quotaSaving.value = false
  }
}

// 续期固定提交 12 个月；确认框只说明基准到期日，新的到期日以后端返回为准。
async function renew(tenant: PlatformTenant) {
  if (renewBusy[tenant.id]) return
  try {
    await ElMessageBox.confirm(
      `将以该租户当前到期日（${tenant.renewalAt ?? '未记录'}）为基准顺延 12 个月，保存后立即生效。`,
      `续期租户「${tenant.name}」？`,
      { confirmButtonText: '续期 12 个月', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  renewBusy[tenant.id] = true
  try {
    const result = await renewTenant(tenant.id, 12)
    const current = tenants.value.find(row => row.id === tenant.id)
    if (current) current.renewalAt = result.renewalAt
    ElMessage.success(`已续期 12 个月，新到期日 ${result.renewalAt}`)
  } catch (cause) {
    // 月数越界（400 INVALID_MONTHS）或租户不存在（404）直接展示后端说明。
    ElMessage.error(errorMessage(cause))
  } finally {
    renewBusy[tenant.id] = false
  }
}

async function openMembers(tenant: PlatformTenant) {
  membersTenant.value = tenant
  members.value = []
  membersError.value = ''
  membersLoading.value = true
  membersOpen.value = true
  try {
    const response = await loadTenantMembers(tenant.id)
    members.value = Array.isArray(response.members) ? response.members : []
  } catch (cause) {
    // 成员目录加载失败直接展示后端 message（例如租户不存在 404 TENANT_NOT_FOUND）。
    membersError.value = errorMessage(cause)
  } finally {
    membersLoading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page page-surface">
    <div class="page-toolbar platform-toolbar">
      <div class="platform-heading">
        <h1>租户管理</h1>
        <p class="muted">平台运营视角的租户目录。这里只维护租户状态、配额、到期日与组织/成员计数，不打开客户的业务数据。</p>
      </div>
      <div class="page-toolbar-controls">
        <span class="platform-count muted">{{ tenants.length }} 个租户</span>
        <el-button :icon="RefreshCw" :loading="loading" @click="load">刷新</el-button>
        <el-button type="primary" :icon="Plus" @click="openCreate">新建租户</el-button>
      </div>
    </div>

    <p v-if="error" class="platform-alert" role="alert">租户目录加载失败：{{ error }}</p>

    <p v-if="loading && !tenants.length" class="platform-note muted">正在加载租户目录…</p>
    <div v-else-if="tenants.length" class="platform-table-wrap">
      <table class="platform-table">
        <thead>
          <tr>
            <th scope="col">租户</th>
            <th scope="col">租户 ID</th>
            <th scope="col">状态</th>
            <th scope="col" class="platform-num">组织数</th>
            <th scope="col" class="platform-num">成员数</th>
            <th scope="col">配额</th>
            <th scope="col">到期</th>
            <th scope="col">插件分发</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="tenant in tenants" :key="tenant.id">
            <th scope="row">{{ tenant.name }}</th>
            <td><code>{{ tenant.id }}</code></td>
            <td>
              <el-tag size="small" :type="statusTagTypes[tenantStatus(tenant)]" effect="light">
                {{ statusLabels[tenantStatus(tenant)] }}
              </el-tag>
            </td>
            <td class="platform-num">{{ tenant.orgs }}</td>
            <td class="platform-num">{{ tenant.users }}</td>
            <td>
              <div v-if="quotaOf(tenant)" class="quota-cell">
                <span class="quota-line">成员上限 <strong>{{ formatNumber(quotaOf(tenant)?.members) }}</strong></span>
                <span class="quota-line">月 Token <strong>{{ formatNumber(quotaOf(tenant)?.tokensPerMonth) }}</strong></span>
              </div>
              <span v-else class="muted">—</span>
            </td>
            <td>
              <div class="renewal-cell">
                <time v-if="tenant.renewalAt" :datetime="tenant.renewalAt">{{ tenant.renewalAt }}</time>
                <span v-else class="muted">—</span>
                <el-tag
                  v-if="daysUntil(tenant.renewalAt) !== null"
                  size="small"
                  :type="renewalTagType(tenant.renewalAt)"
                  effect="light"
                >{{ renewalBadge(tenant.renewalAt) }}</el-tag>
              </div>
            </td>
            <td>
              <RouterLink class="platform-link" :to="{ path: '/platform/plugins', query: { tenant: tenant.id } }">
                插件分发
              </RouterLink>
            </td>
            <td>
              <div class="platform-row-actions">
                <el-button size="small" @click="openMembers(tenant)">成员</el-button>
                <el-button size="small" @click="openQuota(tenant)">配额</el-button>
                <el-button size="small" :loading="renewBusy[tenant.id]" @click="renew(tenant)">续期</el-button>
                <el-button
                  size="small"
                  plain
                  :type="tenantStatus(tenant) === 'disabled' ? 'primary' : 'danger'"
                  :loading="statusBusy[tenant.id]"
                  @click="toggleStatus(tenant)"
                >{{ tenantStatus(tenant) === 'disabled' ? '启用' : '停用' }}</el-button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <el-empty v-else-if="loaded && !error" :image-size="84" description="还没有租户" />

    <el-dialog v-model="dialogOpen" title="新建租户" width="min(440px, calc(100vw - 28px))" append-to-body>
      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item label="租户名称" :error="nameError">
          <el-input
            v-model="name"
            maxlength="30"
            show-word-limit
            placeholder="例如：云川集团"
            aria-label="租户名称"
            @input="nameError = ''"
          />
        </el-form-item>
        <p class="muted platform-form-note">名称必填、不超过 30 字。创建后平台会生成该租户的默认一级组织。</p>
      </el-form>
      <template #footer>
        <el-button @click="dialogOpen = false">取消</el-button>
        <el-button type="primary" :loading="creating" @click="submit">创建</el-button>
      </template>
    </el-dialog>

    <!-- 配额：成员上限与月 Token，前端先按后端规则校验（成员 1–10000、Token ≥0 的整数）。 -->
    <el-dialog
      v-model="quotaOpen"
      :title="quotaTenant ? `配额 · ${quotaTenant.name}` : '配额'"
      width="min(460px, calc(100vw - 28px))"
      append-to-body
    >
      <el-form label-position="top" @submit.prevent="submitQuota">
        <el-form-item label="成员上限（人）">
          <el-input
            v-model="quotaMembers"
            inputmode="numeric"
            placeholder="1–10000 的整数"
            aria-label="成员上限"
            @input="quotaError = ''"
          />
        </el-form-item>
        <el-form-item label="每月 Token 上限">
          <el-input
            v-model="quotaTokens"
            inputmode="numeric"
            placeholder="不小于 0 的整数"
            aria-label="每月 Token 上限"
            @input="quotaError = ''"
          />
        </el-form-item>
        <p v-if="quotaError" class="quota-error" role="alert">{{ quotaError }}</p>
        <p class="muted platform-form-note">
          修改配额不会调整已有成员或运行区：成员上限是平台侧记录，月 Token 上限会下发到模型网关，
          达到后该租户的模型调用返回配额超限（429）。
        </p>
      </el-form>
      <template #footer>
        <el-button @click="quotaOpen = false">取消</el-button>
        <el-button type="primary" :loading="quotaSaving" @click="submitQuota">保存配额</el-button>
      </template>
    </el-dialog>

    <!-- 成员目录：只读投影，不含业务数据；组织只显示 orgId 与角色。 -->
    <el-drawer
      v-model="membersOpen"
      :title="membersTenant ? `成员目录 · ${membersTenant.name}` : '成员目录'"
      size="min(100vw, 560px)"
      append-to-body
    >
      <div v-if="membersTenant" class="member-drawer">
        <p class="member-meta">
          <span class="muted">租户 <code>{{ membersTenant.id }}</code></span>
          <el-tag size="small" :type="statusTagTypes[tenantStatus(membersTenant)]" effect="light">
            {{ statusLabels[tenantStatus(membersTenant)] }}
          </el-tag>
        </p>
        <p class="member-note muted">只读目录：包含姓名、账号状态、是否租户管理员，以及组织与角色；不含客户业务数据。</p>

        <p v-if="membersLoading" class="platform-note muted">正在加载成员目录…</p>
        <p v-else-if="membersError" class="platform-alert" role="alert">成员目录加载失败：{{ membersError }}</p>
        <template v-else-if="members.length">
          <div class="platform-table-wrap member-table-wrap">
            <table class="platform-table">
              <thead>
                <tr>
                  <th scope="col">姓名</th>
                  <th scope="col">账号状态</th>
                  <th scope="col">租户管理员</th>
                  <th scope="col">组织与角色</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="member in members" :key="member.id">
                  <th scope="row">
                    {{ member.name }}
                    <code class="member-id">{{ member.id }}</code>
                  </th>
                  <td>
                    <el-tag size="small" :type="member.status === 'disabled' ? 'danger' : 'success'" effect="light">
                      {{ memberStatusLabel(member.status) }}
                    </el-tag>
                  </td>
                  <td>{{ member.tenantAdmin ? '是' : '否' }}</td>
                  <td class="member-memberships">{{ membershipText(member) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="member-total muted" aria-live="polite">共 {{ members.length }} 名成员</p>
        </template>
        <el-empty v-else :image-size="84" description="该租户还没有成员" />
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.platform-count { white-space: nowrap; font-size: 12px; }
.platform-form-note { margin: 0 0 4px; font-size: 12px; line-height: 1.6; }
.platform-row-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.platform-row-actions :deep(.el-button) { margin: 0; }
.quota-cell { display: grid; gap: 2px; white-space: nowrap; font-size: 12px; }
.quota-line { font-variant-numeric: tabular-nums; }
.quota-line strong { color: var(--text); font-weight: 600; }
.renewal-cell { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; white-space: nowrap; font-size: 12px; font-variant-numeric: tabular-nums; }
.quota-error { margin: 0 0 8px; color: #b42318; font-size: 12px; line-height: 1.6; }
.member-drawer { display: grid; gap: 10px; }
.member-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; font-size: 13px; }
.member-note { margin: 0; font-size: 12px; line-height: 1.6; }
.member-table-wrap { padding: 0; }
.member-id { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; font-weight: 400; overflow-wrap: anywhere; }
.member-memberships { line-height: 1.7; overflow-wrap: anywhere; }
.member-total { margin: 0; font-size: 12px; }
@media (max-width: 700px) {
  .platform-row-actions :deep(.el-button) { flex: none; }
}
</style>
