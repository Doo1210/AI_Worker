import { computed, reactive, ref, toRefs, watch } from 'vue'
import { defineStore } from 'pinia'
import { api, type LoginOption, type Member, type PersonalState, type EmployeeState } from '../backend'
import {
  ET_DESIGN_ASSISTANT_ID, ET_DESIGN_DESCRIPTION, ET_DESIGN_WORKBENCH_ID,
  makeSampleEtDesignAssistant, makeSampleSharedAssistants, makeSampleState,
} from './sample'
import { COST_WORKBENCH_ID, TRADE_WORKBENCH_ID } from './workbenchScenarios'
import { TENDER_WORKBENCH_ID } from './tenderSample'
import { DESIGN_STUDIO_WORKBENCH_ID } from './designStudio'
import { PROJECT_WORKBENCH_ID } from './projectWorkbench'
import {
  activeCapabilityVersion, activeConfiguration, capabilityConnectionId, capabilityVersions, captureCapabilityVersion, connectionIsReady,
  type AdminChange, type AdminConnection, type OrganizationCapabilityFields, type OrganizationDepartment,
  type organizationRoleLabels,
} from './organizationAdminData'

export interface User {
  id: string
  name: string
  role: keyof typeof organizationRoleLabels
  department: string
  departmentId?: string
  managementDepartmentIds?: string[]
  assignableCapabilityIds?: string[]
  title: string
  initials: string
  status?: 'active' | 'disabled'
}

export interface Assistant extends OrganizationCapabilityFields {
  id: string
  userId: string
  scope?: 'personal' | 'organization'
  allowedUserIds?: string[]
  name: string
  description: string
  instructions: string
  resourceIds: string[]
  enabled?: boolean
}

export interface AssistantDraft {
  name: string
  description: string
  instructions: string
  resourceIds: string[]
  allowedUserIds: string[]
}

export interface MessageMention {
  id: string
  name: string
}

export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: string
  references?: string[]
  // 用户在消息里 @ 提到的 AI 员工：随消息提交给 Host，并在消息流中展示。
  mentions?: MessageMention[]
  taskId?: string
  taskProposal?: EmployeeTaskDraft
  artifactName?: string
  artifactContent?: string
  automationTaskId?: string
  automationRequest?: string
  status?: 'idle' | 'running' | 'failed' | 'interrupted'
  error?: string
  toolCalls?: { id: string; name: string; arguments: string; status: string }[]
  approvals?: { id: string; sessionId: string; toolName: string; reason: string }[]
}

type AutomationReply = Pick<Message, 'text' | 'automationTaskId' | 'automationRequest'>

export interface Conversation {
  id: string
  userId: string
  title: string
  assistantId: string
  // 会话能力上下文（工作台/助理/员工目录 id）：Host 按插件工具的 scopes[] 裁剪可见工具；空表示普通会话（仅 shared）。
  capabilityId?: string
  // 组织助理的配置快照：个人 Host 不认组织助理 id，创建会话时把 id/name/instructions 一并存进会话，
  // 后续读取与系统提示都用这份快照（与 Host 返回的 assistant 字段一致）。
  assistant?: { id: string; name: string; instructions: string }
  messages: Message[]
  createdAt: string
  updatedAt: string
  mentions?: MessageMention[]
  status?: 'idle' | 'running' | 'failed' | 'interrupted'
  error?: string
  toolCalls?: { id: string; name: string; arguments: string; status: string }[]
  approvals?: { id: string; sessionId: string; toolName: string; reason: string }[]
  questions?: PendingQuestion[]
}

export interface WorkspaceFolder {
  id: string
  userId: string
  name: string
  updatedAt: string
  parentId?: string
}

export interface WorkspaceFile {
  id: string
  userId: string
  name: string
  type: 'document' | 'sheet' | 'pdf' | 'text' | 'image'
  size: number
  content: string
  updatedAt: string
  source: 'upload' | 'assistant' | 'sample'
  folderId?: string
  dataUrl?: string
}

export type WorkspaceEntryKind = 'file' | 'folder'

interface ArtifactSaveOptions {
  name: string
  content: string
  folderId?: string
}

export interface Resource extends OrganizationCapabilityFields {
  id: string
  name: string
  type: '模型' | '技能' | 'MCP' | '知识' | '工具'
  description: string
  scope: 'personal' | 'organization' | 'shared'
  ownerId: string
  allowedUserIds: string[]
  status: '可用' | '未连接' | '停用'
}

