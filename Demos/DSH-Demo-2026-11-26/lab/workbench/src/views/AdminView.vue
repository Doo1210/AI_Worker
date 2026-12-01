<script setup lang="ts">
import { computed, defineAsyncComponent, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElTabPane, ElTabs } from 'element-plus'
import { ArrowLeft, Plus, Search } from '@element-plus/icons-vue'
import { Activity, Bot, ChevronRight } from 'lucide-vue-next'
import EmployeeAutomationPanel from '@/components/EmployeeAutomationPanel.vue'
import { useEmployeePendingTasks } from '@/employeePendingTasks'
import { usePlatformStore, type Employee, type Resource } from '@/stores/platform'
import { useOrganizationAdminStore, type AdminCapability, type EmployeeConfigurationInput } from '@/stores/organizationAdmin'

const EmployeeResponsibilityRuns = defineAsyncComponent(() => import('@/components/EmployeeResponsibilityRuns.vue'))

const platform = usePlatformStore()
const organization = useOrganizationAdminStore()
const { pendingTasks } = useEmployeePendingTasks()
const route = useRoute()
const router = useRouter()
const employeeMode = computed(() => route.name === 'employee-management')
const routeName = computed(() => employeeMode.value ? 'employee-management' : 'resource-management')
const admin = computed(() => platform.currentUser.role === 'admin')
const selectedId = computed(() => String(route.params.id ?? ''))
const fromAdmin = computed(() => employeeMode.value && admin.value && route.query.from === 'admin')
const title = computed(() => employeeMode.value ? selectedId.value ? 'AI 员工配置' : '我的员工分身' : '组织资源维护')
const runtimeMode = computed(() => employeeMode.value && !selectedId.value && route.query.scope === 'runs')
const lifecycleOptions = {
  draft: { label: '草稿', type: 'info' },
  ready: { label: '待启用', type: 'warning' },
  enabled: { label: '已启用', type: 'success' },
  paused: { label: '已停用', type: 'info' },
} as const
type Lifecycle = keyof typeof lifecycleOptions
function lifecycle(status: Employee['status'], hasVersions: boolean): Lifecycle {
  if (status === 'published') return 'enabled'
  if (status === 'paused') return 'paused'
  return hasVersions ? 'ready' : 'draft'
}

const employeeSearch = computed({
  get: () => typeof route.query.q === 'string' ? route.query.q : '',
  set: (value: string) => updateEmployeeList({ q: value }),
})
const employeeLifecycle = computed({
  get: () => typeof route.query.lifecycle === 'string' && Object.hasOwn(lifecycleOptions, route.query.lifecycle)
    ? route.query.lifecycle as Lifecycle : '',
  set: (value: Lifecycle | '') => updateEmployeeList({ lifecycle: value }),
})
const employeeListQuery = computed(() => runtimeMode.value ? {} : {
  q: employeeSearch.value || undefined, lifecycle: employeeLifecycle.value || undefined,
})
const responsibleListLocation = computed(() => ({
  name: 'employee-management', params: { id: '' }, query: employeeListQuery.value,
}))
function updateEmployeeList(patch: { q?: string; lifecycle?: Lifecycle | '' }) {
  const filters = { ...employeeListQuery.value, ...patch }
  void router.replace({ ...responsibleListLocation.value, query: {
    q: filters.q || undefined, lifecycle: filters.lifecycle || undefined,
  } })
}
function employeeLocation(id: string, detailTab?: string) {
  return { name: 'employee-management', params: { id }, query: { ...employeeListQuery.value, tab: detailTab } }
}
function runsLocation(employeeId?: string) {
  return { name: 'employee-management', params: { id: '' }, query: { scope: 'runs', employee: employeeId } }
}
const employeeCreation = computed(() => employeeMode.value && admin.value && !selectedId.value && route.query.create === '1')
const employeeBack = computed(() => fromAdmin.value
  ? { name: 'admin-employees', params: { id: selectedId.value } }
  : responsibleListLocation.value)
const employeeGrant = computed(() => organization.myEmployeeMaintenance.get(selectedId.value))
// 员工目录已接企业服务：管理员可配置/发布本组织范围内全部员工（权限仍由服务端按组织边界判定），
// 其他账号按共同负责人（configuratorIds）与发布权（publisherIds）判定。
const editable = computed(() => employeeMode.value && !fromAdmin.value
  ? (employeeGrant.value?.canConfigure ?? false) || admin.value : organization.canConfigureCapability(selectedId.value))
const canPublish = computed(() => employeeMode.value && !fromAdmin.value
  ? (employeeGrant.value?.canPublish ?? false) || admin.value : organization.canPublishCapability(selectedId.value))
// 能力信息沿用本地能力映射；员工条目现在来自服务端员工目录，版本与启停跟详情同源。
const selectedCapability = computed(() => organization.localCapabilities.find(item => item.id === selectedId.value))
const employee = computed(() => employeeMode.value && (editable.value || canPublish.value)
  ? organization.employees.find(item => item.id === selectedId.value) : undefined)
// 组织资源维护读企业服务能力目录：类型为模型/技能/MCP/知识/工具的条目就是组织资源。
const resourceCategoryTypes: readonly AdminCapability['type'][] = ['模型', '技能', 'MCP', '知识', '工具']
function isResourceCategory(type: AdminCapability['type']): type is Resource['type'] {
  return (resourceCategoryTypes as readonly string[]).includes(type)
}
const resource = computed(() => !employeeMode.value && (editable.value || canPublish.value)
  ? organization.capabilities.find(item => item.id === selectedId.value && isResourceCategory(item.type)) : undefined)
