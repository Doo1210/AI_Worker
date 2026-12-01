import type { Pinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import { adminCatalogs, adminCapabilityLink, catalogForType } from '@/adminCatalogs'
import { usePlatformStore } from '@/stores/platform'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'

const adminCatalogView = () => import('@/views/AdminCapabilitiesView.vue')

export function makeRouter(pinia: Pinia) {
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: '/', redirect: '/work/chat' },
      { path: '/work', redirect: '/work/chat' },
      { path: '/work/chat/:id?', component: () => import('@/views/ConversationView.vue') },
      { path: '/work/assistants', component: () => import('@/views/AssistantsView.vue') },
      { path: '/work/assistants/manage', name: 'assistant-management', component: () => import('@/views/AdminAssistantsView.vue') },
      { path: '/work/workspace', component: () => import('@/views/WorkspaceView.vue') },
      { path: '/work/automations', name: 'personal-automations', component: () => import('@/views/PersonalAutomationsView.vue') },
      // 插件应用：本租户已启用插件与市场目录；租户管理员可导出/导入交付包。
      { path: '/work/plugins', name: 'work-plugins', component: () => import('@/views/PluginsView.vue') },
      // 插件开发：三步说明（create/check/pack）、上传 .tgz 提交审核、我的提交列表。
      { path: '/work/plugin-dev', name: 'work-plugin-dev', component: () => import('@/views/PluginDevView.vue') },
      { path: '/work/resources', component: () => import('@/views/ResourcesView.vue') },
      { path: '/work/resources/manage/:id?', name: 'resource-management', component: () => import('@/views/AdminView.vue') },
      { path: '/work/workbenches/:id?', name: 'workbench', component: () => import('@/views/WorkbenchView.vue') },
      { path: '/employees', name: 'employee-directory', component: () => import('@/views/EmployeeDirectoryView.vue') },
      { path: '/employees/overview', name: 'employee-task-overview', component: () => import('@/views/EmployeeTaskOverviewView.vue') },
      { path: '/employees/tasks', name: 'employee-tasks', component: () => import('@/views/EmployeeTasksView.vue') },
      { path: '/employees/tasks/:taskId', name: 'employee-task', component: () => import('@/views/EmployeeTasksView.vue') },
      { path: '/employees/scenario-tasks/:taskId', name: 'scenario-task', component: () => import('@/views/ScenarioTaskView.vue') },
      { path: '/employees/manage/:id?', name: 'employee-management', component: () => import('@/views/AdminView.vue') },
      { path: '/employees/:id/autonomous-tasks', name: 'employee-autonomous-tasks', component: () => import('@/views/EmployeeAutonomousTasksView.vue') },
      { path: '/employees/:id', name: 'employee-contact', component: () => import('@/views/EmployeesView.vue') },
      { path: '/admin/members/:id?', name: 'admin-members', component: () => import('@/views/AdminMembersView.vue') },
      { path: '/admin/departments', name: 'admin-departments', component: () => import('@/views/AdminDepartmentsView.vue') },
      { path: '/admin/roles', name: 'admin-roles', component: () => import('@/views/AdminRolesView.vue') },
      { path: '/admin/workbenches/:id?', name: 'admin-workbenches', component: adminCatalogView },
      { path: '/admin/employees/:id?', name: 'admin-employees', component: adminCatalogView },
      { path: '/admin/resources/:id?', name: 'admin-resources', component: adminCatalogView },
      { path: '/admin/capabilities/:id?', name: 'admin-capabilities', component: adminCatalogView },
      { path: '/admin/connections/:id?', name: 'admin-connections', component: () => import('@/views/AdminConnectionsView.vue') },
      { path: '/admin/runs', name: 'admin-scenario-runs', component: () => import('@/views/AdminScenarioRunsView.vue') },
      { path: '/admin/changes', name: 'admin-changes', component: () => import('@/views/AdminChangesView.vue') },
      // 审计日志仅租户管理员可进：非管理员在 /admin 守卫里已被送回成员管理页。
      { path: '/admin/audit', name: 'admin-audit', component: () => import('@/views/AdminAuditView.vue') },
      { path: '/admin/:section?/:id?', name: 'admin-legacy', component: () => import('@/views/AdminMembersView.vue') },
      // 平台控制台（P 切片）：平台管理员的管理面，只用平台账号登录后可达。
      { path: '/platform', redirect: '/platform/tenants' },
      { path: '/platform/tenants', name: 'platform-tenants', component: () => import('@/views/PlatformTenantsView.vue') },
      { path: '/platform/plugins', name: 'platform-plugins', component: () => import('@/views/PlatformPluginsView.vue') },
      { path: '/platform/usage', name: 'platform-usage', component: () => import('@/views/PlatformUsageView.vue') },
      { path: '/platform/audit', name: 'platform-audit', component: () => import('@/views/PlatformAuditView.vue') },
      // 平台运维：健康检查与运行指标，默认 30 秒自动刷新；只在页面挂载期间轮询。
      { path: '/platform/operations', name: 'platform-operations', component: () => import('@/views/PlatformOperationsView.vue') },
      // 平台配置：大部分项运行期只读，逐项标注部署环境变量来源；模型上游与仓库地址可热更新。
      { path: '/platform/settings', name: 'platform-settings', component: () => import('@/views/PlatformSettingsView.vue') },
      { path: '/:pathMatch(.*)*', redirect: '/work/chat' },
    ],
  })

  router.beforeEach(to => {
    const store = usePlatformStore(pinia)
    // 平台管理员（P 切片）与租户身份互斥：平台账号只进 /platform/*，没有客户租户的业务身份；
    // 其他账号访问 /platform/* 一律回工作门户。
    const platformPage = to.path === '/platform' || to.path.startsWith('/platform/')
    if (platformPage) return store.platformAdmin ? true : '/work/chat'
    if (store.platformAdmin) return '/platform/tenants'
    // 页面准入：门户只放行已接入的主路径（含各自的配置/管理子页），管理后台只放行管理员；
    // 员工维护页（#/employees/manage）也在这里放行，具体权限由下面按职责判定。
    const portalSections = ['/work/chat', '/work/assistants', '/work/workspace', '/work/resources',
      '/work/automations', '/work/plugins', '/work/plugin-dev', '/work/workbenches', '/employees']
    const portalPage = portalSections.some(path => to.path === path || to.path.startsWith(path + '/'))
    if (!portalPage && !(to.path.startsWith('/admin') && store.currentUser.role === 'admin')) return '/work/chat'
    if ((to.name === 'employee-directory' || to.name === 'employee-contact') && to.query.tasks === '1') {
      if (typeof to.query.task === 'string' && to.query.task) {
        return { name: 'employee-task', params: { taskId: to.query.task }, replace: true }
      }
      return { name: 'employee-tasks', replace: true }
    }

    if (to.name === 'workbench' && !to.params.id) {
      const first = store.visibleWorkbenches[0]
      return first ? { name: 'workbench', params: { id: first.id }, replace: true } : true
    }

    const organization = useOrganizationAdminStore(pinia)
    const admin = store.currentUser.role === 'admin'
    if (to.path === '/work/workspace' && to.query.scope !== 'shared') {
      const { folder, file, ...other } = to.query
      if (folder !== undefined && !store.myFolders.some(item => item.id === folder)) {
        return { path: to.path, query: other, replace: true }
      }
      if (file !== undefined && !store.myFiles.some(item => item.id === file && item.folderId === folder)) {
        return { path: to.path, query: { ...other, folder }, replace: true }
      }
    }
    if (to.path.startsWith('/admin')) {
      if (to.name === 'admin-employees' && !admin && organization.myEmployeeMaintenance.size) {
        return { name: 'employee-management', params: { id: to.params.id }, replace: true }
      }
      if (!admin) {
        if (!organization.canOpenAdmin) return '/work/chat'
        if (to.name === 'admin-departments') return true
        if (to.name === 'admin-members' && (!to.params.id || organization.visibleMembers.some(member => member.id === to.params.id))) return true
        return { name: 'admin-members', replace: true }
      }

      if (to.name === 'admin-legacy' && to.params.section !== 'assistants') {
        return { name: 'admin-members', replace: true }
      }
      if (typeof to.name === 'string' && (to.name in adminCatalogs || ['admin-capabilities', 'admin-legacy'].includes(to.name))) {
        const item = organization.capabilities.find(capability => capability.id === to.params.id)
        if (item && catalogForType(item.type) !== to.name) {
          return { ...adminCapabilityLink(item), replace: true }
        }
      }
      if (to.name === 'admin-capabilities' || to.name === 'admin-legacy') {
        const type = to.name === 'admin-legacy' ? '组织助理' : to.query.type
        return {
          name: typeof type === 'string' && type ? catalogForType(type) : 'admin-workbenches',
          params: { id: to.params.id },
          query: { ...to.query, type }, replace: true,
        }
      }
      return true
    }
    if (to.name === 'employee-directory' && 'tab' in to.query) {
      const name = to.query.tab === 'responsible' && (admin || organization.myEmployeeMaintenance.size)
        ? 'employee-management' : 'employee-directory'
      return { name, query: { q: to.query.q }, replace: true }
    }
    if (to.name === 'employee-management') {
      const id = typeof to.params.id === 'string' ? to.params.id : ''
      const maintenance = organization.myEmployeeMaintenance
      // 员工管理页的数据来自服务端员工目录：管理员能看本组织范围全部员工（含草稿/停用），
      // 其他账号只看仍保有职责的员工。
      if (admin) return true
      if (id ? maintenance.has(id) : maintenance.size > 0) return true
      return admin || maintenance.size
        ? { name: 'employee-management', params: { id: '' }, replace: true }
        : { name: 'employee-directory', replace: true }
    }
    const developmentType = to.name === 'assistant-management' ? '组织助理' : undefined
    if (!admin && (developmentType || to.name === 'resource-management')) {
      // 组织助理配置页读服务端助理目录，资源维护页读企业服务能力目录，准入都按服务端职责判定。
      const allowed = developmentType
        ? organization.serverAssistants.some(item =>
          organization.canConfigureCapability(item.id) || organization.canPublishCapability(item.id))
        : organization.capabilities.some(item =>
          ['模型', '技能', 'MCP', '知识', '工具'].includes(item.type)
          && (organization.canConfigureCapability(item.id) || organization.canPublishCapability(item.id)))
      if (!allowed) return developmentType ? '/work/assistants' : '/work/resources'
    }
    return true
  })

  return router
}