export interface Employee extends OrganizationCapabilityFields {
  id: string
  name: string
  role: string
  description: string
  instructions: string
  ownerId: string
  configuratorIds?: string[]
  status: 'draft' | 'published' | 'paused'
  allowedUserIds: string[]
  resourceIds: string[]
  color: string
  trainingNotes: string[]
  // 服务端员工目录带发布历史；门户的「是否已发布」判定读 availableVersions，connect() 时补齐。
  versions?: { version: string; publishedAt?: string; publishedBy?: string }[]
}

export interface EmployeeThread {
  id: string
  userId: string
  employeeId: string
  messages: Message[]
  updatedAt: string
  pending?: boolean
  error?: string
  approvals?: Conversation['approvals']
  questions?: PendingQuestion[]
}

export interface PendingQuestion {
  id: string
  callId?: string | null
  questions: {
    id: string
    question: string
    header?: string
    detail?: string
    options?: { label: string; description?: string }[]
    multiSelect?: boolean
  }[]
}

export interface Task {
  id: string
  userId: string
  employeeId: string
  threadId: string
  title: string
  request?: string
  deliverable?: string
  createdAt?: string
  status: '进行中' | '待补充' | '待审批' | '已完成' | '执行失败' | '已取消' | '已中断'
  progress: number
  detail: string
  result?: string
  toolCalls?: Conversation['toolCalls']
  approvals?: Conversation['approvals']
  questions?: Conversation['questions']
  artifacts?: { id: string; name: string; type: string; size: number; savedFileId?: string }[]
  updatedAt: string
}

export interface EmployeeTaskDraft {
  references?: string[]
  title: string
  request: string
  deliverable?: string
}

export interface WorkbenchRecord {
  id: string
  title: string
  category: string
  status: '待处理' | '处理中' | '已完成'
  updatedAt: string
  detail: string
}

export interface Workbench extends OrganizationCapabilityFields {
  id: string
  name: string
  description: string
  status: 'active' | 'disabled'
  allowedUserIds: string[]
  pairedAssistantId?: string | null
  records: WorkbenchRecord[]
  icon: string
  color: string
}

export interface PlatformState {
  currentUserId: string
  users: User[]
  assistantSharingVersion: number
  assistants: Assistant[]
  conversations: Conversation[]
  files: WorkspaceFile[]
  workspaceFolders: WorkspaceFolder[]
  resources: Resource[]
  employees: Employee[]
  threads: EmployeeThread[]
  tasks: Task[]
  workbenches: Workbench[]
  organizationConnections: AdminConnection[]
  organizationChanges: AdminChange[]
  organizationDepartments: OrganizationDepartment[]
}

const storageKey = 'ai-worker-platform-prototype-v2'
const retiredWorkbenchIds = new Set(['workbench-service', 'workbench-procurement', 'workbench-quality'])
export const nowIso = () => new Date().toISOString()
export const makeId = (prefix = 'item') => `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`

function validWorkspaceEntryName(name: string) {
  return !!name && !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) && !name.endsWith('.')
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)
}

function persistState(state: PlatformState) {
  try {
    // 只保留 UI 偏好与本地模拟域：服务端域（助理、会话、文件、员工、任务等）每次登录由 connect() 载入。
    localStorage.setItem(storageKey, JSON.stringify({ ...state,
      assistants: [], conversations: [], files: [], workspaceFolders: [], resources: [], employees: [], threads: [], tasks: [] }))
  } catch {
    // The open session stays usable when storage is unavailable or quota is exhausted.
  }
}

function migrateEtDesignPair(state: PlatformState, workbench: Workbench | undefined) {
  if (!workbench) return false
  // Null is a saved choice to leave the workbench unpaired.
  const pair = workbench.pairedAssistantId
  if (pair !== undefined && pair !== ET_DESIGN_ASSISTANT_ID) return false

  const assistant = state.assistants.find(item => item.id === ET_DESIGN_ASSISTANT_ID)
  const alreadyPaired = state.workbenches.some(item => item !== workbench && item.pairedAssistantId === ET_DESIGN_ASSISTANT_ID)
  if (alreadyPaired || (assistant && assistant.scope !== 'organization')) return false
  if (pair === ET_DESIGN_ASSISTANT_ID && assistant) return false

  if (!assistant) state.assistants.push({ ...makeSampleEtDesignAssistant(), allowedUserIds: [] })
  workbench.pairedAssistantId = ET_DESIGN_ASSISTANT_ID
  return true
}

