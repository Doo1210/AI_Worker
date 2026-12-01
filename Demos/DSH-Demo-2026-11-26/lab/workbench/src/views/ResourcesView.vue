<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Collection, Search } from '@element-plus/icons-vue'
import {
  ArrowRight, Boxes, ChevronDown, ChevronRight, FileCode2, Globe2, History, PanelsTopLeft, Settings2, SquareTerminal, Users,
} from 'lucide-vue-next'
import { ElMessage } from 'element-plus'
import { resourceLibraryLocation, resourceScopeFromQuery, resourceTypeFromQuery, resourceTypeItems, resourceTypes, type ResourceScopeFilter } from '@/resourceNavigation'
import { resourceUnavailableReason } from '@/resourceAvailability'
import { toolCatalogEntry, toolCategories, type ToolCatalogEntry, type ToolCategory } from '@/resourceCatalog'
import { makeId, usePlatformStore, type Resource } from '@/stores/platform'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'

const route = useRoute()
const router = useRouter()
const platform = usePlatformStore()
const organization = useOrganizationAdminStore()
// 组织资源以企业服务能力目录为准（GET /api/org/capabilities）：
// 类型为模型/技能/MCP/知识/工具的能力行映射成现有 Resource 展示结构。
const organizationResources = computed<Resource[]>(() => organization.capabilities
  .filter(item => (resourceTypes as readonly string[]).includes(item.type))
  .map(item => ({
    id: item.id,
    name: item.name,
    type: item.type as Resource['type'],
    description: item.description,
    scope: 'organization',
    ownerId: 'org',
    allowedUserIds: [...item.memberIds],
    // 未启用 → 停用；已启用但接入未就绪 → 未连接；否则可用。
    status: item.enabled ? (item.ready ? '可用' : '未连接') : '停用',
    connectionId: item.connectionId ?? undefined,
    maintainerId: item.maintainerId,
    publisherIds: [...item.publisherIds],
    activeVersion: item.version,
    availableVersions: [...item.availableVersions],
  })))
// 个人资源与成员共享资源仍来自个人 Host 的 /api/personal/state。
// 个人 Host 返回的工具只有英文名与英文长描述，列表里改由 resourceCatalog 提供中文名与短说明。
const allResources = computed<Resource[]>(() => [...organizationResources.value, ...platform.visibleResources])
const canDevelop = computed(() => platform.currentUser.role === 'admin' || organization.capabilities.some(item =>
  (resourceTypes as readonly string[]).includes(item.type)
  && (organization.canConfigureCapability(item.id) || organization.canPublishCapability(item.id))))
const scopes: { value: ResourceScopeFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'own', label: '我的' },
  { value: 'shared', label: '共享' },
]
const statuses: Resource['status'][] = ['可用', '未连接', '停用']
const icons = new Map(resourceTypeItems.map(({ type, icon }) => [type, icon]))
const toolCategoryIcons: Record<ToolCategory, Component> = {
  文件与代码: FileCode2,
  命令与任务: SquareTerminal,
  网络与检索: Globe2,
  协作与智能体: Users,
  会话与记忆: History,
  界面与展示: PanelsTopLeft,
  系统与设置: Settings2,
  其他: Boxes,
}
const typeFilter = computed(() => resourceTypeFromQuery(route.query))
const scopeFilter = computed(() => resourceScopeFromQuery(route.query))
const search = computed({
  get: () => typeof route.query.q === 'string' ? route.query.q : '',
  set: (value: string) => {
    void router.replace(resourceLibraryLocation({ ...route.query, q: value || null }, typeFilter.value))
  },
})
const dialogOpen = ref(false)
const detailMode = ref(false)
const resourceId = ref('')
const name = ref('')
const description = ref('')
const resourceType = ref<Resource['type']>('知识')
const resourceStatus = ref<Resource['status']>('可用')
const selectedResource = computed(() => allResources.value.find(resource => resource.id === resourceId.value))
const selectedTool = computed(() => selectedResource.value?.type === '工具' ? toolInfo(selectedResource.value) : undefined)
const ownerLabel = computed(() => {
  const resource = selectedResource.value
  if (!resource) return ''
  if (resource.scope === 'organization') return '本组织'
  if (isOwnResource(resource)) return `${platform.currentUser.name}（我）`
  return platform.users.find(user => user.id === resource.ownerId)?.name ?? '其他成员'
})
const accessLabel = computed(() => {
  const resource = selectedResource.value
  if (!resource) return ''
  if (resource.scope === 'organization') return '组织内共享使用'
  if (isOwnResource(resource)) return canEdit(resource) ? '归我所有，可编辑' : '归我所有'
  return '已获共享使用权'
})
const maintainerLabel = computed(() => selectedResource.value?.scope === 'organization'
  ? maintainerName(selectedResource.value)
  : '')
