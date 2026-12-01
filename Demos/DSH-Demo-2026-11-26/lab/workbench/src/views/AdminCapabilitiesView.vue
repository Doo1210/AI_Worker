<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft, ArrowUpRight, BookOpen, Bot, Cpu, LayoutGrid, Plug, Search, Sparkles, Wrench,
} from 'lucide-vue-next'
import { ElMessage } from 'element-plus'
import { adminCatalogs, adminCapabilityLink, type AdminCatalogName } from '@/adminCatalogs'
import { useOrganizationAdminStore, type AdminCapability, type AdminConnection } from '@/stores/organizationAdmin'
import { usePlatformStore } from '@/stores/platform'

const route = useRoute()
const router = useRouter()
const platform = usePlatformStore()
const organization = useOrganizationAdminStore()
const isAdmin = computed(() => platform.currentUser.role === 'admin')

const typeIcons = {
  组织助理: Sparkles, 'AI 员工': Bot, 工作台: LayoutGrid, 模型: Cpu,
  技能: Wrench, MCP: Plug, 知识: BookOpen, 工具: Wrench,
}
const connectionTypes: Partial<Record<AdminCapability['type'], AdminConnection['type']>> = {
  模型: '模型', MCP: 'MCP', 工作台: '业务系统',
}

const search = ref('')
const statusFilter = ref('')
const memberDraft = ref<string[]>([])
const includePair = ref(true)
const pairDraft = ref('')
const maintainerDraft = ref('')
const configuratorDraft = ref<string[]>([])
const publisherDraft = ref<string[]>([])
const versionDraft = ref('')
const connectionDraft = ref('')
const activationOpen = ref(false)

const catalogName = computed(() => route.name as AdminCatalogName)
const catalog = computed(() => adminCatalogs[catalogName.value] ?? adminCatalogs['admin-workbenches'])
const typeOptions = computed<readonly AdminCapability['type'][]>(() => catalog.value.types)
const typeFilter = computed(() => typeOptions.value.find(type => type === route.query.type)
  ?? (catalogName.value === 'admin-resources' ? '' : typeOptions.value[0]))
const selected = computed(() => organization.capabilities.find(item => item.id === route.params.id && typeOptions.value.includes(item.type)))
const listLink = computed(() => ({
  name: catalogName.value,
  params: { id: '' },
  query: route.query.type !== undefined || catalogName.value === 'admin-resources'
    ? { type: route.query.type }
    : { type: selected.value?.type === '组织助理' ? '组织助理' : undefined },
}))
const paired = computed(() => organization.capabilities.find(item => item.id === selected.value?.pairedId))
const pairedType = computed(() => selected.value?.type === '工作台' ? '组织助理'
  : selected.value?.type === '组织助理' ? '工作台' : undefined)
const pairOptions = computed(() => organization.capabilities.filter(item => item.type === pairedType.value
  && (!item.pairedId || item.pairedId === selected.value?.id)))
const newPairedMemberCount = computed(() => {
  if (!selected.value || !paired.value) return 0
  const primaryMembers = selected.value.memberIds
  const pairedMembers = paired.value.memberIds
  return memberDraft.value.filter(id => !primaryMembers.includes(id) && !pairedMembers.includes(id)).length
})
const linkedConnection = computed(() => organization.connections.find(connection => connection.id === selected.value?.connectionId))
// 组织助理的启停走助理接口：草稿/停用状态的助理后端会按版本给出结论，这里不按能力就绪状态提前拦截。
const selectedIsServerAssistant = computed(() => Boolean(selected.value
  && organization.serverAssistants.some(row => row.id === selected.value?.id)))
