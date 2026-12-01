<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft, Bot, Boxes, Calculator, Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Clock, CodeXml,
  FileSearch, FolderOpen, History, LayoutDashboard, LayoutGrid, LibraryBig, ListChecks, Menu,
  Package, PanelsTopLeft, PenTool, Plug, Plus, Puzzle, Settings2, ShieldCheck, Ship, Sparkles, UsersRound, X,
} from 'lucide-vue-next'
import EmployeesSidebar from '@/components/EmployeesSidebar.vue'
import EmployeeRecentContacts from '@/components/EmployeeRecentContacts.vue'
import ConversationHistory from '@/components/ConversationHistory.vue'
import { adminCatalogs } from '@/adminCatalogs'
import { adminRunMenus } from '@/adminRunRoutes'
import { capabilityExtensionDirectories } from '@/assetAccess'
import { assetNavigationItems, capabilityExtensionIcons, capabilityExtensionLocation, resourceLibraryLocation, resourceTypeFromQuery } from '@/resourceNavigation'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { usePlatformStore } from '@/stores/platform'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'
import { workspaceName } from '@/workspaceDirectory'

const store = usePlatformStore()
const assetAccess = useAssetAccessStore()
const organization = useOrganizationAdminStore()
const route = useRoute()
const router = useRouter()
const main = ref<HTMLElement>()
const mobileViewport = window.matchMedia('(max-width: 700px)')
const isMobile = ref(mobileViewport.matches)
const mobileMenu = ref(false)
const sidebarStorageKey = 'ai-worker-sidebar-collapsed'
const sidebarCollapsed = ref(false)
try {
  sidebarCollapsed.value = localStorage.getItem(sidebarStorageKey) === 'true'
} catch {
  // The sidebar can still be used without browser storage.
}
const isCompact = computed(() => sidebarCollapsed.value && !isMobile.value)
const sidebarAction = computed(() => isCompact.value ? '展开导航栏' : '收起导航栏')
const portalTabs = [
  { id: 'work', name: '工作区', home: '/work/chat', icon: PanelsTopLeft },
  { id: 'employees', name: 'AI 员工', home: '/employees', icon: UsersRound },
  { id: 'resources', name: '资产库', home: '/work/resources', icon: LibraryBig },
] as const
type PortalTab = (typeof portalTabs)[number]['id']
const lastPortalPage = reactive<Record<PortalTab, string>>({
  work: portalTabs[0].home,
  employees: portalTabs[1].home,
  resources: portalTabs[2].home,
})
const adminNavigation = [
  { id: 'overview', name: '运行监管', items: [
    { name: '运行总览', path: '/admin/overview', icon: LayoutDashboard, route: 'admin-overview' },
    { name: '用量与费用', path: '/admin/usage', icon: Calculator, route: 'admin-usage' },
    { name: 'AI 员工运行', path: '/admin/runs', icon: Bot, route: 'admin-scenario-runs' },
  ] },
  { id: 'capabilities', name: '能力与资源', items: [
    { name: adminCatalogs['admin-workbenches'].title, path: '/admin/workbenches', icon: LayoutGrid, route: 'admin-workbenches' },
    { name: adminCatalogs['admin-assistants'].title, path: '/admin/assistants', icon: Sparkles, route: 'admin-assistants' },
    { name: adminCatalogs['admin-employees'].title, path: '/admin/employees', icon: Bot, route: 'admin-employees' },
    { name: adminCatalogs['admin-resources'].title, path: '/admin/resources', icon: Boxes, route: 'admin-resources' },
    { name: '资产申请', path: '/admin/asset-requests', icon: ClipboardList, route: 'admin-asset-requests' },
  ] },
  { id: 'organization', name: '组织管理', items: [
    { name: '组织与成员', path: '/admin/members', icon: UsersRound, route: 'admin-members' },
    { name: '角色与权限', path: '/admin/roles', icon: ShieldCheck, route: 'admin-roles' },
  ] },
  { id: 'system', name: '平台管理', items: [
    { name: '插件接入', path: '/admin/plugins', icon: Package, route: 'admin-plugins' },
    { name: '系统连接', path: '/admin/connections', icon: Plug, route: 'admin-connections' },
    { name: '变更记录', path: '/admin/changes', icon: History, route: 'admin-changes' },
  ] },
] as const
const adminHome = computed(() => organization.adminHome)
const lastUse = ref(lastPortalPage.work)
const lastAdmin = ref<string>(adminHome.value)
const isAdmin = computed(() => route.path.startsWith('/admin'))
const showSidebar = computed(() => true)
const portalTab = computed<PortalTab>(() => {
  if (route.path === '/employees' || route.path.startsWith('/employees/')) return 'employees'
  if (route.path === '/work/resources' || route.path.startsWith('/work/resources/')) return 'resources'
  return 'work'
})
const adminGroups = computed(() => adminNavigation
  .map(group => ({ ...group, items: group.items.filter(item => organization.canVisitAdmin(item.route)) }))
  .filter(group => group.items.length))