const selectedVersion = computed(() => {
  const resource = selectedResource.value
  if (!resource || resource.scope !== 'organization') return ''
  return resource.activeVersion ? `v${resource.activeVersion}` : '未发布'
})
const reason = computed(() => resourceUnavailableReason(selectedResource.value))
// 配置引用同时看个人助理与组织共享助理（后者来自企业服务助理目录）。
const referenceAssistants = computed(() => [
  ...platform.visibleAssistants,
  ...organization.sharedOrganizationAssistants.filter(assistant => !platform.visibleAssistants.some(item => item.id === assistant.id)),
])
const dependencies = computed(() => {
  const id = selectedResource.value?.id
  if (!id) return []
  return [
    ...referenceAssistants.value
      .filter(assistant => assistant.resourceIds.includes(id))
      .map(assistant => ({
        id: assistant.id,
        name: assistant.name,
        kind: '助理',
        to: platform.myAssistants.some(item => item.id === assistant.id)
          ? { path: '/work/assistants', query: { configure: assistant.id } }
          : { path: '/work/assistants', query: { scope: 'shared' } },
      })),
    ...platform.visibleEmployees
      .filter(employee => employee.resourceIds.includes(id))
      .map(employee => ({
        id: employee.id,
        name: employee.name,
        kind: 'AI 员工',
        to: { name: 'employee-contact', params: { id: employee.id } },
      })),
  ]
})

// ---- 搜索与筛选：类型计数按当前来源和搜索词统计，来源计数按当前类型和搜索词统计 ----
const term = computed(() => search.value.trim().toLowerCase())
function toolInfo(resource: Resource): ToolCatalogEntry {
  return toolCatalogEntry(resource.name, resource.description)
}
function resourceTitle(resource: Resource) {
  return resource.type === '工具' ? toolInfo(resource).title : resource.name
}
function resourceShortDescription(resource: Resource) {
  if (resource.type === '工具') return toolInfo(resource).summary || '暂无说明。'
  return resource.description || '暂无资源说明'
}
function searchText(resource: Resource) {
  const parts = [resource.name, resource.description]
  if (resource.type === '工具') parts.push(toolInfo(resource).title)
  return parts.join(' ').toLowerCase()
}
function isOwnResource(resource: Resource) {
  return resource.scope !== 'organization' && resource.ownerId === platform.currentUser.id
}
function matchesType(resource: Resource) {
  return !typeFilter.value || resource.type === typeFilter.value
}
function matchesScope(resource: Resource) {
  if (scopeFilter.value === 'all') return true
  return scopeFilter.value === 'own' ? isOwnResource(resource) : !isOwnResource(resource)
}
function matchesTerm(resource: Resource) {
  return !term.value || searchText(resource).includes(term.value)
}
const filtered = computed(() => allResources.value.filter(resource =>
  matchesType(resource) && matchesScope(resource) && matchesTerm(resource)))
const typeBase = computed(() => allResources.value.filter(resource => matchesScope(resource) && matchesTerm(resource)))
const scopeBase = computed(() => allResources.value.filter(resource => matchesType(resource) && matchesTerm(resource)))
function typeCount(type?: Resource['type']) {
  return type ? typeBase.value.filter(resource => resource.type === type).length : typeBase.value.length
}
function scopeCount(scope: ResourceScopeFilter) {
  if (scope === 'all') return scopeBase.value.length
  return scopeBase.value.filter(resource => scope === 'own' ? isOwnResource(resource) : !isOwnResource(resource)).length
}