const supportedConnectionType = computed(() => selected.value && connectionTypes[selected.value.type])
const availableConnections = computed(() => organization.connections.filter(connection => connection.type === supportedConnectionType.value))
const dependencies = computed(() => organization.capabilities.filter(item => selected.value?.dependencyIds.includes(item.id)))
const dependents = computed(() => organization.capabilities.filter(item => selected.value && item.dependencyIds.includes(selected.value.id)))
const affectedMembers = computed(() => organization.visibleMembers.filter(member => selected.value?.memberIds.includes(member.id)))
const availableConfigurators = computed(() => organization.visibleMembers.filter(member => member.id !== selected.value?.maintainerId
  && (member.status !== 'disabled' || selected.value?.configuratorIds.includes(member.id))))
const developmentLink = computed(() => {
  const item = selected.value
  if (!item || !organization.canConfigureCapability(item.id)) return undefined
  // 组织助理配置页与服务端助理目录同源；员工配置页读服务端员工目录；资源维护页读企业服务能力目录。
  if (item.type === '组织助理') {
    if (!organization.serverAssistants.some(assistant => assistant.id === item.id)) return undefined
    return { path: '/work/assistants/manage', query: { assistant: item.id } }
  }
  if (item.type === 'AI 员工') {
    if (!organization.employees.some(employee => employee.id === item.id)) return undefined
    return { name: 'employee-management', params: { id: item.id }, query: { from: 'admin' } }
  }
  if (item.type !== '工作台') return { path: '/work/resources/manage/' + encodeURIComponent(item.id) }
})

function memberName(id?: string) {
  return organization.visibleMembers.find(member => member.id === id)?.name
}

function employeeRole(id: string) {
  return platform.employees.find(employee => employee.id === id)?.role
}

function selectType(type: AdminCapability['type'] | '') {
  void router.replace({ ...listLink.value, query: { type: type || undefined } })
}

function displayStatus(item: AdminCapability) {
  if (!item.availableVersions.length) return '待发布'
  return item.enabled ? '已启用' : '已停用'
}

function hasConnectionIssue(item: AdminCapability) {
  return !!item.availableVersions.length && !item.ready
}

function statusTone(item: AdminCapability) {
  const status = displayStatus(item)
  if (status === '已启用') return 'success'
  if (status === '已停用') return 'info'
  return 'warning'
}

const filtered = computed(() => {
  const keyword = search.value.trim().toLocaleLowerCase()
  return organization.capabilities.filter(item => {
    if (!typeOptions.value.includes(item.type)) return false
    if (typeFilter.value && item.type !== typeFilter.value) return false
    if (statusFilter.value === '接入未就绪' && !hasConnectionIssue(item)) return false
    if (statusFilter.value && statusFilter.value !== '接入未就绪' && displayStatus(item) !== statusFilter.value) return false
    const configuratorNames = item.configuratorIds.map(id => memberName(id) ?? '')
    return [item.name, item.description, item.type, employeeRole(item.id) ?? '', memberName(item.maintainerId) ?? '', ...configuratorNames]
      .some(value => value.toLocaleLowerCase().includes(keyword))
  })
})

function differentMembers(draft: string[], saved: string[]) {
  return draft.length !== saved.length || draft.some(id => !saved.includes(id))
}

watch(() => route.params.id, () => { activationOpen.value = false })
watch(catalogName, () => {
  search.value = ''
  statusFilter.value = ''
})
watch(newPairedMemberCount, count => { if (!count) includePair.value = true })
watch([selected, () => platform.currentUser.id], ([item, userId], [previous, previousUserId]) => {
  const changedItem = item?.id !== previous?.id || userId !== previousUserId
  if (changedItem || item?.memberIds.join() !== previous?.memberIds.join()) memberDraft.value = [...(item?.memberIds ?? [])]
  if (changedItem || item?.pairedId !== previous?.pairedId) {
    pairDraft.value = item?.pairedId ?? ''
    includePair.value = true
  }
  if (changedItem || item?.publisherIds?.join() !== previous?.publisherIds?.join()) publisherDraft.value = [...(item?.publisherIds ?? [])]
  if (changedItem || differentMembers(item?.configuratorIds ?? [], previous?.configuratorIds ?? [])) {
    configuratorDraft.value = [...(item?.configuratorIds ?? [])]
  }
  if (changedItem || item?.maintainerId !== previous?.maintainerId) maintainerDraft.value = item?.maintainerId ?? ''
  if (changedItem || item?.version !== previous?.version) versionDraft.value = item?.version ?? ''
  if (changedItem || item?.connectionId !== previous?.connectionId) connectionDraft.value = item?.connectionId ?? ''
}, { immediate: true })

