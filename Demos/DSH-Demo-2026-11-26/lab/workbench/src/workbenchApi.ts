// 通用工作台业务域（/api/workbench/*）的会话接口封装。
// 记录与附件按「工作台 ID + 集合/附件」存放，业务计算仍留在各工作台组件里；
// 这里只做请求、形状校验和「改动后自动保存」的串行提交。
import { ref, type Ref } from 'vue'
import { api } from './backend'

export interface WorkbenchRecord<T> {
  id: string
  workbenchId: string
  collection: string
  data: T
  createdById: string
  createdAt: string
  updatedAt: string
}

export interface WorkbenchFile {
  id: string
  name: string
  size: number
  uploadedAt: string
  uploadedById: string
}

export interface WorkbenchFileContent {
  id: string
  name: string
  size: number
  data: string
  uploadedAt: string
}

export type WorkbenchSaveState = 'idle' | 'saving' | 'saved' | 'failed'

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** 统一取出后端 message（api() 抛出的 Error 已带 message），没有时用调用方给的兜底文案。 */
export function workbenchError(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

const recordQuery = (workbenchId: string, collection: string) =>
  `/api/workbench/records?workbenchId=${encodeURIComponent(workbenchId)}&collection=${encodeURIComponent(collection)}`

export async function listWorkbenchRecords<T>(workbenchId: string, collection: string): Promise<WorkbenchRecord<T>[]> {
  const value: unknown = await api<unknown>(recordQuery(workbenchId, collection))
  if (!Array.isArray(value) || !value.every(row => isRecord(row) && typeof row.id === 'string' && isRecord(row.data))) {
    throw new Error('工作台记录返回格式不正确')
  }
  return value as WorkbenchRecord<T>[]
}

/** 有 id 时更新同一条记录，没有时新建；返回服务端保存后的记录。 */
export async function saveWorkbenchRecord<T>(workbenchId: string, collection: string, data: T, id?: string): Promise<WorkbenchRecord<T>> {
  const body = { workbenchId, collection, data, ...(id ? { id } : {}) }
  const value: unknown = await api<unknown>('/api/workbench/records', body)
  if (!isRecord(value) || typeof value.id !== 'string') throw new Error('工作台记录保存返回格式不正确')
  return value as unknown as WorkbenchRecord<T>
}

export async function deleteWorkbenchRecord(id: string) {
  await api<unknown>(`/api/workbench/records/${encodeURIComponent(id)}`, undefined, 'DELETE')
}

export async function listWorkbenchFiles(workbenchId: string): Promise<WorkbenchFile[]> {
  const value: unknown = await api<unknown>(`/api/workbench/files?workbenchId=${encodeURIComponent(workbenchId)}`)
  if (!Array.isArray(value) || !value.every(row => isRecord(row) && typeof row.id === 'string' && typeof row.name === 'string')) {
    throw new Error('工作台附件列表返回格式不正确')
  }
  return value as WorkbenchFile[]
}

/** data 为文本或 dataURL，单个附件上限 1 MB（由业务域校验，超限返回 413）。 */
export async function uploadWorkbenchFile(workbenchId: string, name: string, size: number, data: string): Promise<WorkbenchFile> {
  const value: unknown = await api<unknown>('/api/workbench/files', { workbenchId, name, size, data })
  if (!isRecord(value) || typeof value.id !== 'string') throw new Error('工作台附件保存返回格式不正确')
  return value as unknown as WorkbenchFile
}

/** 列表接口不返回附件内容，下载或重新打开时需要按 id 再取一次。 */
export async function readWorkbenchFile(id: string): Promise<WorkbenchFileContent> {
  const value: unknown = await api<unknown>(`/api/workbench/files/${encodeURIComponent(id)}`)
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.data !== 'string') {
    throw new Error('工作台附件内容格式不正确')
  }
  return value as unknown as WorkbenchFileContent
}

export interface WorkbenchAutosave<T> {
  state: Ref<WorkbenchSaveState>
  recordId: Ref<string | undefined>
  /** 采用一条已存在的记录：后续改动更新它，而不是新建。 */
  adopt(id?: string): void
  /** 改动后调用：延后合并提交；快照为 null 时跳过（例如还没有装箱单）。 */
  schedule(): void
  /** 立即提交挂起的改动（离开页面、生成单据前调用）。 */
  flush(): Promise<void>
  reset(): void
}

/**
 * 记录自动保存：改动延迟合并成一次提交，提交串行执行（取消抖动不会并发覆盖）。
 * 失败时保留本地编辑，把后端 message 交给调用方提示，下次改动再重试。
 */
export function createWorkbenchAutosave<T>(options: {
  workbenchId: string
  collection: string
  snapshot: () => T | null
  delay?: number
  onError?: (message: string) => void
}): WorkbenchAutosave<T> {
  const state = ref<WorkbenchSaveState>('idle')
  const recordId = ref<string>()
  const delay = options.delay ?? 700
  let timer: ReturnType<typeof setTimeout> | undefined
  // 改动版本与已保存版本：保存期间再改动时，完成后再补一次最新快照，不会丢改动。
  let version = 0
  let saved = 0
  // 提交串行排队，避免并发覆盖；调用 flush() 返回的是本次排队提交完成。
  let chain: Promise<void> = Promise.resolve()

  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  function flush() {
    cancel()
    chain = chain.then(async () => {
      if (version <= saved) return
      const target = version
      const data = options.snapshot()
      if (data === null) {
        saved = target
        return
      }
      state.value = 'saving'
      try {
        const row = await saveWorkbenchRecord(options.workbenchId, options.collection, data, recordId.value)
        recordId.value = row.id
        saved = target
        state.value = 'saved'
      } catch (cause) {
        state.value = 'failed'
        options.onError?.(workbenchError(cause, '保存到工作台失败'))
      }
    })
    return chain
  }

  function schedule() {
    if (options.snapshot() === null) return
    cancel()
    version += 1
    if (state.value !== 'saving') state.value = 'idle'
    timer = setTimeout(() => { void flush() }, delay)
  }

  function adopt(id?: string) {
    cancel()
    version = 0
    saved = 0
    recordId.value = id
    state.value = id ? 'saved' : 'idle'
  }

  function reset() {
    cancel()
    version = 0
    saved = 0
    recordId.value = undefined
    state.value = 'idle'
  }

  return { state, recordId, adopt, schedule, flush, reset }
}
