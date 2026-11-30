<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown, ArrowDownToLine, ArrowRight, ArrowUp, BookOpen, Check, ChevronRight,
  ClipboardCheck, ClipboardList, FileText, FolderOpen, History, ListOrdered, MessageCircle, Pencil, Plus, Search, SlidersHorizontal, Sparkles, Trash2,
} from 'lucide-vue-next'
import AoKnowledge from '@/components/AoKnowledge.vue'
import PageHeader from '@/components/PageHeader.vue'
import { makeId, nowIso } from '@/stores/platform'
import {
  aoAuditOperations, aoAuditResult, aoDocumentStatus, aoOperationKinds, aoReferences, auditAoDocument,
  generateAoContent, makeAoOperation, makeSampleAoDocuments, recommendAoOperations,
  type AoAuditMode, type AoDocument, type AoOperation, type AoOperationKind, type AoReference,
} from '@/stores/aoWorkbench'
import { AO_WORKBENCH_ID } from '@/stores/workbenchScenarios'
import { recordWorkbenchOperation } from '@/workbenchUsage'

const props = defineProps<{ userId: string; pageTitle: string }>()
const phases = [
  { id: 'plan', label: '序列策划', icon: ListOrdered },
  { id: 'write', label: '工序编写', icon: Pencil },
  { id: 'audit', label: '指令审核', icon: ClipboardCheck },
  { id: 'knowledge', label: '工艺知识问答', icon: MessageCircle },
] as const
type AoPhase = typeof phases[number]['id']
const auditLabels: Record<AoAuditMode, string> = { conformity: '符合性审核', drawing: '规范性审核' }
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })
const storageKey = `ai-worker-ao-workbench:${props.userId}`
const storageAvailable = ref(true)

function loadWorkspace(): { documents: AoDocument[]; activeId?: string; phase?: AoPhase; selectedId?: string } {
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored) {
      const saved = JSON.parse(stored)
      if (Array.isArray(saved.documents) && saved.documents.length && saved.documents.every((item: AoDocument) => item?.id && Array.isArray(item.operations))) return saved
    }
  } catch {
    // The workbench can still start with an example when local data is unavailable.
  }
  return { documents: makeSampleAoDocuments() }
}

const saved = loadWorkspace()
const documents = ref(saved.documents)
const activeId = ref(saved.activeId ?? documents.value[0]!.id)
const activeDocument = computed(() => documents.value.find(item => item.id === activeId.value) ?? documents.value[0]!)
const selectedId = ref(activeDocument.value.operations.find(item => item.id === saved.selectedId)?.id
  ?? activeDocument.value.operations[2]?.id ?? activeDocument.value.operations[0]?.id ?? '')
const selectedOperation = computed(() => activeDocument.value.operations.find(item => item.id === selectedId.value))
const confirmedCount = computed(() => activeDocument.value.operations.filter(item => item.confirmed).length)
const documentStatus = computed(() => aoDocumentStatus(activeDocument.value))
const references = computed(() => aoReferences(activeDocument.value.drawing))
const phase = ref<AoPhase>(phases.find(item => item.id === saved.phase)?.id ?? 'plan')
const auditModes = ['conformity', 'drawing'] as const
const auditMode = ref<AoAuditMode>(activeDocument.value.audit?.mode ?? 'conformity')
const audit = computed(() => aoAuditResult(activeDocument.value, auditMode.value))
const auditOperations = computed(() => aoAuditOperations(activeDocument.value, auditMode.value))
const canAudit = computed(() => auditOperations.value.length > 0 && (auditMode.value !== 'drawing' || !!activeDocument.value.drawing))
const auditOperation = computed(() => auditOperations.value.find(item => item.id === selectedId.value) ?? auditOperations.value[0])
const auditHistoryOpen = ref(false)
const auditHistory = computed(() => documents.value.flatMap(document => auditModes.flatMap(mode => {
  const result = aoAuditResult(document, mode)
  return result ? [{ document, result }] : []
})).sort((first, second) => second.result.at.localeCompare(first.result.at)))
const canConfirmOperation = computed(() => {
  const item = selectedOperation.value
  return !!item && !!item.content.trim() && !!item.location.trim() && !!item.referenceId
    && item.content.includes(item.location.trim()) && item.content.includes(item.referenceId) && !item.content.includes('【待补充')
})

const filesOpen = ref(false)
const fileSearch = ref('')
const recentDocuments = computed(() => [...documents.value].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt)))
const fileResults = computed(() => {
  const query = fileSearch.value.trim().toLowerCase()
  return recentDocuments.value.filter(item => `${item.id} ${item.title} ${item.drawing}`.toLowerCase().includes(query))
})
const documentFormOpen = ref(false)
const editingDocument = ref(false)
const documentForm = reactive({ title: '', drawing: '', revision: 'A.1' })
const operationOpen = ref(false)
const editOperationId = ref('')
const operationForm = reactive<{ name: string; kind: AoOperationKind }>({ name: '', kind: '准备' })
const recommendationOpen = ref(false)
const taskTitle = ref(activeDocument.value.title)
const recommendedTitle = ref('')
const recommendation = computed(() => recommendedTitle.value ? recommendAoOperations(recommendedTitle.value) : [])
const recommendationSteps = ['读取任务标题', '匹配工序类型', '排列候选工序']
const generationSteps = ['整理当前工序参数', '套用所选模板', '生成可编辑正文']
const lastGeneratedOperation = ref<AoOperation>()
const draftTemplate = ref<'standard' | 'checklist'>('standard')
const draftView = ref<'edit' | 'preview'>('edit')
const recentDrafts = computed(() => recentDocuments.value.flatMap(document => document.operations
  .filter(operation => operation.content.trim()).map(operation => ({ document, operation }))).slice(0, 6))
