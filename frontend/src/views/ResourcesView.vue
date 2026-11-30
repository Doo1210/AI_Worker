<script setup lang="ts">
import PageHeader from '@/components/PageHeader.vue'
import AssetLibraryTabs from '@/components/AssetLibraryTabs.vue'
import AssetDiscovery from '@/components/AssetDiscovery.vue'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, Collection, Plus, Search } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { assetNavigationItems, isAssetDiscovery, resourceLibraryLocation, resourceTypeFromQuery, resourceTypeItems, resourceTypes } from '@/resourceNavigation'
import { resourceUnavailableReason } from '@/resourceAvailability'
import { usePlatformStore, type Resource } from '@/stores/platform'

const route = useRoute()
const router = useRouter()
const platform = usePlatformStore()
const statuses: Resource['status'][] = ['可用', '未连接', '停用']
const icons = new Map(resourceTypeItems.map(({ type, icon }) => [type, icon]))
const typeFilter = computed(() => resourceTypeFromQuery(route.query))
const addLabel = computed(() => formatTypeLabel('添加', typeFilter.value))
const searchLabel = computed(() => formatTypeLabel('搜索', typeFilter.value))
const discover = computed(() => isAssetDiscovery(route.query))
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
const recipientIds = ref<string[]>([])
const recipients = computed(() => platform.users.filter(user => user.id !== platform.currentUser.id && user.status !== 'disabled'))
const selectedResource = computed(() => platform.visibleResources.find(resource => resource.id === resourceId.value))
const editableTypes = computed(() => selectedResource.value?.type === '可调用服务'
  ? resourceTypes : assetNavigationItems.map(item => item.type))
