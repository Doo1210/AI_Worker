import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { api } from '../backend'
import { makeId, nowIso, usePlatformStore, type Assistant, type Employee, type Resource, type User, type Workbench } from './platform'
import {
  activeCapabilityVersion, activeConfiguration, capabilityConnectionId, capabilityVersions,
  connectionIsReady, organizationRoleLabels, type AdminChange, type AdminConnection, type OrganizationDepartment,
} from './organizationAdminData'

export type { AdminChange, AdminConnection } from './organizationAdminData'

export interface AdminCapability {
  id: string
  name: string
  type: '组织助理' | 'AI 员工' | '工作台' | Resource['type']
  description: string
  enabled: boolean
  ready: boolean
  memberIds: string[]
  pairedId?: string
  maintainerId?: string
  configuratorIds: string[]
  publisherIds: string[]
  connectionId?: string
  dependencyIds: string[]
  version?: string
  availableVersions: string[]
  usage?: { label: string; value: string; detail?: string }
}

// 企业服务 /v1/org/* 的返回形状（网关以 /api/org/* 会话转发）。
export interface ServerCapabilityGrant {
  userId: string
  actions: string[]
}

export interface ServerCapability {
  id: string
  tenantId: string
  orgId: string
  type: string
  name: string
  description: string
  enabled: boolean
  ready: boolean
  grants: ServerCapabilityGrant[]
  maintainerId?: string
  configuratorIds: string[]
  publisherIds: string[]
  pairedId?: string
  dependencyIds: string[]
  connectionId?: string
  version: string | null
  availableVersions: string[]
  scope?: string
  responsibilities: { maintainer: boolean; configurator: boolean; publisher: boolean }
  connectionReady: boolean
}

export interface ServerMember {
  userId: string
  name: string
  status: 'active' | 'disabled'
  tenantAdmin: boolean
  memberships: { orgId: string; role: string }[]
  capabilities: string[]
}

// GET /api/org/departments 的返回形状：本租户组织树，任何登录用户可读。
export interface ServerDepartment {
  id: string
  parentId: string | null
  name: string
}

export interface ServerConnection {
  id: string
  tenantId: string
  name: string
  type: AdminConnection['type']
  endpoint: string
  status: string
  lastCheckedAt?: string | null
}

export interface ServerChange {
  id: string
  at: string
  tenantId: string
  actorId: string
  action: string
  objectType: string
  objectTitle: string
  objectId: string
  before: unknown
  after: unknown
}

// GET /api/org/employees?all=1 的返回形状（企业服务 /v1/org/employees）。
// 发布版本时固化配置快照；种子数据的 1.0.0 只有版本号、发布人和时间。
export interface ServerEmployeeVersion {
  version: string
  publishedAt: string
  publishedBy: string
  config?: { name: string; role: string; description: string; instructions: string; resourceIds: string[] }
}

export interface ServerEmployee {
  id: string
  tenantId: string
  orgId: string
  name: string
  role: string
  description: string
  color: string
  ownerId: string
  configuratorIds: string[]
  publisherIds: string[]
  allowedUserIds: string[]
  resourceIds: string[]
  trainingNotes: string[]
  instructions: string
  status: 'draft' | 'published' | 'disabled'
  activeVersion: string | null
  versions: ServerEmployeeVersion[]
  createdAt: string
  updatedAt: string
}

// POST /api/org/employees/:id 的请求体：缺省字段表示不改。
// orgId 只在新建时可选，前端不猜组织归属，交给企业服务按当前会话组织落库。
export interface EmployeeConfigurationInput {
  name?: string
  role?: string
  description?: string
  instructions?: string
  resourceIds?: string[]
  configuratorIds?: string[]
  publisherIds?: string[]
  allowedUserIds?: string[]
}

// GET /api/org/assistants 的返回形状（企业服务 /v1/org/assistants）。
// 发布版本时同样固化配置快照；新建草稿的 versions 为空、activeVersion 为 null。
export interface ServerAssistantVersion {
  version: string
  publishedAt: string
  publishedBy: string
  config?: { name: string; description: string; instructions: string; resourceIds: string[] }
}

export interface ServerAssistant {
  id: string
  tenantId: string
  orgId: string
  name: string
  description: string
  instructions: string
  ownerId: string
  configuratorIds: string[]
  publisherIds: string[]
  allowedUserIds: string[]
  resourceIds: string[]
  status: 'draft' | 'published' | 'disabled'
  activeVersion: string | null
  versions: ServerAssistantVersion[]
  createdAt: string
  updatedAt: string
}

// POST /api/org/assistants/:id 的请求体：缺省字段表示不改。
// orgId 只在新建时可选，前端不猜组织归属，交给企业服务按当前会话组织落库。
export interface AssistantConfigurationInput {
  name?: string
  description?: string
  instructions?: string
  resourceIds?: string[]
  allowedUserIds?: string[]
  configuratorIds?: string[]
  publisherIds?: string[]
}

interface CapabilityUpdate {
  enabled?: boolean
  version?: string
  connectionId?: string
  maintainerId?: string
  configuratorIds?: string[]
  publisherIds?: string[]
  pairedId?: string
  dependencyIds?: string[]
  name?: string
  description?: string
}

// POST /api/org/capabilities 的请求体：组织资源新建草稿。
// orgId 只在需要时传入，普通情况交给企业服务按当前会话组织落库。
export interface CapabilityDraftInput {
  name: string
  type: AdminCapability['type']
  description?: string
  orgId?: string
}

// POST /api/org/capabilities/:id 的请求体：缺省字段表示不改。
export interface CapabilitySaveInput {
  name?: string
  description?: string
  enabled?: boolean
  connectionId?: string
  publisherIds?: string[]
  configuratorIds?: string[]
}

export function capabilityResponsibilities(capability: AdminCapability, memberId: string) {
  return [
    capability.maintainerId === memberId && (capability.type === 'AI 员工' ? '主要负责人' : '维护负责人'),
    capability.configuratorIds.includes(memberId) && '共同负责人',
    capability.publisherIds.includes(memberId) && '版本发布',
  ].filter(Boolean).join(' · ')
}

type Target =
  | { kind: 'assistant'; item: Assistant }
  | { kind: 'employee'; item: Employee }
  | { kind: 'workbench'; item: Workbench }
  | { kind: 'resource'; item: Resource }

type MemberDraft = Pick<User, 'name' | 'title' | 'status'> & { departmentId: string }
type DepartmentDraft = Omit<OrganizationDepartment, 'id'>
type MemberRoleDraft = Pick<User, 'role' | 'managementDepartmentIds' | 'assignableCapabilityIds'>
interface MemberTransfer {
  departmentId: string
  title: string
  revokeIds: string[]
  handoverIds: string[]
  successorId: string
}
type ConnectionDraft = Pick<AdminConnection, 'name' | 'type' | 'endpoint'>

