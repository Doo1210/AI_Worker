import { computed, onScopeDispose, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { api } from '../backend'
import { makeId, nowIso, usePlatformStore, type WorkspaceFile, type WorkspaceFolder } from './platform'

export const etWorkspaceId = 'ET-052'
export type SharedWorkspacePermission = 'view' | 'edit'
export type SharedWorkspaceFolder = Omit<WorkspaceFolder, 'userId'>

export interface SharedWorkspaceFile extends Omit<WorkspaceFile, 'userId' | 'source'> {
  uploadedById: string
}

export interface SharedWorkspace {
  id: string
  name: string
  creatorId: string
  createdAt: string
  updatedAt: string
  members: { userId: string; permission: SharedWorkspacePermission }[]
  folders: SharedWorkspaceFolder[]
  files: SharedWorkspaceFile[]
}

type FileInput = Pick<SharedWorkspaceFile, 'name' | 'folderId' | 'type' | 'size' | 'content' | 'dataUrl'>
type WorkspaceRole = SharedWorkspacePermission | 'owner'
type EntryKind = 'file' | 'folder'
type EntryKey = { kind: EntryKind; id: string }
type EntryLocation = { name: string; folderId?: string }
type StoredWorkspaces = { version: 3; example?: SharedWorkspace }

// 服务端 /api/org/spaces 的返回形状（只声明前端用到的字段）。
type ServerSpaceRole = 'admin' | 'member' | 'viewer'
interface ServerSpaceMember { userId: string; role: ServerSpaceRole }
interface ServerSpaceFolder { id: string; name: string; parentId?: string; createdById: string; createdAt: string }
interface ServerSpaceFile {
  id: string; name: string; type: string; size: number; content: string; dataUrl?: string
  folderId?: string; uploadedById: string; uploadedAt: string
}
export interface ServerSpace {
  id: string
  name: string
  orgId: string
  ownerId: string
  createdAt: string
  members: ServerSpaceMember[]
  assistantIds: string[]
  folders: ServerSpaceFolder[]
  files: ServerSpaceFile[]
}

const storageKey = 'ai-worker-shared-workspaces-v1'
const fileSizeLimit = 1024 * 1024
const fileTypes = new Set<WorkspaceFile['type']>(['document', 'sheet', 'pdf', 'text', 'image'])
const etSystemFolderIds = new Set(['files', 'checklists', 'deliveries'])
const normalizedName = (value: string) => value.normalize('NFC').toLowerCase()
const allowedRoles: Record<'owner' | 'edit' | 'member', WorkspaceRole[]> = {
  owner: ['owner'],
  edit: ['owner', 'edit'],
  member: ['view', 'edit'],
}

export function isEtWorkspaceSystemFolder(spaceId: string, folderId: string) {
  return spaceId === etWorkspaceId && etSystemFolderIds.has(folderId)
}

function validEntryName(name: string) {
  return !!name && !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) && !name.endsWith('.')
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)
}

// ET 演示空间：仅作为本地示例保留，不参与 /api/org/spaces 同步。
function sampleWorkspace(): SharedWorkspace {
  const date = '2026-11-16T00:00:00.000Z'
  return {
    id: etWorkspaceId, name: '南区产线 · 电气图纸评审', creatorId: 'lin', createdAt: date, updatedAt: date,
    members: [{ userId: 'zhou', permission: 'edit' }],
    folders: [
      { id: 'files', name: '共享资料', updatedAt: date },
      { id: 'checklists', name: '已确认的检查清单', updatedAt: date },
      { id: 'deliveries', name: 'AI 员工任务与交付', updatedAt: date },
    ],
    files: [],
  }
}

function validWorkspace(value: unknown): value is SharedWorkspace {
  const item = value as Partial<SharedWorkspace> | null
  return !!item && typeof item.id === 'string' && typeof item.name === 'string'
    && typeof item.creatorId === 'string' && typeof item.createdAt === 'string'
    && typeof item.updatedAt === 'string' && Array.isArray(item.members)
    && Array.isArray(item.folders) && Array.isArray(item.files)
}

