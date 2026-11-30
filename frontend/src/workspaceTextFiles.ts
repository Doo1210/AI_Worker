import { validWorkspaceEntryName, type DirectoryFile, type DirectoryFolder } from '@/workspaceDirectory'

const codeExtensions = 'txt md mdx ts tsx js jsx cts mts cjs mjs vue svelte json jsonc yaml yml toml ini css scss less html htm xml svg csv tsv graphql proto sql py rb php java kt go rs swift cs cpp c h sh ps1 bat gradle properties'.split(' ')
export const workspaceTextFileAccept = codeExtensions.map(extension => `.${extension}`).concat('.gitignore', '.dockerignore', '.editorconfig', '.env.example').join(',')
const textNames = new Set(['readme', 'license', 'dockerfile', 'makefile', '.gitignore', '.dockerignore', '.editorconfig', '.env.example'])

export function isWorkspaceTextFileName(name: string) {
  const normalized = name.toLowerCase()
  return textNames.has(normalized) || codeExtensions.some(extension => normalized.endsWith(`.${extension}`))
}

export function isWorkspaceTextFile(file: DirectoryFile) {
  return !file.dataUrl && (file.type === 'text'
    || ((file.type === 'document' || file.type === 'sheet') && (!!file.content || isWorkspaceTextFileName(file.name))))
}

export const workspaceFileSizeLimit = 1024 * 1024
export const workspaceTotalSizeLimit = 2 * workspaceFileSizeLimit

export type WorkspaceTextWrite =
  | { path: string }
  | { fileId: string; before: string; content: string }

type FileName = Pick<DirectoryFile, 'name' | 'folderId'>
type NewTextFile = FileName & { content: string; size: number; type: 'text' }
const nameKey = (name: string) => name.normalize('NFC').toLowerCase()

export function planWorkspaceTextFiles(
  existingFolders: readonly DirectoryFolder[], existingFiles: readonly FileName[], rootId: string | undefined,
  entries: Iterable<[path: string, content: string]>, newFolderId: () => string,
) {
  if (rootId !== undefined && !existingFolders.some(folder => folder.id === rootId)) return
  const folders: DirectoryFolder[] = []
  const files: NewTextFile[] = []
  for (const [path, content] of entries) {
    const parts = path.split('/')
    if (parts.some(part => part !== part.trim() || !validWorkspaceEntryName(part))) return
    let folderId = rootId
    const hasFile = (name: string) => [...existingFiles, ...files]
      .some(file => file.folderId === folderId && nameKey(file.name) === nameKey(name))
    const findFolder = (name: string) => [...existingFolders, ...folders]
      .find(folder => folder.parentId === folderId && nameKey(folder.name) === nameKey(name))

    for (const part of parts.slice(0, -1)) {
      if (hasFile(part)) return
      let folder = findFolder(part)
      if (!folder) {
        folder = { id: newFolderId(), name: part, parentId: folderId }
        folders.push(folder)
      }
      folderId = folder.id
    }
    const name = parts.at(-1)!
    const size = new Blob([content]).size
    if (hasFile(name) || findFolder(name) || size > workspaceFileSizeLimit) return
    files.push({ name, folderId, content, size, type: 'text' })
  }
  return { folders, files }
}
