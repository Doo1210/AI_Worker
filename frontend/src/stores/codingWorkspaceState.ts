import type { LocationQuery } from 'vue-router'
import { workspaceDirectoryKey, workspaceFolderPath, type ResolvedWorkspaceDirectory, type WorkspaceDirectory } from '@/workspaceDirectory'
import { isWorkspaceTextFile } from '@/workspaceTextFiles'
import { codingProjectName, codingSampleFiles, inventoryPath, inventoryTestPath, type CodingTurn } from './codingWorkbench'
import type { usePlatformStore } from './platform'

export interface CodingDraft {
  fileId: string
  before: string
  text: string
}

export interface CodingWorkspaceState {
  original: Record<string, string | null>
  drafts: Record<string, CodingDraft>
  tabs: string[]
  activePath: string
  turns: CodingTurn[]
  modelId?: string
}

type Platform = ReturnType<typeof usePlatformStore>
const storageKey = (userId: string) => `ai-worker-coding-workbench:${userId}`
const bindingKey = (userId: string) => `${storageKey(userId)}:workspace`
const stateKey = (userId: string, directory: WorkspaceDirectory) => `${bindingKey(userId)}:${workspaceDirectoryKey(directory)}`
const legacyFolderId = (userId: string, id: string) => `coding-project-${userId}-${id}`
export const codingSampleFolderId = (userId: string) => legacyFolderId(userId, 'sample')

export function codingDirectoryFromQuery(query: LocationQuery): WorkspaceDirectory | null | undefined {
  const { scope, space, folder } = query
  if (scope === undefined && space === undefined && folder === undefined) return
  if (folder !== undefined && (typeof folder !== 'string' || !folder)) return null
  if (scope === 'personal' && space === undefined) return { folderId: folder }
  if (scope === 'shared' && typeof space === 'string' && space) return { spaceId: space, folderId: folder }
  return null
}

export function codingFilesIn(directory: ResolvedWorkspaceDirectory) {
  const folders = new Map(directory.folders.map(folder => [folder.id, folder]))
  return new Map(directory.files.filter(isWorkspaceTextFile).map(file =>
    [[...workspaceFolderPath(folders, file.folderId), file.name].join('/'), file]))
}

function readStored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}

export function readCodingBinding(userId: string) {
  return readStored<WorkspaceDirectory | null>(bindingKey(userId), null)
}

export function saveCodingBinding(userId: string, directory: WorkspaceDirectory) {
  localStorage.setItem(bindingKey(userId), JSON.stringify(directory))
}

export function readCodingWorkspace(userId: string, directory: WorkspaceDirectory | null): CodingWorkspaceState {
  const initial = { original: {}, drafts: {}, tabs: [], activePath: '', turns: [] }
  return directory ? readStored(stateKey(userId, directory), initial) : initial
}

export function saveCodingWorkspace(userId: string, directory: WorkspaceDirectory, state: CodingWorkspaceState) {
  localStorage.setItem(stateKey(userId, directory), JSON.stringify(state))
}

interface LegacyWorkspace {
  files?: Record<string, string>
  initialFiles?: Record<string, string>
  drafts?: Record<string, string>
  tabs?: string[]
  activePath?: string
  turns?: CodingTurn[]
}

export function migrateCodingDirectories(platform: Platform, userId: string) {
  const legacyKey = storageKey(userId)
  const migratedKey = `${bindingKey(userId)}:migrated`
  const migrated = new Set(readStored<string[]>(migratedKey, []))
  const saved = readStored<{ directories?: { id: string; name: string }[]; activeId?: string }>(`${legacyKey}:directories`, {})
  const imports = (Array.isArray(saved.directories) ? saved.directories : [])
    .filter(item => item?.id?.startsWith('directory-') && typeof item.name === 'string')
  const projects = [{ id: 'sample', name: codingProjectName }, ...imports]
  let failed = false
  for (const project of projects) {
    if (migrated.has(project.id)) continue
    const sample = project.id === 'sample'
    const legacy = readStored<LegacyWorkspace>(sample ? legacyKey : `${legacyKey}:${project.id}`, {})
    const files = Object.fromEntries(Object.entries({ ...(sample ? codingSampleFiles : legacy.initialFiles), ...legacy.files })
      .filter(([, content]) => typeof content === 'string'))
    const directory = { folderId: legacyFolderId(userId, project.id) }
    if (!platform.importWorkspaceTextProject(directory.folderId, project.name, files, sample ? 'sample' : 'upload')) {
      failed = true
      continue
    }
    const resolved = platform.resolveConversationDirectory(directory)
    if (!resolved) continue
    const current = codingFilesIn(resolved)
    const original: CodingWorkspaceState['original'] = Object.fromEntries(Object.entries(files)
      .filter(([path, content]) => legacy.initialFiles && content !== legacy.initialFiles[path])
      .map(([path]) => [path, legacy.initialFiles?.[path] ?? null]))
    const drafts = Object.fromEntries(Object.entries(legacy.drafts ?? {}).flatMap(([path, draft]) => {
      const file = current.get(path)
      return file && typeof draft === 'string' && draft !== file.content
        ? [[path, { fileId: file.id, before: files[path] ?? file.content, text: draft }]] : []
    }))
    const tabs = (Array.isArray(legacy.tabs) ? legacy.tabs : sample ? [inventoryPath, inventoryTestPath] : [])
      .filter(path => current.has(path))
    try {
      if (!localStorage.getItem(stateKey(userId, directory))) {
        saveCodingWorkspace(userId, directory, {
          original, drafts, tabs, activePath: tabs.includes(legacy.activePath ?? '') ? legacy.activePath! : tabs[0] ?? '',
          turns: Array.isArray(legacy.turns) ? legacy.turns : [],
        })
      }
      migrated.add(project.id)
      localStorage.setItem(migratedKey, JSON.stringify([...migrated]))
    } catch {
      failed = true
    }
  }
  const preferred = projects.find(project => project.id === saved.activeId && migrated.has(project.id)) ?? projects[0]!
  const folderId = legacyFolderId(userId, preferred.id)
  return { directory: platform.myFolders.some(folder => folder.id === folderId) ? { folderId } : {}, failed }
}
