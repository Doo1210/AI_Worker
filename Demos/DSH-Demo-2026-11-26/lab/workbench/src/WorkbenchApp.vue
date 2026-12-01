<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import App from './App.vue'
import { api, type LoginOption, type Member, type PersonalState, type EmployeeState } from './backend'
import { usePlatformStore } from './stores/platform'
import { useOrganizationAdminStore } from './stores/organizationAdmin'
import { useSharedWorkspacesStore } from './stores/sharedWorkspaces'
import { useEmployeeAutonomousTasks } from './stores/employeeAutonomousTasks'

const store = usePlatformStore()
const organization = useOrganizationAdminStore()
const router = useRouter()
const ready = ref(false)
const loading = ref(true)
const error = ref('')
const accounts = ref<LoginOption[]>([])
const userId = ref('li')
const orgId = ref('')
const account = computed(() => accounts.value.find(user => user.id === userId.value))
// 会话失效（401）回到登录页；租户被平台停用时网关返回 401 TENANT_DISABLED，
// 把后端 message 留在登录卡片的错误区，而不是静默退回登录页。
interface LoginExpiredDetail { status?: number; code?: string; message?: string }
const requireLogin = (event?: Event) => {
  ready.value = false
  const detail = (event as CustomEvent<LoginExpiredDetail> | undefined)?.detail
  if (detail?.code === 'TENANT_DISABLED' && detail.message) error.value = detail.message
}

async function connect() {
  const member = await api<Member>('/api/me')
  // 平台管理员（平台运营账号）没有客户租户的运行区：只装载账号目录，不请求个人/员工/组织数据
  // （这些接口对平台租户会返回 NO_RUNTIME），登录后直接进平台控制台。
  if (member.platformAdmin) {
    store.connectPlatformAdmin(member, accounts.value)
    // 平台控制台的默认页是租户管理：先换地址再渲染，避免工作门户闪一下。
    if (!window.location.hash.startsWith('#/platform')) await router.replace('/platform/tenants')
    ready.value = true
    return
  }
  const personal = await api<PersonalState>('/api/personal/state')
  const employees = await api<EmployeeState>('/api/employees/state')
  await store.connect(member, personal, accounts.value, employees)
  // 管理后台的组织治理数据来自 /api/org/*；加载失败只记录错误，不阻塞登录。
  try {
    await organization.loadOrganization()
  } catch {
    // loadOrganization 内部已记录 organizationError，这里保证登录壳继续可用。
  }
  // 共享工作空间来自 /api/org/spaces；失败不影响登录，提示信息留在 store.error。
  try {
    await useSharedWorkspacesStore().loadSpaces()
  } catch {
    // loadSpaces 内部已记录 error，登录壳继续可用。
  }
  // 自主任务规则与运行记录来自 /api/org/automations：员工目录与任务总览的计数用它，
  // 加载失败只在对应页面的 store.error 里体现，不阻塞登录。
  try {
    await useEmployeeAutonomousTasks().loadAutomations()
  } catch {
    // loadAutomations 内部已记录 error，登录壳继续可用。
  }
  ready.value = true
}
async function login() {
  loading.value = true
  error.value = ''
  try {
    await api('/login', { userId: userId.value, orgId: orgId.value || account.value?.memberships[0]?.orgId })
    await connect()
  } catch (cause) {
    // 登录失败直接展示后端 message：账号/组织无效，或租户已被平台停用（403 TENANT_DISABLED）
    // 都会把说明显示在登录卡片的错误区。
    error.value = (cause as Error).message
  }
  finally { loading.value = false }
}
onMounted(async () => {
  window.addEventListener('wanwu-login', requireLogin)
  try {
    // 账号目录含平台运营账号（p-admin）：平台管理员在登录页可选，登录后进平台控制台而不是工作门户。
    accounts.value = await api<LoginOption[]>('/login-options')
    await connect()
  } catch (cause) {
    if ((cause as Error).message !== '请先登录') error.value = (cause as Error).message
  } finally { loading.value = false }
})
onUnmounted(() => window.removeEventListener('wanwu-login', requireLogin))
const poll = window.setInterval(() => {
  if (ready.value) void store.refreshEmployees().catch(cause => { store.employeeError = cause.message })
}, 1500)
onUnmounted(() => window.clearInterval(poll))
</script>

<template>
  <App v-if="ready" />
  <main v-else class="login-page">
    <form class="panel login-card" @submit.prevent="login">
      <h1>AI 员工与助理平台</h1>
      <p class="muted">登录个人工作区</p>
      <label>账号
        <select v-model="userId" @change="orgId = ''">
          <option v-for="user in accounts" :key="user.id" :value="user.id">{{ user.name }} · {{ user.tenantId }}</option>
        </select>
      </label>
      <label>当前组织
        <select v-model="orgId">
          <option value="">{{ account?.memberships[0]?.orgName ?? '请选择账号' }}</option>
          <option v-for="org in account?.memberships.slice(1)" :key="org.orgId" :value="org.orgId">{{ org.orgName }}</option>
        </select>
      </label>
      <p v-if="error" role="alert" class="login-error">{{ error }}</p>
      <button class="el-button el-button--primary" :disabled="loading || !account">{{ loading ? '正在连接…' : '进入工作区' }}</button>
      <p class="muted">当前使用验证环境账号。</p>
    </form>
  </main>
</template>

<style scoped>
.login-page { display: grid; min-height: 100dvh; place-items: center; padding: 24px; background: var(--soft); }
.login-card { width: min(420px, 100%); padding: 32px; }
h1 { font-size: 23px; margin: 0 0 12px; }
label { display: grid; gap: 8px; margin: 20px 0; font-size: 14px; }
select { padding: 11px; border: 1px solid var(--line); border-radius: 8px; background: white; font: inherit; }
.login-card > button { width: 100%; margin: 8px 0; }
.login-card > p:last-child { font-size: 12px; text-align: center; }
.login-error { color: #b42318; }
</style>