// localStorage 只存 ET 示例（含本地新建的文件夹/文件），服务端空间每次登录或刷新从接口读取。
function writeWorkspaces(workspaces: SharedWorkspace[]) {
  try {
    const example = workspaces.find(workspace => workspace.id === etWorkspaceId)
    const stored: StoredWorkspaces = { version: 3, ...(example ? { example } : {}) }
    localStorage.setItem(storageKey, JSON.stringify(stored))
    return true
  } catch {
    return false
  }
}

function storedCandidates(stored: unknown): unknown[] {
  if (Array.isArray(stored)) return stored
  if (!stored || typeof stored !== 'object') return []
  const record = stored as { version?: unknown; workspaces?: unknown; example?: unknown }
  if (Array.isArray(record.workspaces)) return record.workspaces
  if ('example' in record) return [record.example]
  return []
}

function readWorkspaces(): SharedWorkspace[] {
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw === null) {
      const seeded = [sampleWorkspace()]
      writeWorkspaces(seeded)
      return seeded
    }
    const stored: unknown = JSON.parse(raw)
    // v1/v2 曾把全部模拟空间存在本地；迁移时只保留 ET 示例，其余改由服务端提供。
    const example = storedCandidates(stored)
      .find((item): item is SharedWorkspace => validWorkspace(item) && item.id === etWorkspaceId)
    const alreadyCurrent = !!stored && typeof stored === 'object' && !Array.isArray(stored)
      && (stored as { version?: unknown }).version === 3
    if (alreadyCurrent) return example ? [example] : []
    writeWorkspaces(example ? [example] : [])
    return example ? [example] : []
  } catch {
    return [sampleWorkspace()]
  }
}

function workspaceNameTaken(workspaces: SharedWorkspace[], creatorId: string, name: string, exceptId?: string) {
  const comparison = normalizedName(name)
  return workspaces.some(space => space.id !== exceptId && space.creatorId === creatorId
    && normalizedName(space.name) === comparison)
}

function directoryHasName(workspace: SharedWorkspace, name: string, folderId?: string, ignored?: EntryKey) {
  const comparison = normalizedName(name)
  return workspace.folders.some(folder => folder.parentId === folderId
    && (ignored?.kind !== 'folder' || folder.id !== ignored.id) && normalizedName(folder.name) === comparison)
    || workspace.files.some(file => file.folderId === folderId
      && (ignored?.kind !== 'file' || file.id !== ignored.id) && normalizedName(file.name) === comparison)
}

function folderTreeIds(workspace: SharedWorkspace, folderId: string) {
  const childrenByParent = new Map<string, string[]>()
  for (const folder of workspace.folders) {
    if (folder.parentId === undefined) continue
    const children = childrenByParent.get(folder.parentId) ?? []
    children.push(folder.id)
    childrenByParent.set(folder.parentId, children)
  }

  const visited = new Set<string>()
  const pending = [folderId]
  while (pending.length) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    for (const child of childrenByParent.get(id) ?? []) pending.push(child)
  }
  return visited
}

const spacePath = (id: string, suffix?: string) =>
  `/api/org/spaces/${encodeURIComponent(id)}${suffix ? `/${suffix}` : ''}`

function mapFileType(type: string): WorkspaceFile['type'] {
  return fileTypes.has(type as WorkspaceFile['type']) ? type as WorkspaceFile['type'] : 'text'
}

function mapSpace(space: ServerSpace): SharedWorkspace {
  return {
    id: space.id,
    name: space.name,
    creatorId: space.ownerId,
    createdAt: space.createdAt,
    // 服务端暂未返回更新时间，先用创建时间占位。
    updatedAt: space.createdAt,
    members: (space.members ?? [])
      .filter(member => member.userId !== space.ownerId)
      .map(member => ({ userId: member.userId, permission: member.role === 'viewer' ? 'view' : 'edit' })),
    folders: (space.folders ?? []).map(folder => ({
      id: folder.id, name: folder.name, parentId: folder.parentId, updatedAt: folder.createdAt,
    })),
    files: (space.files ?? []).map(file => ({
      id: file.id, name: file.name, type: mapFileType(file.type), size: file.size, content: file.content,
      folderId: file.folderId, dataUrl: file.dataUrl, updatedAt: file.uploadedAt, uploadedById: file.uploadedById,
    })),
  }
}

