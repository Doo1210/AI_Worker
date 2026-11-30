<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Cable, LayoutGrid, MessagesSquare, Search, Server } from 'lucide-vue-next'
import PageHeader from '@/components/PageHeader.vue'
import AssetLibraryTabs from '@/components/AssetLibraryTabs.vue'
import AssetDiscovery from '@/components/AssetDiscovery.vue'
import { connectorCatalog } from '@/assetAccess'
import { isAssetDiscovery } from '@/resourceNavigation'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { usePlatformStore } from '@/stores/platform'
import { useOrganizationAdminStore, type AdminConnection } from '@/stores/organizationAdmin'

const props = defineProps<{ directory: 'workbench' | 'connector' }>()
const platform = usePlatformStore()
const organization = useOrganizationAdminStore()
const access = useAssetAccessStore()
const route = useRoute()
const router = useRouter()
const isWorkbench = computed(() => props.directory === 'workbench')
const title = computed(() => isWorkbench.value ? '工作台' : '连接器')
const discover = computed(() => isAssetDiscovery(route.query))
const searchLabel = computed(() => `搜索${title.value}`)
const search = computed({
  get: () => typeof route.query.q === 'string' ? route.query.q : '',
  set: (value: string) => { void router.replace({ query: { ...route.query, q: value || undefined } }) },
})

const connectorIcons = { 业务系统: Server, '业务 API': Cable, 企业消息: MessagesSquare }

const matches = (name: string, description: string) => `${name} ${description}`.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())
const visibleWorkbenches = computed(() => platform.workbenchNavigationItems.filter(item => matches(item.name, item.description)))
const visibleConnectors = computed(() => connectorCatalog.filter(item => access.hasConnectorAccess(item.id) && matches(item.name, item.description)))
const selectedId = ref<string>()
const selectedConnector = computed(() => connectorCatalog.find(item => item.id === selectedId.value && access.hasConnectorAccess(item.id)))
const detailOpen = computed({
  get: () => !!selectedConnector.value,
  set: (open: boolean) => { if (!open) selectedId.value = undefined },
})
watch([() => props.directory, discover], () => { selectedId.value = undefined })

const relatedConnections = computed(() => selectedConnector.value ? access.connectorConnections(selectedConnector.value.id) : [])
const manageConnection = computed(() => {
  const connector = selectedConnector.value
  return connector?.connectionId && relatedConnections.value.length
    ? { name: 'admin-connections', params: { id: connector.connectionId } }
    : { name: 'admin-connections', query: { type: connector?.type } }
})

function connectionStatus(connection: AdminConnection) {
  if (connection.status !== '正常' || organization.canManagePlatform) return connection.status
  if (connection.credentialMode === 'member' && !connection.memberCredentialRefs?.[platform.currentUser.id]) return '需配置本人凭据'
  if (connection.credentialMode === 'organization' && !connection.credentialRef) return '待管理员配置'
  return '已开通'
}
</script>

<template>
  <section class="page-surface page-with-control-inset" :aria-label="title">
    <PageHeader :title="title">
      <AssetLibraryTabs />
      <div class="page-toolbar page-tab-toolbar directory-toolbar">
        <el-input v-model="search" class="filter-field directory-search" :placeholder="searchLabel" :aria-label="searchLabel" clearable>
          <template #prefix><Search :size="15" aria-hidden="true" /></template>
        </el-input>
      </div>
    </PageHeader>

    <AssetDiscovery v-if="discover" :type="title" :search="search" @clear-search="search = ''" />
    <div v-else-if="isWorkbench && visibleWorkbenches.length" class="page-body asset-grid">
      <article v-for="item in visibleWorkbenches" :key="item.id" class="panel directory-card">
        <span class="directory-icon"><LayoutGrid :size="19" aria-hidden="true" /></span>
        <h2>{{ item.name }}</h2>
        <p>{{ item.description }}</p>
        <div class="directory-actions">
          <RouterLink v-if="item.canOpen" :to="{ name: 'workbench', params: { id: item.id } }" :aria-label="`打开工作台 ${item.name}`">打开工作台</RouterLink>
          <span v-else class="muted">审核中</span>
        </div>
      </article>
    </div>
    <div v-else-if="!isWorkbench && visibleConnectors.length" class="page-body asset-grid">
      <article v-for="item in visibleConnectors" :key="item.id" class="panel directory-card">
        <span class="directory-icon"><component :is="connectorIcons[item.type]" :size="19" aria-hidden="true" /></span>
        <h2>{{ item.name }}</h2>
        <p>{{ item.description }}</p>
        <div class="directory-actions">
          <button type="button" :aria-label="`查看${item.name}`" @click="selectedId = item.id">查看接入方式</button>
        </div>
      </article>
    </div>
    <el-empty v-else :description="search.trim() ? `没有符合搜索条件的${title}` : `暂无可用${title}`" :image-size="80">
      <el-button v-if="search.trim()" @click="search = ''">清除搜索</el-button>
    </el-empty>

    <el-dialog v-if="!isWorkbench" v-model="detailOpen" :title="selectedConnector?.name" width="min(500px, calc(100vw - 30px))">
      <template v-if="selectedConnector">
        <p class="connector-description">{{ selectedConnector.description }}</p>
        <h3 class="connector-subheading">开通方式</h3>
        <p class="connector-description">由系统管理员或获授权的运维人员在「系统连接」配置并检测。需要个人身份时，请联系管理员配置本人凭据。</p>
        <ul v-if="relatedConnections.length" class="connector-connections" aria-label="相关系统连接">
          <li v-for="connection in relatedConnections" :key="connection.id">
            <RouterLink v-if="organization.canManagePlatform" :to="{ name: 'admin-connections', params: { id: connection.id } }">{{ connection.name }}</RouterLink>
            <span v-else>{{ connection.name }}</span>
            <span class="muted">{{ connectionStatus(connection) }}</span>
          </li>
        </ul>
        <p v-else class="connector-description muted">当前没有可查看的连接实例。</p>
      </template>
      <template #footer>
        <RouterLink v-if="organization.canManagePlatform" class="el-button" :to="manageConnection">查看系统连接</RouterLink>
        <el-button @click="detailOpen = false">关闭</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.directory-toolbar { justify-content: flex-start; }
.directory-search { flex: 0 1 210px; min-width: 0; }
.directory-card { display: flex; flex-direction: column; min-width: 0; padding: 16px; }
.directory-icon { display: grid; place-items: center; width: 37px; height: 37px; border-radius: 9px; color: var(--accent); background: #edf2ff; }
.directory-card h2 { margin: 13px 0 5px; font-size: 15px; font-weight: 650; overflow-wrap: anywhere; }
.directory-card p { flex: 1; margin: 0 0 14px; color: var(--muted); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.directory-actions { display: flex; justify-content: flex-end; border-top: 1px solid var(--line); padding-top: 9px; }
.directory-actions > * { padding: 4px 0; border: 0; background: transparent; color: var(--accent); font-size: 13px; font-weight: 550; }
.directory-actions > *:hover, .connector-connections a:hover { text-decoration: underline; }
.connector-description { margin: 0 0 10px; line-height: 1.6; }
.connector-subheading { margin: 15px 0 4px; color: var(--text); font-size: 14px; }
.connector-connections { margin: 12px 0 0; padding: 0; list-style: none; }
.connector-connections li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; padding: 9px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
.connector-connections a { color: var(--accent); }
</style>
