import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { EtReviewFinding, EtReviewVersion } from '@/components/etReviewDrawing'
import { nowIso, usePlatformStore } from './platform'
import { ET_DESIGN_WORKBENCH_ID } from './sample'
import { etWorkspaceId, useSharedWorkspacesStore } from './sharedWorkspaces'
import { deleteWorkbenchRecord, isRecord, listWorkbenchRecords, saveWorkbenchRecord, workbenchError } from '@/workbenchApi'

// 检查清单草稿、已确认清单与发布记录都存在通用工作台业务域的 findings 集合：
// 一条记录一种 kind，草稿按作者区分，其他人只能读已确认清单。
const COLLECTION = 'findings'

export interface EtReviewDraft {
  version: EtReviewVersion
  scope: string
  assistantName: string
  findings: EtReviewFinding[]
}

interface EtConfirmedReview extends EtReviewDraft {
  id: string
  authorName: string
  confirmedAt: string
}

interface EtDrawingRelease {
  taskId: string
  authorName: string
  publishedAt: string
}

type FindingsKind = 'draft' | 'checklist' | 'release'

interface FindingsData {
  kind: FindingsKind
  version: EtReviewVersion
  scope?: string
  assistantName?: string
  findings?: EtReviewFinding[]
  authorName?: string
  confirmedAt?: string
  taskId?: string
  publishedAt?: string
}

const draftKey = (userId: string, version: EtReviewVersion) => `${userId}:${version}`

const isFinding = (value: unknown): value is EtReviewFinding => isRecord(value)
  && typeof value.layer === 'string' && Array.isArray(value.entityIndices)
  && value.entityIndices.every(index => typeof index === 'number')
  && typeof value.evidence === 'string' && typeof value.conclusion === 'string'

/** 校验 findings 记录；格式不符的记录直接忽略，不让页面停在半截状态。 */
function readFindings(value: unknown): FindingsData | undefined {
  if (!isRecord(value)) return
  const { kind, version } = value
  if (kind !== 'draft' && kind !== 'checklist' && kind !== 'release') return
  if (version !== 'V1' && version !== 'V2') return
  if (kind === 'release') {
    if (typeof value.taskId !== 'string' || typeof value.authorName !== 'string' || typeof value.publishedAt !== 'string') return
    return { kind, version, taskId: value.taskId, authorName: value.authorName, publishedAt: value.publishedAt }
  }
  const findings = Array.isArray(value.findings) ? value.findings.filter(isFinding) : []
  if (!findings.length) return
  const data: FindingsData = {
    kind, version, findings,
    scope: typeof value.scope === 'string' ? value.scope : '',
    assistantName: typeof value.assistantName === 'string' ? value.assistantName : '',
  }
  if (kind === 'checklist') {
    if (typeof value.authorName !== 'string' || typeof value.confirmedAt !== 'string') return
    data.authorName = value.authorName
    data.confirmedAt = value.confirmedAt
  }
  return data
}

const draftData = (draft: EtReviewDraft): FindingsData => ({
  kind: 'draft', version: draft.version, scope: draft.scope, assistantName: draft.assistantName,
  findings: draft.findings,
})