// 写失败时优先展示企业服务返回的 message。
function failureMessage(fallback: string) {
  return organization.organizationError || fallback
}

async function saveMembers() {
  const item = selected.value
  if (!item) return
  const includePairedMembers = includePair.value && newPairedMemberCount.value > 0
  if (await organization.setCapabilityMembers(item.id, memberDraft.value, includePairedMembers)) {
    includePair.value = true
    ElMessage.success('已更新使用授权')
  } else {
    ElMessage.error(failureMessage('授权保存失败，请刷新后重试'))
  }
}

async function savePair() {
  const item = selected.value
  if (!item) return
  if (await organization.setCapabilityPair(item.id, pairDraft.value)) ElMessage.success('已更新配套关系')
  else ElMessage.error(failureMessage('配套关系保存失败，请刷新后重试'))
}

async function saveMaintainer() {
  const item = selected.value
  if (!item) return
  if (await organization.setCapabilityMaintainer(item.id, maintainerDraft.value)) ElMessage.success('已更新负责人')
  else ElMessage.error(failureMessage('负责人保存失败，请刷新后重试'))
}

async function saveConfigurators() {
  const item = selected.value
  if (!item) return
  if (await organization.setEmployeeConfigurators(item.id, configuratorDraft.value)) ElMessage.success('已更新共同负责人')
  else ElMessage.error(failureMessage('共同负责人保存失败，请刷新后重试'))
}

async function savePublishers() {
  const item = selected.value
  if (!item) return
  if (await organization.setCapabilityPublishers(item.id, publisherDraft.value)) ElMessage.success('已更新发布权限')
  else ElMessage.error(failureMessage('发布权限保存失败，请刷新后重试'))
}

async function saveVersion() {
  const item = selected.value
  if (!item) return
  if (await organization.setCapabilityVersion(item.id, versionDraft.value)) ElMessage.success('已切换生效版本')
  else ElMessage.error(failureMessage('当前版本无法切换'))
}

async function saveConnection() {
  const item = selected.value
  if (!item) return
  if (await organization.setCapabilityConnection(item.id, connectionDraft.value)) ElMessage.success('已更新接入关联')
  else ElMessage.error(failureMessage('接入关联保存失败，请刷新后重试'))
}

async function saveActivation() {
  const item = selected.value
  if (!item) return
  const enabled = !item.enabled
  if (await organization.setCapabilityEnabled(item.id, enabled)) {
    activationOpen.value = false
    ElMessage.success(enabled ? '已启用' : '已停用')
  } else {
    ElMessage.error(failureMessage('状态变更失败，请检查发布和接入状态'))
  }
}
</script>