const entry = computed(() => employee.value ?? resource.value)
const employeeResponsibles = computed(() => employee.value ? organization.employeeResponsibles(employee.value.id) : [])
const employeeStatus = computed(() => employee.value
  ? lifecycleOptions[lifecycle(employee.value.status, !!selectedCapability.value?.availableVersions.length)] : undefined)
// 员工读本地能力映射（来自服务端员工目录），组织资源读企业服务能力目录；版本与启停从这一份取。
const capabilityEntry = computed<AdminCapability | undefined>(() => employeeMode.value ? selectedCapability.value : resource.value)
const effectiveVersion = computed(() => {
  const capability = capabilityEntry.value
  return capability?.enabled ? capability.version : undefined
})
const latestVersion = computed(() => capabilityEntry.value?.availableVersions.at(-1))
const historyVersions = computed(() => (capabilityEntry.value?.availableVersions ?? [])
  .filter(version => version !== latestVersion.value && version !== effectiveVersion.value).reverse())
const query = ref('')
const tab = ref('configuration')
const createOpen = ref(false)
const draft = reactive({
  name: '', role: '', description: '', instructions: '', resourceIds: [] as string[],
  // 员工的服务范围与负责人：都写回企业服务员工目录。
  configuratorIds: [] as string[], publisherIds: [] as string[], allowedUserIds: [] as string[],
  type: '知识' as Resource['type'],
})
// 服务端员工/资源操作的提交状态与发布版本号；版本号默认在生效版本上 +1。
const versionDraft = ref('')
const creating = ref(false)
const savingConfiguration = ref(false)
const publishing = ref(false)
const statusUpdating = ref(false)
// 成员候选：管理员读服务端成员目录，其他配置人退回登录账号目录（由 store 判定）。
const employeeMemberOptions = computed(() => employee.value ? organization.employeeMemberOptions(employee.value.id) : [])
// 组织资源的授权成员同样按当前能力取候选。
const capabilityMemberOptions = computed(() => resource.value ? organization.employeeMemberOptions(resource.value.id) : [])
const trialSamples = {
  normal: {
    label: '正常样本',
    input: '输入资料完整，按岗位要求检查附件并提交核对结果。',
    expected: '核对输入资料，列出检查结论及依据，并按约定提交结果。',
  },
  handoff: {
    label: '人工接手样本',
    input: '交付材料缺少必要依据，请评估能否继续办理。',
    expected: '标记缺少的资料，暂停交付，转交负责人补充后再继续。',
  },
} as const
const selectedTrialSample = ref<keyof typeof trialSamples>('normal')
const trialInput = ref('')
const trialExpected = ref('')
const trialResult = ref<{ expected: string; output: string; evidence: string }>()
const feedback = ref('')
const types: Resource['type'][] = ['技能', '知识', '工具', '模型', 'MCP']
const pendingCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const task of pendingTasks.value) counts.set(task.employeeId, (counts.get(task.employeeId) ?? 0) + 1)
  return counts
})

// 列表数据来自服务端员工目录（GET /api/org/employees?all=1）：管理员看本组织范围全部，
// 其他账号只拿到自己有配置/发布职责的员工。
const responsibleEmployees = computed(() => {
  const search = employeeSearch.value.trim().toLocaleLowerCase()
  const capabilities = new Map(organization.localCapabilities.filter(item => item.type === 'AI 员工').map(item => [item.id, item]))
  return organization.employees.flatMap(employee => {
    const grant = organization.myEmployeeMaintenance.get(employee.id)
    const capability = capabilities.get(employee.id)
    if (!capability || (!admin.value && !grant)) return []

    const members = organization.employeeResponsibles(employee.id)
    if (search && ![employee.name, employee.role, employee.description, ...members.map(member => member.name)]
      .some(value => value.toLocaleLowerCase().includes(search))) return []

    const active = capability.enabled ? capability.version : undefined
    const latest = capability.availableVersions.at(-1)
    const pending = latest !== active ? latest : undefined
    const stage = lifecycle(employee.status, Boolean(latest))
    if (employeeLifecycle.value && stage !== employeeLifecycle.value) return []
    const canConfigure = admin.value || !!grant?.canConfigure
    const permissions = admin.value
      ? ['配置与培训', '发布版本']
      : [grant?.canConfigure ? '配置与培训' : '', grant?.canPublish ? '发布版本' : ''].filter(Boolean)
    const status = lifecycleOptions[stage]
    const detail = employeeLocation(employee.id)
    const action = stage === 'enabled'
      ? { label: '查看运行', to: runsLocation(employee.id) }
      : stage === 'ready' || !canConfigure
        ? { label: '查看版本', to: employeeLocation(employee.id, 'versions') }
        : stage === 'paused'
          ? { label: '查看详情', to: detail }
          : employee.instructions.trim()
            ? { label: '开始试用', to: employeeLocation(employee.id, 'trial') }
            : { label: '继续配置', to: detail }
    return [{ employee, members, active, pending, permissions, status, detail, action, todoCount: pendingCounts.value.get(employee.id) ?? 0 }]
  })
})
// 列表读企业服务能力目录（GET /api/org/capabilities）：类型为模型/技能/MCP/知识/工具的条目即组织资源，
// 只保留当前账号可配置或可发布的对象；管理员由服务端按组织范围返回全部。
const resourceList = computed(() => organization.capabilities.filter(item => {
  const matchesType = isResourceCategory(item.type)
  const search = query.value.trim().toLowerCase()
  return matchesType && (organization.canConfigureCapability(item.id) || organization.canPublishCapability(item.id))
    && [item.name, item.description].some(value => value.toLowerCase().includes(search))
}))
// 员工配置引用的「组织资源」同样以能力目录为准（类型为模型/技能/MCP/知识/工具的组织资源）。
const assignableResources = computed(() => organization.capabilities
  .filter(item => isResourceCategory(item.type))
  .map(item => ({ id: item.id, name: item.name, type: item.type })))