const capabilityTypes: readonly AdminCapability['type'][] = ['组织助理', 'AI 员工', '工作台', '模型', '技能', 'MCP', '知识', '工具']
const connectionStatuses: readonly AdminConnection['status'][] = ['正常', '待检测', '已停用']
const connectionTypes: readonly AdminConnection['type'][] = ['模型', 'MCP', '业务系统']

// 服务端变更动作 → 现有界面文案（未列出的动作原样展示）。
const changeActionLabels: Record<string, string> = {
  'update-capability': '调整能力设置',
  'update-grants': '分配使用权',
  'create-connection': '新增连接',
  'update-connection': '更新连接',
  'create-space': '新增共享空间',
  'add-space-member': '调整空间成员',
  'add-space-assistants': '添加空间助理',
  'add-space-files': '添加空间文件',
}

// 服务端能力类型只在已知范围内收窄，未知类型按「技能」归入资源目录。
function capabilityType(type: string): AdminCapability['type'] {
  return capabilityTypes.includes(type as AdminCapability['type']) ? type as AdminCapability['type'] : '技能'
}

function connectionStatus(status: string): AdminConnection['status'] {
  return connectionStatuses.includes(status as AdminConnection['status']) ? status as AdminConnection['status'] : '待检测'
}

// 能力的接入类型：只有模型、MCP 与工作台（业务系统）可以关联连接。
function connectionTypeOf(type: AdminCapability['type']): AdminConnection['type'] | undefined {
  if (type === '模型' || type === 'MCP') return type
  if (type === '工作台') return '业务系统'
}

function complementaryType(type: AdminCapability['type']): AdminCapability['type'] | undefined {
  if (type === '工作台') return '组织助理'
  if (type === '组织助理') return '工作台'
}

function targetType(target: Target): AdminCapability['type'] {
  switch (target.kind) {
    case 'assistant': return '组织助理'
    case 'employee': return 'AI 员工'
    case 'workbench': return '工作台'
    case 'resource': return target.item.type
  }
}

function versionsOf(target: Target) {
  return capabilityVersions(target.item, target.kind === 'employee' && target.item.status === 'draft')
}

function currentVersion(target: Target) {
  return activeCapabilityVersion(target.item, target.kind === 'employee' && target.item.status === 'draft')
}

function isEnabled(target: Target) {
  switch (target.kind) {
    case 'assistant': return target.item.enabled !== false
    case 'employee': return target.item.status === 'published'
    case 'workbench': return target.item.status === 'active'
    case 'resource': return target.item.status === '可用'
  }
}

function maintainerOf(target: Target) {
  return target.kind === 'employee' ? target.item.ownerId : target.item.maintainerId
}

function configuresEmployee(employee: Employee, memberId: string) {
  return employee.ownerId === memberId || !!employee.configuratorIds?.includes(memberId)
}

function employeeMaintenancePermissions(employee: Employee, memberId: string) {
  return {
    canConfigure: configuresEmployee(employee, memberId),
    canPublish: employee.publisherIds?.includes(memberId) ?? false,
  }
}

function validEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

function sameIds(left: string[], right: string[]) {
  return left.length === right.length && right.every(id => left.includes(id))
}

// 服务端员工 → 页面共用的 Employee 形状：
// 停用映射为本地既有的 paused，版本历史压成版本号数组，其他展示字段缺省时给默认值。
function employeeFromServer(row: ServerEmployee): Employee {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    description: row.description,
    instructions: row.instructions,
    ownerId: row.ownerId,
    configuratorIds: [...row.configuratorIds],
    publisherIds: [...row.publisherIds],
    status: row.status === 'disabled' ? 'paused' : row.status,
    allowedUserIds: [...row.allowedUserIds],
    resourceIds: [...row.resourceIds],
    color: row.color || '#315cde',
    trainingNotes: [...row.trainingNotes],
    activeVersion: row.activeVersion ?? undefined,
    availableVersions: row.versions.map(item => item.version),
  }
}

// 服务端组织助理 → 页面共用的 Assistant 展示结构：
// 生效版本的配置快照优先（与本地 activeConfiguration 的口径一致），停用按未启用展示。
function assistantFromServer(row: ServerAssistant): Assistant {
  const snapshot = row.versions.find(item => item.version === row.activeVersion)?.config
  return {
    id: row.id,
    userId: 'org',
    scope: 'organization',
    name: snapshot?.name ?? row.name,
    description: snapshot?.description ?? row.description,
    instructions: snapshot?.instructions ?? row.instructions,
    resourceIds: [...(snapshot?.resourceIds ?? row.resourceIds)],
    allowedUserIds: [...row.allowedUserIds],
    enabled: row.status === 'published',
    maintainerId: row.ownerId,
    publisherIds: [...row.publisherIds],
    activeVersion: row.activeVersion ?? undefined,
    availableVersions: row.versions.map(item => item.version),
  }
}