<template>
  <div class="page page-surface capabilities-page">
    <el-empty v-if="!isAdmin" description="当前账号没有管理权限" />
    <template v-else-if="!route.params.id">
      <section :aria-label="`${catalog.title}目录`">
        <header class="page-controls">
          <div v-if="typeOptions.length > 1" class="page-tabs" role="group" :aria-label="`${catalog.title}分类`">
            <button v-if="catalogName === 'admin-resources'" class="page-tab" type="button"
              :aria-pressed="!typeFilter" @click="selectType('')">全部</button>
            <button v-for="type in typeOptions" :key="type" class="page-tab" type="button"
              :aria-pressed="typeFilter === type" @click="selectType(type)">
              {{ type }}
            </button>
          </div>
          <div class="page-toolbar page-tab-toolbar">
            <div class="page-toolbar-filters list-filters">
              <el-input v-model="search" :prefix-icon="Search" placeholder="搜索名称、说明或负责人" :aria-label="`搜索${catalog.title}`" clearable />
              <el-select v-model="statusFilter" popper-class="filter-options" placeholder="全部状态" aria-label="状态筛选" clearable>
                <el-option v-for="status in ['已启用', '已停用', '待发布', '接入未就绪']" :key="status" :label="status" :value="status" />
              </el-select>
            </div>
            <div v-if="catalogName === 'admin-employees'" class="page-toolbar-controls list-actions">
              <RouterLink :to="{ name: 'employee-management', params: { id: '' }, query: { from: 'admin', create: '1' } }" class="capability-link">
                新建 AI 员工 <ArrowUpRight :size="14" />
              </RouterLink>
            </div>
          </div>
        </header>
        <ul v-if="filtered.length" class="capability-grid page-body">
          <li v-for="item in filtered" :key="item.id">
            <RouterLink class="panel capability-card" :to="{ ...adminCapabilityLink(item), query: { type: route.query.type } }" :aria-label="`查看${item.name}详情`">
              <div class="capability-card-top">
                <span class="capability-icon" :data-type="item.type" aria-hidden="true">
                  <component :is="typeIcons[item.type]" :size="18" />
                </span>
                <div class="name-text">
                  <h2>{{ item.name }}</h2>
                  <p class="muted">{{ employeeRole(item.id) || item.type }}<template v-if="memberName(item.maintainerId)"> · {{ memberName(item.maintainerId) }}</template></p>
                </div>
                <el-tag size="small" :type="statusTone(item)" effect="light" disable-transitions>{{ displayStatus(item) }}</el-tag>
              </div>
              <dl class="capability-card-metrics">
                <div><dt>生效版本</dt><dd>{{ item.version ?? '—' }}</dd></div>
                <div><dt>授权成员</dt><dd>{{ item.memberIds.length ? item.memberIds.length + ' 人' : '未分配' }}</dd></div>
                <div>
                  <dt>近 7 天用量</dt>
                  <dd v-if="item.usage">{{ item.usage.value }} <small>{{ item.usage.label }}</small></dd>
                  <dd v-else>暂无数据</dd>
                </div>
              </dl>
              <div class="capability-card-footer">
                <span v-if="hasConnectionIssue(item)" class="status-note">接入未就绪</span>
                <span class="capability-link">查看详情 <ArrowUpRight :size="14" aria-hidden="true" /></span>
              </div>
            </RouterLink>
          </li>
        </ul>
        <el-empty v-else :image-size="84" :description="organization.organizationError
          ? '组织数据加载失败：' + organization.organizationError : '没有符合条件的记录'" />
      </section>
    </template>
    <template v-else-if="selected">
      <header class="page-controls page-toolbar page-tab-toolbar">
        <RouterLink :to="listLink" class="back-link"><ArrowLeft :size="15" aria-hidden="true" /> 返回{{ catalog.title }}</RouterLink>
        <div class="page-toolbar-controls detail-links">
          <RouterLink v-if="developmentLink" class="capability-link" :to="developmentLink">
            前往工作门户配置 <ArrowUpRight :size="14" />
          </RouterLink>
          <RouterLink v-if="selected.type === 'AI 员工'" class="capability-link" :to="{ name: 'admin-scenario-runs', query: { employee: selected.id } }">
            查看运行监管 <ArrowUpRight :size="14" />
          </RouterLink>
          <RouterLink v-if="selected.type === 'AI 员工' && developmentLink" class="capability-link" :to="{ ...developmentLink, query: { ...developmentLink.query, tab: 'automation-runs' } }">
            查看规则试跑 <ArrowUpRight :size="14" />
          </RouterLink>
          <RouterLink class="capability-link" :to="{ path: '/admin/changes', query: { target: selected.name } }">
            查看变更记录 <ArrowUpRight :size="14" />
          </RouterLink>
        </div>
      </header>

      <dl class="panel detail-overview">
        <div class="detail-identity"><dt>{{ selected.type }}</dt><dd>{{ selected.name }}</dd></div>
        <div>
          <dt>组织启用</dt>
          <dd>
            <el-tag size="small" :type="statusTone(selected)">{{ displayStatus(selected) }}</el-tag>
            <span v-if="hasConnectionIssue(selected)" class="status-note">接入未就绪</span>
          </dd>
        </div>
        <div><dt>生效版本</dt><dd>{{ selected.version ?? '—' }}</dd></div>
        <div><dt>授权成员</dt><dd>{{ affectedMembers.length }} 人</dd></div>
        <div>
          <dt>近 7 天用量</dt>
          <dd v-if="selected.usage">{{ selected.usage.value }} <small>{{ selected.usage.label }}</small></dd>
          <dd v-else class="muted">暂无数据</dd>
        </div>
      </dl>

      <div class="detail-grid page-body">
        <section class="panel detail-card" aria-labelledby="capability-member-title">
          <div class="card-heading">
            <h2 id="capability-member-title">{{ selected.type === 'AI 员工' ? '服务范围与负责人' : '授权与负责人' }}</h2>
            <span class="muted">{{ affectedMembers.length }} 人</span>
          </div>
          <el-form label-position="top" @submit.prevent="saveMembers">
            <el-form-item label="授权成员">
              <el-select v-model="memberDraft" multiple filterable clearable placeholder="按姓名或部门选择成员" aria-label="授权成员">
                <el-option v-for="member in organization.visibleMembers" :key="member.id" :label="`${member.name} · ${member.department}`" :value="member.id" />
              </el-select>
            </el-form-item>
            <el-checkbox v-if="paired && newPairedMemberCount" v-model="includePair" class="paired-grant">
              同时分配「{{ paired.name }}」<span class="muted"> · {{ newPairedMemberCount }} 人</span>
            </el-checkbox>
            <div class="form-actions">
              <el-button type="primary" native-type="submit" :disabled="!differentMembers(memberDraft, selected.memberIds)">保存授权</el-button>
            </div>
          </el-form>
          <div class="card-divider"></div>
          <el-form label-position="top" @submit.prevent="saveMaintainer">
            <el-form-item :label="selected.type === 'AI 员工' ? '主要负责人' : '维护负责人'">
              <el-select v-model="maintainerDraft" filterable clearable :value-on-clear="''" placeholder="选择负责人" :aria-label="selected.type === 'AI 员工' ? '主要负责人' : '维护负责人'">
                <el-option v-for="member in organization.visibleMembers" :key="member.id" :label="`${member.name} · ${member.department}`" :value="member.id" />
              </el-select>
            </el-form-item>
            <div class="form-actions">
              <el-button native-type="submit" :disabled="maintainerDraft === (selected.maintainerId ?? '')">保存负责人</el-button>
            </div>
          </el-form>
          <template v-if="selected.type === 'AI 员工'">
            <div class="card-divider"></div>
            <el-form label-position="top" @submit.prevent="saveConfigurators">
              <el-form-item label="共同负责人">
                <el-select v-model="configuratorDraft" multiple filterable clearable placeholder="选择可共同配置和培训的成员" aria-label="共同负责人">
                  <el-option v-for="member in availableConfigurators" :key="member.id" :label="`${member.name} · ${member.department}`" :value="member.id" />
                </el-select>
              </el-form-item>
              <div class="form-actions">
                <el-button native-type="submit" :disabled="!differentMembers(configuratorDraft, selected.configuratorIds)">保存共同负责人</el-button>
              </div>
            </el-form>
          </template>
          <template v-if="selected.type !== '工作台'">
            <div class="card-divider"></div>
            <el-form label-position="top" @submit.prevent="savePublishers">
              <el-form-item label="发布权限">
                <el-select v-model="publisherDraft" multiple filterable clearable placeholder="选择有权发布版本的成员" aria-label="发布权限">
                  <el-option v-for="member in organization.visibleMembers" :key="member.id" :label="`${member.name} · ${member.department}`" :value="member.id" />
                </el-select>
              </el-form-item>
              <div class="form-actions">
                <el-button native-type="submit" :disabled="!differentMembers(publisherDraft, selected.publisherIds ?? [])">保存发布权限</el-button>
              </div>
            </el-form>
          </template>
        </section>

        <section v-if="pairedType" class="panel detail-card" aria-labelledby="capability-pair-title">
          <div class="card-heading">
            <h2 id="capability-pair-title">配套关系</h2>
            <RouterLink v-if="paired" :to="adminCapabilityLink(paired)" class="capability-link">
              {{ paired.name }} <ArrowUpRight :size="14" />
            </RouterLink>
          </div>
          <el-form label-position="top" @submit.prevent="savePair">
            <el-form-item :label="`配套${pairedType}`">
              <el-select v-model="pairDraft" clearable filterable :value-on-clear="''" placeholder="选择配套项（可选）" :aria-label="`配套${pairedType}`">
                <el-option v-for="item in pairOptions" :key="item.id" :label="item.name" :value="item.id" />
              </el-select>
            </el-form-item>
            <div class="form-actions">
              <el-button native-type="submit" :disabled="pairDraft === (selected.pairedId ?? '')">保存配套关系</el-button>
            </div>
          </el-form>
        </section>

        <section class="panel detail-card" aria-labelledby="capability-version-title">
          <div class="card-heading"><h2 id="capability-version-title">启停与版本</h2></div>
          <div class="control-row">
            <div>
              <strong>组织启用状态</strong>
              <p class="muted">{{ selected.ready ? '启用后，获授权成员可从工作门户访问。' : displayStatus(selected) === '待发布' ? '有已发布版本后可启用。' : '接入就绪后可启用。' }}</p>
            </div>
            <el-button :disabled="!selected.enabled && !selected.ready && !selectedIsServerAssistant" @click="activationOpen = true">
              {{ selected.enabled ? '停用' : '启用' }}
            </el-button>
          </div>
          <div class="card-divider"></div>
          <p v-if="selectedIsServerAssistant" class="muted empty-note">
            生效版本由发布流程决定（当前 {{ selected.version || '尚未发布' }}），新版本请在组织助理配置页发布。
          </p>
          <el-form v-else-if="selected.availableVersions.length" label-position="top" @submit.prevent="saveVersion">
            <el-form-item label="生效版本">
              <el-select v-model="versionDraft" aria-label="生效版本">
                <el-option v-for="version in selected.availableVersions" :key="version" :label="version" :value="version" />
              </el-select>
            </el-form-item>
            <div class="form-actions">
              <el-button native-type="submit" :disabled="!versionDraft || versionDraft === selected.version">切换版本</el-button>
            </div>
          </el-form>
          <p v-else class="muted empty-note">暂无可用版本。</p>
        </section>

        <section v-if="supportedConnectionType || dependencies.length || dependents.length" class="panel detail-card" aria-labelledby="capability-connection-title">
          <div class="card-heading"><h2 id="capability-connection-title">接入与依赖</h2></div>
          <template v-if="supportedConnectionType">
            <div v-if="linkedConnection" class="connection-row">
              <RouterLink :to="'/admin/connections/' + encodeURIComponent(linkedConnection.id)" class="capability-link">
                {{ linkedConnection.name }} <ArrowUpRight :size="14" />
              </RouterLink>
              <el-tag size="small" :type="linkedConnection.status === '正常' ? 'success' : 'warning'">{{ linkedConnection.status }}</el-tag>
            </div>
            <p v-else class="muted empty-note">尚未关联接入。</p>
            <el-form label-position="top" @submit.prevent="saveConnection">
              <el-form-item label="关联接入">
                <el-select v-model="connectionDraft" clearable :value-on-clear="''" placeholder="选择系统接入" aria-label="关联接入">
                  <el-option v-for="connection in availableConnections" :key="connection.id" :label="`${connection.name} · ${connection.status}`" :value="connection.id" />
                </el-select>
              </el-form-item>
              <div class="form-actions">
                <el-button native-type="submit" :disabled="connectionDraft === (selected.connectionId ?? '')">保存关联</el-button>
              </div>
            </el-form>
          </template>
          <dl v-if="dependencies.length || dependents.length" class="dependency-list">
            <template v-if="dependencies.length">
              <dt>依赖的资源</dt>
              <dd>
                <RouterLink v-for="item in dependencies" :key="item.id" :to="adminCapabilityLink(item)" class="capability-link">{{ item.name }}</RouterLink>
              </dd>
            </template>
            <template v-if="dependents.length">
              <dt>使用此资源的能力</dt>
              <dd>
                <RouterLink v-for="item in dependents" :key="item.id" :to="adminCapabilityLink(item)" class="capability-link">{{ item.name }}</RouterLink>
              </dd>
            </template>
          </dl>
        </section>

        <section class="panel detail-card" aria-labelledby="capability-usage-title">
          <div class="card-heading"><h2 id="capability-usage-title">用量</h2><span class="muted">近 7 天</span></div>
          <template v-if="selected.usage">
            <p class="usage-value">{{ selected.usage.value }} <span>{{ selected.usage.label }}</span></p>
            <p v-if="selected.usage.detail" class="muted">{{ selected.usage.detail }}</p>
          </template>
          <p v-else class="muted empty-note">暂无用量数据。</p>
        </section>
      </div>

      <el-dialog v-model="activationOpen" :title="`${selected.enabled ? '停用' : '启用'}${selected.type}`" width="480px" append-to-body>
        <p class="activation-intro">{{ selected.enabled ? '停用' : '启用' }}「{{ selected.name }}」</p>
        <dl class="impact-list">
          <dt>已授权成员（{{ affectedMembers.length }} 人）</dt>
          <dd>{{ affectedMembers.map(member => member.name).join('、') || '无' }}</dd>
          <template v-if="dependents.length">
            <dt>依赖此资源的能力（{{ dependents.length }} 项）</dt>
            <dd>{{ dependents.map(item => item.name).join('、') }}</dd>
          </template>
        </dl>
        <p v-if="selected.enabled" class="muted">停用后原授权记录保留。</p>
        <template #footer>
          <el-button @click="activationOpen = false">取消</el-button>
          <el-button :type="selected.enabled ? 'danger' : 'primary'" @click="saveActivation">{{ selected.enabled ? '确认停用' : '确认启用' }}</el-button>
        </template>
      </el-dialog>
    </template>
    <el-empty v-else :description="organization.organizationError
      ? '组织数据加载失败：' + organization.organizationError : '未找到此记录'">
      <RouterLink :to="listLink" class="capability-link">返回{{ catalog.title }}</RouterLink>
    </el-empty>
  </div>