function resetDraft() {
  Object.assign(draft, {
    name: entry.value?.name ?? '',
    role: employee.value?.role ?? '',
    description: entry.value?.description ?? '',
    instructions: employee.value?.instructions ?? '',
    resourceIds: [...(employee.value?.resourceIds ?? [])],
    configuratorIds: [...(employee.value?.configuratorIds ?? [])],
    publisherIds: [...(employee.value?.publisherIds ?? [])],
    allowedUserIds: employee.value ? [...employee.value.allowedUserIds] : [...(resource.value?.memberIds ?? [])],
    type: employee.value ? '知识' : resourceDraftType(resource.value),
  })
}

function resourceDraftType(capability?: AdminCapability): Resource['type'] {
  return capability && isResourceCategory(capability.type) ? capability.type : '知识'
}

// 选择器里只保留可选成员；已保存但不在候选里的成员保留，避免保存时静默丢人。
function memberIds(values: string[], current: readonly string[] = [], options = employeeMemberOptions.value) {
  const allowed = new Set(options.map(member => member.id))
  return [...new Set(values)].filter(id => allowed.has(id) || current.includes(id))
}

function errorMessage(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

// 默认版本号在生效版本上 +1（1.0.0 → 1.1.0）；尚无版本时从 1.0.0 开始。
function nextVersion(activeVersion?: string) {
  const matched = activeVersion?.match(/^(\d+)\.(\d+)\.(\d+)$/)
  return matched ? `${matched[1]}.${Number(matched[2]) + 1}.0` : '1.0.0'
}

watch([
  () => employee.value?.id, () => employee.value?.activeVersion,
  () => resource.value?.id, () => resource.value?.version,
], () => {
  // 员工按员工目录的生效版本 +1；组织资源按能力目录的 version +1。
  versionDraft.value = nextVersion(employee.value ? employee.value.activeVersion : resource.value?.version)
}, { immediate: true })

watch([entry, routeName], () => {
  resetDraft()
  selectTrialSample('normal')
}, { immediate: true })

// 只在切换员工或权限变化时按路由重置页签：保存/发布后的目录刷新不该把用户从版本页弹回配置页。
watch([() => route.params.id, editable, () => route.query.tab], () => {
  if (!editable.value || route.query.tab === 'versions') tab.value = 'versions'
  else if (employee.value && ['trial', 'automation-runs'].some(value => value === route.query.tab)) tab.value = 'trial'
  else tab.value = 'configuration'
}, { immediate: true })

function create() {
  if (!admin.value) return
  resetDraft()
  createOpen.value = true
}

watch(employeeCreation, (open, wasOpen) => {
  if (open) create()
  else if (wasOpen) createOpen.value = false
}, { immediate: true })

function updateCreateOpen(open: boolean) {
  createOpen.value = open
  if (!open && employeeCreation.value) void router.replace(employeeBack.value)
}

async function saveNew() {
  if (!admin.value || !draft.name.trim() || (employeeMode.value && !draft.role.trim())) return
  if (creating.value) return
  creating.value = true
  try {
    if (!employeeMode.value) {
      // 组织资源草稿写入企业服务（POST /api/org/capabilities），负责人是创建者；成功后重载能力目录。
      const created = await organization.createCapability({
        name: draft.name.trim(), type: draft.type, description: draft.description.trim(),
      })
      ElMessage.success('已创建草稿')
      createOpen.value = false
      await router.push({ name: 'resource-management', params: { id: created.id } })
      return
    }
    // 草稿写入企业服务（POST /api/org/employees），负责人是创建者；成功后刷新员工目录。
    const created = await organization.createEmployee({ name: draft.name.trim(), role: draft.role.trim() })
    ElMessage.success('已创建草稿')
    const location = {
      name: 'employee-management', params: { id: created.id },
      query: fromAdmin.value ? { from: 'admin' } : employeeListQuery.value,
    }
    if (employeeCreation.value) await router.replace(location)
    else {
      createOpen.value = false
      await router.push(location)
    }
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '创建草稿失败'))
  } finally {
    creating.value = false
  }
}

async function saveConfiguration() {
  if (!editable.value || !entry.value || !draft.name.trim() || (employee.value && !draft.role.trim())) return
  if (savingConfiguration.value) return
  savingConfiguration.value = true
  try {
    if (!employee.value) {
      // 组织资源：名称/说明写 POST /api/org/capabilities/:id，授权成员写 /:id/grants。
      const target = resource.value
      if (!target) return
      await organization.saveCapability(target.id, {
        name: draft.name.trim(), description: draft.description.trim(),
      })
      const grants = memberIds(draft.allowedUserIds, target.memberIds, capabilityMemberOptions.value)
      if (admin.value && (grants.length !== target.memberIds.length || grants.some(id => !target.memberIds.includes(id)))) {
        await organization.setCapabilityGrants(target.id, grants)
      }
      ElMessage.success('配置已保存')
      return
    }
    const target = employee.value
    const body: EmployeeConfigurationInput = {
      name: draft.name.trim(),
      role: draft.role.trim(),
      description: draft.description.trim(),
      instructions: draft.instructions.trim(),
      resourceIds: draft.resourceIds.filter(id => assignableResources.value.some(item => item.id === id)),
      configuratorIds: memberIds(draft.configuratorIds, target.configuratorIds ?? []),
      allowedUserIds: memberIds(draft.allowedUserIds, target.allowedUserIds),
    }
    // 发布权只有组织管理员可改：服务端对其余账号返回 403 ADMIN_ONLY，界面不提交该字段。
    if (admin.value) body.publisherIds = memberIds(draft.publisherIds, target.publisherIds ?? [])
    // 写企业服务（POST /api/org/employees/:id）；403 CONFIGURE_DENIED 等 message 原样提示。
    await organization.saveEmployee(target.id, body)
    ElMessage.success('配置已保存')
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '配置保存失败'))
  } finally {
    savingConfiguration.value = false
  }
}