function migrateDepartmentMembership(state: PlatformState) {
  let changed = false
  for (const user of state.users) {
    let department = state.organizationDepartments.find(item => item.id === user.departmentId)
      ?? state.organizationDepartments.find(item => item.name === user.department)
    if (!department && user.department) {
      department = { id: makeId('department'), name: user.department }
      state.organizationDepartments.push(department)
    }
    if (!department || (user.departmentId === department.id && user.department === department.name)) continue
    user.departmentId = department.id
    user.department = department.name
    changed = true
  }
  for (const department of state.organizationDepartments) {
    if (department.leaderId && !state.users.some(user =>
      user.id === department.leaderId && user.departmentId === department.id && user.status !== 'disabled')) {
      delete department.leaderId
      changed = true
    }
  }
  return changed
}

function loadState(): PlatformState {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<PlatformState>
      const seed = makeSampleState()
      if (Array.isArray(parsed.users) && parsed.users.length) {
        const state = { ...seed, ...parsed }
        state.organizationDepartments = Array.isArray(parsed.organizationDepartments) ? parsed.organizationDepartments : seed.organizationDepartments
        const migratedDepartments = migrateDepartmentMembership(state)
        const userIds = new Set(state.users.map(user => user.id))
        const savedWorkbenches = Array.isArray(parsed.workbenches) ? parsed.workbenches : seed.workbenches
        const existingWorkbenches = savedWorkbenches.filter(item => !retiredWorkbenchIds.has(item.id))
        const removedWorkbenches = existingWorkbenches.length < savedWorkbenches.length
        const workbenchIds = new Set(existingWorkbenches.map(item => item.id))
        const newWorkbenches = seed.workbenches
          .filter(item => [COST_WORKBENCH_ID, TENDER_WORKBENCH_ID, TRADE_WORKBENCH_ID, DESIGN_STUDIO_WORKBENCH_ID, PROJECT_WORKBENCH_ID].includes(item.id) && !workbenchIds.has(item.id))
          .map(item => ({ ...item, allowedUserIds: item.allowedUserIds.filter(id => userIds.has(id)) }))
        state.workbenches = [...existingWorkbenches, ...newWorkbenches]
        const designWorkbench = state.workbenches.find(item => item.id === ET_DESIGN_WORKBENCH_ID)
        if (designWorkbench) designWorkbench.description = ET_DESIGN_DESCRIPTION
        if (!Array.isArray(parsed.assistants)) {
          state.assistants = seed.assistants.filter(item =>
            item.scope !== 'organization' && !item.allowedUserIds?.length && userIds.has(item.userId))
        }
        const migrateAssistantSharing = typeof parsed.assistantSharingVersion !== 'number'
          || parsed.assistantSharingVersion < seed.assistantSharingVersion
        if (migrateAssistantSharing) {
          const existingIds = new Set(state.assistants.map(assistant => assistant.id))
          const examples = makeSampleSharedAssistants()
            .filter(assistant => !existingIds.has(assistant.id)
              && (assistant.scope === 'organization' || userIds.has(assistant.userId)))
            .map(assistant => ({
              ...assistant,
              allowedUserIds: assistant.allowedUserIds?.filter(id => userIds.has(id)) ?? [],
            }))
          state.assistants = [...state.assistants, ...examples]
          state.assistantSharingVersion = seed.assistantSharingVersion
        }
        if (!Array.isArray(parsed.workspaceFolders)) {
          state.workspaceFolders = seed.workspaceFolders
          state.files = (Array.isArray(parsed.files) ? parsed.files : seed.files).map(file => {
            if (file.folderId !== undefined) return file
            const example = seed.files.find(item => item.id === file.id && item.userId === file.userId && item.source === file.source)
            return example?.folderId ? { ...file, folderId: example.folderId } : file
          })
        }
        const migratedEtPair = migrateEtDesignPair(state, designWorkbench)
        if (migrateAssistantSharing || removedWorkbenches || newWorkbenches.length || migratedEtPair || migratedDepartments) persistState(state)
        return state
      }
    }
  } catch {
    // Storage may be unavailable in a private browser session.
  }
  return makeSampleState()
}