// 角色映射：viewer → 查看；member / admin → 编辑（创建者单独按 owner 处理）。
const permissionRole = (permission: SharedWorkspacePermission): ServerSpaceRole =>
  permission === 'view' ? 'viewer' : 'member'

// 共享空间：真实空间以服务端 /api/org/spaces 为准，ET-052 仅作本地示例。
export const useSharedWorkspacesStore = defineStore('shared-workspaces', () => {
  const platform = usePlatformStore()
  const state = shallowRef<SharedWorkspace[]>(readWorkspaces())
  // 服务端空间 id 只保存在内存；ET 示例与本地编辑不进入该集合。
  const serverIds = shallowRef(new Set<string>())
  const loading = shallowRef(false)
  const error = shallowRef('')

  function isActive(userId: string) {
    return platform.users.some(user => user.id === userId && user.status !== 'disabled')
  }

  function canAssignMember(creatorId: string, userId: string, permission: SharedWorkspacePermission) {
    return creatorId !== userId && isActive(userId) && (permission === 'view' || permission === 'edit')
  }

  function roleFor(workspace: SharedWorkspace | undefined, userId: string): WorkspaceRole | undefined {
    if (!workspace || !isActive(userId)) return
    // ET 示例空间不参与服务端同步，对所有有效账号开放，便于演示图纸评审流程。
    if (workspace.id === etWorkspaceId) return 'edit'
    if (workspace.creatorId === userId) return 'owner'
    const permission = workspace.members.find(member => member.userId === userId)?.permission
    if (permission === 'view' || permission === 'edit') return permission
  }

  function canAccess(id: string, userId = platform.currentUser.id) {
    return roleFor(state.value.find(workspace => workspace.id === id), userId) !== undefined
  }

  function canEdit(id: string, userId = platform.currentUser.id) {
    const role = roleFor(state.value.find(workspace => workspace.id === id), userId)
    return role === 'owner' || role === 'edit'
  }

  function canManage(id: string, userId = platform.currentUser.id) {
    return roleFor(state.value.find(workspace => workspace.id === id), userId) === 'owner'
  }

  const isServerSpace = (id: string) => serverIds.value.has(id)

  const workspaces = computed(() => state.value.filter(workspace => roleFor(workspace, platform.currentUser.id))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)))

  function updateFromStorage(event: StorageEvent) {
    if (event.key !== storageKey && event.key !== null) return
    const example = readWorkspaces()
    const remote = state.value.filter(workspace => serverIds.value.has(workspace.id))
    state.value = [...example, ...remote]
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', updateFromStorage)
    onScopeDispose(() => window.removeEventListener('storage', updateFromStorage))
  }

  function replaceServerSpaces(spaces: SharedWorkspace[]) {
    serverIds.value = new Set(spaces.map(space => space.id))
    const example = state.value.find(workspace => workspace.id === etWorkspaceId)
    state.value = [...(example ? [example] : []), ...spaces]
  }

  // 写入接口后会返回完整空间，直接用返回值更新本地状态，再静默刷新一次列表。
  function upsertServerSpace(space: ServerSpace) {
    const mapped = mapSpace(space)
    serverIds.value = new Set([...serverIds.value, mapped.id])
    const example = state.value.find(workspace => workspace.id === etWorkspaceId)
    const others = state.value.filter(workspace => workspace.id !== etWorkspaceId && workspace.id !== mapped.id)
    state.value = [...(example ? [example] : []), ...others, mapped]
  }

  async function loadSpaces() {
    loading.value = true
    error.value = ''
    try {
      const spaces = await api<ServerSpace[]>('/api/org/spaces')
      replaceServerSpaces(spaces.map(mapSpace))
      return state.value
    } catch (cause) {
      error.value = (cause as Error).message
      throw cause
    } finally {
      loading.value = false
    }
  }

  // 写入成功但刷新失败时保留已写入的本地状态，只记录错误，不向调用方抛错。
  async function refreshQuietly() {
    try {
      await loadSpaces()
    } catch {
      // loadSpaces 已把后端 message 记在 error 上。
    }
  }

  function commit(next: SharedWorkspace[]) {
    state.value = next
    // 只有 ET 示例需要落 localStorage；服务端空间以接口为准。
    writeWorkspaces(next)
    return true
  }

  function changeWorkspace(
    id: string, required: keyof typeof allowedRoles, update: (workspace: SharedWorkspace) => Partial<SharedWorkspace> | undefined,
  ) {
    const existing = state.value
    const workspace = existing.find(item => item.id === id)
    const role = roleFor(workspace, platform.currentUser.id)
    if (!workspace || !role || !allowedRoles[required].includes(role)) return false
    const changes = update(workspace)
    if (!changes) return false
    const changed = { ...workspace, ...changes, updatedAt: nowIso() }
    return commit(existing.map(item => item.id === id ? changed : item))
  }

  // 新建空间走 POST /api/org/spaces；空间创建后逐个邀请成员（POST .../members）。
  async function createWorkspace(name: string, members: SharedWorkspace['members'] = []) {
    const userId = platform.currentUser.id
    const trimmed = name.trim()
    if (!isActive(userId)) throw new Error('当前账号不可用，无法创建共享空间')
    if (!trimmed) throw new Error('请输入空间名称')
    if (!validEntryName(trimmed) || trimmed.length > 40) throw new Error('空间名称无效：不能包含特殊字符，且不超过 40 字')
    if (members.some(member => !canAssignMember(userId, member.userId, member.permission))) {
      throw new Error('部分成员已不可用，请重新选择')
    }

    const created = await api<ServerSpace>('/api/org/spaces', { name: trimmed })
    upsertServerSpace(created)
    const memberErrors: string[] = []
    for (const member of members) {
      try {
        const updated = await api<ServerSpace>(spacePath(created.id, 'members'), {
          userId: member.userId,
          role: permissionRole(member.permission),
        })
        upsertServerSpace(updated)
      } catch (cause) {
        const memberName = platform.users.find(user => user.id === member.userId)?.name ?? member.userId
        memberErrors.push(`${memberName}：${(cause as Error).message}`)
      }
    }
    await refreshQuietly()
    return { id: created.id, memberErrors }
  }

  // 服务端接口待接入（S1 后）：重命名空间只改本地状态，刷新后回到服务端数据。
  function renameWorkspace(id: string, name: string) {
    const trimmed = name.trim()
    if (!validEntryName(trimmed)) return false
    return changeWorkspace(id, 'owner', workspace => {
      if (workspaceNameTaken(state.value, workspace.creatorId, trimmed, id)) return
      return { name: trimmed }
    })
  }

  // 服务端接口待接入（S1 后）：删除空间只改本地状态，刷新后回到服务端数据。
  function deleteWorkspace(id: string) {
    if (!canManage(id)) return false
    return commit(state.value.filter(workspace => workspace.id !== id))
  }

  // 服务端接口待接入（S1 后）：退出空间只改本地状态，刷新后回到服务端数据。
  function leaveWorkspace(id: string) {
    const userId = platform.currentUser.id
    return changeWorkspace(id, 'member', workspace => ({
      members: workspace.members.filter(member => member.userId !== userId),
    }))
  }

  // 邀请成员 / 修改权限都走 POST /api/org/spaces/:id/members（已存在成员时服务端更新角色）。
  async function addMember(id: string, userId: string, permission: SharedWorkspacePermission) {
    const workspace = state.value.find(item => item.id === id)
    if (!workspace) throw new Error('共享空间不存在或不可见')
    if (!canAssignMember(workspace.creatorId, userId, permission)) throw new Error('无法邀请该成员')
    if (!isServerSpace(id)) throw new Error('该示例空间的成员只在本地维护')
    const updated = await api<ServerSpace>(spacePath(id, 'members'), {
      userId, role: permissionRole(permission),
    })
    upsertServerSpace(updated)
    await refreshQuietly()
  }

  // 服务端接口待接入（S1 后）：移除成员只改本地状态，刷新后回到服务端数据。
  function removeMember(id: string, userId: string) {
    return changeWorkspace(id, 'owner', workspace => {
      if (workspace.creatorId === userId || !workspace.members.some(member => member.userId === userId)) return
      return { members: workspace.members.filter(member => member.userId !== userId) }
    })
  }

  // 新建文件夹：真实空间走 POST /api/org/spaces/:id/folders；ET 示例只改本地。
  async function createFolder(spaceId: string, name: string, parentId?: string) {
    const workspace = state.value.find(item => item.id === spaceId)
    if (!workspace || !canEdit(spaceId)) throw new Error('没有编辑该共享空间的权限')
    const trimmed = name.trim()
    if (!validEntryName(trimmed) || trimmed.length > 80) throw new Error('文件夹名称无效：不能包含特殊字符，且不超过 80 字')
    if (directoryHasName(workspace, trimmed, parentId)) throw new Error('当前目录已有同名项目')
    if (parentId !== undefined && !workspace.folders.some(folder => folder.id === parentId)) {
      throw new Error('上级目录不存在')
    }
    if (!isServerSpace(spaceId)) {
      const created = changeWorkspace(spaceId, 'edit', current => {
        const folder: SharedWorkspaceFolder = {
          id: makeId('shared-folder'), name: trimmed, parentId, updatedAt: nowIso(),
        }
        return { folders: [...current.folders, folder] }
      })
      if (!created) throw new Error('暂时无法新建文件夹')
      return
    }
    const updated = await api<ServerSpace>(spacePath(spaceId, 'folders'), {
      folder: { name: trimmed, ...(parentId !== undefined ? { parentId } : {}) },
    })
    upsertServerSpace(updated)
    await refreshQuietly()
  }

  // 上传文件：真实空间走 POST /api/org/spaces/:id/files；ET 示例只改本地。
  async function uploadFile(spaceId: string, file: FileInput) {
    const workspace = state.value.find(item => item.id === spaceId)
    if (!workspace || !canEdit(spaceId)) throw new Error('没有编辑该共享空间的权限')
    const name = file.name.trim()
    if (!validEntryName(name) || !fileTypes.has(file.type) || !Number.isSafeInteger(file.size)
      || file.size < 0 || file.size > fileSizeLimit) {
      throw new Error('文件名称或大小不符合要求（单个文件不超过 1 MB）')
    }
    if (directoryHasName(workspace, name, file.folderId)) throw new Error('当前目录已有同名文件')
    if (file.folderId !== undefined && !workspace.folders.some(folder => folder.id === file.folderId)) {
      throw new Error('目标文件夹不存在')
    }
    if (!isServerSpace(spaceId)) {
      const uploaded: SharedWorkspaceFile = {
        ...file, id: makeId('shared-file'), name, updatedAt: nowIso(), uploadedById: platform.currentUser.id,
      }
      const created = changeWorkspace(spaceId, 'edit', current => ({ files: [...current.files, uploaded] }))
      if (!created) throw new Error('暂时无法上传文件')
      return
    }
    const updated = await api<ServerSpace>(spacePath(spaceId, 'files'), {
      file: {
        name, type: file.type, size: file.size, content: file.content,
        ...(file.dataUrl ? { dataUrl: file.dataUrl } : {}),
        ...(file.folderId !== undefined ? { folderId: file.folderId } : {}),
      },
    })
    upsertServerSpace(updated)
    await refreshQuietly()
  }

  // 挂载助理：真实空间走 POST /api/org/spaces/:id/assistants；ET 示例不参与服务端同步。
  async function addAssistant(spaceId: string, assistantId: string) {
    if (!isServerSpace(spaceId)) throw new Error('该示例空间不参与服务端同步')
    const updated = await api<ServerSpace>(spacePath(spaceId, 'assistants'), { assistantId })
    upsertServerSpace(updated)
    await refreshQuietly()
  }

  // 服务端接口待接入（S1 后）：重命名、移动、删除条目只改本地状态，刷新后回到服务端数据。
  function changeEntry(
    spaceId: string, kind: EntryKind, id: string,
    update: (workspace: SharedWorkspace, current: EntryLocation) => EntryLocation | undefined,
  ) {
    return changeWorkspace(spaceId, 'edit', workspace => {
      if (kind === 'file') {
        const file = workspace.files.find(item => item.id === id)
        if (!file) return
        const next = update(workspace, { name: file.name, folderId: file.folderId })
        if (!next) return
        const changed = { ...file, ...next, updatedAt: nowIso() }
        return { files: workspace.files.map(item => item.id === id ? changed : item) }
      }
      if (kind !== 'folder' || isEtWorkspaceSystemFolder(spaceId, id)) return
      const folder = workspace.folders.find(item => item.id === id)
      if (!folder) return
      const next = update(workspace, { name: folder.name, folderId: folder.parentId })
      if (!next) return
      const changed = { ...folder, name: next.name, parentId: next.folderId, updatedAt: nowIso() }
      return { folders: workspace.folders.map(item => item.id === id ? changed : item) }
    })
  }

  // 服务端接口待接入（S1 后）：重命名条目只改本地状态，刷新后回到服务端数据。
  function renameEntry(spaceId: string, kind: EntryKind, id: string, name: string) {
    return changeEntry(spaceId, kind, id, (workspace, current) => {
      const trimmed = name.trim()
      if (!validEntryName(trimmed) || directoryHasName(workspace, trimmed, current.folderId, { kind, id })) return
      return { ...current, name: trimmed }
    })
  }

  // 服务端接口待接入（S1 后）：移动条目只改本地状态，刷新后回到服务端数据。
  function moveEntry(spaceId: string, kind: EntryKind, id: string, folderId?: string) {
    return changeEntry(spaceId, kind, id, (workspace, current) => {
      if (folderId !== undefined && (!workspace.folders.some(folder => folder.id === folderId)
        || (kind === 'folder' && folderTreeIds(workspace, id).has(folderId)))) return
      if (directoryHasName(workspace, current.name, folderId, { kind, id })) return
      return { name: current.name, folderId }
    })
  }

  // 服务端接口待接入（S1 后）：删除条目只改本地状态，刷新后回到服务端数据。
  function deleteEntry(spaceId: string, kind: EntryKind, id: string) {
    return changeWorkspace(spaceId, 'edit', workspace => {
      if (kind === 'file') {
        if (!workspace.files.some(file => file.id === id)) return
        return { files: workspace.files.filter(file => file.id !== id) }
      }
      if (kind !== 'folder' || isEtWorkspaceSystemFolder(spaceId, id) || !workspace.folders.some(folder => folder.id === id)) return
      const folderIds = folderTreeIds(workspace, id)
      if ([...folderIds].some(folderId => isEtWorkspaceSystemFolder(spaceId, folderId))) return
      return {
        folders: workspace.folders.filter(folder => !folderIds.has(folder.id)),
        files: workspace.files.filter(file => file.folderId === undefined || !folderIds.has(file.folderId)),
      }
    })
  }

  return {
    workspaces, loading, error, isServerSpace, loadSpaces,
    canAccess, canEdit, canManage, createWorkspace, renameWorkspace, deleteWorkspace, leaveWorkspace,
    addMember, removeMember, createFolder, uploadFile, addAssistant,
    renameEntry, moveEntry, deleteEntry,
  }
})