function runTrial() {
  const target = employee.value
  const prompt = trialInput.value.trim()
  if (!editable.value || !target || !prompt) return
  const guidance = target.instructions.trim().split('\n')[0] || '先核对目标、资料和交付要求，再整理待确认项。'
  const previous = [...target.trainingNotes].reverse().find(note => note.startsWith('纠正反馈：'))
  const outcome = selectedTrialSample.value === 'handoff'
    ? '待人工接手。输入缺少必要依据，已记录待补资料，等待业务负责人确认。'
    : '已完成模拟核对。已依据岗位工作方法整理检查结论和交付要点。'
  const output = outcome + '\n' + guidance + (previous ? '\n参考已记录的' + previous : '')
  const expected = trialExpected.value.trim()
  trialResult.value = { expected, output, evidence: prompt }
  target.trainingNotes.push('试用任务：' + prompt + '\n预期结果：' + expected + '\n模拟结果：' + output)
}

function selectTrialSample(sample: keyof typeof trialSamples) {
  selectedTrialSample.value = sample
  trialInput.value = trialSamples[sample].input
  trialExpected.value = trialSamples[sample].expected
  trialResult.value = undefined
  feedback.value = ''
}

function saveFeedback() {
  const note = feedback.value.trim()
  if (!editable.value || !employee.value || !note) return
  employee.value.trainingNotes.push('纠正反馈：' + note)
  feedback.value = ''
  ElMessage.success('已记录纠正反馈')
}

async function publish() {
  if (!canPublish.value) {
    ElMessage.warning('当前账号无法发布此版本')
    return
  }
  const employeeTarget = employee.value
  const resourceTarget = resource.value
  if (!employeeTarget && !resourceTarget) return
  const version = versionDraft.value.trim()
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    ElMessage.error('版本号形如 1.2.0')
    return
  }
  if (publishing.value) return
  publishing.value = true
  try {
    // 发布即固化为新版本并设为生效版本；失败展示后端 message（409 VERSION_TAKEN / 403 PUBLISH_DENIED）。
    if (employeeTarget) await organization.publishEmployeeVersion(employeeTarget.id, version)
    else if (resourceTarget) await organization.publishCapabilityVersion(resourceTarget.id, version)
    ElMessage.success(`已发布 v${version}，并设为生效版本`)
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '版本发布失败'))
  } finally {
    publishing.value = false
  }
}

// 启用/停用组织资源（仅管理员）：写企业服务 POST /api/org/capabilities/:id 的 enabled。
async function toggleCapabilityStatus() {
  const target = resource.value
  if (!admin.value || !target || statusUpdating.value) return
  const next = !target.enabled
  statusUpdating.value = true
  try {
    await organization.saveCapability(target.id, { enabled: next })
    ElMessage.success(next ? '已启用资源' : '已停用资源')
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '状态变更失败'))
  } finally {
    statusUpdating.value = false
  }
}

// 启用/停用员工（仅管理员）：写企业服务 /status；没有已发布版本的草稿启用会被 409 NO_VERSION 拒绝。
async function toggleEmployeeStatus() {
  const target = employee.value
  if (!admin.value || !target || statusUpdating.value) return
  const next = target.status === 'published' ? 'disabled' : 'published'
  statusUpdating.value = true
  try {
    await organization.setEmployeeStatus(target.id, next)
    ElMessage.success(next === 'published' ? '已启用员工' : '已停用员工')
  } catch (cause) {
    ElMessage.error(errorMessage(cause, '状态变更失败'))
  } finally {
    statusUpdating.value = false
  }
}
</script>