const inputNameLabel = computed(() => formatTypeLabel('', resourceType.value, '名称'))
const saveLabel = computed(() => formatTypeLabel('保存', resourceType.value))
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
  if (canEdit(resource)) return '归我所有，可编辑'
  if (resource.scope === 'organization') return '已获组织使用授权'
  return '已获共享使用权'
})
const reason = computed(() => resourceUnavailableReason(selectedResource.value))
const dependencies = computed(() => {
  const id = selectedResource.value?.id
  if (!id) return []
  return [
    ...platform.visibleAssistants
      .filter(assistant => assistant.resourceIds.includes(id))
      .map(assistant => ({
        id: assistant.id,
        name: assistant.name,
        kind: '助理',
        to: platform.myAssistants.some(item => item.id === assistant.id)
          ? { name: 'personal-assistant-configuration', params: { id: assistant.id }, query: { scope: 'own' } }
          : { name: 'personal-assistant-configuration', params: { id: assistant.id }, query: { scope: 'shared' } },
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

const visible = computed(() => {
  const term = search.value.trim().toLowerCase()
  return platform.visibleResources.filter(resource => resource.type === typeFilter.value
    && (!term || (resource.name + ' ' + resource.description).toLowerCase().includes(term)),
  )
})
const title = computed(() => detailMode.value ? formatTypeLabel('', resourceType.value, '详情')
  : formatTypeLabel(resourceId.value ? '编辑' : '添加', resourceType.value))
const emptyMessage = computed(() => formatTypeLabel(search.value.trim() ? '没有符合搜索条件的' : '暂无可用', typeFilter.value))

watch([typeFilter, discover, () => platform.currentUser.id], () => {
  dialogOpen.value = false
})

function formatTypeLabel(prefix: string, type: Resource['type'], suffix = '') {
  return type === 'MCP' ? [prefix, type, suffix].filter(Boolean).join(' ') : `${prefix}${type}${suffix}`
}

function isOwnResource(resource: Resource) {
  return resource.scope !== 'organization' && resource.ownerId === platform.currentUser.id
}

function canEdit(resource: Resource) {
  return isOwnResource(resource)
}

function source(resource: Resource) {
  if (resource.scope === 'personal') return '个人创建'
  if (resource.scope === 'organization') return '组织分配'
  if (isOwnResource(resource)) return '个人创建 · 已共享'
  const owner = platform.users.find((user) => user.id === resource.ownerId)
  return owner ? owner.name + '共享' : '成员共享'
}

function open(resource?: Resource) {
  detailMode.value = !!resource && !canEdit(resource)
  resourceId.value = resource?.id ?? ''
  name.value = resource?.name ?? ''
  description.value = resource?.description ?? ''
  resourceType.value = resource?.type ?? typeFilter.value
  resourceStatus.value = resource?.status ?? '可用'
  recipientIds.value = resource?.allowedUserIds.filter(id => recipients.value.some(user => user.id === id)) ?? []
  dialogOpen.value = true
}

function save() {
  if (detailMode.value || !name.value.trim()) return
  const resource = platform.savePersonalResource({
    name: name.value,
    description: description.value,
    type: resourceType.value,
    status: resourceStatus.value,
    allowedUserIds: recipientIds.value,
  }, resourceId.value || undefined)
  if (!resource) {
    ElMessage.error(`${formatTypeLabel('无法保存', resourceType.value)}，请检查编辑权限和共享成员`)
    return
  }
  if (!resourceId.value || resource.type !== typeFilter.value) {
    void router.replace(resourceLibraryLocation({
      ...route.query,
      q: null,
    }, resourceType.value))
  }
  dialogOpen.value = false
  ElMessage.success(resourceId.value ? formatTypeLabel('', resource.type, '已更新') : formatTypeLabel('已添加', resource.type))
}

</script>

<template>
  <section class="page-surface page-with-control-inset resources-page" :aria-label="typeFilter">
    <PageHeader :title="typeFilter">
      <template v-if="!discover" #actions>
        <el-button type="primary" :icon="Plus" @click="open()">{{ addLabel }}</el-button>
      </template>
      <AssetLibraryTabs />
      <div class="page-toolbar page-tab-toolbar resource-toolbar">
        <el-input v-model="search" :prefix-icon="Search" class="filter-field resource-search" :placeholder="searchLabel" :aria-label="searchLabel" clearable />
      </div>
    </PageHeader>

    <AssetDiscovery v-if="discover" :type="typeFilter" :search="search" @clear-search="search = ''" />
    <div v-else-if="visible.length" class="page-body asset-grid">
      <article v-for="resource in visible" :key="resource.id" class="panel resource-card">
        <div class="card-top">
          <span class="resource-icon" :data-type="resource.type" aria-hidden="true"><component :is="icons.get(resource.type)" :size="19" /></span>
          <el-tag :type="resource.status === '可用' ? 'success' : resource.status === '未连接' ? 'warning' : 'info'" effect="plain" size="small">
            {{ resource.status }}
          </el-tag>
        </div>
        <h2>{{ resource.name }}</h2>
        <p>{{ resource.description || '暂无用途说明' }}</p>
        <div class="card-footer">
          <span>{{ source(resource) }}</span>
          <el-button text :icon="ArrowRight" :aria-label="`${formatTypeLabel('查看', resource.type)} ${resource.name}`" @click="open(resource)">
            {{ canEdit(resource) ? '编辑' : '详情' }}
          </el-button>
        </div>
      </article>
    </div>
    <div v-else class="empty">
      <el-icon><Collection /></el-icon>
      <p>{{ emptyMessage }}</p>
      <el-button v-if="search.trim()" @click="search = ''">清除搜索</el-button>
      <el-button v-else :icon="Plus" @click="open()">{{ addLabel }}</el-button>
    </div>

    <el-dialog v-model="dialogOpen" :title="title" width="min(540px, calc(100vw - 30px))">
      <div class="resource-dialog-body">
        <section v-if="selectedResource" class="resource-summary" aria-label="来源与授权">
          <h2 v-if="detailMode">{{ selectedResource.name }}</h2>
          <dl>
            <div><dt>来源</dt><dd>{{ ownerLabel }}</dd></div>
            <div><dt>我的权限</dt><dd>{{ accessLabel }}</dd></div>
            <div><dt>类型</dt><dd>{{ selectedResource.type }}</dd></div>
            <div><dt>当前状态</dt><dd>{{ selectedResource.status }}</dd></div>
          </dl>
          <p v-if="reason" class="resource-unavailable">{{ reason }}</p>
          <p v-if="detailMode && selectedResource.description" class="muted resource-description">{{ selectedResource.description }}</p>
        </section>
        <el-form v-if="!detailMode" label-position="top" @submit.prevent="save">
          <el-form-item :label="inputNameLabel" required><el-input v-model="name" maxlength="60" :aria-label="inputNameLabel" :placeholder="formatTypeLabel('输入', resourceType, '名称')" /></el-form-item>
          <div :class="{ 'form-row': resourceId }">
            <el-form-item v-if="resourceId" label="类型"><el-select v-model="resourceType" aria-label="类型"><el-option v-for="type in editableTypes" :key="type" :value="type" :label="type" /></el-select></el-form-item>
            <el-form-item label="状态"><el-select v-model="resourceStatus" aria-label="状态"><el-option v-for="status in statuses" :key="status" :value="status" :label="status" /></el-select></el-form-item>
          </div>
          <el-form-item label="用途说明"><el-input v-model="description" type="textarea" :rows="4" maxlength="400" :placeholder="formatTypeLabel('说明该', resourceType, '的适用场景')" /></el-form-item>
          <el-form-item label="共享成员">
            <el-select v-model="recipientIds" aria-label="共享成员" multiple filterable clearable placeholder="选择共享对象">
              <el-option v-for="user in recipients" :key="user.id" :value="user.id" :label="user.name + ' · ' + user.department" />
            </el-select>
            <p class="resource-sharing-hint muted">共享后，成员可在资产库查看并绑定到自己的助理。移除成员并保存即可收回。</p>
          </el-form-item>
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
        <el-button v-if="!detailMode" type="primary" :disabled="!name.trim()" @click="save">{{ saveLabel }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.resource-toolbar { flex-wrap: nowrap; justify-content: flex-start; gap: 10px; }
.resource-search { flex: 0 1 184px; min-width: 0; }
.resource-card { display: flex; flex-direction: column; padding: 16px; min-width: 0; }
.card-top, .card-footer { display: flex; justify-content: space-between; align-items: center; gap: 7px; }
.resource-icon { display: grid; place-items: center; width: 37px; height: 37px; border-radius: 9px; color: var(--accent); background: #edf2ff; font-size: 17px; }
.resource-icon[data-type="技能"] { background: #f1edfb; color: #7356b1; }
.resource-icon[data-type="知识"] { background: #eaf6ef; color: #287751; }
.resource-icon[data-type="MCP"] { background: #fff3e7; color: #9b5c23; }
.resource-card h2 { font-size: 15px; font-weight: 650; margin: 13px 0 5px; overflow-wrap: anywhere; }
.resource-card p { font-size: 13px; margin: 0 0 14px; flex: 1; color: var(--muted); line-height: 1.55; overflow-wrap: anywhere; }
.card-footer { padding-top: 9px; border-top: 1px solid var(--line); }
.card-footer span { color: var(--muted); font-size: 12px; }
.card-footer .el-button { padding-inline: 5px; color: var(--accent); }
.empty { display: grid; justify-items: center; padding: 34px 16px; color: var(--muted); }
.empty > .el-icon { font-size: 23px; }
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-row .el-select { width: 100%; }
.resource-dialog-body { max-height: 65dvh; overflow-y: auto; padding: 0 4px; }
.resource-sharing-hint { margin: 6px 0 0; line-height: 1.5; font-size: 12px; }
.resource-summary { border-bottom: 1px solid var(--line); padding-bottom: 12px; margin-bottom: 13px; }
.resource-summary h2 { margin: 0 0 10px; font-size: 17px; overflow-wrap: anywhere; }
.resource-summary dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; margin: 0; }
.resource-summary dl div { min-width: 0; }
.resource-summary dt { margin-bottom: 3px; color: var(--muted); font-size: 12px; }
.resource-summary dd { margin: 0; color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.resource-unavailable { padding: 7px 9px; border-radius: 6px; background: #fff7e8; color: #815218; }
.resource-description { margin-bottom: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.resource-dependencies h3 { margin: 0 0 7px; font-size: 14px; }
.resource-dependencies p { margin: 0; font-size: 13px; }
.resource-dependencies ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.resource-dependencies li { display: flex; align-items: baseline; gap: 8px; }
.resource-dependencies li span { flex: none; border-radius: 4px; padding: 2px 5px; color: var(--muted); background: var(--soft); font-size: 11px; }
.resource-dependencies a { color: var(--accent); overflow-wrap: anywhere; }
</style>
