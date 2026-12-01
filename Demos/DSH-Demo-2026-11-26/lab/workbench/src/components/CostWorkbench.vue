<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { ArrowLeft, ArrowUpRight, Box, Calculator, ChevronDown, ClipboardList, Download, FolderClosed, LayoutDashboard, Paperclip, Plus, Search, Sparkles, Upload, X } from 'lucide-vue-next'
import { ElMessage } from 'element-plus'
import CostModelPreview from '@/components/CostModelPreview.vue'
import WorkbenchAssistantSelect from '@/components/WorkbenchAssistantSelect.vue'
import { calculateLineAmount, formatCny, ledgerLabels, projectStages, useConstructionCost, type CostAttachment, type CostBuilding, type CostEntry, type CostLedger } from '@/stores/constructionCost'
import { useWorkbenchAssistant } from '@/workbenchAssistant'

type Section = 'projects' | 'overview' | 'archive' | 'model' | 'ledger' | 'calculator' | 'attachments'
type Dialog = 'create' | 'rename' | 'building' | 'entry' | 'search'

const navigation = [
  { id: 'overview', label: '项目总览', icon: LayoutDashboard },
  { id: 'archive', label: '造价档案', icon: FolderClosed },
  { id: 'model', label: '模型配置', icon: Box },
  { id: 'ledger', label: '工作台', icon: ClipboardList },
  { id: 'calculator', label: '计算台', icon: Calculator },
  { id: 'attachments', label: '附件库', icon: Paperclip },
] as const
const ledgerKinds = ['measure', 'change', 'output', 'contract', 'calculation'] as const
const prompts = [
  { id: 'summary', label: '概览项目造价' },
  { id: 'changes', label: '汇总签证变更' },
  { id: 'check', label: '检查待补资料' },
] as const
const assistantFallback = '造价助理'

const { assistant } = useWorkbenchAssistant()
// 项目数据来自 /api/cost/*；本地只保留内存快照演示，不再使用 localStorage。
const {
  projects, loading, busy, error: loadError,
  loadProjects, createProject, updateProject, addEntry, addAttachment,
  updateBuilding, updateEntry, fetchAttachment, saveProjects, restoreProjects,
} = useConstructionCost()
const savedSnapshot = ref(JSON.stringify(projects.value))
const dirty = computed(() => JSON.stringify(projects.value) !== savedSnapshot.value)
const projectId = ref('')
const section = ref<Section>('projects')
const project = computed(() => projects.value.find(item => item.id === projectId.value))
const ledger = ref<CostLedger>('measure')
const assistantOpen = ref(false)
const assistantResult = ref('')
const assistantAction = ref<{ id: typeof prompts[number]['id']; author: string }>()
const dialog = ref<Dialog>()
const dialogVisible = computed({
  get: () => Boolean(dialog.value),
  set: (value) => { if (!value) dialog.value = undefined },
})
const dialogTitles = { create: '新建项目', rename: '重命名项目', search: '搜索项目资料' } as const
const projectName = ref('')
const buildingDraft = reactive<CostBuilding>({ id: '', name: '', floors: 1, area: 0 })
const entryDraft = reactive<CostEntry>({ id: '', kind: 'measure', title: '', quantity: 1, unit: 'm²', unitPrice: 0, date: '' })
const editingBuildingId = ref('')
const editingEntryId = ref('')
// 楼栋/台账对话框复用同一表单：按 editing*Id 区分新增还是修改。
const dialogTitle = computed(() => {
  const mode = dialog.value
  switch (mode) {
    case undefined: return ''
    case 'building': return editingBuildingId.value ? '编辑楼栋' : '添加楼栋'
    case 'entry': return editingEntryId.value ? '编辑台账记录' : '新增台账记录'
    default: return dialogTitles[mode]
  }
})
// 楼栋表单轻量校验：名称非空、层数 0–200、面积 ≥0（与造价服务一致）。
const buildingValid = computed(() => {
  const name = buildingDraft.name.trim()
  return Boolean(name)
    && Number.isInteger(buildingDraft.floors) && buildingDraft.floors >= 0 && buildingDraft.floors <= 200
    && Number.isFinite(buildingDraft.area) && buildingDraft.area >= 0
})
// 台账表单校验：名称与单位非空，数量为正数，单价为有限数（签证变更允许负数）。
const entryValid = computed(() => {
  const title = entryDraft.title.trim()
  const unit = entryDraft.unit.trim()
  return Boolean(title) && Boolean(unit)
    && Number.isFinite(entryDraft.quantity) && entryDraft.quantity > 0
    && Number.isFinite(entryDraft.unitPrice)
})
const calculation = reactive({ title: '', quantity: 0, unit: 'm²', unitPrice: 0 })
const calculationAmount = computed(() => calculateLineAmount(calculation))
const searchText = ref('')
const attachmentInput = ref<HTMLInputElement>()
const uploading = ref(false)
const downloadingId = ref('')
const highlightedId = ref('')
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