// ---- 分组：组织资源在上；个人工具按目录分类折叠；其他个人资源与成员共享靠后 ----
interface ToolItemView {
  resource: Resource
  info: ToolCatalogEntry
}
const organizationItems = computed(() => filtered.value.filter(resource => resource.scope === 'organization'))
const personalToolItems = computed(() => filtered.value.filter(resource =>
  resource.scope !== 'organization' && isOwnResource(resource) && resource.type === '工具'))
const otherPersonalItems = computed(() => filtered.value.filter(resource =>
  resource.scope !== 'organization' && isOwnResource(resource) && resource.type !== '工具'))
const sharedItems = computed(() => filtered.value.filter(resource =>
  resource.scope !== 'organization' && !isOwnResource(resource)))
const personalToolEntries = computed<ToolItemView[]>(() => personalToolItems.value.map(resource => ({
  resource,
  info: toolInfo(resource),
})))
const toolGroups = computed(() => toolCategories
  .map(category => ({
    category,
    icon: toolCategoryIcons[category],
    items: personalToolEntries.value.filter(entry => entry.info.category === category),
  }))
  .filter(group => group.items.length))
const sectionCounts = computed(() => [
  { label: '组织资源', count: organizationItems.value.length },
  { label: '个人工具', count: personalToolItems.value.length },
  { label: '其他个人资源', count: otherPersonalItems.value.length },
  { label: '成员共享', count: sharedItems.value.length },
].filter(section => section.count > 0))
const hasFacetFilters = computed(() => !!typeFilter.value || scopeFilter.value !== 'all')
const hasActiveFilters = computed(() => hasFacetFilters.value || !!search.value.trim())
const emptyMessage = computed(() => {
  if (search.value.trim()) return typeFilter.value || scopeFilter.value !== 'all'
    ? '没有同时符合搜索词和筛选条件的资源'
    : '没有匹配搜索词的资源，试试工具中文名或英文名'
  if (typeFilter.value && scopeFilter.value === 'own') return `你还没有添加「${typeFilter.value}」类型的个人资源`
  if (typeFilter.value) return `暂无可查看的「${typeFilter.value}」资源`
  if (scopeFilter.value === 'own') return '你还没有添加个人资源'
  if (scopeFilter.value === 'shared') return '暂无共享给你的资源'
  return '暂无可查看的资源'
})

// 个人工具分类折叠：默认全部展开；搜索时自动展开，避免结果被折叠藏起来。
const collapsedGroups = ref<ToolCategory[]>([])
function isGroupExpanded(category: ToolCategory) {
  return !collapsedGroups.value.includes(category)
}
function toggleGroup(category: ToolCategory) {
  collapsedGroups.value = isGroupExpanded(category)
    ? [...collapsedGroups.value, category]
    : collapsedGroups.value.filter(item => item !== category)
}
const allGroupsExpanded = computed(() => toolGroups.value.every(group => isGroupExpanded(group.category)))
function toggleAllGroups() {
  collapsedGroups.value = allGroupsExpanded.value ? toolGroups.value.map(group => group.category) : []
}
watch(() => search.value.trim(), value => {
  if (value) collapsedGroups.value = []
})

const title = computed(() => detailMode.value ? (selectedTool.value ? '工具详情' : '资源详情') : resourceId.value ? '编辑个人资源' : '添加个人资源')

watch(() => platform.currentUser.id, () => {
  dialogOpen.value = false
})

function scopeLocation(scope: ResourceScopeFilter) {
  return resourceLibraryLocation({ ...route.query, scope }, typeFilter.value)
}

function resetFilters() {
  void router.replace({ path: '/work/resources' })
}

function canEdit(resource: Resource) {
  return false
}

function maintainerName(resource: Resource) {
  const id = resource.maintainerId
  if (!id) return '未指定'
  return organization.visibleMembers.find(member => member.id === id)?.name
    ?? platform.users.find(user => user.id === id)?.name
    ?? id
}