const portalHeaderTabs = portalTabs.filter(tab => tab.id !== 'employees')
const activeResourceType = computed(() => resourceTypeFromQuery(route.query))
const assetDetailKind = computed(() => route.name === 'asset-detail' ? route.params.kind : undefined)
const inResourceCatalog = computed(() => route.path === '/work/resources' || assetDetailKind.value === 'resource')
const assetDirectories = [
  { name: '工作台', route: 'asset-workbenches', kind: 'workbench', icon: LayoutGrid },
  { name: '连接器', route: 'asset-connectors', kind: 'connector', icon: Plug },
] as const
const activeExtensionDirectories = computed(() => capabilityExtensionDirectories.filter(item => assetAccess.hasAccess(item, store.currentUser.id)))
const enterAdminLabel = '管理后台'
const returnToPortalLabel = '返回工作门户'

const workspacePath = '/work/workspace'
const isWorkspace = computed(() => route.path === workspacePath)
const workItems = computed(() => [
  { name: '我的助理', to: '/work/assistants', icon: Bot, active: route.path.startsWith('/work/assistants') },
  { name: workspaceName, to: isWorkspace.value ? route.fullPath : workspacePath, icon: FolderOpen, active: isWorkspace.value },
  { name: '自动化任务', to: '/work/automations', icon: Clock, active: route.name === 'personal-automations' },
])

const workbenchIcons: Record<string, typeof LayoutGrid> = {
  'clipboard-list': ClipboardList,
  'code-xml': CodeXml,
  'pen-tool': PenTool,
  calculator: Calculator,
  'file-search': FileSearch,
  'list-checks': ListChecks,
  'panels-top-left': PanelsTopLeft,
  package: Package,
  ship: Ship,
}

function isAdminItemActive(path: string) {
  return route.path === path || route.path.startsWith(`${path}/`)
    || (path === '/admin/overview' && (route.name === adminRunMenus.assistant.route || route.name === adminRunMenus.workbench.route))
}

function updateViewport(event: MediaQueryListEvent) {
  isMobile.value = event.matches
  mobileMenu.value = false
}

onMounted(() => mobileViewport.addEventListener('change', updateViewport))
onUnmounted(() => mobileViewport.removeEventListener('change', updateViewport))

watch(sidebarCollapsed, collapsed => {
  try {
    localStorage.setItem(sidebarStorageKey, String(collapsed))
  } catch {
    // Keep the current preference for this session.
  }
})

watch(() => route.fullPath, async (path, previous) => {
  if (!route.matched.length) return
  mobileMenu.value = false
  if (isAdmin.value) {
    lastAdmin.value = path
  } else {
    lastUse.value = path
    lastPortalPage[portalTab.value] = path
  }
  if (previous?.split('?')[0] !== path.split('?')[0]) {
    await nextTick()
    main.value?.scrollTo(0, 0)
  }
}, { immediate: true })

function switchAccount(id: string) {
  mobileMenu.value = false
  if (id === store.currentUser.id) return
  store.setCurrentUser(id)
  for (const tab of portalTabs) lastPortalPage[tab.id] = tab.home
  lastUse.value = lastPortalPage.work
  lastAdmin.value = adminHome.value
  void router.replace(lastPortalPage.work)
}
</script>