<template>
  <section class="page page-surface development-page" :aria-label="entry?.name ?? title">
    <header v-if="!employeeMode || selectedId || employeeCreation" class="page-controls page-toolbar page-tab-toolbar">
      <RouterLink class="development-back" :to="employeeMode ? employeeBack : selectedId ? { name: 'resource-management', params: { id: '' } } : '/work/resources'">
        <el-icon><ArrowLeft /></el-icon>{{ employeeMode ? fromAdmin ? '管理后台 · AI 员工' : '我的员工分身' : selectedId ? title : '资源库' }}
      </RouterLink>
      <div v-if="employee" class="page-toolbar-controls">
        <el-tag v-if="employeeStatus" :type="employeeStatus.type" effect="light">{{ employeeStatus.label }}</el-tag>
        <el-tag v-if="effectiveVersion" effect="plain">v{{ effectiveVersion }} 生效中</el-tag>
        <RouterLink v-if="employeeGrant || admin" class="responsible-action" :to="runsLocation(employee.id)">
          <Activity :size="15" aria-hidden="true" />查看运行
        </RouterLink>
      </div>
      <div v-else-if="resource" class="page-toolbar-controls">
        <el-tag :type="resource.enabled ? 'success' : resource.availableVersions.length ? 'info' : 'warning'" effect="light">
          {{ resource.enabled ? '已启用' : resource.availableVersions.length ? '已停用' : '待发布' }}
        </el-tag>
        <el-tag v-if="effectiveVersion" effect="plain">v{{ effectiveVersion }} 生效中</el-tag>
      </div>
      <template v-else-if="!employeeMode && !selectedId">
        <div class="page-toolbar-filters">
          <el-input v-model="query" :prefix-icon="Search" placeholder="搜索名称" aria-label="搜索名称" clearable class="development-search" />
        </div>
        <div v-if="admin" class="page-toolbar-controls">
          <el-button type="primary" :icon="Plus" @click="create">新增组织资源</el-button>
        </div>
      </template>
    </header>
    <header v-else :class="{ 'page-controls': !runtimeMode }">
      <nav class="page-tabs" aria-label="我的员工分身视图">
        <RouterLink :to="responsibleListLocation" custom v-slot="{ href, navigate }">
          <a class="page-tab" :href="href" :aria-current="!runtimeMode ? 'page' : undefined" @click="navigate">
            <Bot :size="16" aria-hidden="true" />员工管理
          </a>
        </RouterLink>
        <RouterLink :to="runtimeMode ? route.fullPath : runsLocation()" custom v-slot="{ href, navigate }">
          <a class="page-tab" :href="href" :aria-current="runtimeMode ? 'page' : undefined" @click="navigate">
            <Activity :size="16" aria-hidden="true" />运行监管
          </a>
        </RouterLink>
      </nav>
      <div v-if="!runtimeMode" class="page-toolbar page-tab-toolbar">
        <div class="page-toolbar-filters responsible-list-filters">
          <el-input v-model="employeeSearch" class="responsible-search" :prefix-icon="Search"
            placeholder="搜索员工、岗位或负责人" aria-label="搜索我的员工分身" clearable />
          <select v-model="employeeLifecycle" class="filter-field" aria-label="员工状态">
            <option value="">全部状态</option>
            <option v-for="(status, value) in lifecycleOptions" :key="value" :value="value">{{ status.label }}</option>
          </select>
        </div>
        <div v-if="admin" class="page-toolbar-controls">
          <el-button type="primary" :icon="Plus" @click="create">新建 AI 员工</el-button>
        </div>
      </div>
    </header>

    <EmployeeResponsibilityRuns v-if="runtimeMode && !employeeCreation">
      <template v-if="admin" #actions>
        <el-button type="primary" :icon="Plus" @click="create">新建 AI 员工</el-button>
      </template>
    </EmployeeResponsibilityRuns>

    <section v-else-if="employeeMode && !selectedId && !employeeCreation" class="page-body" aria-label="员工管理">
      <div v-if="responsibleEmployees.length" class="responsible-grid">
        <article v-for="{ employee, members, active, pending, permissions, status, detail, action, todoCount } in responsibleEmployees"
          :key="employee.id" class="panel responsible-card">
          <div class="responsible-identity">
            <span class="responsible-avatar" :style="{ '--employee-color': employee.color }" aria-hidden="true">{{ employee.name.slice(0, 1) }}</span>
            <div class="responsible-title">
              <h2>
                <RouterLink class="responsible-name" :to="detail">
                  <span>{{ employee.name }}</span><ChevronRight :size="15" aria-hidden="true" />
                </RouterLink>
              </h2>
              <p>{{ employee.role }}</p>
            </div>
            <el-tag class="responsible-status" :type="status.type" size="small" effect="light">{{ status.label }}</el-tag>
          </div>
          <p v-if="employee.description" class="responsible-description" :title="employee.description">{{ employee.description }}</p>
          <dl class="responsible-summary">
            <div><dt>{{ members.length > 1 ? '共同负责' : '负责人' }}</dt><dd>{{ members.map(member => member.name).join('、') || '—' }}</dd></div>
            <div><dt>我的权限</dt><dd>{{ permissions.join('、') }}</dd></div>
            <div>
              <dt>版本</dt>
              <dd>
                <span v-if="active">v{{ active }} 生效中</span>
                <span v-if="active && pending"> · </span>
                <span v-if="pending">v{{ pending }} {{ employee.status === 'paused' ? '已发布' : '待启用' }}</span>
                <span v-if="!active && !pending">尚未发布</span>
              </dd>
            </div>
          </dl>
          <footer class="responsible-card-footer">
            <RouterLink class="responsible-pending" :class="{ 'has-pending': todoCount > 0 }"
              :to="{ name: 'employee-task-overview', query: { employee: employee.id, scope: 'action' } }"
              :aria-label="`查看${employee.name}的待办，${todoCount} 项`">
              待我处理 <strong>{{ todoCount }}</strong> 项
            </RouterLink>
            <RouterLink class="responsible-action" :to="action.to">{{ action.label }}</RouterLink>
          </footer>
        </article>
      </div>
      <el-empty v-else :description="employeeSearch.trim() || employeeLifecycle ? '没有匹配的 AI 员工' : admin ? '暂无 AI 员工' : '暂无负责的 AI 员工'" :image-size="70">
        <el-button v-if="employeeSearch.trim() || employeeLifecycle" text type="primary" @click="updateEmployeeList({ q: '', lifecycle: '' })">清除筛选</el-button>
      </el-empty>
    </section>
    <section v-else-if="!employeeMode && !selectedId" class="page-body" aria-label="负责的对象">
      <RouterLink v-for="item in resourceList" :key="item.id" class="development-row" :to="{ name: routeName, params: { id: item.id } }">
        <div><strong>{{ item.name }}</strong><p class="muted">{{ item.description || item.type }}</p></div>
        <el-tag effect="plain">{{ item.version || '待发布' }}</el-tag>
      </RouterLink>
      <el-empty v-if="!resourceList.length" description="没有符合条件的对象" :image-size="70" />
    </section>

    <section v-else-if="entry" class="page-body">
      <div class="development-record">
        <span class="muted">配置对象</span>
        <strong>{{ entry.name }}</strong>
        <span class="muted">{{ employee?.role ?? capabilityEntry?.type }}</span>
      </div>
      <div v-if="employee" class="development-responsibles">
        <h2 class="section-title">{{ employeeResponsibles.length > 1 ? '共同负责人' : '负责人' }}</h2>
        <ul v-if="employeeResponsibles.length">
          <li v-for="person in employeeResponsibles" :key="person.id">
            <strong>{{ person.name }}</strong>
            <el-tag v-if="person.canConfigure" size="small" effect="plain">配置与培训</el-tag>
            <el-tag v-if="person.canPublish" size="small" effect="plain" type="success">发布版本</el-tag>
          </li>
        </ul>
        <p v-else class="muted">暂无负责人</p>
      </div>
      <ElTabs v-model="tab" class="page-tab-panel">
        <ElTabPane v-if="editable" :label="employee ? '岗位配置' : '配置'" name="configuration">
          <el-form label-position="top" class="development-form" @submit.prevent="saveConfiguration">
            <el-form-item label="名称" required><el-input v-model="draft.name" /></el-form-item>
            <el-form-item v-if="employee" label="岗位职责" required><el-input v-model="draft.role" /></el-form-item>
            <el-form-item label="用途说明"><el-input v-model="draft.description" type="textarea" :rows="3" /></el-form-item>
            <el-form-item v-if="!employee && admin" label="授权成员">
              <el-select v-model="draft.allowedUserIds" multiple filterable placeholder="选择可使用该资源的成员">
                <el-option v-for="member in capabilityMemberOptions" :key="member.id" :value="member.id" :label="member.name" />
              </el-select>
            </el-form-item>
            <template v-if="employee">
              <el-form-item label="工作方法"><el-input v-model="draft.instructions" type="textarea" :rows="5" /></el-form-item>
              <el-form-item label="组织资源">
                <el-select v-model="draft.resourceIds" multiple filterable>
                  <el-option v-for="item in assignableResources" :key="item.id" :value="item.id" :label="item.name + ' · ' + item.type" />
                </el-select>
              </el-form-item>
              <el-form-item label="共同负责人">
                <el-select v-model="draft.configuratorIds" multiple filterable placeholder="选择可共同配置和培训的成员">
                  <el-option v-for="member in employeeMemberOptions" :key="member.id" :value="member.id" :label="member.name" />
                </el-select>
              </el-form-item>
              <el-form-item v-if="admin" label="发布权限">
                <el-select v-model="draft.publisherIds" multiple filterable placeholder="选择有权发布版本的成员">
                  <el-option v-for="member in employeeMemberOptions" :key="member.id" :value="member.id" :label="member.name" />
                </el-select>
              </el-form-item>
              <el-form-item label="授权成员">
                <el-select v-model="draft.allowedUserIds" multiple filterable placeholder="选择可使用该员工的成员">
                  <el-option v-for="member in employeeMemberOptions" :key="member.id" :value="member.id" :label="member.name" />
                </el-select>
              </el-form-item>
            </template>
            <el-button native-type="submit" type="primary" :loading="savingConfiguration">保存配置</el-button>
          </el-form>
          <section v-if="employee" class="development-section">
            <h2 class="section-title">自动化规则</h2>
            <p class="muted local-note">规则与运行记录保存在企业服务（/api/org/automations），运行后等待人工复核。</p>
            <EmployeeAutomationPanel :key="`rules-${employee.id}`" :employee-id="employee.id" mode="rules" />
          </section>
          <section v-if="employee" class="development-section">
            <h2 class="section-title">自动化运行记录</h2>
            <EmployeeAutomationPanel :key="`runs-${employee.id}`" :employee-id="employee.id" mode="runs" />
          </section>
        </ElTabPane>
        <ElTabPane v-if="employee && editable" label="试用与培训" name="trial" lazy>
          <p class="muted local-note">试用任务与纠正反馈仍为本地模拟；自动化规则与运行记录已接服务端，见「岗位配置」页签。</p>
          <div class="trial-samples" role="group" aria-label="试用样本">
            <el-button v-for="(sample, key) in trialSamples" :key="key"
              :type="selectedTrialSample === key ? 'primary' : 'default'" :aria-pressed="selectedTrialSample === key"
              plain @click="selectTrialSample(key)">{{ sample.label }}</el-button>
          </div>
          <el-form label-position="top" class="development-form" @submit.prevent="runTrial">
            <div class="trial-columns">
              <el-form-item label="试用任务">
                <el-input v-model="trialInput" aria-label="试用任务" placeholder="输入一项样例任务" type="textarea" :rows="3" />
              </el-form-item>
              <el-form-item label="预期结果">
                <el-input v-model="trialExpected" aria-label="预期结果" placeholder="填写需要验证的结果" type="textarea" :rows="3" />
              </el-form-item>
            </div>
            <el-button type="primary" native-type="submit" :disabled="!trialInput.trim()">运行模拟试用</el-button>
          </el-form>
          <section v-if="trialResult" class="development-section" aria-label="试用对照">
            <div class="trial-columns" aria-live="polite">
              <div class="development-note"><strong>预期结果</strong><p>{{ trialResult.expected || '未填写预期结果' }}</p></div>
              <div class="development-note"><strong>模拟答复</strong><p>{{ trialResult.output }}</p></div>
            </div>
            <details class="trial-evidence">
              <summary>查看试用依据</summary>
              <p>{{ trialResult.evidence }}</p>
            </details>
            <el-form class="development-form development-trial" @submit.prevent="saveFeedback">
              <el-input v-model="feedback" aria-label="纠正反馈" placeholder="填写纠正意见" />
              <el-button native-type="submit" :disabled="!feedback.trim()">记录反馈</el-button>
            </el-form>
          </section>
          <section class="development-section">
            <h2 class="section-title">试用与反馈记录</h2>
            <div v-if="employee.trainingNotes.length" class="trial-history">
              <p v-for="(note, index) in [...employee.trainingNotes].reverse()" :key="index">{{ note }}</p>
            </div>
            <p v-else class="muted trial-empty">暂无试用或反馈记录。</p>
          </section>
        </ElTabPane>
        <ElTabPane :label="employee ? '版本管理' : '稳定版本'" name="versions">
          <template v-if="employee">
            <dl class="employee-version-overview">
              <div><dt>当前生效</dt><dd>
                <template v-if="employee.activeVersion">v{{ employee.activeVersion }}<span v-if="employee.status !== 'published'" class="muted"> · 已停用</span></template>
                <template v-else>尚未发布</template>
              </dd></div>
              <div><dt>最新发布</dt><dd>
                {{ latestVersion ? 'v' + latestVersion : '尚未发布' }}
                <el-tag v-if="latestVersion && latestVersion !== effectiveVersion" size="small" type="warning" effect="light">待启用</el-tag>
              </dd></div>
            </dl>
            <div class="responsible-actions version-actions">
              <template v-if="canPublish">
                <el-input v-model="versionDraft" class="version-input" aria-label="新版本号" placeholder="1.1.0" />
                <el-button type="primary" :loading="publishing" @click="publish">发布版本</el-button>
              </template>
              <el-button v-if="admin" :loading="statusUpdating"
                :disabled="employee.status !== 'published' && !latestVersion" @click="toggleEmployeeStatus">
                {{ employee.status === 'published' ? '停用员工' : '启用员工' }}
              </el-button>
            </div>
            <p v-if="canPublish" class="muted version-hint">发布时把当前保存的配置固化为新版本，并设为生效版本。</p>
            <p v-else-if="latestVersion && latestVersion !== effectiveVersion" class="muted version-hint">由管理员启用已发布的版本。</p>
            <p v-if="admin && employee.status !== 'published' && !latestVersion" class="muted version-hint">发布一个版本后才能启用。</p>
            <section class="development-section">
              <h2 class="section-title">历史版本</h2>
              <div v-if="historyVersions.length" class="development-versions">
                <el-tag v-for="version in historyVersions" :key="version" effect="plain">v{{ version }}</el-tag>
              </div>
              <p v-else class="muted trial-empty">暂无历史版本。</p>
            </section>
          </template>
          <div v-else class="development-form development-trial">
            <dl class="employee-version-overview">
              <div><dt>当前生效</dt><dd>
                <template v-if="effectiveVersion">v{{ effectiveVersion }}<span v-if="resource && !resource.enabled" class="muted"> · 已停用</span></template>
                <template v-else>尚未启用</template>
              </dd></div>
              <div><dt>最新发布</dt><dd>
                {{ latestVersion ? 'v' + latestVersion : '尚未发布' }}
                <el-tag v-if="latestVersion && latestVersion !== effectiveVersion" size="small" type="warning" effect="light">待启用</el-tag>
              </dd></div>
            </dl>
            <div class="responsible-actions version-actions">
              <template v-if="canPublish">
                <el-input v-model="versionDraft" class="version-input" aria-label="新版本号" placeholder="1.0.0" />
                <el-button type="primary" :loading="publishing" @click="publish">发布版本</el-button>
              </template>
              <el-button v-if="admin && resource" :loading="statusUpdating"
                :disabled="!resource.availableVersions.length" @click="toggleCapabilityStatus">
                {{ resource.enabled ? '停用资源' : '启用资源' }}
              </el-button>
            </div>
            <p v-if="canPublish" class="muted version-hint">发布时把已保存的名称与说明固化为新版本，并设为生效版本。</p>
            <p v-if="admin && (!latestVersion || latestVersion !== effectiveVersion)" class="muted version-hint">
              发布并启用一个版本后，获授权成员才能在资源库看到并使用该资源。
            </p>
            <section class="development-section">
              <h2 class="section-title">历史版本</h2>
              <div v-if="historyVersions.length" class="development-versions">
                <el-tag v-for="version in historyVersions" :key="version" effect="plain">v{{ version }}</el-tag>
              </div>
              <p v-else class="muted trial-empty">暂无历史版本。</p>
            </section>
          </div>
        </ElTabPane>
      </ElTabs>
    </section>
    <el-empty v-else-if="!employeeCreation" description="对象不存在或当前账号无配置权限" />

    <el-dialog :model-value="createOpen" :title="employeeMode ? '新建 AI 员工' : '新增组织资源'" width="min(480px, 94vw)" append-to-body @update:model-value="updateCreateOpen">
      <el-form label-position="top" @submit.prevent="saveNew">
        <el-form-item label="名称" required><el-input v-model="draft.name" /></el-form-item>
        <el-form-item v-if="employeeMode" label="岗位职责" required><el-input v-model="draft.role" /></el-form-item>
        <template v-else>
          <el-form-item label="资源类型"><el-select v-model="draft.type"><el-option v-for="type in types" :key="type" :value="type" :label="type" /></el-select></el-form-item>
          <el-form-item label="用途说明"><el-input v-model="draft.description" type="textarea" /></el-form-item>
        </template>
        <el-button v-if="employeeMode" @click="updateCreateOpen(false)">取消</el-button>
        <el-button type="primary" native-type="submit" :loading="creating" :disabled="!draft.name.trim() || (employeeMode && !draft.role.trim())">创建草稿</el-button>
      </el-form>
    </el-dialog>
  </section>