const entries = computed(() => project.value?.entries.filter(entry => entry.kind === ledger.value) ?? [])
const ledgerTotal = computed(() => entries.value.reduce((sum, entry) => sum + calculateLineAmount(entry), 0))
const changeTotal = computed(() => project.value?.entries.filter(entry => entry.kind === 'change').reduce((sum, entry) => sum + calculateLineAmount(entry), 0) ?? 0)
const ledgerCounts = computed(() => {
  const counts: Record<CostLedger, number> = { measure: 0, change: 0, output: 0, contract: 0, calculation: 0 }
  for (const entry of project.value?.entries ?? []) counts[entry.kind] += 1
  return counts
})
const searchResults = computed(() => {
  const current = project.value
  const query = searchText.value.trim().toLocaleLowerCase()
  if (!current || !query) return []
  return [
    ...current.entries.map(item => ({ id: item.id, title: item.title, label: ledgerLabels[item.kind], section: 'ledger' as const, kind: item.kind })),
    ...current.buildings.map(item => ({ id: item.id, title: item.name, label: '楼栋', section: 'model' as const })),
    ...current.attachments.map(item => ({ id: item.id, title: item.name, label: '附件', section: 'attachments' as const })),
  ].filter(item => `${item.title} ${item.label}`.toLocaleLowerCase().includes(query))
})

watch(projectId, () => {
  ledger.value = 'measure'
  assistantResult.value = ''
  assistantAction.value = undefined
  Object.assign(calculation, { title: '', quantity: 0, unit: 'm²', unitPrice: 0 })
})

function navigate(next: Section) {
  section.value = next
  highlightedId.value = ''
  if (next === 'projects') assistantOpen.value = false
}

function openProject(id: string) {
  projectId.value = id
  navigate('overview')
}

function openLedger(kind: CostLedger) {
  ledger.value = kind
  navigate('ledger')
}

function openProjectDialog(mode: 'create' | 'rename') {
  projectName.value = mode === 'rename' ? project.value?.name ?? '' : ''
  dialog.value = mode
}

function messageOf(reason: unknown) {
  return reason instanceof Error && reason.message ? reason.message : '操作失败，请稍后重试。'
}

async function submitProject() {
  const name = projectName.value.trim()
  const mode = dialog.value
  if (!name || busy.value) return
  try {
    if (mode === 'create') {
      const created = await createProject(name)
      dialog.value = undefined
      openProject(created.id)
      ElMessage.success('项目已创建')
    } else if (mode === 'rename' && project.value) {
      await updateProject(project.value.id, { name })
      dialog.value = undefined
      ElMessage.success('项目名称已保存')
    }
  } catch (reason) {
    ElMessage.error(messageOf(reason))
  }
}

// 所有业务更改都已实时写入服务端；这里的“保存/还原”只是本页内存快照演示。
function saveSnapshot() {
  if (!dirty.value || uploading.value) return
  if (!saveProjects()) {
    ElMessage.error('快照保存失败，请重试。')
    return
  }
  savedSnapshot.value = JSON.stringify(projects.value)
  ElMessage.success('已保存本地快照（不写入服务端）')
}

function undo() {
  restoreProjects()
  savedSnapshot.value = JSON.stringify(projects.value)
  if (!project.value) {
    projectId.value = projects.value[0]?.id ?? ''
    navigate(projectId.value ? 'overview' : 'projects')
  }
  assistantResult.value = ''
  assistantAction.value = undefined
  ElMessage.info('已还原本地快照（服务端数据未变）')
}

