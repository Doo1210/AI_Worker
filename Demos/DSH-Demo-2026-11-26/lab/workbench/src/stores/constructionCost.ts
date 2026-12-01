import { ref } from 'vue'
import { api } from '../backend'
import { makeId } from './platform'

// 造价工作台的数据源：S3 造价业务域（网关 /api/cost/*）。页面不再读写 localStorage，
// 所有业务写入都经 api() 走同源 Cookie；本地只保留纯函数和内存快照演示。
export const ledgerLabels = {
  measure: '收方台账',
  change: '签证变更',
  output: '产值台账',
  contract: '合同台账',
  calculation: '计算记录',
} as const

export type CostLedger = keyof typeof ledgerLabels

export interface CostBuilding {
  id: string
  name: string
  floors: number
  area: number
}

export interface CostEntry {
  id: string
  kind: CostLedger
  title: string
  quantity: number
  unit: string
  unitPrice: number
  date: string
}

export interface CostAttachment {
  id: string
  name: string
  size: number
  /** 附件内容（dataURL 或文本）。S3 列表接口不返回内容，因此服务端附件没有该字段。 */
  data?: string
}

export interface CostProject {
  id: string
  name: string
  stage: string
  contractAmount: number
  buildings: CostBuilding[]
  entries: CostEntry[]
  attachments: CostAttachment[]
}

/** POST /api/cost/projects/:id 的入参：名称、阶段、合同额，或只追加一栋楼。 */
export interface CostProjectPatch {
  name?: string
  stage?: string
  contractAmount?: number
  building?: Pick<CostBuilding, 'name' | 'floors' | 'area'>
}

export type CostEntryDraft = Pick<CostEntry, 'kind' | 'title' | 'quantity' | 'unit' | 'unitPrice' | 'date'>
export interface CostAttachmentDraft {
  name: string
  size: number
  data: string
}

/** POST /api/cost/projects/:id/buildings/:buildingId 的入参：只提交要改的字段。 */
export interface CostBuildingPatch {
  name?: string
  floors?: number
  area?: number
}

/** POST /api/cost/projects/:id/entries/:entryId 的入参：只提交要改的字段，类型与归属不变。 */
export interface CostEntryPatch {
  title?: string
  quantity?: number
  unit?: string
  unitPrice?: number
  date?: string
}

/** GET /api/cost/projects/:id/attachments/:attachmentId 的返回：data 为上传时的文本或 dataURL。 */
export interface CostAttachmentContent {
  id: string
  name: string
  size: number
  data: string
  uploadedAt?: string
}

export const projectStages = ['未设置', '投资估算', '设计概算', '招标控制', '施工实施', '竣工结算'] as const

const currencyFormat = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })

export function formatCny(value: number) {
  return Number.isFinite(value) ? currencyFormat.format(value) : '—'
}

export function calculateLineAmount(entry: Pick<CostEntry, 'quantity' | 'unitPrice'>) {
  const amount = entry.quantity * entry.unitPrice
  const absolute = Math.abs(amount)
  const rounded = Math.round((absolute + Number.EPSILON * absolute) * 100) / 100
  return amount < 0 && rounded !== 0 ? -rounded : rounded
}