function recentFirst<T extends { updatedAt: string }>(items: T[]) {
  return [...items].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

// 服务端员工目录带发布历史 versions（activeVersion 可能为 null），而门户按 availableVersions
// 判定「有已发布版本」；用发布历史补齐，避免新版本不在列表里导致员工从门户消失。
function normalizeServerEmployees(rows: Employee[]): Employee[] {
  return rows.map(row => ({
    ...row,
    availableVersions: row.availableVersions
      ?? (Array.isArray(row.versions) ? row.versions.map(version => version.version) : []),
  }))
}

function newMessage(role: Message['role'], text: string, extra: Partial<Message> = {}): Message {
  return { id: makeId('message'), role, text, createdAt: nowIso(), ...extra }
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export const usePlatformStore = defineStore('platform', () => {
  const state = reactive(loadState())
  const pendingConversations = new Set<string>()
  const pendingThreads = new Set<string>()
  const employeeError = ref('')
  // 平台管理员标记来自 /api/me 的实时判定，不写进本地存储：刷新后由登录壳重新装载。
  const platformAdmin = ref(false)
  const currentUser = computed(() => state.users.find(user => user.id === state.currentUserId && user.status !== 'disabled')
    ?? state.users.find(user => user.status !== 'disabled') ?? state.users[0]!)
  const myAssistants = computed(() => state.assistants.filter(item => item.scope !== 'organization' && item.userId === currentUser.value.id))
  const sharedAssistants = computed(() => state.assistants.filter(item =>
    (item.scope === 'organization' || item.userId !== currentUser.value.id)
    && (item.scope !== 'organization' || item.enabled !== false)
    && item.allowedUserIds?.includes(currentUser.value.id))
    .map(item => item.scope === 'organization' ? activeConfiguration(item) : item))
  const organizationAssistants = computed(() => state.assistants.filter(item => item.scope === 'organization'
    && (currentUser.value.role === 'admin' || item.maintainerId === currentUser.value.id)))
  const visibleAssistants = computed<Assistant[]>(() => [
    { id: 'default', userId: currentUser.value.id, name: '默认助理', description: '适用于日常办公和通用工作', instructions: '', resourceIds: [] },
    ...myAssistants.value,
    ...sharedAssistants.value,
  ])
  const myFiles = computed(() => recentFirst(state.files.filter(file => file.userId === currentUser.value.id)))
  const myFolders = computed(() => recentFirst(state.workspaceFolders.filter(folder => folder.userId === currentUser.value.id)))
  const visibleResources = computed(() => state.resources
    .filter(item => item.ownerId === currentUser.value.id || (item.scope !== 'personal' && item.allowedUserIds.includes(currentUser.value.id)))
    .map(item => item.scope === 'organization' && item.status === '可用'
      && (item.connectionId === null || !connectionIsReady(capabilityConnectionId(item), state.organizationConnections))
      ? { ...item, status: '未连接' as const }
      : item))
  const personalConversations = computed(() => recentFirst(state.conversations.filter(item => item.userId === currentUser.value.id)))
  const visibleEmployees = computed(() => state.employees
    .filter(item => item.status === 'published'
      && item.allowedUserIds.includes(currentUser.value.id)
      && capabilityVersions(item).some(version => version === activeCapabilityVersion(item)))
    .map(activeConfiguration))
  const employeeThreads = computed(() => recentFirst(state.threads.filter(item => item.userId === currentUser.value.id && visibleEmployees.value.some(employee => employee.id === item.employeeId))))
  const myTasks = computed(() => recentFirst(state.tasks.filter(item => item.userId === currentUser.value.id && visibleEmployees.value.some(employee => employee.id === item.employeeId))))
  const visibleWorkbenches = computed(() => state.workbenches.filter(item => item.status === 'active'
    && item.allowedUserIds.includes(currentUser.value.id)
    && connectionIsReady(capabilityConnectionId(item), state.organizationConnections)))

  watch(state, () => persistState(state), { deep: true })

  async function setCurrentUser(id: string) {
    const users = await api<LoginOption[]>('/login-options')
    const user = users.find(row => row.id === id)
    if (!user) return
    await api('/api/logout', {})
    await api('/login', { userId: id, orgId: user.memberships[0]?.orgId })
    window.location.hash = '/work/chat'
    window.location.reload()
  }

  // 账号目录：租户管理员进管理后台，平台管理员只进平台控制台；组织角色由服务端按当前组织判定。
  function applyAccounts(accounts: LoginOption[]) {
    state.users = accounts.map(user => ({
      id: user.id, name: user.name, role: user.tenantAdmin ? 'admin' : 'member',
      department: user.memberships[0]?.orgName ?? user.tenantId, departmentId: user.memberships[0]?.orgId,
      title: user.memberships.map(org => org.orgName).join(' / '), initials: user.name.slice(0, 1) }))
  }

  // 平台管理员没有客户租户的运行区，个人/组织业务接口会返回 NO_RUNTIME，
  // 因此只装载账号目录与当前账号，平台页面的数据各自按需拉取。
  function connectPlatformAdmin(member: Member, accounts: LoginOption[]) {
    applyAccounts(accounts)
    state.currentUserId = member.userId
    platformAdmin.value = true
  }

  // 登录壳在拿到 /api/me、/api/personal/state、/api/employees/state 后一次性装载服务端状态。
  async function connect(member: Member, personal: PersonalState, accounts: LoginOption[], employees: EmployeeState) {
    applyAccounts(accounts)
    platformAdmin.value = Boolean(member.platformAdmin)
    state.currentUserId = member.userId
    Object.assign(state, employees)
    // 工作台以治理侧能力目录为准：类型为「工作台」的能力映射成工作门户入口，
    // 不再依赖本地样例里的 allowedUserIds；连接就绪由服务端判定（此处不重复拦截）。
    try {
      const capabilityRows = await api<{ id: string; type: string; name: string; description: string; enabled: boolean;
        grants: { userId: string }[]; orgId: string }[]>('/api/org/capabilities')
      const workbenches = capabilityRows.filter(row => row.type === '工作台').map(row => ({
        id: row.id.replace(/^cap-/, ''), name: row.name, description: row.description,
        status: row.enabled ? 'active' : 'disabled',
        allowedUserIds: [...new Set([...row.grants.map(grant => grant.userId), member.userId])],
        icon: 'grid', color: '#3c907e', records: [],
      }))
      if (workbenches.length) state.workbenches = workbenches as typeof state.workbenches
    } catch {
      // 治理接口不可用时保留本地样例，便于离线演示。
    }
    state.employees = normalizeServerEmployees(employees.employees)
    state.assistants = personal.assistants.map(row => ({ ...row, userId: member.userId }))
    state.conversations = personal.conversations.map(row => ({ ...row, userId: member.userId }))
    state.files = personal.files.map(row => ({ ...row, userId: member.userId }))
    state.workspaceFolders = personal.workspaceFolders.map(row => ({ ...row, userId: member.userId }))
    state.resources = personal.resources.map(row => ({ ...row, ownerId: member.userId, allowedUserIds: [] }))
    for (const conversation of state.conversations.filter(row => row.status === 'running')) {
      void followConversation(conversation).catch(error => { conversation.error = error.message })
    }
  }

  function saveAssistant(draft: AssistantDraft, scope: NonNullable<Assistant['scope']>, id?: string): Assistant | undefined {
    const isOrganization = scope === 'organization'
    if (isOrganization && id === undefined && currentUser.value.role !== 'admin') return
    const editable = isOrganization ? organizationAssistants.value : myAssistants.value
    const existing = id === undefined ? undefined : editable.find(item => item.id === id)
    if (id !== undefined && !existing) return

    const name = draft.name.trim()
    const userId = isOrganization ? 'org' : currentUser.value.id
    const recipients = isOrganization ? existing?.allowedUserIds : draft.allowedUserIds
    const allowedUserIds = [...new Set(recipients)].filter(id => isOrganization || id !== userId)
    const resourceIds = [...new Set(draft.resourceIds)]
    const allowedResources = isOrganization
      ? state.resources.filter(resource => resource.scope === 'organization')
      : visibleResources.value
    if (!name
      || allowedUserIds.some(id => !state.users.some(user => user.id === id))
      || resourceIds.some(id => !allowedResources.some(resource => resource.id === id)
        && (isOrganization || !existing?.resourceIds.includes(id)))) return

    const values = {
      userId, scope, name, description: draft.description.trim(), instructions: draft.instructions.trim(),
      resourceIds, allowedUserIds,
    }
    if (existing) {
      if (isOrganization) {
        for (const version of capabilityVersions(existing)) captureCapabilityVersion(existing, version)
      }
      return Object.assign(existing, values)
    }
    const created: Assistant = { id: makeId('assistant'), ...values }
    if (isOrganization) {
      created.enabled = false
      created.availableVersions = []
      created.maintainerId = currentUser.value.id
    }
    state.assistants.push(created)
    return created
  }

  async function savePersonalAssistant(draft: AssistantDraft, id?: string): Promise<Assistant> {
    const saved = await api<Assistant>('/api/personal/assistants', { ...draft, id })
    const row = { ...saved, userId: currentUser.value.id }
    const existing = state.assistants.find(assistant => assistant.id === row.id)
    if (existing) Object.assign(existing, row)
    else state.assistants.push(row)
    return row
  }

  // 本地模拟入口：组织助理的配置、版本与发布已改走企业服务（见 organizationAdmin 的
  // createAssistant / saveAssistant / publishAssistantVersion / setAssistantStatus），页面不再调用这里。
  function saveOrganizationAssistant(draft: AssistantDraft, id?: string): Assistant | undefined {
    return saveAssistant(draft, 'organization', id)
  }

  function workspaceDirectoryHasName(name: string, parentId?: string, excluded?: { kind: WorkspaceEntryKind; id: string }) {
    const normalized = name.normalize('NFC').toLowerCase()
    const sameName = (existing: string) => existing.normalize('NFC').toLowerCase() === normalized
    return myFolders.value.some(folder => folder.parentId === parentId && sameName(folder.name)
      && (excluded?.kind !== 'folder' || excluded.id !== folder.id))
      || myFiles.value.some(file => file.folderId === parentId && sameName(file.name)
        && (excluded?.kind !== 'file' || excluded.id !== file.id))
  }

  // 目录与重名先按本地规则校验，再写入服务端运行区；服务端只校验自身规则（非法名、同名文件夹）。
  async function createWorkspaceFolder(name: string, parentId?: string): Promise<WorkspaceFolder | undefined> {
    const trimmed = name.trim()
    if (!validWorkspaceEntryName(trimmed) || workspaceDirectoryHasName(trimmed, parentId)) return
    if (parentId !== undefined && !myFolders.value.some(folder => folder.id === parentId)) return

    const folder = await api<WorkspaceFolder>('/api/personal/folders', { name: trimmed, parentId })
    const created = { ...folder, userId: currentUser.value.id }
    state.workspaceFolders.push(created)
    return created
  }

  async function uploadFile(file: Omit<WorkspaceFile, 'id' | 'userId' | 'updatedAt' | 'source'>) {
    const saved = await api<WorkspaceFile>('/api/personal/files', file)
    state.files.push({ ...saved, userId: currentUser.value.id })
  }

  // 本地模拟，服务端待接入：个人工作区的重命名、移动和删除只改前端状态，刷新后以服务端运行区为准。
  function findWorkspaceEntry(kind: WorkspaceEntryKind, id: string) {
    if (kind === 'folder') {
      const item = myFolders.value.find(folder => folder.id === id)
      return item ? { kind, item, parentId: item.parentId } : undefined
    }
    const item = myFiles.value.find(file => file.id === id)
    return item ? { kind, item, parentId: item.folderId } : undefined
  }

  function workspaceFolderTree(rootId: string) {
    const children = new Map<string, string[]>()
    for (const folder of myFolders.value) {
      if (folder.parentId === undefined) continue
      const siblings = children.get(folder.parentId) ?? []
      siblings.push(folder.id)
      children.set(folder.parentId, siblings)
    }
    const ids = new Set([rootId])
    for (const id of ids) {
      for (const child of children.get(id) ?? []) ids.add(child)
    }
    return ids
  }

  function renameWorkspaceEntry(kind: WorkspaceEntryKind, id: string, name: string): boolean {
    const target = findWorkspaceEntry(kind, id)
    const trimmed = name.trim()
    if (!target || !validWorkspaceEntryName(trimmed)) return false
    if (target.item.name === trimmed) return true
    if (workspaceDirectoryHasName(trimmed, target.parentId, { kind, id })) return false
    target.item.name = trimmed
    target.item.updatedAt = nowIso()
    return true
  }

  function moveWorkspaceEntry(kind: WorkspaceEntryKind, id: string, folderId?: string): boolean {
    const target = findWorkspaceEntry(kind, id)
    if (!target || (folderId !== undefined && !myFolders.value.some(folder => folder.id === folderId))) return false
    if (kind === 'folder' && folderId !== undefined && workspaceFolderTree(id).has(folderId)) return false
    if (target.parentId === folderId) return true
    if (workspaceDirectoryHasName(target.item.name, folderId, { kind, id })) return false
    if (target.kind === 'folder') {
      target.item.parentId = folderId
    } else target.item.folderId = folderId
    target.item.updatedAt = nowIso()
    return true
  }

  function deleteWorkspaceEntry(kind: WorkspaceEntryKind, id: string): boolean {
    const target = findWorkspaceEntry(kind, id)
    if (!target) return false
    const userId = currentUser.value.id
    if (target.kind === 'file') {
      state.files = state.files.filter(file => file.userId !== userId || file.id !== id)
    } else {
      const folders = workspaceFolderTree(id)
      state.workspaceFolders = state.workspaceFolders.filter(folder => folder.userId !== userId || !folders.has(folder.id))
      state.files = state.files.filter(file => file.userId !== userId || file.folderId === undefined || !folders.has(file.folderId))
    }
    return true
  }

  // 工作台会话的能力上下文：工作台「用所选助理处理」跳转时把 workbench/capabilityId 放进 hash 查询串。
  // 创建会话时默认取当前路由里的工作台 id，交给 Host 按插件工具的 scopes[] 裁剪可见工具。
  function routeCapabilityId(): string | undefined {
    if (typeof window === 'undefined') return undefined
    const hash = window.location.hash.replace(/^#/, '')
    const queryIndex = hash.indexOf('?')
    if (queryIndex < 0) return undefined
    const params = new URLSearchParams(hash.slice(queryIndex + 1))
    // 以 workbench 为锚：用户「移除上下文」后不再沿用残留的 capabilityId。
    const workbench = params.get('workbench')
    if (!workbench) return undefined
    return params.get('capabilityId') ?? workbench
  }

  // 个人助理会话：assistantId 指向个人 Host 的助理目录（含内置 default）。
  async function createConversation(assistantId: string, title = '新建会话', capabilityId?: string) {
    const capability = capabilityId ?? routeCapabilityId()
    const conversation = await api<Conversation>('/api/personal/conversations', {
      assistantId, title, ...(capability ? { capabilityId: capability } : {}),
    })
    state.conversations.push({ ...conversation, userId: currentUser.value.id })
    return conversation.id
  }

  // 组织助理会话：个人 Host 不认组织助理 id，所以把治理侧的配置快照（id/name/instructions）
  // 随创建请求传给 Host；Host 存入会话并用于系统提示，返回的会话带同一份 assistant 快照。
  async function createConversationWithAssistant(
    assistant: { id: string; name: string; instructions: string }, title = '新建会话', capabilityId?: string,
  ) {
    const capability = capabilityId ?? routeCapabilityId()
    const conversation = await api<Conversation>('/api/personal/conversations', {
      assistant, title, ...(capability ? { capabilityId: capability } : {}),
    })
    state.conversations.push({ ...conversation, userId: currentUser.value.id })
    return conversation.id
  }

  // 个人助理会话发送：mentions 与 references 一样是成人消息的产品元数据，Host 只保存并交给系统提示。
  async function sendConversationMessage(
    id: string, text: string, references: string[] = [], mentions: MessageMention[] = [],
    automationReply?: () => AutomationReply,
  ) {
    const conversation = personalConversations.value.find(item => item.id === id)
    const content = text.trim()
    if (!conversation || !content || pendingConversations.has(id)) return
    pendingConversations.add(id)
    try {
      if (automationReply) {
        // 本地模拟，服务端待接入：自动化任务只保存在本地，会话仅记录本地回执，不交给助理执行。
        conversation.messages.push(newMessage('user', content, mentions.length ? { mentions } : {}))
        const { text: result, ...details } = conversation.userId === currentUser.value.id
          ? automationReply() : { text: '账号已切换，请重新发送创建任务的指令。' }
        conversation.messages.push(newMessage('assistant', result, details))
        conversation.updatedAt = nowIso()
        return
      }
      Object.assign(conversation, await api<Conversation>(`/api/personal/conversations/${id}/messages`, {
        text: content, references, ...(mentions.length ? { mentions } : {}),
      }))
      await followConversation(conversation)
      if (conversation.error) throw new Error(conversation.error)
    } finally {
      pendingConversations.delete(id)
    }
  }

  // 助理会话在执行中：按 700ms 轮询会话状态与消息，直到本轮结束。
  async function followConversation(conversation: Conversation) {
    do {
      await delay(700)
      Object.assign(conversation, await api<Conversation>(`/api/personal/conversations/${conversation.id}`))
    } while (conversation.status === 'running')
  }

  // 服务端产物接口只接收 messageId，文件名沿用助理给出的 artifactName、位置为工作区根目录；
  // 产物对话框里自定义的文件名、内容和目录通过文件上传接口另存一份。
  async function saveMessageFile(conversationId: string, messageId: string, options?: ArtifactSaveOptions): Promise<string> {
    const file = await api<WorkspaceFile>(`/api/personal/conversations/${conversationId}/artifact`, { messageId })
    if (!state.files.some(row => row.id === file.id)) state.files.push({ ...file, userId: currentUser.value.id })
    if (!options) return file.id

    const name = options.name.trim()
    const content = options.content
    const size = new Blob([content]).size
    if (!validWorkspaceEntryName(name) || !content.trim() || size > 1024 * 1024) throw new Error('产物文件名无效或内容超过 1 MB')
    if (name === file.name && options.folderId === undefined && content === file.content) return file.id

    const saved = await api<WorkspaceFile>('/api/personal/files', { name, content, type: 'text', ...(options.folderId ? { folderId: options.folderId } : {}) })
    if (!state.files.some(row => row.id === saved.id)) state.files.push({ ...saved, userId: currentUser.value.id })
    return saved.id
  }

  async function refreshEmployees() {
    const employees = await api<EmployeeState>('/api/employees/state')
    Object.assign(state, employees)
    state.employees = normalizeServerEmployees(employees.employees)
    employeeError.value = ''
  }

  async function startEmployeeThread(employeeId: string) {
    const thread = await api<EmployeeThread>('/api/employees/threads', { employeeId })
    await refreshEmployees()
    return thread.id
  }

  async function assignEmployeeTask(threadId: string, draft: EmployeeTaskDraft, _proposalMessageId?: string) {
    const task = await api<Task>(`/api/employees/threads/${threadId}/tasks`, draft)
    await refreshEmployees()
    return task
  }

  async function sendEmployeeMessage(threadId: string, text: string) {
    if (pendingThreads.has(threadId)) return false
    pendingThreads.add(threadId)
    // 员工的回复请求会一直挂到本轮结束；期间独立轮询状态，才能把「模型提问」及时送到界面。
    const livePoll = setInterval(() => { void refreshEmployees().catch(() => {}) }, 900)
    try {
      await api(`/api/employees/threads/${threadId}/messages`, { text })
      do {
        await refreshEmployees()
        if (!state.threads.find(row => row.id === threadId)?.pending) break
        await delay(900)
      } while (true)
      const error = state.threads.find(row => row.id === threadId)?.error
      if (error) throw new Error(error)
      return true
    } finally { clearInterval(livePoll); pendingThreads.delete(threadId) }
  }

  async function answerEmployeeQuestion(threadId: string, id: string, answers: { id: string; selected: string[]; custom?: string }[]) {
    await api(`/api/employees/threads/${threadId}/question`, { id, answers })
    await refreshEmployees()
  }

  async function supplementEmployeeTask(taskId: string, text: string) {
    await api(`/api/employees/tasks/${taskId}/supplement`, { text })
    await refreshEmployees()
  }

  async function actOnEmployeeTask(taskId: string, action: 'cancel' | 'retry' | 'approval', body = {}) {
    await api(`/api/employees/tasks/${taskId}/${action}`, body)
    await refreshEmployees()
  }

  async function saveEmployeeArtifact(taskId: string, artifactId: string) {
    const saved = await api<{ fileId: string }>(`/api/employees/tasks/${taskId}/artifacts/${artifactId}/save`, {})
    const personal = await api<PersonalState>('/api/personal/state')
    state.files = personal.files.map(row => ({ ...row, userId: currentUser.value.id }))
    await refreshEmployees()
    return saved.fileId
  }

  return {
    ...toRefs(state), employeeError, refreshEmployees, currentUser, myAssistants, sharedAssistants, organizationAssistants,
    visibleAssistants, myFiles, myFolders,
    visibleResources, personalConversations, visibleEmployees, employeeThreads, myTasks, visibleWorkbenches,
    platformAdmin, connect, connectPlatformAdmin, setCurrentUser, savePersonalAssistant, saveOrganizationAssistant, uploadFile,
    createWorkspaceFolder, renameWorkspaceEntry, moveWorkspaceEntry, deleteWorkspaceEntry,
    createConversation, createConversationWithAssistant, sendConversationMessage, saveMessageFile,
    startEmployeeThread, sendEmployeeMessage, answerEmployeeQuestion, assignEmployeeTask, supplementEmployeeTask, actOnEmployeeTask, saveEmployeeArtifact,
  }
})