function open(resource?: Resource) {
  detailMode.value = !!resource && !canEdit(resource)
  resourceId.value = resource?.id ?? ''
  name.value = resource?.name ?? ''
  description.value = resource?.description ?? ''
  resourceType.value = resource?.type ?? typeFilter.value ?? '知识'
  resourceStatus.value = resource?.status ?? '可用'
  dialogOpen.value = true
}

function save() {
  if (detailMode.value || !name.value.trim()) return
  const resource = platform.resources.find((item) => item.id === resourceId.value && canEdit(item))
  if (resourceId.value && !resource) {
    ElMessage.error('此资源当前不可编辑')
    return
  }
  const fields = {
    name: name.value.trim(),
    description: description.value.trim(),
    type: resourceType.value,
    status: resourceStatus.value,
  }
  if (resource) Object.assign(resource, fields)
  else {
    platform.resources.push({
      ...fields,
      id: makeId('resource'),
      scope: 'personal',
      ownerId: platform.currentUser.id,
      allowedUserIds: [platform.currentUser.id],
    })
    void router.replace(resourceLibraryLocation({
      ...route.query,
      scope: scopeFilter.value === 'shared' ? 'own' : scopeFilter.value,
      q: null,
    }, resourceType.value))
  }
  dialogOpen.value = false
  ElMessage.success(resource ? '资源已更新' : '已添加个人资源')
}

</script>