function onShortcut(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return
  switch (event.key.toLowerCase()) {
    case 's':
      event.preventDefault()
      if (!dialog.value && !uploading.value) saveSnapshot()
      break
    case 'k':
      if (!project.value || section.value === 'projects' || dialog.value) return
      event.preventDefault()
      openSearch()
      break
  }
}

async function refresh() {
  try {
    const list = await loadProjects()
    savedSnapshot.value = JSON.stringify(projects.value)
    if (!list.some(item => item.id === projectId.value)) {
      projectId.value = list[0]?.id ?? ''
      section.value = projectId.value ? 'overview' : 'projects'
    }
  } catch (reason) {
    ElMessage.error(messageOf(reason))
  }
}

onMounted(() => {
  window.addEventListener('keydown', onShortcut)
  void refresh()
})
onUnmounted(() => window.removeEventListener('keydown', onShortcut))

function openBuilding(item?: CostBuilding) {
  // 传 item 为修改已有楼栋，不传为新增楼栋。
  editingBuildingId.value = item?.id ?? ''
  if (item) Object.assign(buildingDraft, { id: item.id, name: item.name, floors: item.floors, area: item.area })
  else Object.assign(buildingDraft, { id: '', name: '', floors: 1, area: 0 })
  dialog.value = 'building'
}

async function submitBuilding() {
  const current = project.value
  const name = buildingDraft.name.trim()
  if (!current || !buildingValid.value || busy.value) return
  const patch = { name, floors: buildingDraft.floors, area: buildingDraft.area }
  const buildingId = editingBuildingId.value
  try {
    if (buildingId) {
      await updateBuilding(current.id, buildingId, patch)
      highlightedId.value = buildingId
      ElMessage.success('楼栋已更新')
    } else {
      await updateProject(current.id, { building: patch })
      ElMessage.success('楼栋已添加')
    }
    dialog.value = undefined
  } catch (reason) {
    ElMessage.error(messageOf(reason))
  }
}

function today() {
  return new Date().toLocaleDateString('sv-SE')
}

function openEntry(item?: CostEntry) {
  // 传 item 为修改已有台账记录（类型与归属不变），不传为新增。
  editingEntryId.value = item?.id ?? ''
  if (item) Object.assign(entryDraft, { id: item.id, kind: item.kind, title: item.title, quantity: item.quantity, unit: item.unit, unitPrice: item.unitPrice, date: item.date })
  else Object.assign(entryDraft, { id: '', kind: ledger.value, title: '', quantity: 1, unit: '', unitPrice: 0, date: today() })
  dialog.value = 'entry'
}

async function submitEntry() {
  const current = project.value
  const title = entryDraft.title.trim()
  const unit = entryDraft.unit.trim()
  if (!current || !entryValid.value || busy.value) return
  const draft = { title, quantity: entryDraft.quantity, unit, unitPrice: entryDraft.unitPrice, date: entryDraft.date || today() }
  const entryId = editingEntryId.value
  try {
    if (entryId) {
      await updateEntry(current.id, entryId, draft)
      highlightedId.value = entryId
      ElMessage.success('台账记录已更新')
    } else {
      await addEntry(current.id, { kind: entryDraft.kind, ...draft })
      ElMessage.success('台账记录已添加')
    }
    dialog.value = undefined
  } catch (reason) {
    ElMessage.error(messageOf(reason))
  }
}

async function setStage(event: Event) {
  const current = project.value
  const select = event.currentTarget as HTMLSelectElement
  if (!current || busy.value) return
  const stage = select.value
  if (!stage || stage === current.stage) return
  try {
    await updateProject(current.id, { stage })
    ElMessage.success('项目阶段已保存')
  } catch (reason) {
    ElMessage.error(messageOf(reason))
    select.value = current.stage
  }
}

async function saveContractAmount(event: Event) {
  const current = project.value
  const input = event.currentTarget as HTMLInputElement
  if (!current || busy.value) return
  if (!input.validity.valid) {
    input.value = current.contractAmount ? String(current.contractAmount) : ''
    return
  }
  const amount = input.value === '' ? 0 : input.valueAsNumber
  if (!Number.isFinite(amount) || amount === current.contractAmount) return
  try {
    await updateProject(current.id, { contractAmount: amount })
    ElMessage.success('合同金额已保存')
  } catch (reason) {
    ElMessage.error(messageOf(reason))
    input.value = current.contractAmount ? String(current.contractAmount) : ''
  }
}