export const useOrganizationAdminStore = defineStore('organization-admin', () => {
  const platform = usePlatformStore()
  const isAdmin = computed(() => platform.currentUser.role === 'admin')
  // 组织树来自企业服务 /api/org/departments，与身份源保持一致；非管理员也拉取，成员详情与筛选要用。
  const serverDepartments = ref<ServerDepartment[]>([])
  // 服务端部门只有 id/parentId/name：负责人字段留空，由身份源维护。
  const departments = computed<OrganizationDepartment[]>(() => serverDepartments.value.map(row => ({
    id: row.id,
    name: row.name,
    parentId: row.parentId ?? undefined,
  })))
  const managedDepartmentIds = computed(() => new Set(departments.value
    .filter(department => platform.currentUser.role === 'department-admin'
      && platform.currentUser.managementDepartmentIds?.includes(department.id))
    .map(department => department.id)))
  const canOpenAdmin = computed(() => isAdmin.value || managedDepartmentIds.value.size > 0)
  const visibleDepartments = computed(() => departments.value.filter(department => canViewDepartment(department.id)))
  // 员工目录来自企业服务 /api/org/employees?all=1（S2/S3）：管理员看本组织范围全部（含草稿/停用），
  // 其他账号只拿到已发布且被授权的员工。普通员工门户仍用 platform.employees（/api/employees/state）。
  const serverEmployees = ref<ServerEmployee[]>([])
  // 组织助理目录来自企业服务 /api/org/assistants?all=1（S1）：管理员看本组织范围全部（含草稿、停用），
  // 其他账号只拿到已发布且被授权的助理。组织助理页与助理广场的组织共享分组都读这份数据。
  const serverAssistants = ref<ServerAssistant[]>([])
  // 组织共享助理：服务端已发布且授权给当前成员的组织助理，映射成页面共用的 Assistant 展示结构。
  const sharedOrganizationAssistants = computed<Assistant[]>(() => serverAssistants.value
    .filter(row => row.status === 'published' && row.allowedUserIds.includes(platform.currentUser.id))
    .map(assistantFromServer))
  const employees = computed<Employee[]>(() => serverEmployees.value.map(employeeFromServer))
  const myEmployeeMaintenance = computed(() => {
    const permissions = new Map<string, ReturnType<typeof employeeMaintenancePermissions>>()
    for (const employee of employees.value) {
      const grant = employeeMaintenancePermissions(employee, platform.currentUser.id)
      if (grant.canConfigure || grant.canPublish) permissions.set(employee.id, grant)
    }
    return permissions
  })
  const targets = computed<Target[]>(() => [
    ...platform.assistants.filter(item => item.scope === 'organization').map(item => ({ kind: 'assistant' as const, item })),
    ...employees.value.map(item => ({ kind: 'employee' as const, item })),
    ...platform.workbenches.map(item => ({ kind: 'workbench' as const, item })),
    ...platform.resources.filter(item => item.scope === 'organization').map(item => ({ kind: 'resource' as const, item })),
  ])
  // 组织治理数据来自企业服务 /api/org/*；本地 targets 只服务尚未接入服务端的开发页（资源、组织助理等）。
  const localConnections = computed(() => platform.organizationConnections)
  const serverCapabilities = ref<ServerCapability[]>([])
  const serverMembers = ref<ServerMember[]>([])
  const serverConnections = ref<ServerConnection[]>([])
  const serverChanges = ref<ServerChange[]>([])
  const organizationLoading = ref(false)
  const organizationError = ref('')
  let loadSequence = 0

  function recordError(cause: unknown) {
    organizationError.value = cause instanceof Error ? cause.message : String(cause)
  }

  // 组织名：服务端部门树 → 账号目录里的组织名 → orgId。
  function organizationName(orgId: string) {
    return departments.value.find(department => department.id === orgId)?.name
      ?? platform.users.find(user => user.departmentId === orgId)?.department
      ?? orgId
  }

  // 成员列表来自服务端实时目录；岗位字段服务端暂无，暂用组织角色名占位。
  const visibleMembers = computed<User[]>(() => serverMembers.value.map(member => {
    const membership = member.memberships[0]
    // 租户管理员与组织管理员都按管理员语义展示，其余成员按普通成员。
    const role = member.tenantAdmin || member.memberships.some(item => item.role === 'org-admin') ? 'admin' : 'member'
    return {
      id: member.userId,
      name: member.name,
      role,
      department: membership ? organizationName(membership.orgId) : '未分配',
      departmentId: membership?.orgId,
      title: organizationRoleLabels[role],
      initials: Array.from(member.name)[0] ?? '',
      status: member.status,
    } satisfies User
  }))

  function memberName(memberId: string) {
    return serverMembers.value.find(member => member.userId === memberId)?.name ?? memberId
  }

  // 变更记录的前后值可能是数组或对象，转成一行可读文案；成员 ID 换成姓名。
  function changeValue(value: unknown): string {
    if (value === null || value === undefined || value === '') return '无'
    if (Array.isArray(value)) {
      return value.length ? value.map(item => changeValue(item)).join('、') : '无'
    }
    if (typeof value === 'object') {
      const pairs = Object.entries(value as Record<string, unknown>)
        .map(([key, item]) => `${key}：${changeValue(item)}`)
      return pairs.length ? pairs.join('；') : '无'
    }
    if (typeof value === 'string' && serverMembers.value.some(member => member.userId === value)) return memberName(value)
    return String(value)
  }

  const connections = computed<AdminConnection[]>(() => serverConnections.value.map(connection => ({
    id: connection.id,
    name: connection.name,
    type: connection.type,
    endpoint: connection.endpoint,
    status: connectionStatus(connection.status),
    lastCheckedAt: connection.lastCheckedAt ?? undefined,
  })))

  const changes = computed<AdminChange[]>(() => serverChanges.value.map(change => ({
    id: change.id,
    at: change.at,
    actor: change.actorId ? memberName(change.actorId) : '系统',
    target: change.objectTitle || change.objectId,
    action: changeActionLabels[change.action] ?? change.action,
    before: changeValue(change.before),
    after: changeValue(change.after),
  })))

  // 员工目录单独刷新：发布、保存配置、启停之后列表与详情都要立刻同步。
  // 与 loadOrganization 共用序号，以最后一次发起的员工目录请求为准，旧响应不覆盖刚写入的结果。
  let employeeLoadSequence = 0
  async function fetchEmployees() {
    const sequence = ++employeeLoadSequence
    const rows = await api<ServerEmployee[]>('/api/org/employees?all=1')
    return { sequence, rows }
  }

  async function loadEmployees() {
    const { sequence, rows } = await fetchEmployees()
    if (sequence === employeeLoadSequence) serverEmployees.value = rows
  }

  // 组织助理目录单独刷新：新建、保存、发布、启停之后列表要立刻同步。
  // 与员工目录一样用序号，以最后一次发起的请求为准，旧响应不覆盖刚写入的结果。
  let assistantLoadSequence = 0
  async function fetchAssistants() {
    const sequence = ++assistantLoadSequence
    const rows = await api<ServerAssistant[]>('/api/org/assistants?all=1')
    return { sequence, rows }
  }

  async function loadAssistants() {
    const { sequence, rows } = await fetchAssistants()
    if (sequence === assistantLoadSequence) serverAssistants.value = rows
  }

  // 并行拉取组织治理数据：员工目录、组织助理目录、能力目录、组织树、成员、连接、变更（最近 50 条）。
  // 失败只记录 organizationError，不回退到本地假数据；重复调用以最后一次为准。
  async function loadOrganization() {
    const sequence = ++loadSequence
    organizationLoading.value = true
    try {
      const [employeeLoad, assistantLoad, capabilityRows, departmentRows, memberRows, connectionRows, changeRows] = await Promise.all([
        fetchEmployees(),
        fetchAssistants(),
        api<ServerCapability[]>('/api/org/capabilities'),
        // 组织树任何登录用户都可读：成员详情、筛选与调岗选项都要用。
        api<ServerDepartment[]>('/api/org/departments'),
        // 成员、连接、变更仅管理员可见；非管理员不请求，避免必然的 403。
        isAdmin.value ? api<ServerMember[]>('/api/org/members') : Promise.resolve<ServerMember[]>([]),
        isAdmin.value ? api<ServerConnection[]>('/api/org/connections') : Promise.resolve<ServerConnection[]>([]),
        isAdmin.value ? api<ServerChange[]>('/api/org/changes') : Promise.resolve<ServerChange[]>([]),
      ])
      if (sequence !== loadSequence) return
      // 期间有更新的员工/助理目录请求（保存、发布后的刷新）时不回退到这份快照，其余治理数据照常更新。
      if (employeeLoad.sequence === employeeLoadSequence) serverEmployees.value = employeeLoad.rows
      if (assistantLoad.sequence === assistantLoadSequence) serverAssistants.value = assistantLoad.rows
      serverCapabilities.value = capabilityRows
      serverDepartments.value = departmentRows
      serverMembers.value = memberRows
      serverConnections.value = connectionRows
      serverChanges.value = [...changeRows]
        .sort((first, second) => Date.parse(second.at) - Date.parse(first.at))
        .slice(0, 50)
      organizationError.value = ''
    } catch (cause) {
      if (sequence === loadSequence) recordError(cause)
    } finally {
      if (sequence === loadSequence) organizationLoading.value = false
    }
  }

  const capabilities = computed<AdminCapability[]>(() => serverCapabilities.value.map(row => ({
    id: row.id,
    name: row.name,
    description: row.description,
    type: capabilityType(row.type),
    enabled: row.enabled,
    ready: row.ready && row.connectionReady,
    memberIds: row.grants.map(grant => grant.userId),
    pairedId: row.pairedId || undefined,
    maintainerId: row.maintainerId || undefined,
    configuratorIds: [...row.configuratorIds],
    publisherIds: [...row.publisherIds],
    connectionId: row.connectionId || undefined,
    dependencyIds: [...row.dependencyIds],
    // 新建草稿的服务端版本是 null，界面上按「尚未发布」展示。
    version: row.version ?? undefined,
    availableVersions: [...row.availableVersions],
    // 用量统计服务端暂未提供，界面显示「暂无数据」。
    usage: undefined,
  })))

  // 本地 targets 里的员工已来自服务端员工目录；工作台、组织资源与组织助理仍是本地状态，
  // 供员工配置、资源维护、组织助理页使用（版本、启停的写入另见下面的员工写接口）。
  const localCapabilities = computed<AdminCapability[]>(() => targets.value.map(target => {
    const { id, allowedUserIds, publisherIds } = target.item
    const configuration = target.kind === 'assistant' || target.kind === 'employee'
      ? activeConfiguration(target.item)
      : undefined
    return {
      id,
      name: configuration?.name ?? target.item.name,
      description: configuration?.description ?? target.item.description,
      type: targetType(target),
      enabled: isEnabled(target),
      ready: readyToEnable(target),
      memberIds: allowedUserIds ?? [],
      pairedId: pairedTarget(target)?.item.id,
      maintainerId: maintainerOf(target) || undefined,
      configuratorIds: target.kind === 'employee' ? target.item.configuratorIds ?? [] : [],
      publisherIds: publisherIds ?? [],
      connectionId: capabilityConnectionId(target.item),
      dependencyIds: configuration?.resourceIds ?? [],
      version: currentVersion(target),
      availableVersions: versionsOf(target),
    }
  }))

  function findTarget(id: string) {
    return targets.value.find(target => target.item.id === id)
  }

  function findServerCapability(id: string) {
    return serverCapabilities.value.find(row => row.id === id)
  }

  function findServerAssistant(id: string) {
    return serverAssistants.value.find(row => row.id === id)
  }

  function readyToEnable(target: Target) {
    if (!versionsOf(target).length) return false
    const connectionId = capabilityConnectionId(target.item)
    if (connectionId) return connectionIsReady(connectionId, localConnections.value)
    const type = targetType(target)
    const connectionType = connectionTypeOf(type)
    return target.kind !== 'resource' || !connectionType
      || (target.item.status !== '未连接' && target.item.connectionId !== null)
  }

  function canViewDepartment(id?: string) {
    return isAdmin.value || (id !== undefined && managedDepartmentIds.value.has(id))
  }

  function canManageMember(member: User) {
    return isAdmin.value || (member.role === 'member' && canViewDepartment(member.departmentId))
  }

  function canAssignCapability(id: string) {
    return isAdmin.value || (managedDepartmentIds.value.size > 0 && !!platform.currentUser.assignableCapabilityIds?.includes(id))
  }

  function pairedTarget(target: Target) {
    if (target.kind === 'workbench') {
      const assistantId = target.item.pairedAssistantId
      return assistantId ? targets.value.find(item => item.kind === 'assistant' && item.item.id === assistantId) : undefined
    }
    if (target.kind === 'assistant') {
      return targets.value.find(item => item.kind === 'workbench' && item.item.pairedAssistantId === target.item.id)
    }
  }

  // 服务端能力按 responsibilities 判定；本地对象（未接入服务端的助理、员工、资源）回落到本地字段。
  function canConfigureCapability(id: string) {
    const memberId = platform.currentUser.id
    const row = findServerCapability(id)
    if (row) {
      return isAdmin.value || row.responsibilities.maintainer || row.responsibilities.configurator
        || row.maintainerId === memberId || row.configuratorIds.includes(memberId)
    }
    const target = findTarget(id)
    if (!target) return false
    return isAdmin.value || (target.kind === 'employee'
      ? configuresEmployee(target.item, memberId)
      : maintainerOf(target) === memberId)
  }

  function canPublishCapability(id: string) {
    const memberId = platform.currentUser.id
    const row = findServerCapability(id)
    if (row) return isAdmin.value || row.responsibilities.publisher || row.publisherIds.includes(memberId)
    const target = findTarget(id)
    return !!target && (isAdmin.value || !!target.item.publisherIds?.includes(memberId))
  }

  function employeeResponsibles(id: string) {
    const employee = employees.value.find(item => item.id === id)
    if (!employee) return []
    return platform.users.filter(member => member.status !== 'disabled')
      .map(member => ({
        id: member.id,
        name: member.name,
        ...employeeMaintenancePermissions(employee, member.id),
      }))
      .filter(member => member.canConfigure || member.canPublish)
  }

  // 可选的成员候选：管理员读服务端成员目录；其他配置人读不到 /api/org/members，
  // 退回登录账号目录（先取员工所属组织的成员，取不到再放宽到全部启用账号）。
  function employeeMemberOptions(id: string) {
    if (serverMembers.value.length) {
      return serverMembers.value.filter(member => member.status !== 'disabled')
        .map(member => ({ id: member.userId, name: member.name }))
    }
    const orgId = serverEmployees.value.find(row => row.id === id)?.orgId
    const sameOrg = platform.users.filter(user => user.status !== 'disabled' && user.departmentId === orgId)
    const rows = sameOrg.length ? sameOrg : platform.users.filter(user => user.status !== 'disabled')
    return rows.map(user => ({ id: user.id, name: user.name }))
  }

  function record(action: string, target: string, before: string, after: string) {
    const entry: AdminChange = {
      id: makeId('admin-change'), at: nowIso(), actor: platform.currentUser.name, action, target, before, after,
    }
    platform.organizationChanges.unshift(entry)
  }

  function memberLabel(ids: string[]) {
    return ids.map(id => platform.users.find(user => user.id === id)?.name ?? id).join('、') || '无'
  }

  async function postCapability(id: string, body: CapabilityUpdate) {
    return api<ServerCapability>(`/api/org/capabilities/${encodeURIComponent(id)}`, body)
  }

  async function postGrants(id: string, memberIds: string[]) {
    return api<ServerCapability>(`/api/org/capabilities/${encodeURIComponent(id)}/grants`, { memberIds })
  }

  // 单字段写入：成功后就地重载组织数据，失败把后端 message 记录到 organizationError。
  async function writeCapability(id: string, body: CapabilityUpdate) {
    try {
      await postCapability(id, body)
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  // ---- 组织资源维护（企业服务 C 切片：/api/org/capabilities） ----
  // 类型为模型/技能/MCP/知识/工具的条目就是组织资源；新建、保存、发布、授权都落企业服务。
  // 这些写接口把后端 message 原样抛给页面（403 ADMIN_ONLY / MANAGE_DENIED / PUBLISH_DENIED、
  // 400 INVALID_NAME 等），不在这里回退到本地写入，写完统一重载组织数据。
  async function createCapability(input: CapabilityDraftInput) {
    const description = input.description?.trim()
    const created = await api<ServerCapability>('/api/org/capabilities', {
      name: input.name.trim(),
      type: input.type,
      ...(description ? { description } : {}),
      ...(input.orgId ? { orgId: input.orgId } : {}),
    })
    await loadOrganization()
    return created
  }

  async function saveCapability(id: string, patch: CapabilitySaveInput) {
    const body: CapabilitySaveInput = {}
    if (patch.name !== undefined) body.name = patch.name.trim()
    if (patch.description !== undefined) body.description = patch.description.trim()
    if (patch.enabled !== undefined) body.enabled = patch.enabled
    if (patch.connectionId !== undefined) body.connectionId = patch.connectionId
    if (patch.configuratorIds !== undefined) body.configuratorIds = [...new Set(patch.configuratorIds)]
    if (patch.publisherIds !== undefined) body.publisherIds = [...new Set(patch.publisherIds)]
    const saved = await api<ServerCapability>(`/api/org/capabilities/${encodeURIComponent(id)}`, body)
    await loadOrganization()
    return saved
  }

  // 发布版本：追加版本并设为生效版本；重复版本返回 409 VERSION_TAKEN。
  async function publishCapabilityVersion(id: string, version: string) {
    const saved = await api<ServerCapability>(`/api/org/capabilities/${encodeURIComponent(id)}/versions`, { version: version.trim() })
    await loadOrganization()
    return saved
  }

  // 授权成员：整体替换该资源的可用成员列表，成功后重载能力目录。
  async function setCapabilityGrants(id: string, memberIds: string[]) {
    const saved = await api<ServerCapability>(`/api/org/capabilities/${encodeURIComponent(id)}/grants`, {
      memberIds: [...new Set(memberIds)],
    })
    await loadOrganization()
    return saved
  }

  // ---- 数字员工配置与版本（企业服务 S2：/api/org/employees） ----
  // 写成功后刷新员工目录（列表与详情同步）；刷新失败不覆盖写成功的结果，只记错误。
  async function refreshEmployeeCatalog() {
    try {
      await loadEmployees()
    } catch (cause) {
      recordError(cause)
    }
  }

  // 新建草稿：不传 orgId，由企业服务按当前会话组织落库，避免前端猜组织边界。
  async function createEmployee(input: { name: string; role?: string; description?: string; instructions?: string }) {
    const created = await api<ServerEmployee>('/api/org/employees', input)
    await refreshEmployeeCatalog()
    return created
  }

  // 保存配置（名称、岗位、说明、指令、资源、共同负责人、发布权、授权成员）。
  // 权限由企业服务判定，403 CONFIGURE_DENIED / PUBLISH_DENIED 等 message 原样抛给页面。
  async function saveEmployee(id: string, input: EmployeeConfigurationInput) {
    const saved = await api<ServerEmployee>(`/api/org/employees/${encodeURIComponent(id)}`, input)
    await refreshEmployeeCatalog()
    return saved
  }

  // 发布版本：把当前配置固化成新版本并设为生效版本；重复版本返回 409 VERSION_TAKEN。
  async function publishEmployeeVersion(id: string, version: string) {
    const saved = await api<ServerEmployee>(`/api/org/employees/${encodeURIComponent(id)}/versions`, { version })
    await refreshEmployeeCatalog()
    return saved
  }

  // 启停员工：没有已发布版本时启用返回 409 NO_VERSION（仅管理员）。
  async function setEmployeeStatus(id: string, status: ServerEmployee['status']) {
    const saved = await api<ServerEmployee>(`/api/org/employees/${encodeURIComponent(id)}/status`, { status })
    await refreshEmployeeCatalog()
    return saved
  }

  // 能力页（AdminCapabilitiesView）的写操作落到员工目录时复用同一组接口；
  // 失败写入 organizationError 并返回 false，与能力写操作保持一致。
  async function writeEmployee(id: string, input: EmployeeConfigurationInput) {
    try {
      await saveEmployee(id, input)
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  async function writeEmployeeStatus(id: string, status: ServerEmployee['status']) {
    try {
      await setEmployeeStatus(id, status)
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  // ---- 组织助理配置与版本（企业服务 S1：/api/org/assistants） ----
  // 组织助理由平台治理：草稿→发布版本→生效版本，配置权与发布权分开。
  // 写成功后重载组织数据（助理目录与派生出的能力目录一起刷新）；失败把后端 message 原样抛给页面。
  async function postAssistant(path: string, body: unknown) {
    const saved = await api<ServerAssistant>(path, body)
    await loadOrganization()
    return saved
  }

  // 新建草稿：不传 orgId，由企业服务按当前会话组织落库，避免前端猜组织边界。
  async function createAssistant(input: { name: string; orgId?: string; description?: string; instructions?: string }) {
    return postAssistant('/api/org/assistants', input)
  }

  // 保存配置（名称、说明、指令、资源、授权成员、共同负责人、发布权）。
  // 权限由企业服务判定，403 CONFIGURE_DENIED / PUBLISH_DENIED 的 message 原样抛出。
  async function saveAssistant(id: string, input: AssistantConfigurationInput) {
    return postAssistant(`/api/org/assistants/${encodeURIComponent(id)}`, input)
  }

  // 发布版本：把当前配置固化成新版本并设为生效版本；重复版本返回 409 VERSION_TAKEN。
  async function publishAssistantVersion(id: string, version: string) {
    return postAssistant(`/api/org/assistants/${encodeURIComponent(id)}/versions`, { version })
  }

  // 启停助理：没有已发布版本时启用返回 409 NO_VERSION（仅管理员）。
  async function setAssistantStatus(id: string, status: ServerAssistant['status']) {
    return postAssistant(`/api/org/assistants/${encodeURIComponent(id)}/status`, { status })
  }

  // 能力页（AdminCapabilitiesView）的写操作命中组织助理时改走助理接口；
  // 失败写入 organizationError 并返回 false，与能力写操作保持一致。
  async function writeAssistant(id: string, input: AssistantConfigurationInput) {
    try {
      await saveAssistant(id, input)
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  async function writeAssistantVersion(id: string, version: string) {
    try {
      await publishAssistantVersion(id, version)
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  async function writeAssistantStatus(id: string, status: ServerAssistant['status']) {
    try {
      await setAssistantStatus(id, status)
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  // 使用授权走 /grants 接口；勾选「同时分配配套项」时为配套能力补上新增成员。
  // 组织助理的授权存在 allowedUserIds 上，走助理接口；组织助理没有配套能力，不补配套项。
  // 员工的服务范围存在员工目录的 allowedUserIds 上，走 /api/org/employees/:id。
  async function setCapabilityMembers(id: string, memberIds: string[], includePaired = false) {
    if (!isAdmin.value) return false
    const assistant = findServerAssistant(id)
    if (assistant) {
      const next = [...new Set(memberIds)]
      if (sameIds(assistant.allowedUserIds, next)) return true
      return writeAssistant(id, { allowedUserIds: next })
    }
    const row = findServerCapability(id)
    if (!row) {
      const employee = employees.value.find(item => item.id === id)
      if (!employee) return false
      const next = [...new Set(memberIds)]
      if (sameIds(employee.allowedUserIds, next)) return true
      return writeEmployee(id, { allowedUserIds: next })
    }
    const next = [...new Set(memberIds)]
    const counterpart = includePaired && row.pairedId ? findServerCapability(row.pairedId) : undefined
    try {
      await postGrants(id, next)
      if (counterpart) {
        const previous = counterpart.grants.map(grant => grant.userId)
        const added = next.filter(memberId => !previous.includes(memberId))
        if (added.length) await postGrants(counterpart.id, [...new Set([...previous, ...added])])
      }
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  function canSetMemberCapabilities(memberId: string, capabilityIds: string[]) {
    const member = visibleMembers.value.find(user => user.id === memberId)
    if (!member || !canManageMember(member) || capabilityIds.some(id => !findServerCapability(id))) return false
    const requested = new Set(capabilityIds)
    return serverCapabilities.value.every(row => {
      const hadAccess = row.grants.some(grant => grant.userId === memberId)
      return canAssignCapability(row.id) || hadAccess === requested.has(row.id)
    })
  }

  // 批量授权：按能力汇总出新的成员列表后逐个调用 /grants。
  async function setMembersCapabilities(updates: { memberId: string; capabilityIds: string[] }[]) {
    if (!updates.every(({ memberId, capabilityIds }) => canSetMemberCapabilities(memberId, capabilityIds))) return false
    const previous = new Map(serverCapabilities.value.map(row => [row.id, row.grants.map(grant => grant.userId)]))
    const next = new Map(serverCapabilities.value.map(row => [row.id, row.grants.map(grant => grant.userId)]))
    for (const { memberId, capabilityIds } of updates) {
      const requested = new Set(capabilityIds)
      for (const row of serverCapabilities.value) {
        const members = next.get(row.id)
        if (!members) continue
        const hadAccess = members.includes(memberId)
        const hasAccess = requested.has(row.id)
        if (hadAccess === hasAccess) continue
        next.set(row.id, hasAccess ? [...members, memberId] : members.filter(id => id !== memberId))
      }
    }
    const changed = [...next.entries()].filter(([id, memberIds]) => !sameIds(previous.get(id) ?? [], memberIds))
    if (!changed.length) return true
    try {
      for (const [id, memberIds] of changed) await postGrants(id, memberIds)
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  async function setCapabilityMaintainer(id: string, memberId: string) {
    if (!isAdmin.value) return false
    const row = findServerCapability(id)
    if (!row) return false
    if ((row.maintainerId ?? '') === memberId) return true
    return writeCapability(id, { maintainerId: memberId })
  }

  // 共同负责人：组织助理与员工是同一字段（configuratorIds），员工没有服务端能力行时直接写员工目录
  //（负责人不可同时是共同负责人；组织助理的负责人是 ownerId，同样排除）。
  async function setEmployeeConfigurators(id: string, memberIds: string[]) {
    if (!isAdmin.value) return false
    const assistant = findServerAssistant(id)
    if (assistant) {
      const next = [...new Set(memberIds)].filter(memberId => memberId !== assistant.ownerId)
      if (sameIds(assistant.configuratorIds, next)) return true
      return writeAssistant(id, { configuratorIds: next })
    }
    const row = findServerCapability(id)
    if (row) {
      const next = [...new Set(memberIds)].filter(memberId => memberId !== row.maintainerId)
      if (sameIds(row.configuratorIds, next)) return true
      return writeCapability(id, { configuratorIds: next })
    }
    const employee = employees.value.find(item => item.id === id)
    if (!employee) return false
    const next = [...new Set(memberIds)].filter(memberId => memberId !== employee.ownerId)
    if (sameIds(employee.configuratorIds ?? [], next)) return true
    return writeEmployee(id, { configuratorIds: next })
  }

  async function setCapabilityPublishers(id: string, memberIds: string[]) {
    if (!isAdmin.value) return false
    // 组织助理的发布权存在 publisherIds 上，走助理接口（企业服务只允许管理员修改）。
    const assistant = findServerAssistant(id)
    if (assistant) {
      const next = [...new Set(memberIds)]
      if (sameIds(assistant.publisherIds, next)) return true
      return writeAssistant(id, { publisherIds: next })
    }
    const row = findServerCapability(id)
    if (!row) {
      const employee = employees.value.find(item => item.id === id)
      if (!employee) return false
      const next = [...new Set(memberIds)]
      if (sameIds(employee.publisherIds ?? [], next)) return true
      return writeEmployee(id, { publisherIds: next })
    }
    const next = [...new Set(memberIds)]
    if (sameIds(row.publisherIds, next)) return true
    return writeCapability(id, { publisherIds: next })
  }

  // 启停：组织助理走 /status（启用写 published、停用写 disabled，没有已发布版本时后端返回 409 NO_VERSION）；
  // 员工走 /status（同样要求已发布版本）。
  async function setCapabilityEnabled(id: string, enabled: boolean) {
    if (!isAdmin.value) return false
    const assistant = findServerAssistant(id)
    if (assistant) {
      if ((assistant.status === 'published') === enabled) return true
      return writeAssistantStatus(id, enabled ? 'published' : 'disabled')
    }
    const row = findServerCapability(id)
    if (!row) {
      const employee = employees.value.find(item => item.id === id)
      if (!employee) return false
      if ((employee.status === 'published') === enabled) return true
      return writeEmployeeStatus(id, enabled ? 'published' : 'disabled')
    }
    if (row.enabled === enabled) return true
    if (enabled && (!row.ready || !row.connectionReady)) return false
    return writeCapability(id, { enabled })
  }

  // 组织资源的版本走企业服务（publishCapabilityVersion → /api/org/capabilities/:id/versions）；
  // 员工版本走 /api/org/employees/:id/versions，组织助理版本走 /api/org/assistants/:id/versions。
  async function setCapabilityVersion(id: string, version: string) {
    if (!isAdmin.value) return false
    // 组织助理的版本接口用来发布新版本（重复版本后端返回 409 VERSION_TAKEN），不能切回旧版本。
    const assistant = findServerAssistant(id)
    if (assistant) {
      if (assistant.activeVersion === version) return true
      return writeAssistantVersion(id, version)
    }
    const row = findServerCapability(id)
    if (!row || !row.availableVersions.includes(version)) return false
    if (row.version === version) return true
    return writeCapability(id, { version })
  }

  async function setCapabilityConnection(id: string, connectionId: string) {
    if (!isAdmin.value) return false
    const row = findServerCapability(id)
    if (!row) return false
    const expected = connectionTypeOf(capabilityType(row.type))
    if (!expected) return false
    const selected = connections.value.find(connection => connection.id === connectionId)
    if (connectionId && (!selected || selected.type !== expected)) return false
    if ((row.connectionId ?? '') === connectionId) return true
    return writeCapability(id, { connectionId })
  }

  async function setCapabilityPair(id: string, pairedId: string) {
    if (!isAdmin.value) return false
    const row = findServerCapability(id)
    if (!row || !complementaryType(capabilityType(row.type))) return false

    if (!pairedId) {
      if (!row.pairedId) return true
      const previousId = row.pairedId
      try {
        await postCapability(id, { pairedId: '' })
        const previous = findServerCapability(previousId)
        if (previous && previous.pairedId === id) await postCapability(previous.id, { pairedId: '' })
        await loadOrganization()
        return true
      } catch (cause) {
        recordError(cause)
        return false
      }
    }

    if (row.pairedId === pairedId) return true
    const next = findServerCapability(pairedId)
    // 只允许与相反类型的未配套项配对，避免抢占其他能力已有的配套关系。
    if (!next || capabilityType(next.type) !== complementaryType(capabilityType(row.type))
      || (next.pairedId && next.pairedId !== id)) return false

    const previousId = row.pairedId
    try {
      await postCapability(id, { pairedId })
      if (next.pairedId !== id) await postCapability(next.id, { pairedId: id })
      const previous = previousId ? findServerCapability(previousId) : undefined
      if (previous && previous.id !== next.id && previous.pairedId === id) await postCapability(previous.id, { pairedId: '' })
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  async function saveConnection(draft: ConnectionDraft, id?: string) {
    const name = draft.name.trim()
    const endpoint = draft.endpoint.trim()
    if (!isAdmin.value || !name || !validEndpoint(endpoint) || !connectionTypes.includes(draft.type)
      || connections.value.some(connection => connection.id !== id && connection.name.toLocaleLowerCase() === name.toLocaleLowerCase())) return false
    const current = id ? connections.value.find(connection => connection.id === id) : undefined
    if (id && !current) return false
    try {
      await api<ServerConnection>(`/api/org/connections${id ? `/${encodeURIComponent(id)}` : ''}`, { name, type: draft.type, endpoint })
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  // 连接检测由企业服务完成（原型阶段按地址格式校验后置为正常）。
  async function testConnection(id: string) {
    if (!isAdmin.value || !connections.value.some(connection => connection.id === id)) return false
    try {
      await api<ServerConnection>(`/api/org/connections/${encodeURIComponent(id)}/check`, {})
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  // 连接启停走 /api/org/connections/:id/enabled；企业服务只允许租户管理员，失败原因写入 organizationError。
  async function setConnectionEnabled(id: string, enabled: boolean) {
    if (!isAdmin.value || !connections.value.some(connection => connection.id === id)) return false
    try {
      await api<ServerConnection>(`/api/org/connections/${encodeURIComponent(id)}/enabled`, { enabled })
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  // 组织树以身份源（IAM/目录）为准：企业服务没有建/改组织接口，这里直接拒绝，由页面按 organizationError 提示。
  function saveDepartment(_draft: DepartmentDraft, _id?: string) {
    organizationError.value = '组织架构以身份源为准，暂不支持在此修改'
    return false
  }

  // 成员写操作都走 /api/org/members*：成功后就地重载组织数据，失败把后端 message 写进 organizationError。
  async function writeMember(path: string, body: unknown) {
    try {
      await api<ServerMember>(path, body)
      await loadOrganization()
      return true
    } catch (cause) {
      recordError(cause)
      return false
    }
  }

  // 新建成员：服务端只保存姓名、归属组织与组织角色；岗位没有服务端字段，界面按组织角色展示。
  async function createMember(fields: MemberDraft) {
    const name = fields.name.trim()
    const department = departments.value.find(item => item.id === fields.departmentId)
    if (!name || !department || !canViewDepartment(department.id)) return false
    return writeMember('/api/org/members', { name, orgId: department.id, role: 'viewer' })
  }

  // 编辑成员：姓名与账号状态可写（调岗与角色各有接口）；岗位没有服务端字段。
  async function updateMember(id: string, fields: Omit<MemberDraft, 'departmentId'>) {
    const member = visibleMembers.value.find(user => user.id === id)
    const source = serverMembers.value.find(row => row.userId === id)
    if (!member || !source || !canManageMember(member)) return false
    if (id === platform.currentUser.id && fields.status === 'disabled') return false
    const name = fields.name.trim()
    if (!name) return false
    const body: { name?: string; status?: 'active' | 'disabled' } = {}
    if (name !== source.name) body.name = name
    if (fields.status && fields.status !== source.status) body.status = fields.status
    if (!body.name && !body.status) return true
    return writeMember(`/api/org/members/${encodeURIComponent(id)}`, body)
  }

  // 服务端成员角色只有每组织的 viewer/editor/org-admin，前端三种组织角色按此映射：
  // 普通成员 → viewer；组织管理员 → 所属组织 org-admin；部门管理员 → 所选管理部门 org-admin、其余保留 viewer。
  function membershipRoles(member: ServerMember, draft: MemberRoleDraft) {
    const base = member.memberships
    if (!base.length) return undefined
    if (draft.role === 'member') return base.map(item => ({ orgId: item.orgId, role: 'viewer' }))
    if (draft.role === 'admin') return base.map(item => ({ orgId: item.orgId, role: 'org-admin' }))
    const scope = [...new Set(draft.managementDepartmentIds)]
      .filter(departmentId => departments.value.some(department => department.id === departmentId))
    if (!scope.length) return undefined
    const rows = new Map(base.map(item => [item.orgId, { orgId: item.orgId, role: 'viewer' }]))
    for (const orgId of scope) rows.set(orgId, { orgId, role: 'org-admin' })
    return [...rows.values()]
  }

  // 角色调整提交 memberships；可分配能力范围服务端暂无字段，不随角色保存。
  async function updateMemberRole(id: string, draft: MemberRoleDraft) {
    if (!isAdmin.value || id === platform.currentUser.id || !Object.hasOwn(organizationRoleLabels, draft.role)) return false
    const member = serverMembers.value.find(row => row.userId === id)
    if (!member || member.status === 'disabled') return false
    const memberships = membershipRoles(member, draft)
    if (!memberships) return false
    return writeMember(`/api/org/members/${encodeURIComponent(id)}`, { memberships })
  }

  // 授权收回：员工写回员工目录的 allowedUserIds；工作台、组织助理等仍只改本地对象。
  async function applyMemberCapabilities(memberId: string, capabilityIds: string[]) {
    const requested = new Set(capabilityIds)
    const previous: string[] = []
    const next: string[] = []
    const employeeWrites: Promise<boolean>[] = []
    let changed = false
    for (const { item } of targets.value) {
      const ids = item.allowedUserIds ?? []
      const hadAccess = ids.includes(memberId)
      const hasAccess = requested.has(item.id)
      if (hadAccess) previous.push(item.name)
      if (hasAccess) next.push(item.name)
      if (hadAccess === hasAccess) continue
      const updated = hasAccess ? [...ids, memberId] : ids.filter(id => id !== memberId)
      item.allowedUserIds = updated
      if (employees.value.some(employee => employee.id === item.id)) {
        employeeWrites.push(writeEmployee(item.id, { allowedUserIds: updated }))
      }
      changed = true
    }
    if (changed) record('分配使用权', memberLabel([memberId]), previous.join('、') || '无', next.join('、') || '无')
    await Promise.all(employeeWrites)
  }

  // 员工的共同负责人与发布权写回员工目录；负责人（ownerId）企业服务没有写入字段，只在本地切换。
  async function handoverEmployeeDuties(employee: Employee, memberId: string, successorId: string) {
    const input: EmployeeConfigurationInput = {}
    if (employee.configuratorIds?.includes(memberId)) {
      input.configuratorIds = [...new Set(employee.configuratorIds.map(id => id === memberId ? successorId : id))]
    }
    if (employee.publisherIds?.includes(memberId)) {
      input.publisherIds = [...new Set(employee.publisherIds.map(id => id === memberId ? successorId : id))]
    }
    if (employee.ownerId === memberId) employee.ownerId = successorId
    if (input.configuratorIds || input.publisherIds) await writeEmployee(employee.id, input)
  }

  // 职责交接：员工写回员工目录；工作台与组织助理仍按本地对象执行。
  async function handoverDuties(target: Target, memberId: string, successorId: string) {
    if (target.kind === 'employee') {
      await handoverEmployeeDuties(target.item, memberId, successorId)
      return
    }
    if (maintainerOf(target) === memberId) target.item.maintainerId = successorId
    if (target.item.publisherIds?.includes(memberId)) {
      target.item.publisherIds = [...target.item.publisherIds.filter(id => id !== memberId), successorId]
    }
  }

  // 调岗写入服务端成员接口（整体替换归属组织，角色沿用原归属）；员工授权与交接写回员工目录。
  async function transferMember(id: string, draft: MemberTransfer) {
    if (!isAdmin.value) return false
    const member = serverMembers.value.find(row => row.userId === id)
    const department = departments.value.find(item => item.id === draft.departmentId)
    const current = member?.memberships[0]
    if (!member || !department || member.status === 'disabled' || department.id === current?.orgId) return false
    const successor = serverMembers.value.find(row => row.userId === draft.successorId && row.userId !== id && row.status === 'active')
    if (draft.handoverIds.length && !successor) return false
    const granted = localCapabilities.value.filter(item => item.memberIds.includes(id))
    const handovers = localCapabilities.value.filter(item => draft.handoverIds.includes(item.id) && capabilityResponsibilities(item, id))
    if (!draft.revokeIds.every(capabilityId => granted.some(item => item.id === capabilityId))
      || !draft.handoverIds.every(capabilityId => handovers.some(item => item.id === capabilityId))) return false

    try {
      await api<ServerMember>(`/api/org/members/${encodeURIComponent(id)}/transfer`, {
        orgId: department.id, role: current?.role ?? 'viewer',
      })
    } catch (cause) {
      recordError(cause)
      return false
    }
    if (successor) {
      for (const item of handovers) {
        const target = findTarget(item.id)
        if (target) await handoverDuties(target, id, successor.userId)
      }
    }
    if (draft.revokeIds.length) {
      await applyMemberCapabilities(id, granted.filter(item => !draft.revokeIds.includes(item.id)).map(item => item.id))
    }
    await loadOrganization()
    return true
  }

  return {
    capabilities, localCapabilities, connections, localConnections, changes,
    serverCapabilities, serverDepartments, serverMembers, serverConnections, serverChanges,
    serverEmployees, employees, loadEmployees, employeeMemberOptions,
    serverAssistants, loadAssistants, sharedOrganizationAssistants,
    createAssistant, saveAssistant, publishAssistantVersion, setAssistantStatus,
    organizationLoading, organizationError, loadOrganization,
    myEmployeeMaintenance,
    canConfigureCapability, canPublishCapability, employeeResponsibles, setCapabilityPublishers,
    createCapability, saveCapability, publishCapabilityVersion, setCapabilityGrants,
    setEmployeeConfigurators, createEmployee, saveEmployee, publishEmployeeVersion, setEmployeeStatus,
    setCapabilityMembers, setCapabilityPair, setMembersCapabilities, setCapabilityEnabled, setCapabilityVersion, setCapabilityMaintainer,
    setCapabilityConnection, saveConnection, testConnection, setConnectionEnabled, createMember, updateMember,
    departments, visibleDepartments, visibleMembers, isAdmin, canOpenAdmin, canManageMember, canAssignCapability,
    saveDepartment, updateMemberRole, transferMember,
  }
})