<template>
  <section class="page-surface resources-page" :aria-label="typeFilter ?? '资源库'">
    <header class="page-controls">
      <nav class="page-tabs" aria-label="资源来源">
        <RouterLink
          v-for="item in scopes"
          :key="item.value"
          :to="scopeLocation(item.value)"
          custom
          v-slot="{ href, navigate }"
        >
          <a class="page-tab" :href="href" :aria-current="scopeFilter === item.value ? 'page' : undefined" @click="navigate">
            {{ item.label }}
            <span class="tab-count">{{ scopeCount(item.value) }}</span>
          </a>
        </RouterLink>
      </nav>
      <div class="page-toolbar page-tab-toolbar resource-toolbar">
        <div class="page-toolbar-filters resource-filters">
          <div class="type-tabs" role="group" aria-label="资源类型">
            <RouterLink
              v-for="item in resourceTypeItems"
              :key="item.label"
              :to="resourceLibraryLocation(route.query, item.type)"
              custom
              v-slot="{ href, navigate }"
            >
              <a class="type-tab" :href="href" :aria-current="typeFilter === item.type ? 'page' : undefined" @click="navigate">
                <component :is="item.icon" :size="14" aria-hidden="true" />
                <span>{{ item.type ?? '全部' }}</span>
                <span class="type-tab-count">{{ typeCount(item.type) }}</span>
              </a>
            </RouterLink>
          </div>
        </div>
        <div class="page-toolbar-controls resource-actions">
          <el-input v-model="search" :prefix-icon="Search" class="resource-search" placeholder="搜索资源" aria-label="搜索资源名称或说明" clearable />
          <RouterLink v-if="canDevelop" class="el-button" :to="{ name: 'resource-management' }">组织资源维护</RouterLink>
        </div>
      </div>
    </header>

    <div class="page-body">
      <p v-if="filtered.length" class="resource-overview">
        <span>共 <strong>{{ filtered.length }}</strong> 项</span>
        <template v-for="section in sectionCounts" :key="section.label">
          <span class="summary-dot" aria-hidden="true">·</span>
          <span>{{ section.label }} <strong>{{ section.count }}</strong></span>
        </template>
      </p>

      <div v-if="filtered.length" class="resource-sections">
        <section v-if="organizationItems.length" class="resource-section" aria-labelledby="resources-organization">
          <header class="section-head">
            <div>
              <h2 id="resources-organization">组织资源 <span class="section-count">{{ organizationItems.length }}</span></h2>
              <p>本组织发布，成员按授权使用</p>
            </div>
          </header>
          <div class="org-grid">
            <button
              v-for="resource in organizationItems"
              :key="resource.id"
              type="button"
              class="org-card"
              @click="open(resource)"
            >
              <span class="org-card-head">
                <span class="resource-icon" :data-type="resource.type" aria-hidden="true"><component :is="icons.get(resource.type)" :size="18" /></span>
                <span class="type-badge">{{ resource.type }} · 组织共享</span>
                <span class="status-pill" :data-status="resource.status">{{ resource.status }}</span>
              </span>
              <span class="org-card-name">{{ resource.name }}</span>
              <span class="org-card-desc">{{ resource.description || '暂无资源说明' }}</span>
              <span class="org-card-foot">
                <span class="org-card-meta">维护人 {{ maintainerName(resource) }}<template v-if="resource.activeVersion"> · v{{ resource.activeVersion }}</template></span>
                <span class="card-action">详情<ArrowRight :size="13" aria-hidden="true" /></span>
              </span>
            </button>
          </div>
        </section>

        <section v-if="toolGroups.length" class="resource-section" aria-labelledby="resources-tools">
          <header class="section-head">
            <div>
              <h2 id="resources-tools">个人工具 <span class="section-count">{{ personalToolItems.length }}</span></h2>
              <p>来自你的个人 Host，按用途分类；点开查看完整说明</p>
            </div>
            <button type="button" class="section-toggle" @click="toggleAllGroups">{{ allGroupsExpanded ? '全部收起' : '全部展开' }}</button>
          </header>
          <div class="tool-groups">
            <section v-for="(group, index) in toolGroups" :key="group.category" class="tool-group">
              <button
                type="button"
                class="tool-group-head"
                :aria-expanded="isGroupExpanded(group.category)"
                :aria-controls="'tool-group-' + index"
                @click="toggleGroup(group.category)"
              >
                <component :is="group.icon" :size="15" class="tool-group-icon" aria-hidden="true" />
                <span class="tool-group-name">{{ group.category }}</span>
                <span class="tool-group-count">{{ group.items.length }}</span>
                <component :is="isGroupExpanded(group.category) ? ChevronDown : ChevronRight" :size="14" class="tool-group-chevron" aria-hidden="true" />
              </button>
              <div v-show="isGroupExpanded(group.category)" :id="'tool-group-' + index" class="tool-grid">
                <button
                  v-for="entry in group.items"
                  :key="entry.resource.id"
                  type="button"
                  class="tool-row"
                  @click="open(entry.resource)"
                >
                  <span class="tool-copy">
                    <span class="tool-title">
                      <span class="tool-name">{{ entry.info.title }}</span>
                      <code class="tool-id">{{ entry.resource.name }}</code>
                    </span>
                    <span class="tool-desc">{{ entry.info.summary }}</span>
                  </span>
                  <span class="status-pill" :data-status="entry.resource.status">{{ entry.resource.status }}</span>
                </button>
              </div>
            </section>
          </div>
        </section>

        <section v-if="otherPersonalItems.length" class="resource-section" aria-labelledby="resources-personal">
          <header class="section-head">
            <div>
              <h2 id="resources-personal">其他个人资源 <span class="section-count">{{ otherPersonalItems.length }}</span></h2>
              <p>你添加的个人模型、技能、MCP 与知识</p>
            </div>
          </header>
          <div class="plain-panel">
            <div class="plain-grid">
              <button v-for="resource in otherPersonalItems" :key="resource.id" type="button" class="tool-row" @click="open(resource)">
                <span class="tool-copy">
                  <span class="tool-title">
                    <span class="type-badge">{{ resource.type }}</span>
                    <span class="tool-name">{{ resourceTitle(resource) }}</span>
                  </span>
                  <span class="tool-desc">{{ resourceShortDescription(resource) }}</span>
                </span>
                <span class="status-pill" :data-status="resource.status">{{ resource.status }}</span>
              </button>
            </div>
          </div>
        </section>

        <section v-if="sharedItems.length" class="resource-section" aria-labelledby="resources-shared">
          <header class="section-head">
            <div>
              <h2 id="resources-shared">成员共享 <span class="section-count">{{ sharedItems.length }}</span></h2>
              <p>其他成员共享给你的资源</p>
            </div>
          </header>
          <div class="plain-panel">
            <div class="plain-grid">
              <button v-for="resource in sharedItems" :key="resource.id" type="button" class="tool-row" @click="open(resource)">
                <span class="tool-copy">
                  <span class="tool-title">
                    <span class="type-badge">{{ resource.type }}</span>
                    <span class="tool-name">{{ resourceTitle(resource) }}</span>
                    <code v-if="resource.type === '工具'" class="tool-id">{{ resource.name }}</code>
                  </span>
                  <span class="tool-desc">{{ resourceShortDescription(resource) }}</span>
                </span>
                <span class="status-pill" :data-status="resource.status">{{ resource.status }}</span>
              </button>
            </div>
          </div>
        </section>
      </div>

      <div v-else class="empty">
        <el-icon><Collection /></el-icon>
        <p class="empty-title">{{ emptyMessage }}</p>
        <p v-if="hasActiveFilters" class="empty-hint">可以调整类型、来源或搜索词后再试。</p>
        <div v-if="hasActiveFilters" class="empty-actions">
          <el-button v-if="search.trim()" @click="search = ''">清除搜索</el-button>
          <el-button v-if="hasFacetFilters" @click="resetFilters">重置筛选</el-button>
        </div>
      </div>
    </div>

    <el-dialog v-model="dialogOpen" :title="title" width="min(540px, calc(100vw - 30px))">
      <div class="resource-dialog-body">
        <section v-if="selectedResource" class="resource-summary" aria-label="资源来源与授权">
          <h2 v-if="detailMode">{{ selectedTool?.title ?? selectedResource.name }}</h2>
          <code v-if="detailMode && selectedTool" class="resource-original">{{ selectedResource.name }}</code>
          <dl>
            <div><dt>来源</dt><dd>{{ ownerLabel }}</dd></div>
            <div><dt>我的权限</dt><dd>{{ accessLabel }}</dd></div>
            <div><dt>资源类型</dt><dd>{{ selectedResource.type }}</dd></div>
            <div v-if="selectedTool"><dt>工具分类</dt><dd>{{ selectedTool.category }}</dd></div>
            <div><dt>当前状态</dt><dd>{{ selectedResource.status }}</dd></div>
            <div v-if="selectedResource.scope === 'organization'"><dt>维护人</dt><dd>{{ maintainerLabel }}</dd></div>
            <div v-if="selectedResource.scope === 'organization'"><dt>当前版本</dt><dd>{{ selectedVersion }}</dd></div>
          </dl>
          <p v-if="reason" class="resource-unavailable">{{ reason }}</p>
          <div v-if="detailMode && selectedResource.description" class="resource-detail-text">
            <h3>{{ selectedTool ? '工具完整说明' : '资源说明' }}</h3>
            <p class="muted resource-description">{{ selectedResource.description }}</p>
          </div>
        </section>
        <el-form v-if="!detailMode" label-position="top" @submit.prevent="save">
          <el-form-item label="名称" required><el-input v-model="name" maxlength="60" placeholder="输入资源名称" /></el-form-item>
          <div class="form-row">
            <el-form-item label="类型"><el-select v-model="resourceType"><el-option v-for="type in resourceTypes" :key="type" :value="type" :label="type" /></el-select></el-form-item>
            <el-form-item label="状态"><el-select v-model="resourceStatus"><el-option v-for="status in statuses" :key="status" :value="status" :label="status" /></el-select></el-form-item>
          </div>
          <el-form-item label="用途说明"><el-input v-model="description" type="textarea" :rows="4" maxlength="400" placeholder="说明这项资源能用于哪些工作。" /></el-form-item>
        </el-form>
        <section v-if="selectedResource" class="resource-dependencies" aria-label="配置引用">
          <h3>配置引用</h3>
          <ul v-if="dependencies.length">
            <li v-for="item in dependencies" :key="item.kind + item.id">
              <span>{{ item.kind }}</span>
              <RouterLink :to="item.to" @click="dialogOpen = false">{{ item.name }}</RouterLink>
            </li>
          </ul>
          <p v-else class="muted">你可查看的助理和 AI 员工中，暂无配置引用。</p>
        </section>
      </div>
      <template #footer>
        <el-button @click="dialogOpen = false">{{ detailMode ? '关闭' : '取消' }}</el-button>
        <el-button v-if="!detailMode" type="primary" :disabled="!name.trim()" @click="save">保存资源</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.resource-toolbar { align-items: center; }