</template>

<style scoped>
.capabilities-page { container-type: inline-size; }
.list-filters .el-input { width: min(100%, 204px); }
.list-filters .el-select { width: 112px; }
.list-actions .capability-link { font-size: 13px; }
.capability-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 265px), 1fr)); gap: 14px;
  list-style: none; margin: 0;
}
.capability-grid > li { min-width: 0; }
.capability-card {
  display: flex; flex-direction: column; gap: 13px; height: 100%; min-width: 0; padding: 16px;
  transition: border-color .15s, background .15s;
}
.capability-card:hover { border-color: #bdccf5; background: #fcfdff; }
.capability-card-top { display: flex; align-items: flex-start; gap: 9px; }
.capability-card-top .el-tag { flex: none; }
.capability-card-metrics {
  display: grid; grid-template-columns: .85fr .85fr 1.3fr; gap: 8px; margin: auto 0 0;
  padding-top: 11px; border-top: 1px solid var(--line);
}
.capability-card-metrics > div { min-width: 0; }
.capability-card-metrics dt, .capability-card-metrics small { color: var(--muted); font-size: 11px; }
.capability-card-metrics dd { margin: 4px 0 0; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.capability-card-metrics small { font-weight: 450; }
.capability-card-footer { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.capability-card-footer .status-note { margin-top: 0; }
.capability-card-footer .capability-link { margin-left: auto; }
.capability-icon {
  display: grid; place-items: center; flex: 0 0 34px; width: 34px; height: 34px;
  border-radius: 8px; background: var(--soft); color: var(--accent);
}
.capability-icon[data-type="知识"], .capability-icon[data-type="工作台"] { background: #eaf6ef; color: #287751; }
.capability-icon[data-type="技能"], .capability-icon[data-type="工具"] { background: #fff2e6; color: #955922; }
.capability-icon[data-type="AI 员工"], .capability-icon[data-type="MCP"] { background: #f1edfb; color: #7356b1; }
.name-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.name-text h2 { margin: 0; font-size: 15px; line-height: 1.35; }
.name-text p { margin: 4px 0 0; font-size: 12px; }
.status-note { display: block; margin-top: 4px; color: #955922; font-size: 11px; font-weight: 450; white-space: nowrap; }
.capability-link, .back-link { display: inline-flex; align-items: center; gap: 5px; color: var(--accent); }
.capability-link:hover, .back-link:hover { color: var(--accent-hover); text-decoration: underline; }
.back-link { font-size: 13px; white-space: nowrap; }
.detail-links { font-size: 13px; white-space: nowrap; }
.detail-overview {
  display: grid; grid-template-columns: minmax(0, 1.25fr) repeat(4, minmax(0, 1fr)); margin: 12px 12px 0;
}
.detail-overview > div { padding: 12px 15px; border-right: 1px solid var(--line); }
.detail-overview > div:last-child { border-right: 0; }
.detail-overview dt { color: var(--muted); font-size: 12px; }
.detail-overview dt span { margin-left: 3px; font-size: 11px; }
.detail-overview dd { margin: 5px 0 0; font-weight: 650; overflow-wrap: anywhere; }
.detail-overview small { font-weight: 450; }
.detail-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 14px; }
.detail-card { min-width: 0; padding: 15px; }
.card-heading, .connection-row, .control-row {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
}
.card-heading { margin-bottom: 12px; }
.card-heading h2 { margin: 0; font-size: 16px; }
.card-heading .muted { font-size: 12px; }
.detail-card .el-select { width: 100%; }
.detail-card :deep(.el-form-item) { margin-bottom: 10px; }
.paired-grant { max-width: 100%; height: auto; min-height: 30px; margin: 0 0 8px; white-space: normal; }
.paired-grant :deep(.el-checkbox__label) { overflow-wrap: anywhere; }
.form-actions { display: flex; justify-content: flex-end; }
.card-divider { border-top: 1px solid var(--line); margin: 14px 0; }
.control-row p { margin: 4px 0 0; font-size: 13px; }
.empty-note { margin: 4px 0; }
.connection-row { margin-bottom: 10px; }
.dependency-list { display: grid; gap: 5px; margin: 12px 0 0; }
.dependency-list dt { font-size: 13px; color: var(--muted); }
.dependency-list dd { display: flex; flex-wrap: wrap; gap: 6px 12px; margin: 0; }
.usage-value { margin: 0; font-size: 24px; font-weight: 680; }
.usage-value span { color: var(--muted); font-size: 13px; font-weight: 500; }
.activation-intro { margin-top: 0; font-weight: 650; }
.impact-list { padding: 12px; border-radius: 8px; background: var(--canvas); }
.impact-list dd { margin: 3px 0 8px; overflow-wrap: anywhere; }
.impact-list dd:last-child { margin-bottom: 0; }
@container (max-width: 610px) {
  .detail-grid { grid-template-columns: 1fr; }
}
@container (max-width: 460px) {
  .detail-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .detail-overview > .detail-identity { grid-column: 1 / -1; }
  .detail-overview > div:nth-child(odd) { border-right: 0; }
  .detail-overview > div:nth-child(n+2) { border-top: 1px solid var(--line); }
}
</style>