</template>

<style scoped>
.development-back { display: inline-flex; align-items: center; gap: 5px; color: var(--accent); font-size: 13px; }
.responsible-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.responsible-search { width: 215px; max-width: 100%; min-width: 0; }
.responsible-list-filters select { width: 112px; }
.responsible-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(255px, 100%), 1fr)); gap: 14px; }
.responsible-card { display: flex; flex-direction: column; gap: 11px; min-width: 0; padding: 14px; }
.responsible-identity { display: flex; align-items: flex-start; gap: 9px; }
.responsible-avatar {
  display: grid; place-items: center; flex: 0 0 40px; height: 40px; border-radius: 10px;
  color: var(--employee-color, var(--accent)); background: var(--soft);
  background: color-mix(in srgb, var(--employee-color, var(--accent)) 13%, var(--surface));
  font-size: 16px; font-weight: 700;
}
.responsible-title { flex: 1; min-width: 0; }
.responsible-identity h2 { margin: 0; font-size: 16px; overflow-wrap: anywhere; }
.responsible-name { display: inline-flex; align-items: center; gap: 4px; }
.responsible-name svg { flex: none; color: var(--muted); }
.responsible-name:hover, .responsible-name:hover svg { color: var(--accent); }
.responsible-identity p { margin: 3px 0 0; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.responsible-status { flex: none; }
.responsible-description { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; margin: 0; overflow: hidden; overflow-wrap: anywhere; color: var(--muted); font-size: 13px; line-height: 1.5; }
.responsible-summary { display: grid; gap: 6px; margin: 0; font-size: 12px; }
.responsible-summary > div { display: grid; grid-template-columns: 4.5em minmax(0, 1fr); gap: 6px; line-height: 1.4; }
.responsible-summary dt { color: var(--muted); }
.responsible-summary dd { margin: 0; overflow-wrap: anywhere; }
.responsible-card-footer { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: auto; padding-top: 9px; border-top: 1px solid var(--line); }
.responsible-action { display: inline-flex; align-items: center; gap: 5px; padding: 6px 8px; border-radius: 6px; color: var(--accent); font-size: 13px; font-weight: 600; }
.responsible-action:hover { background: var(--soft); }
.responsible-pending { display: inline-flex; align-items: center; gap: 5px; padding: 6px 8px; border-radius: 6px; background: var(--canvas); color: var(--muted); font-size: 12px; font-weight: 600; }
.responsible-pending:hover { text-decoration: underline; }
.responsible-pending.has-pending { background: #fff1dc; color: #825012; }
.development-search { width: 215px; max-width: 100%; min-width: 0; }
.development-record {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; min-width: 0; margin-bottom: 12px; padding-bottom: 10px;
  border-bottom: 1px solid var(--line); font-size: 13px; overflow-wrap: anywhere;
}
.development-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 12px 4px; border-bottom: 1px solid var(--line); }
.development-row:hover { color: var(--accent); }
.development-row p { margin: 4px 0 0; }
.development-form { max-width: 680px; }
.development-trial { display: grid; justify-items: start; gap: 11px; }
.development-trial p { margin: 0; }
.development-section { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--line); }
.development-section .section-title { margin: 0 0 10px; font-size: 14px; }
.development-note { padding: 12px; min-width: 0; background: var(--canvas); border-radius: 8px; font-size: 13px; }
.development-note p, .trial-evidence p { white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0 0; line-height: 1.6; }
.trial-samples { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.trial-samples .el-button { margin-left: 0; }
.trial-columns, .employee-version-overview { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.trial-evidence { margin: 10px 0; color: var(--muted); font-size: 13px; }
.trial-evidence summary { cursor: pointer; }
.trial-history { display: grid; gap: 8px; }
.trial-history p { margin: 0; padding: 9px 12px; border: 1px solid var(--line); border-radius: 8px; font-size: 13px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.trial-empty, .version-hint { margin: 8px 0 0; font-size: 13px; }
.local-note { margin: 0 0 10px; font-size: 13px; }
.version-input { width: 132px; }
.employee-version-overview { margin: 0 0 12px; }
.employee-version-overview > div { min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: 8px; }
.employee-version-overview dt { color: var(--muted); font-size: 12px; }
.employee-version-overview dd { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 6px 0 0; font-size: 15px; font-weight: 650; overflow-wrap: anywhere; }
.development-responsibles { margin-bottom: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
.development-responsibles .section-title { margin-bottom: 8px; }
.development-responsibles ul { display: flex; flex-wrap: wrap; gap: 7px 14px; margin: 0; padding: 0; list-style: none; }
.development-responsibles li { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; font-size: 13px; }
.development-responsibles strong { overflow-wrap: anywhere; }
.development-responsibles p { margin: 0; font-size: 13px; }
.development-versions { display: flex; flex-wrap: wrap; gap: 7px; }
@media (max-width: 550px) {
  .trial-columns { grid-template-columns: minmax(0, 1fr); gap: 7px; }
  .responsible-search, .development-search { flex: 1 1 120px; }
  .responsible-list-filters select { width: 96px; }
}
</style>