.resource-filters { align-items: center; row-gap: 8px; }
.type-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
.type-tab {
  display: inline-flex; align-items: center; gap: 5px; min-height: 30px; padding: 3px 9px;
  border: 1px solid var(--line); border-radius: 7px; background: var(--surface);
  color: var(--muted); font-size: 13px; line-height: 1.4; white-space: nowrap;
}
.type-tab:hover { border-color: #c4cee2; color: var(--accent); }
.type-tab[aria-current="page"] { border-color: #b9c8f5; background: var(--soft); color: var(--accent); font-weight: 650; }
.type-tab-count { color: #8a93a6; font-size: 11px; font-variant-numeric: tabular-nums; }
.type-tab[aria-current="page"] .type-tab-count { color: #5a76d8; }
.resource-search { width: 200px; }
.resource-actions { align-items: center; }
.resource-actions > .el-button { margin-inline-start: 2px; }
.page-tab .tab-count {
  display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px;
  border-radius: 9px; background: #eef1f7; color: var(--muted); font-size: 11px; font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.page-tab[aria-current="page"] .tab-count { background: var(--soft); color: var(--accent); }
.resource-overview { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; margin: 0 0 14px; color: var(--muted); font-size: 12px; }
.resource-overview strong { color: var(--text); font-weight: 650; }
.summary-dot { color: #c2c9d6; }
.resource-sections { display: grid; gap: 24px; }
.section-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 8px 12px; margin-bottom: 11px; }
.section-head h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 15px; font-weight: 700; }
.section-head p { margin: 4px 0 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
.section-count {
  display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 6px;
  border-radius: 10px; background: var(--soft); color: var(--accent); font-size: 11px; font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.section-toggle { flex: none; padding: 2px 4px; border: 0; background: transparent; color: var(--accent); font-size: 12px; }
.section-toggle:hover { text-decoration: underline; }
.org-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); gap: 12px; }
.org-card {
  display: flex; flex-direction: column; min-width: 0; padding: 14px; text-align: left;
  border: 1px solid var(--line); border-radius: 12px; background: var(--surface);
  transition: border-color .15s ease, box-shadow .15s ease;
}
.org-card:hover { border-color: #c4cee2; box-shadow: 0 2px 10px #2236540f; }
.org-card-head { display: flex; align-items: center; gap: 7px; min-width: 0; }
.org-card-head .status-pill { margin-inline-start: auto; }
.resource-icon { display: grid; flex: none; place-items: center; width: 34px; height: 34px; border-radius: 9px; color: var(--accent); background: #edf2ff; font-size: 16px; }
.resource-icon[data-type="技能"] { background: #f1edfb; color: #7356b1; }
.resource-icon[data-type="知识"] { background: #eaf6ef; color: #287751; }
.resource-icon[data-type="MCP"] { background: #fff3e7; color: #9b5c23; }
.org-card-name { margin-top: 12px; font-size: 15px; font-weight: 650; overflow-wrap: anywhere; }
.org-card-desc {
  display: -webkit-box; margin-top: 5px; min-height: 40px; overflow: hidden;
  color: var(--muted); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere;
  -webkit-box-orient: vertical; -webkit-line-clamp: 2;
}
.org-card-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line);
}
.org-card-meta { min-width: 0; overflow: hidden; color: var(--muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.card-action { display: inline-flex; flex: none; align-items: center; gap: 3px; color: var(--accent); font-size: 12px; font-weight: 550; }
.type-badge {
  display: inline-flex; flex: none; align-items: center; padding: 2px 7px; border-radius: 6px;
  background: var(--soft); color: #40528f; font-size: 11px; font-weight: 600; white-space: nowrap;
}
.status-pill {
  display: inline-flex; flex: none; align-items: center; gap: 5px; padding: 2px 7px;
  border-radius: 999px; background: #eaf6ef; color: #1c7a4c; font-size: 11px; font-weight: 600;
  white-space: nowrap;
}
.status-pill::before { width: 5px; height: 5px; border-radius: 50%; background: currentColor; content: ''; }
.status-pill[data-status="未连接"] { background: #fff3e7; color: #9b5c23; }
.status-pill[data-status="停用"] { background: #f2f4f8; color: var(--muted); }
.tool-groups { display: grid; gap: 8px; }
.tool-group { overflow: hidden; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.tool-group-head {
  display: flex; align-items: center; gap: 8px; width: 100%; padding: 9px 12px;
  border: 0; background: #f8fafd; color: var(--text); text-align: left;
}
.tool-group-head:hover { background: var(--soft); }
.tool-group-icon { flex: none; color: var(--accent); }
.tool-group-name { font-size: 13px; font-weight: 650; }
.tool-group-count { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.tool-group-chevron { flex: none; margin-inline-start: auto; color: var(--muted); }
.tool-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 8px; padding: 6px 8px 9px; }
.plain-panel { border: 1px solid var(--line); border-radius: 12px; padding: 6px 8px; }
.plain-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 8px; }
.tool-row {
  display: flex; align-items: center; gap: 10px; width: 100%; min-width: 0; padding: 8px 10px;
  border: 0; border-radius: 8px; background: transparent; text-align: left;
}
.tool-row:hover { background: var(--soft); }
.tool-copy { display: grid; flex: 1; gap: 3px; min-width: 0; }
.tool-title { display: flex; align-items: baseline; gap: 7px; min-width: 0; }
.tool-name { overflow: hidden; color: var(--text); font-size: 14px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.tool-id {
  flex: none; overflow: hidden; color: #8a93a6; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; text-overflow: ellipsis; white-space: nowrap;
}
.tool-desc { overflow: hidden; color: var(--muted); font-size: 12px; line-height: 1.5; text-overflow: ellipsis; white-space: nowrap; }
.empty { display: grid; justify-items: center; gap: 6px; padding: 44px 16px; color: var(--muted); text-align: center; }
.empty > .el-icon { font-size: 24px; }
.empty-title { margin: 4px 0 0; color: var(--text); font-size: 14px; font-weight: 600; }
.empty-hint { margin: 0; font-size: 12px; }
.empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 6px; }
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-row .el-select { width: 100%; }
.resource-dialog-body { max-height: 65dvh; overflow-y: auto; padding: 0 4px; }
.resource-summary { border-bottom: 1px solid var(--line); padding-bottom: 12px; margin-bottom: 13px; }
.resource-summary h2 { margin: 0 0 4px; font-size: 17px; overflow-wrap: anywhere; }
.resource-original {
  display: inline-block; margin-bottom: 10px; padding: 1px 6px; border-radius: 5px;
  background: var(--soft); color: #40528f;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px;
}
.resource-summary dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; margin: 0; }
.resource-summary dl div { min-width: 0; }
.resource-summary dt { margin-bottom: 3px; color: var(--muted); font-size: 12px; }
.resource-summary dd { margin: 0; color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.resource-unavailable { padding: 7px 9px; border-radius: 6px; background: #fff7e8; color: #815218; }
.resource-detail-text { margin-top: 12px; }
.resource-detail-text h3 { margin: 0 0 5px; font-size: 13px; }
.resource-description { margin: 0; font-size: 13px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.resource-dependencies h3 { margin: 0 0 7px; font-size: 14px; }
.resource-dependencies p { margin: 0; font-size: 13px; }
.resource-dependencies ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.resource-dependencies li { display: flex; align-items: baseline; gap: 8px; }
.resource-dependencies li span { flex: none; border-radius: 4px; padding: 2px 5px; color: var(--muted); background: var(--soft); font-size: 11px; }
.resource-dependencies a { color: var(--accent); overflow-wrap: anywhere; }
@media (max-width: 900px) {
  .tool-grid, .plain-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .resource-search { width: clamp(90px, 32vw, 200px); margin-inline-start: 0; }
  .resource-toolbar .el-button { padding-inline: 6px; }
  .resource-sections { gap: 20px; }
  .section-head { align-items: flex-start; }
  .org-grid { gap: 10px; }
}
</style>