export const useEtDrawingReviewStore = defineStore('et-drawing-review', () => {
  const platform = usePlatformStore()
  const workspaces = useSharedWorkspacesStore()
  const drafts = ref<Record<string, Partial<Record<EtReviewVersion, EtReviewDraft>>>>({})
  const confirmed = ref<EtConfirmedReview[]>([])
  const release = ref<EtDrawingRelease>()
  const error = ref('')
  const loading = ref(false)
  // 记录 ID 映射：草稿按“作者:版本”、发布只记一条，后续改动更新同一条记录。
  let draftRecords = new Map<string, string>()
  let releaseRecord: string | undefined
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let loadedOnce = false
  let inflight: Promise<void> | undefined

  const hasWorkspaceAccess = computed(() => workspaces.canAccess(etWorkspaceId))
  const canEdit = computed(() => workspaces.canEdit(etWorkspaceId))
  const canPublish = computed(() => canEdit.value && !release.value
    && confirmed.value.some(checklist => checklist.version === 'V2'))

  function clearError() {
    error.value = ''
  }

  /** 读取 findings 集合，按 kind 还原草稿、已确认清单和发布记录。 */
  async function refresh() {
    // 页面挂载与 store 首次使用可能同时触发，合并成一次请求。
    inflight ??= loadFindings()
    try {
      await inflight
    } finally {
      inflight = undefined
    }
  }

  async function loadFindings() {
    loading.value = true
    error.value = ''
    try {
      const rows = await listWorkbenchRecords<unknown>(ET_DESIGN_WORKBENCH_ID, COLLECTION)
      const nextDrafts: Record<string, Partial<Record<EtReviewVersion, EtReviewDraft>>> = {}
      const nextConfirmed: EtConfirmedReview[] = []
      const nextRecords = new Map<string, string>()
      let nextRelease: EtDrawingRelease | undefined
      let nextReleaseRecord: string | undefined
      for (const row of rows) {
        const data = readFindings(row.data)
        if (!data) continue
        if (data.kind === 'release') {
          const publishedAt = data.publishedAt ?? ''
          if (!nextRelease || publishedAt.localeCompare(nextRelease.publishedAt) > 0) {
            nextRelease = { taskId: data.taskId ?? '', authorName: data.authorName ?? '', publishedAt }
            nextReleaseRecord = row.id
          }
          continue
        }
        const findings = data.findings ?? []
        if (data.kind === 'draft') {
          nextDrafts[row.createdById] = {
            ...nextDrafts[row.createdById],
            [data.version]: { version: data.version, scope: data.scope ?? '', assistantName: data.assistantName ?? '', findings },
          }
          nextRecords.set(draftKey(row.createdById, data.version), row.id)
          continue
        }
        nextConfirmed.push({
          id: row.id, version: data.version, scope: data.scope ?? '', assistantName: data.assistantName ?? '',
          findings, authorName: data.authorName ?? '', confirmedAt: data.confirmedAt ?? row.updatedAt,
        })
        // 已确认清单不登记为草稿记录：以后再生成草稿要新建记录，不能覆盖已确认清单。
      }
      drafts.value = nextDrafts
      confirmed.value = nextConfirmed.sort((left, right) => right.confirmedAt.localeCompare(left.confirmedAt))
      release.value = nextRelease
      draftRecords = nextRecords
      releaseRecord = nextReleaseRecord
      loadedOnce = true
    } catch (cause) {
      error.value = workbenchError(cause, '读取检查清单失败')
    } finally {
      loading.value = false
    }
  }

  // 首次使用该 store 时自动加载：工作空间与员工页只读展示，不需要各自触发请求。
  if (!loadedOnce) void refresh()

  function draftFor(version: EtReviewVersion) {
    return canEdit.value ? drafts.value[platform.currentUser.id]?.[version] : undefined
  }

  /** 提交一条草稿（新建或更新同一条记录），失败时把后端 message 留在 error。 */
  async function saveDraft(version: EtReviewVersion) {
    const draft = drafts.value[platform.currentUser.id]?.[version]
    if (!draft) return false
    try {
      const row = await saveWorkbenchRecord(ET_DESIGN_WORKBENCH_ID, COLLECTION, draftData(draft),
        draftRecords.get(draftKey(platform.currentUser.id, version)))
      draftRecords.set(draftKey(platform.currentUser.id, version), row.id)
      error.value = ''
      return true
    } catch (cause) {
      error.value = workbenchError(cause, '保存检查清单失败')
      return false
    }
  }

  async function setDraft(draft: EtReviewDraft) {
    if (!canEdit.value) return false
    const userId = platform.currentUser.id
    drafts.value = { ...drafts.value, [userId]: { ...drafts.value[userId], [draft.version]: draft } }
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = undefined
    return saveDraft(draft.version)
  }

  /** 输入结论时先改本地草稿，再合并成一次提交，避免每次按键都发请求。 */
  function updateConclusion(version: EtReviewVersion, index: number, conclusion: string) {
    if (!canEdit.value) return
    const userId = platform.currentUser.id
    const draft = drafts.value[userId]?.[version]
    if (!draft) return
    drafts.value = {
      ...drafts.value,
      [userId]: {
        ...drafts.value[userId],
        [version]: { ...draft, findings: draft.findings.map((finding, item) => item === index ? { ...finding, conclusion } : finding) },
      },
    }
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      void saveDraft(version)
    }, 600)
  }

  async function clearDraft(version: EtReviewVersion) {
    if (!canEdit.value) return false
    const userId = platform.currentUser.id
    const userDrafts = { ...drafts.value[userId] }
    delete userDrafts[version]
    drafts.value = { ...drafts.value, [userId]: userDrafts }
    const id = draftRecords.get(draftKey(userId, version))
    draftRecords.delete(draftKey(userId, version))
    if (!id) return true
    try {
      await deleteWorkbenchRecord(id)
      error.value = ''
      return true
    } catch (cause) {
      error.value = workbenchError(cause, '删除检查清单草稿失败')
      return false
    }
  }

  async function confirmDraft(version: EtReviewVersion) {
    if (!canEdit.value) return false
    const userId = platform.currentUser.id
    const draft = drafts.value[userId]?.[version]
    if (!draft?.findings.length || draft.findings.some(finding => !finding.conclusion.trim())) return false
    const data: FindingsData = {
      ...draftData(draft),
      kind: 'checklist',
      findings: draft.findings.map(finding => ({ ...finding, conclusion: finding.conclusion.trim() })),
      authorName: platform.currentUser.name,
      confirmedAt: nowIso(),
    }
    try {
      const row = await saveWorkbenchRecord(ET_DESIGN_WORKBENCH_ID, COLLECTION, data, draftRecords.get(draftKey(userId, version)))
      draftRecords.delete(draftKey(userId, version))
      const userDrafts = { ...drafts.value[userId] }
      delete userDrafts[version]
      drafts.value = { ...drafts.value, [userId]: userDrafts }
      confirmed.value = [{
        id: row.id, version: data.version, scope: data.scope ?? '', assistantName: data.assistantName ?? '',
        findings: data.findings ?? [], authorName: data.authorName ?? '', confirmedAt: data.confirmedAt ?? nowIso(),
      }, ...confirmed.value]
      error.value = ''
      return true
    } catch (cause) {
      error.value = workbenchError(cause, '保存检查清单失败')
      return false
    }
  }

  async function publish(taskId: string) {
    if (!canPublish.value) return false
    const data: FindingsData = { kind: 'release', version: 'V2', taskId, authorName: platform.currentUser.name, publishedAt: nowIso() }
    try {
      const row = await saveWorkbenchRecord(ET_DESIGN_WORKBENCH_ID, COLLECTION, data, releaseRecord)
      releaseRecord = row.id
      release.value = { taskId, authorName: data.authorName ?? '', publishedAt: data.publishedAt ?? nowIso() }
      error.value = ''
      return true
    } catch (cause) {
      error.value = workbenchError(cause, '发布评审记录失败')
      return false
    }
  }

  return {
    hasWorkspaceAccess, canEdit, confirmed, release, canPublish, loading, error,
    draftFor, refresh, setDraft, updateConclusion, clearDraft, confirmDraft, publish, clearError,
  }
})