const referencePreview = ref<AoReference>()
const startKnowledgeWithAo = ref(false)
const editor = ref<HTMLTextAreaElement>()
const documentWorkspace = ref<HTMLElement>()

watch(phase, () => documentWorkspace.value?.scrollTo(0, 0), { flush: 'post' })
watch(() => [activeDocument.value.id, activeDocument.value.title] as const, ([id, title], [previousId]) => {
  taskTitle.value = title
  if (id !== previousId || title !== recommendedTitle.value) recommendedTitle.value = ''
})
watch(selectedOperation, () => { draftView.value = 'edit' })

watch([documents, activeId, selectedId, phase], () => {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ documents: documents.value, activeId: activeId.value, selectedId: selectedId.value, phase: phase.value }))
    storageAvailable.value = true
  } catch {
    storageAvailable.value = false
  }
}, { deep: true, immediate: true })

function operationNumber(index: number) {
  return String((index + 1) * 10).padStart(2, '0')
}

function operationLabel(operation: AoOperation) {
  return `工序 ${operationNumber(activeDocument.value.operations.indexOf(operation))} · ${operation.name}`
}

function operationStatus(operation: AoOperation) {
  return operation.confirmed ? '已确认' : operation.content.trim() ? '待确认' : '待编写'
}

function touchDocument() {
  activeDocument.value.updatedAt = nowIso()
  delete activeDocument.value.audit
  delete activeDocument.value.audits
}

function sequenceChanged() {
  activeDocument.value.planConfirmed = false
  touchDocument()
}

function openFiles() {
  fileSearch.value = ''
  filesOpen.value = true
}

function selectDocument(item: AoDocument, nextPhase: AoPhase = 'plan') {
  if (item.id !== activeDocument.value.id) {
    activeId.value = item.id
    selectedId.value = item.operations.find(operation => !operation.confirmed)?.id ?? item.operations[0]?.id ?? ''
    auditMode.value = item.audit?.mode ?? 'conformity'
  }
  phase.value = nextPhase
  filesOpen.value = false
}

function openDocumentForm(document?: AoDocument) {
  editingDocument.value = !!document
  documentForm.title = document?.title ?? ''
  documentForm.drawing = document?.drawing ?? ''
  documentForm.revision = document?.revision ?? 'A.1'
  documentFormOpen.value = true
}

function saveDocument() {
  const title = documentForm.title.trim()
  const drawing = documentForm.drawing.trim()
  const revision = documentForm.revision.trim()
  if (!title || !revision) return
  if (editingDocument.value) {
    const document = activeDocument.value
    if (document.title !== title || document.drawing !== drawing || document.revision !== revision) {
      for (const operation of document.operations) {
        if (document.title !== title) operation.confirmed = false
        if (document.drawing && document.drawing !== drawing && operation.referenceId === document.drawing) {
          operation.referenceId = ''
          operation.confirmed = false
        }
      }
      Object.assign(document, { title, drawing, revision })
      touchDocument()
    }
    documentFormOpen.value = false
    ElMessage.success('已保存 AO 信息')
    return
  }
  const nextNumber = Math.max(0, ...documents.value.map(item => Number(item.id.split('-').at(-1)) || 0)) + 1
  const id = `AO-DEMO-${String(nextNumber).padStart(3, '0')}`
  const item: AoDocument = { id, title, drawing, revision, updatedAt: nowIso(), planConfirmed: false, operations: [] }
  documents.value.push(item)
  selectDocument(item)
  documentFormOpen.value = false
  ElMessage.success('已新建 AO 文件')
}

function openOperation(operation?: AoOperation) {
  editOperationId.value = operation?.id ?? ''
  operationForm.name = operation?.name ?? ''
  operationForm.kind = operation?.kind ?? '准备'
  operationOpen.value = true
}

function saveOperation() {
  const name = operationForm.name.trim()
  if (!name) return
  const item = activeDocument.value.operations.find(operation => operation.id === editOperationId.value)
  if (item) {
    if (item.name !== name || item.kind !== operationForm.kind) {
      Object.assign(item, { name, kind: operationForm.kind, confirmed: false })
      sequenceChanged()
    }
    selectedId.value = item.id
  } else {
    const operation = makeAoOperation(name, operationForm.kind)
    activeDocument.value.operations.push(operation)
    selectedId.value = operation.id
    sequenceChanged()
  }
  operationOpen.value = false
}