<template>
  <div class="app-shell" :class="{ 'admin-mode': isAdmin, 'without-sidebar': !showSidebar }" @keydown.esc="mobileMenu = false">
    <header class="shell-header">
      <button v-if="showSidebar" type="button" class="icon-button header-menu" :aria-label="mobileMenu ? '关闭菜单' : '打开菜单'" aria-controls="main-sidebar" :aria-expanded="mobileMenu" @click="mobileMenu = !mobileMenu">
        <component :is="mobileMenu ? X : Menu" :size="19" aria-hidden="true" />
      </button>
      <RouterLink class="brand-link" :to="isAdmin ? adminHome : '/work/chat'" :aria-label="isAdmin ? '管理后台首页' : '工作门户首页'" @click="mobileMenu = false">
        <span class="brand-logo" :class="{ 'has-badge': isAdmin }" aria-hidden="true">
          <span class="brand-mark"><span class="brand-glyph"></span></span>
          <span class="brand-wordmark">AI 工作台</span>
          <span v-if="isAdmin" class="brand-badge">管理</span>
        </span>
      </RouterLink>
      <nav v-if="!isAdmin" class="header-tabs" aria-label="工作门户区域">
        <RouterLink v-for="tab in portalHeaderTabs" :key="tab.id" :to="lastPortalPage[tab.id]" class="header-tab"
          :class="{ 'current-area': portalTab === tab.id }" :aria-current="portalTab === tab.id ? 'location' : undefined"
          @click="mobileMenu = false">
          <component :is="tab.icon" :size="16" :stroke-width="1.8" aria-hidden="true" />
          <span>{{ tab.name }}</span>
        </RouterLink>
      </nav>

      <div class="header-actions">
        <RouterLink v-if="isAdmin" class="mode-action" :to="lastUse" :aria-label="returnToPortalLabel" :title="returnToPortalLabel" @click="mobileMenu = false"><ArrowLeft :size="16" aria-hidden="true" /><span>{{ returnToPortalLabel }}</span></RouterLink>
        <RouterLink v-else-if="organization.canOpenAdmin" class="mode-action" :to="lastAdmin" :aria-label="enterAdminLabel" :title="enterAdminLabel" @click="mobileMenu = false"><Settings2 :size="16" aria-hidden="true" /><span>{{ enterAdminLabel }}</span></RouterLink>
        <el-dropdown trigger="click" placement="bottom-end" class="account-dropdown" @command="switchAccount">
          <button type="button" class="account-button" :aria-label="isAdmin ? '切换管理账号' : '切换演示账号'" :title="store.currentUser.name">
            <span class="account-avatar">{{ store.currentUser.initials }}</span>
            <ChevronDown :size="13" class="account-chevron" aria-hidden="true" />
          </button>
          <template #dropdown>
            <el-dropdown-menu class="account-menu">
              <div class="account-menu-title">{{ isAdmin ? '管理账号' : '演示账号' }}</div>
              <el-dropdown-item v-for="user in store.users.filter(member => member.status !== 'disabled')" :key="user.id" :command="user.id">
                <span class="account-avatar small">{{ user.initials }}</span>
                <span class="account-menu-user"><strong>{{ user.name }}</strong><small>{{ user.title }}</small></span>
                <Check v-if="user.id === store.currentUser.id" :size="16" class="account-check" />
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>
    <button v-if="showSidebar && mobileMenu" class="sidebar-scrim" type="button" aria-label="关闭侧栏" @click="mobileMenu = false"></button>

    <aside v-if="showSidebar" id="main-sidebar" class="shell-sidebar" :class="{ 'mobile-open': mobileMenu, 'is-compact': isCompact }" aria-label="当前区域菜单">
      <div class="sidebar-scroll">
        <nav v-if="isAdmin" class="admin-navigation" aria-label="管理后台导航">
          <div v-for="group in adminGroups" :key="group.id" class="admin-nav-group" role="group" :aria-labelledby="'admin-nav-' + group.id">
            <h2 :id="'admin-nav-' + group.id" class="admin-nav-heading">{{ group.name }}</h2>
            <div class="sidebar-nav">
              <RouterLink v-for="item in group.items" :key="item.path" :to="item.path" class="side-link"
                :class="{ active: isAdminItemActive(item.path) }"
                :aria-current="isAdminItemActive(item.path) ? (route.path === item.path ? 'page' : 'location') : undefined"
                :aria-label="item.name" :title="isCompact ? item.name : undefined" @click="mobileMenu = false">
                <component :is="item.icon" :size="18" :stroke-width="1.8" aria-hidden="true" /><span>{{ item.name }}</span>
              </RouterLink>
            </div>
          </div>
        </nav>
        <nav v-else-if="portalTab === 'resources'" class="sidebar-nav" aria-label="资产库">
          <RouterLink
            v-for="item in assetNavigationItems" :key="item.label"
            :to="resourceLibraryLocation(inResourceCatalog ? route.query : {}, item.type)"
            custom v-slot="{ href, navigate }"
          >
            <a :href="href" class="side-link" :class="{ active: inResourceCatalog && activeResourceType === item.type }"
              :aria-current="inResourceCatalog && activeResourceType === item.type ? (assetDetailKind ? 'location' : 'page') : undefined"
              :aria-label="item.label" :title="isCompact ? item.label : undefined" @click="mobileMenu = false; navigate($event)">
              <component :is="item.icon" :size="18" :stroke-width="1.8" aria-hidden="true" /><span>{{ item.label }}</span>
            </a>
          </RouterLink>
          <RouterLink v-for="extension in activeExtensionDirectories" :key="extension.id" :to="capabilityExtensionLocation(extension.id)"
            class="side-link" :class="{ active: assetDetailKind === extension.id }" exact-active-class="active" :aria-label="extension.directoryName" :title="isCompact ? extension.directoryName : undefined"
            @click="mobileMenu = false">
            <component :is="capabilityExtensionIcons.get(extension.id)" :size="18" :stroke-width="1.8" aria-hidden="true" /><span>{{ extension.directoryName }}</span>
          </RouterLink>
          <hr class="asset-nav-divider" />
          <RouterLink v-for="item in assetDirectories" :key="item.route" :to="{ name: item.route }"
            class="side-link" :class="{ active: assetDetailKind === item.kind }" exact-active-class="active" :aria-label="item.name" :title="isCompact ? item.name : undefined"
            @click="mobileMenu = false">
            <component :is="item.icon" :size="18" :stroke-width="1.8" aria-hidden="true" /><span>{{ item.name }}</span>
          </RouterLink>
          <hr class="asset-nav-divider" />
          <RouterLink :to="{ name: 'asset-extensions' }" class="side-link" :class="{ active: assetDetailKind === 'extension' }" exact-active-class="active"
            aria-label="能力扩展" :title="isCompact ? '能力扩展' : undefined" @click="mobileMenu = false">
            <Puzzle :size="18" :stroke-width="1.8" aria-hidden="true" /><span>能力扩展</span>
          </RouterLink>
        </nav>
        <template v-else-if="portalTab === 'employees'">
          <EmployeesSidebar :compact="isCompact" @navigate="mobileMenu = false" />
          <EmployeeRecentContacts :compact="isCompact" @navigate="mobileMenu = false" />
        </template>
        <template v-else>
          <section :aria-label="portalTabs[0].name">
            <RouterLink class="new-chat" to="/work/chat" aria-label="新建会话" :title="isCompact ? '新建会话' : undefined" @click="mobileMenu = false">
              <Plus :size="18" aria-hidden="true" /><span>新建会话</span>
            </RouterLink>
            <div class="sidebar-nav">
              <RouterLink v-for="item in workItems" :key="item.name" :to="item.to" custom v-slot="{ href, navigate }">
                <a :href="href" class="side-link" :class="{ active: item.active }" :aria-current="item.active ? 'location' : undefined"
                  :aria-label="item.name" :title="isCompact ? item.name : undefined" @click="mobileMenu = false; navigate($event)">
                  <component :is="item.icon" :size="18" :stroke-width="1.8" aria-hidden="true" /><span>{{ item.name }}</span>
                </a>
              </RouterLink>
            </div>
            <div v-if="!isCompact || store.workbenchNavigationItems.length" class="workbench-section">
              <div class="sidebar-label">工作台</div>
              <nav v-if="store.workbenchNavigationItems.length" class="sidebar-nav" aria-label="工作台">
                <RouterLink
                  v-for="workbench in store.workbenchNavigationItems"
                  :key="workbench.id"
                  :to="{ name: 'workbench', params: { id: workbench.id } }"
                  class="side-link"
                  exact-active-class="active"
                  :aria-label="workbench.name"
                  :title="workbench.name"
                  @click="mobileMenu = false"
                >
                  <component :is="workbenchIcons[workbench.icon] ?? LayoutGrid" :size="18" :stroke-width="1.8" aria-hidden="true" />
                  <span>{{ workbench.name }}</span>
                </RouterLink>
              </nav>
              <p v-else class="history-empty">暂无可用工作台</p>
            </div>
          </section>

          <ConversationHistory :key="store.currentUser.id" :compact="isCompact" @navigate="mobileMenu = false" />
        </template>
      </div>

    </aside>

    <div v-if="showSidebar" class="sidebar-divider">
      <button
        type="button"
        class="shell-sidebar-toggle"
        :aria-label="sidebarAction"
        :title="sidebarAction"
        :aria-expanded="!isCompact"
        aria-controls="main-sidebar"
        @click="sidebarCollapsed = !sidebarCollapsed"
      >
        <component :is="isCompact ? ChevronRight : ChevronLeft" :size="9" :stroke-width="1.5" aria-hidden="true" />
      </button>
    </div>

    <main ref="main" class="shell-main">
      <RouterView v-slot="{ Component }"><component :is="Component" :key="store.currentUser.id" /></RouterView>
    </main>
  </div>
</template>