/** 仅用于本地草稿；正式项目以服务端返回为准。 */
export function makeProject(name: string): CostProject {
  return { id: makeId('cost-project'), name: name.trim(), stage: projectStages[0], contractAmount: 0, buildings: [], entries: [], attachments: [] }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isBuilding(value: unknown): value is CostBuilding {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && isNumber(value.floors) && Number.isInteger(value.floors) && value.floors >= 0
    && isNumber(value.area) && value.area >= 0
}

function isEntry(value: unknown): value is CostEntry {
  return isRecord(value) && typeof value.id === 'string' && typeof value.kind === 'string'
    && Object.hasOwn(ledgerLabels, value.kind) && typeof value.title === 'string'
    && isNumber(value.quantity) && typeof value.unit === 'string' && isNumber(value.unitPrice)
    && typeof value.date === 'string'
}

function isAttachment(value: unknown): value is CostAttachment {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && isNumber(value.size) && value.size >= 0
    && (value.data === undefined || typeof value.data === 'string')
}

function isProject(value: unknown): value is CostProject {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && typeof value.stage === 'string' && isNumber(value.contractAmount)
    && Array.isArray(value.buildings) && value.buildings.every(isBuilding)
    && Array.isArray(value.entries) && value.entries.every(isEntry)
    && Array.isArray(value.attachments) && value.attachments.every(isAttachment)
}

function isProjectList(value: unknown): value is CostProject[] {
  return Array.isArray(value) && value.every(isProject)
}

function isAttachmentContent(value: unknown): value is CostAttachmentContent {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && isNumber(value.size) && value.size >= 0 && typeof value.data === 'string'
    && (value.uploadedAt === undefined || typeof value.uploadedAt === 'string')
}

function expectProject(value: unknown, message: string): CostProject {
  if (!isProject(value)) throw new Error(message)
  return value
}

function readEntryResult(value: unknown): { entry: CostEntry; project: CostProject } {
  if (!isRecord(value)) throw new Error('台账写入返回格式不正确')
  const { entry, project } = value
  if (!isEntry(entry) || !isProject(project)) throw new Error('台账写入返回格式不正确')
  return { entry, project }
}

function readAttachmentResult(value: unknown): { attachment: CostAttachment; project: CostProject } {
  if (!isRecord(value)) throw new Error('附件上传返回格式不正确')
  const { attachment, project } = value
  if (!isAttachment(attachment) || !isProject(project)) throw new Error('附件上传返回格式不正确')
  return { attachment, project }
}

const projectPath = (id: string) => `/api/cost/projects/${encodeURIComponent(id)}`

export function useConstructionCost() {
  const projects = ref<CostProject[]>([])
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')
  // 本地快照只保存在内存：S3 后端未提供快照接口，刷新页面即失效。
  let snapshot = '[]'

  function replaceProject(project: CostProject) {
    const index = projects.value.findIndex(item => item.id === project.id)
    if (index >= 0) projects.value.splice(index, 1, project)
    else projects.value.push(project)
  }

  async function loadProjects() {
    loading.value = true
    error.value = ''
    try {
      const value: unknown = await api<unknown>('/api/cost/projects')
      if (!isProjectList(value)) throw new Error('项目列表格式不正确')
      projects.value = value
      snapshot = JSON.stringify(value)
      return value
    } catch (reason) {
      error.value = reason instanceof Error && reason.message ? reason.message : '加载项目失败'
      throw reason
    } finally {
      loading.value = false
    }
  }

  async function createProject(name: string) {
    busy.value = true
    try {
      const project = expectProject(
        await api<unknown>('/api/cost/projects', { name: name.trim() }),
        '新建项目返回格式不正确',
      )
      projects.value.push(project)
      return project
    } finally {
      busy.value = false
    }
  }

  async function updateProject(id: string, patch: CostProjectPatch) {
    busy.value = true
    try {
      const project = expectProject(await api<unknown>(projectPath(id), patch), '更新项目返回格式不正确')
      replaceProject(project)
      return project
    } finally {
      busy.value = false
    }
  }

  async function addEntry(projectId: string, entry: CostEntryDraft) {
    busy.value = true
    try {
      const result = readEntryResult(await api<unknown>(`${projectPath(projectId)}/entries`, {
        kind: entry.kind, title: entry.title, quantity: entry.quantity,
        unit: entry.unit, unitPrice: entry.unitPrice, date: entry.date,
      }))
      replaceProject(result.project)
      return result.entry
    } finally {
      busy.value = false
    }
  }

  async function addAttachment(projectId: string, attachment: CostAttachmentDraft) {
    busy.value = true
    try {
      const result = readAttachmentResult(await api<unknown>(`${projectPath(projectId)}/attachments`, {
        name: attachment.name, size: attachment.size, data: attachment.data,
      }))
      replaceProject(result.project)
      return result.attachment
    } finally {
      busy.value = false
    }
  }

  /** 修改已有楼栋：接口返回整份项目，用它覆盖本地数组。 */
  async function updateBuilding(projectId: string, buildingId: string, patch: CostBuildingPatch) {
    busy.value = true
    try {
      const project = expectProject(
        await api<unknown>(`${projectPath(projectId)}/buildings/${encodeURIComponent(buildingId)}`, patch),
        '更新楼栋返回格式不正确',
      )
      replaceProject(project)
      return project
    } finally {
      busy.value = false
    }
  }

  /** 修改已有台账记录：只提交传入字段，记录类型与归属保持不变。 */
  async function updateEntry(projectId: string, entryId: string, patch: CostEntryPatch) {
    busy.value = true
    try {
      const project = expectProject(
        await api<unknown>(`${projectPath(projectId)}/entries/${encodeURIComponent(entryId)}`, patch),
        '更新台账返回格式不正确',
      )
      replaceProject(project)
      return project
    } finally {
      busy.value = false
    }
  }

  /**
   * 读取单份附件内容用于下载。列表接口不返回 data，必须按 id 再取一次。
   * 下载不占用 busy，避免阻塞页面其它表单；并发由调用方按 id 自行去重。
   */
  async function fetchAttachment(projectId: string, attachmentId: string) {
    const value: unknown = await api<unknown>(`${projectPath(projectId)}/attachments/${encodeURIComponent(attachmentId)}`)
    if (!isAttachmentContent(value)) throw new Error('附件内容格式不正确')
    return value
  }

  /** 本地快照演示：只记录当前页数据，不写服务端。 */
  function saveProjects() {
    snapshot = JSON.stringify(projects.value)
    return true
  }

  /** 还原本地快照：只改当前页展示，服务端数据不变。 */
  function restoreProjects() {
    try {
      const parsed: unknown = JSON.parse(snapshot)
      if (isProjectList(parsed)) projects.value = parsed
    } catch {
      // 快照损坏时保持当前数据。
    }
  }

  return {
    projects, loading, busy, error,
    loadProjects, createProject, updateProject, addEntry, addAttachment,
    updateBuilding, updateEntry, fetchAttachment,
    saveProjects, restoreProjects,
  }
}