async function confirmChange(message: string, label: string) {
  try {
    await ElMessageBox.confirm(message, label, { type: 'warning', confirmButtonText: label, cancelButtonText: '取消' })
    return true
  } catch {
    return false
  }
}

function moveOperation(index: number, offset: number) {
  const items = activeDocument.value.operations
  const other = items[index + offset]
  const item = items[index]
  if (!other || !item) return
  items.splice(index + Math.min(offset, 0), 2, ...(offset < 0 ? [item, other] : [other, item]))
  sequenceChanged()
}

async function removeOperation(item: AoOperation) {
  if (!await confirmChange(`将从当前 AO 删除「${item.name}」及其正文。`, '删除工序')) return
  const items = activeDocument.value.operations
  const index = items.indexOf(item)
  if (index < 0) return
  items.splice(index, 1)
  if (selectedId.value === item.id) selectedId.value = items[index]?.id ?? items[index - 1]?.id ?? ''
  sequenceChanged()
}

async function useRecommendation() {
  const document = activeDocument.value
  const title = recommendedTitle.value
  const candidates = recommendation.value
  if (!title || !candidates.length) return
  if (document.operations.length && !await confirmChange('采用后将更新 AO 标题，并替换当前工序序列和对应正文。', '替换序列')) return
  if (activeDocument.value !== document) return
  document.title = title
  document.operations = candidates.map(item => makeAoOperation(item.name, item.kind))
  selectedId.value = document.operations[0]?.id ?? ''
  sequenceChanged()
  recommendationOpen.value = false
  recordWorkbenchOperation(AO_WORKBENCH_ID, '采用推荐工序')
  ElMessage.success('已采用推荐工序')
}

function openRecommendation() {
  const title = taskTitle.value.trim()
  if (!title) return
  recommendedTitle.value = title
  recommendationOpen.value = true
}

function confirmPlan() {
  const document = activeDocument.value
  if (!document.operations.length) return
  if (!document.planConfirmed) {
    document.planConfirmed = true
    touchDocument()
    recordWorkbenchOperation(AO_WORKBENCH_ID, '确认工序序列')
    ElMessage.success('已确认工序序列')
  }
  phase.value = 'write'
}

function updateOperation(field: 'location' | 'referenceId' | 'notes' | 'content', value: string) {
  const item = selectedOperation.value
  if (!item || item[field] === value) return
  item[field] = value
  item.confirmed = false
  touchDocument()
}

async function generateDraft() {
  const item = selectedOperation.value
  const document = activeDocument.value
  if (!item) return
  if (item.content.trim() && !await confirmChange('重新生成将覆盖当前工序正文。', '重新生成')) return
  if (selectedOperation.value !== item || activeDocument.value !== document) return
  updateOperation('content', generateAoContent(item, document, draftTemplate.value))
  lastGeneratedOperation.value = item
  draftView.value = 'edit'
  recordWorkbenchOperation(AO_WORKBENCH_ID, '生成工序草稿')
  ElMessage.success('工序草稿已生成')
}

function confirmOperation() {
  const item = selectedOperation.value
  if (!item || !canConfirmOperation.value || item.confirmed) return
  item.confirmed = true
  touchDocument()
  recordWorkbenchOperation(AO_WORKBENCH_ID, '确认工序正文')
  ElMessage.success('已确认工序正文')
}

async function editFromAudit(operationId: string) {
  selectedId.value = operationId
  draftView.value = 'edit'
  phase.value = 'write'
  await nextTick()
  editor.value?.focus()
}

function runAudit() {
  if (!canAudit.value) return
  const document = activeDocument.value
  const previous = document.audit
  const result = auditAoDocument(document, auditMode.value)
  document.audits = { ...(previous ? { [previous.mode]: previous } : {}), ...document.audits, [result.mode]: result }
  document.audit = result
  document.updatedAt = result.at
  recordWorkbenchOperation(AO_WORKBENCH_ID, auditLabels[auditMode.value])
  ElMessage.success(`已检查 ${result.checkedCount} 道工序`)
}

function openAuditResult(item: AoDocument, mode: AoAuditMode) {
  selectDocument(item, 'audit')
  auditMode.value = mode
  auditHistoryOpen.value = false
}

function showReference(id: string) {
  referencePreview.value = references.value.find(item => item.id === id)
}

function selectPhase(id: AoPhase) {
  startKnowledgeWithAo.value = false
  phase.value = id
}

function openKnowledgeWithAo() {
  startKnowledgeWithAo.value = true
  phase.value = 'knowledge'
}