function resetInvalidAmount(event: FocusEvent) {
  const input = event.currentTarget as HTMLInputElement
  if (!input.validity.valid) input.value = String(project.value?.contractAmount || '')
}

async function recordCalculation() {
  const current = project.value
  const title = calculation.title.trim()
  const unit = calculation.unit.trim()
  if (!current || !title || !unit || !Number.isFinite(calculation.quantity) || !(calculation.quantity > 0) || !Number.isFinite(calculation.unitPrice) || busy.value) return
  try {
    await addEntry(current.id, {
      kind: 'calculation', title, quantity: calculation.quantity,
      unit, unitPrice: calculation.unitPrice, date: today(),
    })
    openLedger('calculation')
    ElMessage.success('计算记录已写入台账')
  } catch (reason) {
    ElMessage.error(messageOf(reason))
  }
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(reader.error)
    reader.onerror = () => reject(reader.error)
    reader.onabort = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

async function uploadAttachment(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  const current = project.value
  input.value = ''
  if (!file || !current || uploading.value) return
  // 服务端单份附件上限 1 MB（data 字段），保留 512 KB 的原始文件限制以留出 base64 余量。
  if (file.size > 512 * 1024) {
    ElMessage.warning('单个附件限 512 KB（服务端单份上限 1 MB）。')
    return
  }
  uploading.value = true
  try {
    let data: string
    try {
      data = await readDataUrl(file)
    } catch {
      ElMessage.error('无法读取附件，请重试。')
      return
    }
    await addAttachment(current.id, { name: file.name, size: file.size, data })
    ElMessage.success('附件已上传')
  } catch (reason) {
    ElMessage.error(messageOf(reason))
  } finally {
    uploading.value = false
  }
}

/**
 * 把服务端附件内容还原成 Blob。
 * 上传时 FileReader 产出 dataURL（`data:<mime>;base64,...`），按声明的 MIME 解码后按原文件下载；
 * 非 dataURL 的内容（早期上传的纯文本）按 UTF-8 文本文件下载。
 */
function attachmentBlob(data: string): Blob {
  const match = /^data:([^;,]*)(;base64)?,/i.exec(data)
  if (!match) return new Blob([data], { type: 'text/plain;charset=utf-8' })
  const mime = match[1] || 'application/octet-stream'
  const payload = data.slice(match[0].length)
  if (!match[2]) {
    try {
      return new Blob([decodeURIComponent(payload)], { type: mime })
    } catch {
      throw new Error('附件内容不是有效的 dataURL')
    }
  }
  let binary: string
  try {
    binary = atob(payload)
  } catch {
    throw new Error('附件内容不是有效的 dataURL')
  }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return new Blob([bytes], { type: mime })
}

function triggerDownload(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name || '附件'
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  // 部分浏览器在 click 后立刻回收会中断下载，延后释放。
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

async function downloadAttachment(item: CostAttachment) {
  const current = project.value
  if (!current || downloadingId.value) return
  downloadingId.value = item.id
  try {
    const content = await fetchAttachment(current.id, item.id)
    triggerDownload(content.name || item.name, attachmentBlob(content.data))
  } catch (reason) {
    ElMessage.error(messageOf(reason))
  } finally {
    downloadingId.value = ''
  }
}

function openSearch() {
  searchText.value = ''
  dialog.value = 'search'
}

function openSearchResult(item: typeof searchResults.value[number]) {
  if ('kind' in item) openLedger(item.kind)
  else navigate(item.section)
  highlightedId.value = item.id
  dialog.value = undefined
}

function runAssistant(id: typeof prompts[number]['id']) {
  const current = project.value
  if (!current) return
  assistantAction.value = { id, author: assistant.value?.name ?? assistantFallback }
  const counts = ledgerCounts.value
  switch (id) {
    case 'summary':
      assistantResult.value = `当前阶段为${current.stage}，合同金额${current.contractAmount ? '为 ' + formatCny(current.contractAmount) : '待录入'}。已记录 ${counts.measure} 笔收方、${counts.output} 笔产值和 ${counts.change} 笔签证变更。可从项目总览打开各台账核对明细。`
      break
    case 'changes':
      assistantResult.value = counts.change
        ? `当前有 ${counts.change} 笔签证变更，增减净额为 ${formatCny(changeTotal.value)}。
${current.entries.filter(item => item.kind === 'change').map(item => `${item.title}  ${formatCny(calculateLineAmount(item))}`).join('\n')}`
        : '当前项目暂无签证变更记录。'
      break
    case 'check': {
      const missing = [
        current.stage === '未设置' && '在造价档案中设置项目阶段',
        !current.contractAmount && '在造价档案中录入合同金额',
        !current.buildings.length && '在模型配置中录入楼栋',
        !current.attachments.length && '在附件库补充项目资料',
      ].filter(Boolean)
      assistantResult.value = missing.length ? missing.join('。\n') + '。' : '阶段、合同金额、楼栋和附件均已有记录。可在相应模块核对完整性。'
      break
    }
  }
}
</script>

<template>
  <div class="cost-workbench">
    <nav v-if="project && section !== 'projects'" class="cost-dock" aria-label="工程造价项目导航">
      <button class="cost-dock-home" type="button" title="工程造价工作台首页" aria-label="工程造价工作台首页" @click="navigate('projects')">
        <LayoutDashboard :size="19" aria-hidden="true" />
      </button>
      <button
        v-for="item in navigation" :key="item.id" type="button"
        :aria-current="section === item.id ? 'page' : undefined" @click="navigate(item.id)"
      >
        <component :is="item.icon" :size="18" :stroke-width="1.7" aria-hidden="true" />
        {{ item.label }}
      </button>
    </nav>

    <div class="cost-shell">
      <header class="cost-toolbar page-toolbar">
        <template v-if="project && section !== 'projects'">
          <div class="page-toolbar-filters">
            <div class="cost-crumbs">
              <button class="cost-home-link" type="button" @click="navigate('projects')"><ArrowLeft :size="14" aria-hidden="true" /> 返回首页</button>
              <el-dropdown class="cost-project-select" trigger="click" @command="openProject">
                <button class="cost-project-button" type="button" aria-label="切换项目"><span>{{ project.name }}</span><ChevronDown :size="14" aria-hidden="true" /></button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-for="item in projects" :key="item.id" :command="item.id">{{ item.name }}</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
            <button type="button" class="cost-search-button" aria-label="搜索项目资料" @click="openSearch">
              <Search :size="16" aria-hidden="true" /><span>搜索</span><kbd>⌘ K</kbd>
            </button>
          </div>
          <div class="page-toolbar-controls">
            <button type="button" class="cost-ai-button" :aria-expanded="assistantOpen" @click="assistantOpen = !assistantOpen">
              <Sparkles :size="17" aria-hidden="true" /> AI 助手
            </button>
            <button v-if="section === 'overview'" class="cost-button" type="button" @click="openProjectDialog('rename')">重命名</button>
            <button v-else-if="section === 'model'" class="cost-button cost-primary" type="button" @click="openBuilding()"><Plus :size="15" aria-hidden="true" />添加楼栋</button>
            <button v-else-if="section === 'ledger'" class="cost-button cost-primary" type="button" @click="openEntry()"><Plus :size="15" aria-hidden="true" />新增记录</button>
            <button v-else-if="section === 'calculator'" class="cost-button" type="button" @click="openLedger('calculation')">计算记录 <ArrowUpRight :size="14" aria-hidden="true" /></button>
            <button v-else-if="section === 'attachments'" class="cost-button cost-primary" type="button" :disabled="uploading" @click="attachmentInput?.click()"><Upload :size="15" aria-hidden="true" />上传附件</button>
          </div>
        </template>
        <div v-else class="page-toolbar-controls">
          <button class="cost-button cost-primary" type="button" @click="openProjectDialog('create')"><Plus :size="15" aria-hidden="true" />新建项目</button>
        </div>
      </header>

      <div class="cost-content" :class="{ 'has-assistant': assistantOpen && project && section !== 'projects' }">
        <div v-if="section === 'projects' || !project" class="cost-body cost-projects">
          <div v-if="loading" class="cost-empty" role="status"><p>正在加载项目…</p></div>
          <div v-else-if="loadError" class="cost-empty">
            <FolderClosed :size="25" aria-hidden="true" />
            <p>项目加载失败：{{ loadError }}</p>
            <button class="cost-button" type="button" @click="refresh">重试</button>
          </div>
          <div v-else-if="!projects.length" class="cost-empty">
            <FolderClosed :size="25" aria-hidden="true" />
            <p>暂无项目，新建一个</p>
            <button class="cost-button cost-primary" type="button" @click="openProjectDialog('create')"><Plus :size="15" aria-hidden="true" />新建项目</button>
          </div>
          <div v-else class="cost-project-list">
            <button v-for="item in projects" :key="item.id" type="button" @click="openProject(item.id)">
              <span class="cost-project-icon"><FolderClosed :size="21" aria-hidden="true" /></span>
              <span><strong>{{ item.name }}</strong><small>{{ item.stage }} · {{ item.buildings.length }} 栋楼</small></span>
              <ArrowUpRight :size="16" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div v-else class="cost-body">
          <template v-if="section === 'overview'">
            <div class="cost-overview">
              <div class="cost-summary">
                <dl>
                  <div><dt>当前阶段</dt><dd>{{ project.stage }}</dd></div>
                  <div><dt>合同金额</dt><dd>{{ project.contractAmount ? formatCny(project.contractAmount) : '待录入' }}</dd></div>
                  <div><dt>签证变更 · 签证金额</dt><dd>{{ ledgerCounts.change ? formatCny(changeTotal) : '暂无记录' }}</dd></div>
                </dl>
                <button class="cost-button cost-accent" type="button" @click="navigate('archive')">造价档案 <ArrowUpRight :size="14" aria-hidden="true" /></button>
              </div>
              <div class="cost-viewport">
                <CostModelPreview :key="project.id" :buildings="project.buildings" @configure="navigate('model')" />
              </div>
              <div class="cost-shortcuts" aria-label="台账快捷入口">
                <button v-for="kind in ledgerKinds" :key="kind" type="button" @click="openLedger(kind)">
                  <span>{{ ledgerLabels[kind] }}</span><strong>{{ ledgerCounts[kind] }}</strong><ArrowUpRight :size="14" aria-hidden="true" />
                </button>
              </div>
            </div>
          </template>

          <template v-else-if="section === 'archive'">
            <div class="cost-section-body">
              <div class="cost-form-grid cost-archive-fields">
                <label>项目名称<input :value="project.name" readonly /></label>
                <label>当前阶段<select :value="project.stage" :disabled="busy" @change="setStage"><option v-for="stage in projectStages" :key="stage">{{ stage }}</option></select></label>
                <label>合同金额（元）<input :value="project.contractAmount || ''" type="number" min="0" max="999999999999" step="0.01" placeholder="待录入" :disabled="busy" @change="saveContractAmount" @blur="resetInvalidAmount" /></label>
              </div>
              <div class="cost-subsection">
                <h2>造价台账</h2>
                <div class="cost-shortcuts cost-archive-shortcuts">
                  <button v-for="kind in ledgerKinds" :key="kind" type="button" @click="openLedger(kind)"><span>{{ ledgerLabels[kind] }}</span><strong>{{ ledgerCounts[kind] }}</strong><ArrowUpRight :size="14" aria-hidden="true" /></button>
                </div>
              </div>
            </div>
          </template>

          <template v-else-if="section === 'model'">
            <div class="cost-section-body">
              <div v-if="project.buildings.length" class="cost-table-wrap">
                <table class="cost-table">
                  <thead><tr><th>楼栋</th><th>层数</th><th>建筑面积</th><th>操作</th></tr></thead>
                  <tbody><tr v-for="item in project.buildings" :key="item.id" :class="{ 'is-highlighted': highlightedId === item.id }">
                    <th scope="row">{{ item.name }}</th><td>{{ item.floors }} 层</td><td>{{ numberFormat.format(item.area) }} m²</td>
                    <td><button class="cost-text-button" type="button" title="修改楼栋名称、层数与面积" @click="openBuilding(item)">编辑</button></td>
                  </tr></tbody>
                </table>
              </div>
              <div v-else class="cost-empty"><Box :size="25" aria-hidden="true" /><p>暂无楼栋</p></div>
              <button v-if="project.buildings.length" class="cost-button cost-accent cost-preview-button" type="button" @click="navigate('overview')">查看体量预览 <ArrowUpRight :size="14" aria-hidden="true" /></button>
            </div>
          </template>

          <template v-else-if="section === 'ledger'">
            <div class="cost-section-body">
              <div class="cost-ledger-nav" role="group" aria-label="切换台账">
                <button v-for="kind in ledgerKinds" :key="kind" type="button" :aria-pressed="ledger === kind" @click="openLedger(kind)">{{ ledgerLabels[kind] }} <span>{{ ledgerCounts[kind] }}</span></button>
              </div>
              <div v-if="entries.length" class="cost-table-wrap">
                <table class="cost-table">
                  <thead><tr><th>项目名称</th><th>数量</th><th>单价</th><th>金额</th><th>日期</th><th>操作</th></tr></thead>
                  <tbody><tr v-for="item in entries" :key="item.id" :class="{ 'is-highlighted': highlightedId === item.id }">
                    <th scope="row">{{ item.title }}</th><td>{{ numberFormat.format(item.quantity) }} {{ item.unit }}</td>
                    <td>{{ formatCny(item.unitPrice) }}</td><td>{{ formatCny(calculateLineAmount(item)) }}</td><td>{{ item.date }}</td>
                    <td><button class="cost-text-button" type="button" title="修改记录名称、数量、单位、单价与日期" @click="openEntry(item)">编辑</button></td>
                  </tr></tbody>
                  <tfoot><tr><th scope="row" colspan="3">合计</th><td colspan="3">{{ formatCny(ledgerTotal) }}</td></tr></tfoot>
                </table>
              </div>
              <div v-else class="cost-empty"><ClipboardList :size="25" aria-hidden="true" /><p>暂无{{ ledgerLabels[ledger] }}记录</p></div>
            </div>
          </template>

          <template v-else-if="section === 'calculator'">
            <div class="cost-section-body">
              <form class="cost-calculator" @submit.prevent="recordCalculation">
                <h2>工程量计价</h2>
                <label>计算名称<input v-model="calculation.title" required maxlength="80" placeholder="例如 地坪工程计价" /></label>
                <div class="cost-form-grid">
                  <label>工程量<input v-model.number="calculation.quantity" type="number" required min="0.0001" max="999999999" step="any" /></label>
                  <label>单位<input v-model="calculation.unit" required maxlength="12" /></label>
                  <label>综合单价（元）<input v-model.number="calculation.unitPrice" type="number" required min="0" max="999999999" step="0.01" /></label>
                </div>
                <div class="cost-calculation-result"><span>工程量 × 综合单价</span><output>{{ formatCny(calculationAmount) }}</output></div>
                <button class="cost-button cost-primary" type="submit" :disabled="busy || !calculation.title.trim() || !(calculation.quantity > 0)">写入计算记录</button>
              </form>
            </div>
          </template>

          <template v-else-if="section === 'attachments'">
            <div class="cost-section-body">
              <input ref="attachmentInput" type="file" hidden @change="uploadAttachment" />
              <p class="cost-section-note">单个附件限 512 KB（服务端单份上限 1 MB），内容保存在服务端。点击「下载」按上传时的原始文件名取回；dataURL 附件（图片等）按原 MIME 还原，纯文本附件按文本内容下载。</p>
              <ul v-if="project.attachments.length" class="cost-attachments">
                <li v-for="item in project.attachments" :key="item.id" :class="{ 'is-highlighted': highlightedId === item.id }">
                  <Paperclip :size="18" aria-hidden="true" />
                  <div><strong>{{ item.name }}</strong><small>{{ numberFormat.format(item.size / 1024) }} KB</small></div>
                  <button class="cost-button" type="button" :disabled="Boolean(downloadingId)" :title="`下载 ${item.name}`" @click="downloadAttachment(item)">
                    <Download :size="15" aria-hidden="true" />{{ downloadingId === item.id ? '下载中…' : '下载' }}
                  </button>
                </li>
              </ul>
              <div v-else class="cost-empty"><Paperclip :size="25" aria-hidden="true" /><p>暂无项目附件</p></div>
            </div>
          </template>
        </div>

        <aside v-if="assistantOpen && project && section !== 'projects'" class="cost-assistant" aria-label="项目 AI 助手">
          <div class="cost-assistant-heading"><Sparkles :size="17" aria-hidden="true" /><h2>AI 助手</h2><button class="cost-icon-button" type="button" aria-label="关闭 AI 助手" @click="assistantOpen = false"><X :size="17" aria-hidden="true" /></button></div>
          <p class="cost-assistant-context">{{ project.name }} <span>本地演示</span></p>
          <WorkbenchAssistantSelect :fallback-label="assistantFallback" class="cost-assistant-select" />
          <div class="cost-assistant-actions">
            <button v-for="prompt in prompts" :key="prompt.id" type="button" :aria-pressed="assistantAction?.id === prompt.id" @click="runAssistant(prompt.id)">{{ prompt.label }} <ArrowUpRight :size="14" aria-hidden="true" /></button>
          </div>
          <div v-if="assistantResult" class="cost-assistant-result" role="status">
            <strong>{{ assistantAction?.author }}</strong><br />{{ assistantResult }}
          </div>
        </aside>
      </div>

      <footer class="cost-footer">
        <span role="status">
          {{ loading ? '正在加载项目…' : '业务更改已实时保存到服务端' }}
          <small>· 本地快照：{{ dirty ? '有未保存的更改' : '已同步' }}；快照仅存于本页内存，S3 后端未提供快照接口</small>
        </span>
        <div>
          <button class="cost-button cost-save" type="button" :disabled="!dirty || uploading" title="Ctrl / ⌘ + S" @click="saveSnapshot">保存快照</button>
          <button class="cost-button" type="button" :disabled="!dirty || uploading" @click="undo">还原快照</button>
        </div>
      </footer>
    </div>

    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="min(500px, calc(100vw - 28px))" append-to-body>
      <form v-if="dialog === 'create' || dialog === 'rename'" class="cost-dialog-form" @submit.prevent="submitProject">
        <label>项目名称<input v-model="projectName" required maxlength="60" /></label>
        <div class="cost-dialog-actions"><button class="cost-button" type="button" @click="dialog = undefined">取消</button><button class="cost-button cost-primary" type="submit" :disabled="busy || !projectName.trim()">确定</button></div>
      </form>
      <form v-else-if="dialog === 'building'" class="cost-dialog-form" @submit.prevent="submitBuilding">
        <label>楼栋名称<input v-model="buildingDraft.name" required maxlength="40" /></label>
        <div class="cost-form-grid">
          <label>层数<input v-model.number="buildingDraft.floors" type="number" required min="0" max="200" step="1" /></label>
          <label>建筑面积（m²）<input v-model.number="buildingDraft.area" type="number" required min="0" max="1000000" step="0.01" /></label>
        </div>
        <div class="cost-dialog-actions"><button class="cost-button" type="button" @click="dialog = undefined">取消</button><button class="cost-button cost-primary" type="submit" :disabled="busy || !buildingValid">应用</button></div>
      </form>
      <form v-else-if="dialog === 'entry'" class="cost-dialog-form" @submit.prevent="submitEntry">
        <label>记录名称<input v-model="entryDraft.title" required maxlength="80" /></label>
        <div class="cost-form-grid">
          <label>数量<input v-model.number="entryDraft.quantity" type="number" required min="0.0001" max="999999999" step="any" /></label>
          <label>单位<input v-model="entryDraft.unit" required maxlength="12" /></label>
          <label>单价（元）<input v-model.number="entryDraft.unitPrice" type="number" required :min="entryDraft.kind === 'change' ? -999999999 : 0" max="999999999" step="0.01" /></label>
          <label>日期<input v-model="entryDraft.date" type="date" required /></label>
        </div>
        <div class="cost-dialog-actions"><button class="cost-button" type="button" @click="dialog = undefined">取消</button><button class="cost-button cost-primary" type="submit" :disabled="busy || !entryValid">应用</button></div>
      </form>
      <div v-else-if="dialog === 'search'" class="cost-dialog-form">
        <label>搜索台账、楼栋和附件<input v-model="searchText" class="filter-field" type="search" /></label>
        <div v-if="searchResults.length" class="cost-search-results">
          <button v-for="item in searchResults" :key="item.id" type="button" @click="openSearchResult(item)"><span>{{ item.title }}</span><small>{{ item.label }}</small><ArrowUpRight :size="14" aria-hidden="true" /></button>
        </div>
        <p v-else-if="searchText.trim()" class="cost-section-note">没有找到匹配记录</p>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped src="./cost-workbench.css"></style>

<style scoped>
.cost-assistant-select { margin-bottom: 8px; }
</style>
