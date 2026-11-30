<script setup lang="ts">
import AssetCard from '@/components/AssetCard.vue'
import AssetCatalog from '@/components/AssetCatalog.vue'
import AssetDialog from '@/components/AssetDialog.vue'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Collection, Plus } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { assetDetailLocation, assetNavigationItems, isAssetDiscovery, resourceLibraryLocation, resourceTypeFromQuery, resourceTypes } from '@/resourceNavigation'
import { resourceUnavailableReason } from '@/resourceAvailability'
import { usePlatformStore, type Resource } from '@/stores/platform'

const route = useRoute()
const router = useRouter()
const platform = usePlatformStore()
const statuses: Resource['status'][] = ['可用', '未连接', '停用']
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
const reason = computed(() => resourceUnavailableReason(selectedResource.value))

const visible = computed(() => {
  const term = search.value.trim().toLowerCase()
  return platform.visibleResources.filter(resource => resource.type === typeFilter.value
    && (!term || (resource.name + ' ' + resource.description).toLowerCase().includes(term)),
  )
})
const title = computed(() => formatTypeLabel(resourceId.value ? '编辑' : '添加', resourceType.value))
const emptyMessage = computed(() => formatTypeLabel(search.value.trim() ? '没有符合搜索条件的' : '暂无可用', typeFilter.value))

watch([typeFilter, discover, () => platform.currentUser.id], () => {
  dialogOpen.value = false
})
watch(() => route.query.edit, edit => {
  if (typeof edit !== 'string' || discover.value) return
  const item = platform.visibleResources.find(resource => resource.id === edit && resource.type === typeFilter.value)
  if (item && isOwnResource(item)) open(item)
  void router.replace(resourceLibraryLocation(route.query, typeFilter.value))
}, { immediate: true })

function formatTypeLabel(prefix: string, type: Resource['type'], suffix = '') {
  return type === 'MCP' ? [prefix, type, suffix].filter(Boolean).join(' ') : `${prefix}${type}${suffix}`
}

function isOwnResource(resource: Resource) {
  return resource.scope !== 'organization' && resource.ownerId === platform.currentUser.id
}

function source(resource: Resource) {
  if (resource.scope === 'personal') return '个人创建'
  if (resource.scope === 'organization') return '组织分配'
  if (isOwnResource(resource)) return '个人创建 · 已共享'
  const owner = platform.users.find((user) => user.id === resource.ownerId)
  return owner ? owner.name + '共享' : '成员共享'
}

function open(resource?: Resource) {
  resourceId.value = resource?.id ?? ''
  name.value = resource?.name ?? ''
  description.value = resource?.description ?? ''
  resourceType.value = resource?.type ?? typeFilter.value
  resourceStatus.value = resource?.status ?? '可用'
  recipientIds.value = resource?.allowedUserIds.filter(id => recipients.value.some(user => user.id === id)) ?? []
  dialogOpen.value = true
}

function save() {
  if (!name.value.trim()) return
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
  <AssetCatalog v-model:search="search" :type="typeFilter" :discover="discover" :search-label="searchLabel" :count="visible.length">
    <template #actions>
      <el-button type="primary" :icon="Plus" @click="open()">{{ addLabel }}</el-button>
    </template>

    <div v-if="visible.length" class="page-body asset-grid">
      <AssetCard v-for="resource in visible" :key="resource.id" :type="resource.type" :name="resource.name"
        :description="resource.description || '暂无用途说明'" :status="resource.status" :metadata="source(resource)"
        :detail="assetDetailLocation({ kind: 'resource', id: resource.id, type: resource.type }, route.query)">
        <template v-if="isOwnResource(resource)" #action>
          <button type="button" class="asset-card-action" :aria-label="`${formatTypeLabel('编辑', resource.type)} ${resource.name}`" @click="open(resource)">编辑</button>
        </template>
      </AssetCard>
    </div>
    <div v-else class="asset-empty resource-empty">
      <el-icon><Collection /></el-icon>
      <p>{{ emptyMessage }}</p>
      <el-button v-if="search.trim()" @click="search = ''">清除搜索</el-button>
      <el-button v-else :icon="Plus" @click="open()">{{ addLabel }}</el-button>
    </div>

    <AssetDialog v-model="dialogOpen" :type="resourceType" :title="title">
        <p v-if="selectedResource && reason" class="resource-unavailable">{{ reason }}</p>
        <el-form label-position="top" @submit.prevent="save">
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
      <template #footer>
        <el-button @click="dialogOpen = false">取消</el-button>
        <el-button type="primary" :disabled="!name.trim()" @click="save">{{ saveLabel }}</el-button>
      </template>
    </AssetDialog>
  </AssetCatalog>
</template>

<style scoped>
.resource-empty { display: grid; justify-items: center; color: var(--muted); }
.resource-empty > .el-icon { font-size: 23px; }
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-row .el-select { width: 100%; }
.resource-sharing-hint { margin: 6px 0 0; line-height: 1.5; font-size: 12px; }
.resource-unavailable { margin: 0; padding: 8px 10px; border-radius: 6px; background: #fff7e8; color: #815218; }
</style>