function exportDocument() {
  const document = activeDocument.value
  const content = [
    `# ${document.title}`, '', `AO 编号：${document.id}`, `版本：${document.revision}`,
    `关联图号：${document.drawing || '待补充'}`, `编制状态：${aoDocumentStatus(document)}`, '数据来源：前端演示',
    ...document.operations.flatMap((item, index) => ['', `## ${operationNumber(index)} ${item.name}`, `类别：${item.kind} · ${operationStatus(item)}`, '', item.content || '（待编写）']),
  ].join('\n')
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }))
  const link = window.document.createElement('a')
  link.href = url
  link.download = `${document.id}.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  recordWorkbenchOperation(AO_WORKBENCH_ID, '导出工艺指令')
}
</script>

<template>
  <div class="ao-workbench">
    <PageHeader :title="pageTitle">
      <template v-if="phase !== 'knowledge'" #actions>
        <button class="ao-button" type="button" @click="openFiles"><FolderOpen :size="16" aria-hidden="true" />AO 文件</button>
        <button class="ao-button ao-primary" type="button" @click="openDocumentForm()"><Plus :size="17" aria-hidden="true" />新建 AO</button>
      </template>
    </PageHeader>

    <nav class="page-tabs ao-phases" aria-label="AO 工作模块">
      <button v-for="item in phases" :key="item.id" class="page-tab" type="button" :aria-current="phase === item.id ? 'page' : undefined" @click="selectPhase(item.id)">
        <component :is="item.icon" :size="16" aria-hidden="true" />{{ item.label }}
      </button>
    </nav>

    <AoKnowledge v-if="phase === 'knowledge'" :user-id="userId" :document="activeDocument" :operation="selectedOperation" :start-with-ao="startKnowledgeWithAo" @preview="referencePreview = $event" />
    <div v-else ref="documentWorkspace" class="ao-document-workspace">
      <section class="ao-summary" aria-label="当前 AO 文件">
        <div class="ao-document-mark"><FileText :size="27" :stroke-width="1.65" aria-hidden="true" /></div>
        <div class="ao-document-info">
          <h2>{{ activeDocument.title }}</h2>
          <div class="ao-document-meta ao-document-details">
            <span class="ao-document-id">{{ activeDocument.id }}</span>
            <span class="ao-badge" :class="{ 'ao-warning': documentStatus === '待修订', 'ao-success': documentStatus === '审核完成' }">{{ documentStatus }}</span>
            <span>版本 {{ activeDocument.revision }}</span><span>图号 {{ activeDocument.drawing || '未填写' }}</span>
            <button class="ao-icon ao-document-edit" type="button" title="编辑 AO 信息" aria-label="编辑 AO 信息" @click="openDocumentForm(activeDocument)"><Pencil :size="14" aria-hidden="true" /></button>
          </div>
        </div>
        <div class="ao-progress">
          <div><span>工序确认进度</span><strong>{{ confirmedCount }} <span>/ {{ activeDocument.operations.length }}</span></strong></div>
          <progress :value="confirmedCount" :max="Math.max(1, activeDocument.operations.length)" aria-label="工序确认进度"></progress>
        </div>
      </section>

      <div class="page-body ao-body">
        <p v-if="!storageAvailable" class="ao-storage-error" role="alert">浏览器无法保存草稿，刷新后可能丢失本次修改。</p>
        <div class="ao-layout" :class="{ 'ao-layout-audit': phase === 'audit' }">
          <aside v-if="phase === 'audit'" class="ao-side ao-audit-files" aria-label="工艺指令文件">
            <header class="ao-card-header"><div class="ao-heading"><FolderOpen :size="17" aria-hidden="true" /><h2>工艺指令文件</h2><span>{{ documents.length }} 份</span></div></header>
            <div class="ao-register">
              <button v-for="item in recentDocuments" :key="item.id" type="button" class="ao-register-entry" :aria-current="item.id === activeDocument.id ? 'true' : undefined" @click="selectDocument(item, 'audit')">
                <span class="ao-register-meta"><span>{{ item.id }}</span><span>{{ aoDocumentStatus(item) }}</span></span>
                <strong>{{ item.title }}</strong><small>版本 {{ item.revision }} · {{ item.operations.length }} 道工序</small>
              </button>
            </div>
          </aside>
          <section v-if="phase === 'plan'" class="ao-card" aria-label="工序序列">
            <form class="ao-task-definition" @submit.prevent="openRecommendation">
              <label for="ao-task-title">任务定义</label>
              <div class="ao-task-controls">
                <input id="ao-task-title" v-model="taskTitle" class="ao-input" maxlength="120" aria-label="工艺指令标题" placeholder="输入 AO 标题" />
                <button type="submit" class="ao-button ao-primary" :disabled="!taskTitle.trim()"><Sparkles :size="15" aria-hidden="true" />开始推荐</button>
              </div>
            </form>
            <details class="ao-run-details">
              <summary><Sparkles :size="15" aria-hidden="true" />推荐过程 <span>{{ recommendedTitle ? `${recommendation.length} 道候选工序` : '未发起' }}</span><ChevronRight :size="15" aria-hidden="true" /></summary>
              <ol v-if="recommendedTitle"><li v-for="step in recommendationSteps" :key="step">{{ step }}</li></ol>
              <p v-else>填写任务标题后开始推荐。</p>
            </details>
            <header class="ao-card-header">
              <div class="ao-heading"><h2>工序序列</h2><span>{{ activeDocument.operations.length }} 道工序</span></div>
              <div class="ao-toolbar-actions">
                <button class="ao-button" type="button" @click="openOperation()"><Plus :size="16" aria-hidden="true" />添加工序</button>
              </div>
            </header>
            <div v-if="activeDocument.operations.length" class="ao-operation-list">
              <div class="ao-list-head" aria-hidden="true"><span>工序</span><span>编写状态</span></div>
              <div v-for="(item, index) in activeDocument.operations" :key="item.id" class="ao-operation-row" :class="{ 'ao-selected': selectedId === item.id }">
                <button class="ao-operation-select" type="button" :aria-pressed="selectedId === item.id" @click="selectedId = item.id">
                  <span class="ao-number">{{ operationNumber(index) }}</span>
                    <span class="ao-operation-name"><strong>{{ item.name }}</strong><small class="ao-kind" :data-kind="item.kind">{{ item.kind }}</small></span>
                  <span class="ao-operation-status" :class="{ 'ao-is-confirmed': item.confirmed, 'ao-is-draft': !item.confirmed && item.content.trim() }"><i aria-hidden="true"></i>{{ operationStatus(item) }}</span>
                </button>
                <div class="ao-row-actions">
                  <button type="button" class="ao-icon" :disabled="index === 0" :aria-label="`上移 ${item.name}`" title="上移" @click="moveOperation(index, -1)"><ArrowUp :size="15" aria-hidden="true" /></button>
                  <button type="button" class="ao-icon" :disabled="index === activeDocument.operations.length - 1" :aria-label="`下移 ${item.name}`" title="下移" @click="moveOperation(index, 1)"><ArrowDown :size="15" aria-hidden="true" /></button>
                  <button type="button" class="ao-icon" :aria-label="`编辑 ${item.name}`" title="编辑工序" @click="openOperation(item)"><Pencil :size="15" aria-hidden="true" /></button>
                  <button type="button" class="ao-icon ao-delete" :aria-label="`删除 ${item.name}`" title="删除工序" @click="removeOperation(item)"><Trash2 :size="15" aria-hidden="true" /></button>
                </div>
              </div>
            </div>
            <div v-else class="ao-empty"><ClipboardList :size="26" aria-hidden="true" /><strong>尚无工序</strong><span>添加工序，或请编制助理推荐工序。</span></div>
            <div v-if="selectedOperation" class="ao-operation-preview" aria-label="所选工序正文预览">
              <div class="ao-operation-preview-heading"><h3>工序正文预览</h3><span>{{ operationLabel(selectedOperation) }}</span></div>
              <div :key="selectedOperation.id" class="ao-operation-preview-content" :tabindex="selectedOperation.content.trim() ? 0 : undefined">
                <p v-if="selectedOperation.content.trim()">{{ selectedOperation.content }}</p>
                <p v-else class="ao-muted">该工序尚未编写正文。</p>
              </div>
            </div>
            <footer class="ao-card-footer">
              <span class="ao-muted"><Check v-if="activeDocument.planConfirmed" :size="15" aria-hidden="true" />{{ activeDocument.planConfirmed ? '序列已确认' : '调整工序后可确认序列' }}</span>
              <button class="ao-button ao-primary" type="button" :disabled="!activeDocument.operations.length" @click="confirmPlan">{{ activeDocument.planConfirmed ? '进入工序编写' : '确认序列并编写' }}<ArrowRight :size="16" aria-hidden="true" /></button>
            </footer>
          </section>

          <section v-else-if="phase === 'write'" class="ao-card" aria-label="工序编写">
            <header class="ao-card-header">
              <div class="ao-heading"><h2>工序编写</h2><span>{{ confirmedCount }} 道已确认</span></div>
              <button v-if="selectedOperation" class="ao-button" type="button" @click="openOperation(selectedOperation)"><Pencil :size="15" aria-hidden="true" />编辑工序</button>
            </header>
            <div v-if="selectedOperation" class="ao-editor">
              <label class="ao-field"><span>当前工序</span>
                <select v-model="selectedId" class="ao-input">
                  <option v-for="item in activeDocument.operations" :key="item.id" :value="item.id">{{ operationLabel(item) }} · {{ operationStatus(item) }}</option>
                </select>
              </label>
              <div class="ao-fields">
                <label class="ao-field"><span>操作部位</span><input :value="selectedOperation.location" class="ao-input" maxlength="100" placeholder="填写部位或定位区域" @input="updateOperation('location', ($event.target as HTMLInputElement).value)" /></label>
                <label class="ao-field ao-narrow-config"><span>工艺依据</span>
                  <select :value="selectedOperation.referenceId" class="ao-input" @change="updateOperation('referenceId', ($event.target as HTMLSelectElement).value)">
                    <option value="">选择参考文件</option>
                    <option v-for="item in references" :key="item.id" :value="item.id">{{ item.id }} · {{ item.title }}</option>
                  </select>
                </label>
                <label class="ao-field"><span>补充要求 <small>选填</small></span><input :value="selectedOperation.notes" class="ao-input" maxlength="160" placeholder="补充当前工序的编制要求" @input="updateOperation('notes', ($event.target as HTMLInputElement).value)" /></label>
              </div>
              <label class="ao-field ao-narrow-config"><span>工序模板</span><select v-model="draftTemplate" class="ao-input"><option value="standard">标准工序模板</option><option value="checklist">工序检查表模板</option></select></label>
              <details class="ao-run-details">
                <summary><Sparkles :size="15" aria-hidden="true" />生成过程 <span>{{ lastGeneratedOperation === selectedOperation ? '已生成草稿' : '未发起' }}</span><ChevronRight :size="15" aria-hidden="true" /></summary>
                <ol v-if="lastGeneratedOperation === selectedOperation"><li v-for="step in generationSteps" :key="step">{{ step }}</li></ol>
                <p v-else>核对参数并选择模板后生成正文。</p>
              </details>
              <div class="ao-editor-heading">
                <label v-if="draftView === 'edit'" for="ao-content">工序正文</label><strong v-else>工序正文</strong><span class="ao-badge" :class="{ 'ao-success': selectedOperation.confirmed }">{{ operationStatus(selectedOperation) }}</span>
                <div class="ao-draft-switch" aria-label="正文显示方式"><button type="button" :aria-pressed="draftView === 'edit'" @click="draftView = 'edit'">编辑</button><button type="button" :aria-pressed="draftView === 'preview'" @click="draftView = 'preview'">预览</button></div>
                <button class="ao-button" type="button" @click="generateDraft"><Sparkles :size="15" aria-hidden="true" />{{ selectedOperation.content.trim() ? '重新生成' : '生成草稿' }}</button>
              </div>
              <textarea v-if="draftView === 'edit'" id="ao-content" ref="editor" class="ao-input ao-content" :value="selectedOperation.content" placeholder="生成草稿，或直接在此编写工序正文。" @input="updateOperation('content', ($event.target as HTMLTextAreaElement).value)"></textarea>
              <div v-else class="ao-content ao-content-preview" tabindex="0" aria-label="工序正文预览">{{ selectedOperation.content || '该工序尚未编写正文。' }}</div>
            </div>
            <div v-else class="ao-empty"><ClipboardList :size="26" aria-hidden="true" /><strong>请先添加工序</strong><button class="ao-button" type="button" @click="phase = 'plan'">前往序列策划<ArrowRight :size="15" aria-hidden="true" /></button></div>
            <footer v-if="selectedOperation" class="ao-card-footer">
              <span class="ao-muted">{{ selectedOperation.confirmed ? '正文已确认' : canConfirmOperation ? '请复核正文后确认' : '请在正文补齐操作部位和工艺依据' }}</span>
              <button class="ao-button ao-primary" type="button" :disabled="!canConfirmOperation || selectedOperation.confirmed" @click="confirmOperation"><Check :size="16" aria-hidden="true" />确认工序</button>
            </footer>
          </section>

          <section v-else class="ao-card" aria-label="工艺指令审核">
            <header class="ao-card-header">
              <div class="ao-heading"><h2>工艺指令审核</h2></div>
              <div class="ao-toolbar-actions"><button class="ao-button" type="button" @click="auditHistoryOpen = true"><History :size="15" aria-hidden="true" />审核记录</button><button class="ao-button" type="button" :disabled="!activeDocument.operations.length" @click="exportDocument"><ArrowDownToLine :size="16" aria-hidden="true" />导出 AO</button></div>
            </header>
            <div class="ao-audit-body">
              <div class="ao-audit-controls">
                <label class="ao-field"><span>审核方式</span>
                  <select v-model="auditMode" class="ao-input">
                    <option v-for="(label, id) in auditLabels" :key="id" :value="id">{{ label }}</option>
                  </select>
                </label>
                <button class="ao-button ao-primary" type="button" :disabled="!canAudit" @click="runAudit"><Search :size="16" aria-hidden="true" />开始审核</button>
              </div>
              <p class="ao-muted">{{ auditMode === 'conformity' ? '检查全文的正文完整性、工艺依据和确认状态。' : activeDocument.drawing ? `检查 ${auditOperations.length} 道装配或检验工序是否引用 ${activeDocument.drawing}。` : '请先在 AO 信息中填写关联图号。' }}</p>
              <div class="ao-audit-metrics" aria-label="审核统计">
                <div><span>工序数量</span><strong>{{ activeDocument.operations.length }}</strong></div>
                <div v-for="mode in auditModes" :key="mode"><span>{{ auditLabels[mode] }}问题</span><strong>{{ aoAuditResult(activeDocument, mode)?.findings.length ?? '—' }}</strong></div>
              </div>
              <div v-if="audit" class="ao-audit-summary" aria-live="polite">
                <span><strong>{{ audit.checkedCount }}</strong> 道已检查</span><span><strong>{{ audit.findings.length }}</strong> 项待处理</span><small>{{ dateFormat.format(new Date(audit.at)) }}</small>
              </div>
              <div v-if="audit?.findings.length" class="ao-findings">
                <div v-for="finding in audit.findings" :key="finding.id" class="ao-finding">
                  <span class="ao-badge" :class="finding.severity === '重点' ? 'ao-warning' : ''">{{ finding.severity }}</span>
                  <div><strong>{{ finding.title }}</strong><small>{{ activeDocument.operations.find(item => item.id === finding.operationId)?.name }}</small><p>{{ finding.suggestion }}</p></div>
                  <button class="ao-button" type="button" @click="editFromAudit(finding.operationId)">定位工序<ChevronRight :size="15" aria-hidden="true" /></button>
                </div>
              </div>
              <div v-else class="ao-empty ao-audit-empty"><component :is="audit ? Check : ClipboardCheck" :size="26" aria-hidden="true" /><strong>{{ audit ? '当前检查未发现问题' : '暂无本次审核结果' }}</strong><span>{{ audit ? '可下载当前工艺指令。' : '运行审核以查看待处理项和修订建议。' }}</span></div>
              <section v-if="auditOperations.length" class="ao-audit-scope" aria-labelledby="ao-audit-scope-title">
                <h3 id="ao-audit-scope-title">纳入审核的工序</h3>
                <ul><li v-for="item in auditOperations" :key="item.id"><button type="button" :aria-pressed="auditOperation?.id === item.id" @click="selectedId = item.id"><span>{{ operationLabel(item) }}</span><small>{{ operationStatus(item) }}</small></button></li></ul>
              </section>
              <section v-if="auditOperation" class="ao-audit-original" aria-label="审核工序正文"><h3>{{ operationLabel(auditOperation) }} · 正文</h3><p>{{ auditOperation.content || '该工序尚未编写正文。' }}</p></section>
            </div>
          </section>

          <aside v-if="phase !== 'audit'" class="ao-side" aria-label="AO 编制辅助">
            <section v-if="phase === 'plan'" class="ao-card" aria-label="工序策划记录">
              <header class="ao-card-header"><div class="ao-heading"><History :size="16" aria-hidden="true" /><h2>工序策划记录</h2><span>{{ documents.length }} 份</span></div></header>
              <div class="ao-register"><button v-for="item in recentDocuments" :key="item.id" type="button" class="ao-register-entry" :aria-current="item.id === activeDocument.id ? 'true' : undefined" @click="selectDocument(item)"><span class="ao-register-meta"><span>{{ item.id }}</span><span>{{ item.planConfirmed ? '已确认' : '待确认' }}</span></span><strong>{{ item.title }}</strong><small>{{ item.operations.length }} 道工序 · {{ dateFormat.format(new Date(item.updatedAt)) }}</small></button></div>
            </section>
            <section v-else class="ao-card ao-wide-config" aria-label="生成配置">
              <header class="ao-card-header"><div class="ao-heading"><SlidersHorizontal :size="16" aria-hidden="true" /><h2>生成配置</h2></div></header>
              <div class="ao-generation-config">
                <label class="ao-field"><span>工序模板</span><select v-model="draftTemplate" class="ao-input"><option value="standard">标准工序模板</option><option value="checklist">工序检查表模板</option></select></label>
                <label v-if="selectedOperation" class="ao-field"><span>工艺依据</span><select :value="selectedOperation.referenceId" class="ao-input" @change="updateOperation('referenceId', ($event.target as HTMLSelectElement).value)"><option value="">选择参考文件</option><option v-for="item in references" :key="item.id" :value="item.id">{{ item.id }} · {{ item.title }}</option></select></label>
              </div>
            </section>
            <section class="ao-card ao-assistant" aria-label="编制助理">
              <header class="ao-card-header"><div class="ao-assistant-heading"><div class="ao-assistant-mark"><Sparkles :size="18" aria-hidden="true" /></div><h2>编制助理</h2></div></header>
              <div class="ao-assistant-body">
                <div class="ao-context"><span>当前上下文</span><strong>{{ selectedOperation ? operationLabel(selectedOperation) : activeDocument.id }}</strong></div>
                <button class="ao-assistant-action ao-knowledge-link" type="button" @click="openKnowledgeWithAo"><MessageCircle :size="18" aria-hidden="true" /><span><strong>工艺知识问答</strong><small>带入当前 AO 与所选工序</small></span><ChevronRight :size="16" aria-hidden="true" /></button>
              </div>
            </section>

            <section class="ao-card ao-references" aria-label="参考资料">
              <header class="ao-card-header"><div class="ao-assistant-heading"><BookOpen :size="17" aria-hidden="true" /><h2>参考资料</h2></div><span class="ao-mode">{{ references.length }} 份</span></header>
              <button v-for="item in references" :key="item.id" type="button" class="ao-reference" @click="showReference(item.id)">
                <FileText :size="17" aria-hidden="true" /><span><strong>{{ item.title }}</strong><small>{{ item.kind }} · {{ item.id }}</small></span><ChevronRight :size="15" aria-hidden="true" />
              </button>
            </section>
            <section v-if="phase === 'write' && recentDrafts.length" class="ao-card" aria-label="近期工序草稿">
              <header class="ao-card-header"><div class="ao-heading"><History :size="16" aria-hidden="true" /><h2>近期工序草稿</h2></div></header>
              <div class="ao-register"><button v-for="item in recentDrafts" :key="`${item.document.id}-${item.operation.id}`" type="button" class="ao-register-entry" @click="selectDocument(item.document, 'write'); selectedId = item.operation.id"><strong>{{ item.operation.name }}</strong><small>{{ item.document.id }} · {{ operationStatus(item.operation) }}</small></button></div>
            </section>
          </aside>
        </div>
      </div>
    </div>

    <el-dialog v-model="auditHistoryOpen" title="审核记录" width="min(580px, 94vw)" append-to-body>
      <div class="ao-file-list"><button v-for="item in auditHistory" :key="`${item.document.id}-${item.result.mode}`" type="button" class="ao-file" @click="openAuditResult(item.document, item.result.mode)"><ClipboardCheck :size="17" aria-hidden="true" /><span><strong>{{ item.document.title }} · {{ auditLabels[item.result.mode] }}</strong><small>{{ dateFormat.format(new Date(item.result.at)) }} · {{ item.result.findings.length }} 项问题</small></span><ChevronRight :size="15" aria-hidden="true" /></button><p v-if="!auditHistory.length" class="ao-muted">暂无审核记录。</p></div>
    </el-dialog>

    <el-dialog v-model="filesOpen" title="AO 文件" width="min(520px, 94vw)" append-to-body>
      <div class="ao-dialog-content">
        <input v-model="fileSearch" class="ao-input" placeholder="搜索 AO 编号、标题或图号" aria-label="搜索 AO 文件" />
        <div class="ao-file-list">
          <button v-for="item in fileResults" :key="item.id" type="button" class="ao-file" :aria-current="item.id === activeDocument.id ? 'true' : undefined" @click="selectDocument(item)">
            <FileText :size="18" aria-hidden="true" /><span><strong>{{ item.title }}</strong><small>{{ item.id }} · {{ aoDocumentStatus(item) }} · {{ dateFormat.format(new Date(item.updatedAt)) }}</small></span><component :is="item.id === activeDocument.id ? Check : ChevronRight" :size="16" aria-hidden="true" />
          </button>
          <p v-if="!fileResults.length" class="ao-muted">没有匹配的 AO 文件。</p>
        </div>
      </div>
    </el-dialog>

    <el-dialog v-model="documentFormOpen" :title="editingDocument ? '编辑 AO 信息' : '新建 AO 文件'" width="min(480px, 94vw)" append-to-body>
      <form class="ao-dialog-content" @submit.prevent="saveDocument">
        <label class="ao-field"><span>AO 标题</span><input v-model="documentForm.title" class="ao-input" required maxlength="120" placeholder="例如 检验夹具定位组件装配工艺指令" /></label>
        <label class="ao-field"><span>关联图号 <small>选填</small></span><input v-model="documentForm.drawing" class="ao-input" maxlength="64" placeholder="例如 DWG-035" /></label>
        <label v-if="editingDocument" class="ao-field"><span>AO 版本</span><input v-model="documentForm.revision" class="ao-input" required maxlength="20" /></label>
        <div class="ao-dialog-actions"><button class="ao-button" type="button" @click="documentFormOpen = false">取消</button><button class="ao-button ao-primary" type="submit" :disabled="!documentForm.title.trim() || !documentForm.revision.trim()">{{ editingDocument ? '保存信息' : '创建 AO' }}</button></div>
      </form>
    </el-dialog>

    <el-dialog v-model="operationOpen" :title="editOperationId ? '编辑工序' : '添加工序'" width="min(460px, 94vw)" append-to-body>
      <form class="ao-dialog-content" @submit.prevent="saveOperation">
        <label class="ao-field"><span>工序名称</span><input v-model="operationForm.name" class="ao-input" required maxlength="80" /></label>
        <label class="ao-field"><span>工序类别</span><select v-model="operationForm.kind" class="ao-input"><option v-for="kind in aoOperationKinds" :key="kind">{{ kind }}</option></select></label>
        <div class="ao-dialog-actions"><button class="ao-button" type="button" @click="operationOpen = false">取消</button><button class="ao-button ao-primary" type="submit" :disabled="!operationForm.name.trim()">保存工序</button></div>
      </form>
    </el-dialog>

    <el-dialog v-model="recommendationOpen" title="推荐工序序列" width="min(510px, 94vw)" append-to-body>
      <div class="ao-dialog-content">
        <p class="ao-dialog-context">{{ recommendedTitle }}</p>
        <ol class="ao-recommendation">
          <li v-for="(item, index) in recommendation" :key="item.name"><span class="ao-number">{{ operationNumber(index) }}</span><strong>{{ item.name }}</strong><span class="ao-mode">{{ item.kind }}</span></li>
        </ol>
        <div class="ao-dialog-actions"><button class="ao-button" type="button" @click="recommendationOpen = false">取消</button><button class="ao-button ao-primary" type="button" @click="useRecommendation">采用推荐序列</button></div>
      </div>
    </el-dialog>

    <el-dialog :model-value="!!referencePreview" :title="referencePreview?.title ?? '参考资料'" width="min(480px, 94vw)" append-to-body @close="referencePreview = undefined">
      <div v-if="referencePreview" class="ao-dialog-content">
        <div class="ao-document-meta"><span class="ao-document-id">{{ referencePreview.id }}</span><span class="ao-badge">{{ referencePreview.kind }}</span></div>
        <strong>{{ referencePreview.section }}</strong><p class="ao-reference-excerpt">{{ referencePreview.excerpt }}</p>
      </div>
    </el-dialog>
  </div>
</template>

<style src="./ao-workbench.css"></style>
