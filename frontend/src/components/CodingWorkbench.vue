<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, CircleAlert, FilePlus2, Files, Folder, FolderOpen,
  GitCompareArrows, PanelBottom, Paperclip, Play, Plus, Save, Search, Sparkles, Terminal, X,
} from 'lucide-vue-next'
import { ElMessage } from 'element-plus'
import CodingEditor from '@/components/CodingEditor.vue'
import ComposerModelSelect from '@/components/ComposerModelSelect.vue'
import PageHeader from '@/components/PageHeader.vue'
import WorkbenchAssistantSelect from '@/components/WorkbenchAssistantSelect.vue'
import {
  codingChecks, codingDiff, codingFileMark, codingFileName, codingLanguage, codingModes,
  codingSampleFiles, codingSearch, codingTree, inventoryPath, inventoryTestPath,
  suggestInventoryPatch, type CodingMode, type CodingReference,
} from '@/stores/codingWorkbench'
import {
  codingDirectoryFromQuery, codingFilesIn, codingSampleFolderId, migrateCodingDirectories, readCodingBinding,
  readCodingWorkspace, saveCodingBinding, saveCodingWorkspace,
} from '@/stores/codingWorkspaceState'
import { makeId, usePlatformStore } from '@/stores/platform'
import { useSharedWorkspacesStore } from '@/stores/sharedWorkspaces'
import {
  conversationDirectoryDisplay, personalFilesName, sharedSpacesName, validWorkspaceEntryName, workspaceDirectoryKey,
  workspaceDirectoryLocation, workspaceDirectoryQuery, workspaceFolderPath,
  type DirectoryFolder, type WorkspaceDirectory,
} from '@/workspaceDirectory'
import { CODING_WORKBENCH_ID } from '@/stores/workbenchScenarios'
import { useWorkbenchAssistant } from '@/workbenchAssistant'
import { recordWorkbenchOperation } from '@/workbenchUsage'

const props = defineProps<{ userId: string; pageTitle: string }>()
const { assistant } = useWorkbenchAssistant()
const platform = usePlatformStore()
const shared = useSharedWorkspacesStore()
const route = useRoute()
const router = useRouter()
const migration = migrateCodingDirectories(platform, props.userId)
const storageFailed = ref(false)
const savedDirectory = readCodingBinding(props.userId) ?? migration.directory
const requestedDirectory = computed(() => codingDirectoryFromQuery(route.query))
const binding = ref<WorkspaceDirectory | null>(requestedDirectory.value === undefined ? savedDirectory : requestedDirectory.value)
const bindingKey = computed(() => binding.value && workspaceDirectoryKey(binding.value))
const directory = computed(() => binding.value ? platform.resolveConversationDirectory(binding.value) : undefined)
const currentName = computed(() => !directory.value ? '选择仓库目录'
  : !directory.value.spaceId && !directory.value.folderId ? personalFilesName : directory.value.label)
const canWrite = computed(() => directory.value?.canWrite === true)
const isSample = computed(() => !!directory.value && !directory.value.spaceId
  && directory.value.folderId === codingSampleFolderId(props.userId))
const state = ref(readCodingWorkspace(props.userId, binding.value))
const composerModelId = computed({
  get: () => state.value.modelId ?? '',
  set: (id: string) => { state.value.modelId = id || undefined },
})
const projectFiles = computed(() => directory.value ? codingFilesIn(directory.value) : new Map())
const files = computed<Record<string, string>>(() => Object.fromEntries([...projectFiles.value].map(([path, file]) => [path, file.content])))
const folderPaths = computed(() => {
  const folders = new Map(directory.value?.folders.map(folder => [folder.id, folder]))
  return [...folders.keys()].map(id => workspaceFolderPath(folders, id).join('/'))
})

function persist() {
  if (!binding.value || !directory.value) return
  try {
    saveCodingWorkspace(props.userId, binding.value, state.value)
    saveCodingBinding(props.userId, binding.value)
    storageFailed.value = false
  } catch {
    storageFailed.value = true
  }
}

watch(state, persist, { deep: true })

const tabs = computed(() => state.value.tabs.filter(path => projectFiles.value.has(path)))
const activePath = computed(() => tabs.value.includes(state.value.activePath) ? state.value.activePath : tabs.value[0] ?? '')

function getDraft(path: string) {
  const draft = Object.hasOwn(state.value.drafts, path) ? state.value.drafts[path] : undefined
  return canWrite.value && draft?.fileId === projectFiles.value.get(path)?.id ? draft : undefined
}

const openFiles = computed(() => Object.fromEntries(Object.entries(files.value).map(([path, text]) => [path, getDraft(path)?.text ?? text])))
const activeText = computed(() => openFiles.value[activePath.value] ?? '')
const dirty = computed(() => !!getDraft(activePath.value))
const initialFiles = computed(() => isSample.value ? codingSampleFiles : state.value.original)
const changedFiles = computed(() => Object.keys(files.value).filter(path =>
  (isSample.value || Object.hasOwn(initialFiles.value, path)) && files.value[path] !== initialFiles.value[path]))
const closedFolders = ref(new Set<string>())
const tree = computed(() => codingTree(Object.keys(files.value), closedFolders.value, folderPaths.value))
const explorerTabs = [
  { id: 'files', label: '文件', icon: Files }, { id: 'search', label: '搜索', icon: Search }, { id: 'changes', label: '变更', icon: GitCompareArrows },
] as const
const explorer = ref<typeof explorerTabs[number]['id']>('files')
const compactPane = ref<'project' | 'editor' | 'assistant'>('editor')
const query = ref('')
const matches = computed(() => codingSearch(openFiles.value, query.value))
const editor = ref<InstanceType<typeof CodingEditor>>()
const position = ref({ line: 1, column: 1 })
const newFileOpen = ref(false)
const newPath = ref('')
const newError = ref('')
const repositoryOpen = ref(false)
const directorySearch = ref('')
const directoryOptions = computed(() => {
  function options(folders: DirectoryFolder[], space?: { id: string; name: string }) {
    const byId = new Map(folders.map(folder => [folder.id, folder]))
    const readOnly = !!space && !shared.canEdit(space.id)
    return [undefined, ...folders].map(folder => {
      const binding = { spaceId: space?.id, folderId: folder?.id }
      const { path } = conversationDirectoryDisplay(space?.name, byId, folder?.id)
      return { binding, path, readOnly, name: folder?.name ?? space?.name ?? personalFilesName }
    }).sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
  }
  const term = directorySearch.value.trim().toLowerCase()
  return [
    { name: personalFilesName, directories: options(platform.myFolders) },
    { name: sharedSpacesName, directories: shared.workspaces.flatMap(space => options(space.folders, space)) },
  ].map(group => ({ ...group, directories: group.directories.filter(item => item.path.toLowerCase().includes(term)) }))
})

const mode = ref<CodingMode>(isSample.value ? 'edit' : 'ask')
const composer = ref<HTMLTextAreaElement>()
const messages = ref<HTMLElement>()
const question = ref('')
const reference = ref<CodingReference>()
const review = ref<{ type: 'proposal'; turnId: string } | { type: 'workspace'; path: string }>()
const diffView = ref<HTMLElement>()
const reviewingTurn = computed(() => {
  const selected = review.value
  return selected?.type === 'proposal' ? state.value.turns.find(turn => turn.id === selected.turnId) : undefined
})
const comparison = computed(() => {
  const selected = review.value
  if (selected?.type === 'workspace' && projectFiles.value.has(selected.path)) return {
    path: selected.path,
    before: Object.hasOwn(initialFiles.value, selected.path) ? initialFiles.value[selected.path] ?? '' : '',
    after: files.value[selected.path] ?? '',
  }
  return reviewingTurn.value?.patch
})
const diff = computed(() => comparison.value ? codingDiff(comparison.value.before, comparison.value.after) : [])
const diffTotals = computed(() => ({ added: diff.value.filter(row => row.kind === 'added').length, removed: diff.value.filter(row => row.kind === 'removed').length }))
const reviewOutdated = computed(() => reviewingTurn.value?.patch?.status === 'pending'
  && openFiles.value[reviewingTurn.value.patch.path] !== reviewingTurn.value.patch.before)
watch(review, () => {
  const view = diffView.value
  const change = view?.querySelector<HTMLElement>('code:not([data-kind=same])')
  if (view && change) view.scrollTop = Math.max(0, change.offsetTop - 66)
}, { flush: 'post' })

const checksSource = computed(() => files.value[inventoryPath] ?? '')
const checkedSource = ref(checksSource.value)
const checks = computed(() => isSample.value ? codingChecks(checkedSource.value) : [])
const passed = computed(() => checks.value.filter(check => check.passed).length)
const output = ref<string[]>([])
const outputTab = ref<'checks' | 'output'>('checks')
const outputOpen = ref(true)

function showRepositories() {
  directorySearch.value = ''
  repositoryOpen.value = true
}

function switchRepository(target: WorkspaceDirectory) {
  if (!platform.resolveConversationDirectory(target)) {
    ElMessage.warning('该目录已不可访问，请重新选择。')
    return
  }
  void router.push({ name: 'workbench', params: { id: CODING_WORKBENCH_ID }, query: workspaceDirectoryQuery(target) })
  repositoryOpen.value = false
}

watch(requestedDirectory, target => {
  if (route.name !== 'workbench' || route.params.id !== CODING_WORKBENCH_ID) return
  const next = target === undefined ? readCodingBinding(props.userId) ?? migration.directory : target
  const nextKey = next && workspaceDirectoryKey(next)
  if (bindingKey.value === nextKey) return
  persist()
  binding.value = next
  state.value = readCodingWorkspace(props.userId, next)
  closedFolders.value.clear()
  explorer.value = 'files'
  compactPane.value = 'editor'
  query.value = ''
  review.value = undefined
  question.value = ''
  reference.value = undefined
  newFileOpen.value = false
  mode.value = isSample.value ? 'edit' : 'ask'
  position.value = { line: 1, column: 1 }
  checkedSource.value = checksSource.value
  output.value = []
  outputTab.value = 'checks'
})
if (directory.value && binding.value) {
  try {
    saveCodingBinding(props.userId, binding.value)
  } catch {
    storageFailed.value = true
  }
}

function toggleFolder(path: string) {
  if (closedFolders.value.has(path)) closedFolders.value.delete(path)
  else closedFolders.value.add(path)
}

async function openFile(path: string, line = 0, column = 0, length = 0) {
  if (!projectFiles.value.has(path)) return
  if (!state.value.tabs.includes(path)) state.value.tabs.push(path)
  if (activePath.value !== path) position.value = { line: 1, column: 1 }
  state.value.activePath = path
  review.value = undefined
  compactPane.value = 'editor'
  if (line) {
    await nextTick()
    editor.value?.reveal(line, column, length)
  }
}

function closeFile(path: string) {
  const index = state.value.tabs.indexOf(path)
  if (index < 0) return
  state.value.tabs.splice(index, 1)
  if (state.value.activePath === path) {
    const next = tabs.value.find(path => state.value.tabs.indexOf(path) >= index) ?? tabs.value.at(-1)
    if (next) void openFile(next)
    else state.value.activePath = ''
  }
}

function editFile(text: string) {
  const path = activePath.value
  const file = projectFiles.value.get(path)
  if (!canWrite.value || !file) return
  if (file.content === text) delete state.value.drafts[path]
  else state.value.drafts = { ...state.value.drafts, [path]: { fileId: file.id, before: getDraft(path)?.before ?? file.content, text } }
}

function saveFile() {
  const path = activePath.value
  const draft = getDraft(path)
  if (!binding.value || !draft) return
  if (files.value[path] !== draft.before) {
    ElMessage.warning('工作空间中的文件已更新，当前草稿已保留。')
    return
  }
  const saved = platform.writeWorkspaceTextFile(binding.value, { fileId: draft.fileId, before: draft.before, content: draft.text })
  if (!saved) {
    ElMessage.warning('文件未保存。请检查目录权限、文件更新或存储空间。')
    return
  }
  if (!Object.hasOwn(state.value.original, path)) state.value.original = { ...state.value.original, [path]: draft.before }
  delete state.value.drafts[path]
  ElMessage.success(`已保存到工作空间 · ${codingFileName(path)}`)
}

function openNewFile() {
  if (!canWrite.value) return
  newPath.value = ''
  newError.value = ''
  newFileOpen.value = true
}

function createFile() {
  if (!canWrite.value || !binding.value) return
  const path = newPath.value.trim()
  if (!path.split('/').every(part => part === part.trim() && validWorkspaceEntryName(part))) {
    newError.value = '请输入项目内相对路径，例如 src/format.ts。'
    return
  }
  const id = platform.writeWorkspaceTextFile(binding.value, { path })
  const createdPath = [...projectFiles.value].find(([, file]) => file.id === id)?.[0]
  if (!createdPath) {
    newError.value = '创建失败，请检查同名文件、目录权限或存储空间。'
    return
  }
  state.value.original = { ...state.value.original, [createdPath]: null }
  newFileOpen.value = false
  explorer.value = 'files'
  const segments = createdPath.split('/')
  for (let length = 1; length < segments.length; length++) closedFolders.value.delete(segments.slice(0, length).join('/'))
  void openFile(createdPath)
}

async function quoteSelection() {
  const selection = editor.value?.selectedReference()
  if (!selection) {
    ElMessage.info('请先在编辑器选中代码。')
    return
  }
  reference.value = selection
  compactPane.value = 'assistant'
  await nextTick()
  composer.value?.focus({ preventScroll: true })
}

function referenceLabel(selection: CodingReference) {
  return `${codingFileName(selection.path)}:${selection.start}${selection.start === selection.end ? '' : `–${selection.end}`}`
}

function askAssistant(text = question.value) {
  const request = text.trim()
  if (!directory.value || !request) return
  const contextPath = reference.value?.path || activePath.value
  const concernsInventorySearch = /库存搜索|库存筛选|搜索词|匹配|sku|searchInventory|空格/i.test(request)
  const selectedMode = mode.value
  const model = platform.resolveComposerModel(assistant.value, composerModelId.value)
  const patch = isSample.value && canWrite.value && selectedMode === 'edit' && concernsInventorySearch ? suggestInventoryPatch(openFiles.value[inventoryPath] ?? '') : undefined
  let answer: string
  if (!isSample.value) answer = reference.value
    ? `已引用 ${referenceLabel(reference.value)}（${codingLanguage(reference.value.path)}）。代码解读与修改建议需要连接编程助理服务。`
    : `当前仓库为「${currentName.value}」，包含 ${projectFiles.value.size} 个文本文件。打开文件后可引用指定代码行。`
  else if (patch) answer = '我建议先清理搜索词的首尾空格，再同时匹配品名和 SKU。空查询仍返回完整列表。请审阅差异后应用。'
  else if (selectedMode === 'edit') answer = concernsInventorySearch
    ? '库存搜索的预设修改已存在，或相关代码结构已调整。可以先查看检查结果。'
    : '当前可为库存搜索生成改动。你可以切换到问答或计划，继续梳理这个文件。'
  else if (selectedMode === 'plan') answer = (concernsInventorySearch || contextPath === inventoryPath)
    ? '1. 在 inventory.ts 统一搜索词处理。\n2. 匹配品名和 SKU，保留空查询行为。\n3. 对照 inventory.test.ts 检查大小写、空格和 SKU。'
    : `1. 在 ${contextPath || '项目文件'} 定位入口和调用方。\n2. 明确预期输出及边界条件。\n3. 先补验收用例，再核对改动差异。`
  else if (reference.value?.text.includes('needsRestock') || /补货|needsRestock/i.test(request)) answer = 'needsRestock 比较库存数量和补货阈值。当 quantity 小于或等于 reorderAt 时返回 true。'
  else if (concernsInventorySearch || contextPath === inventoryPath) answer = 'searchInventory 接收库存列表和搜索词，返回匹配的商品。可以运行规则检查，核对当前版本是否支持大小写、首尾空格和 SKU。'
  else if (contextPath === inventoryTestPath) answer = '这个文件描述三类库存搜索用例，分别覆盖名称大小写、首尾空格和 SKU。'
  else answer = `已带入 ${contextPath || '库存巡检控制台'} 的上下文。当前资料涵盖库存字段、筛选函数、补货阈值和检查用例。`
  state.value.turns.push({ id: makeId('coding-turn'), mode: selectedMode, assistant: assistant.value?.name ?? '编程助理', model, path: contextPath, question: request, answer, reference: reference.value, patch })
  question.value = ''
  reference.value = undefined
  recordWorkbenchOperation(CODING_WORKBENCH_ID, '编程助理问答')
  void nextTick(() => { if (messages.value) messages.value.scrollTop = messages.value.scrollHeight })
}

function runSuggestedTask() {
  mode.value = 'edit'
  askAssistant('修复库存搜索的空格与 SKU 匹配')
}

function composerShortcut(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  askAssistant()
}

function openReview(turnId: string) {
  review.value = { type: 'proposal', turnId }
  compactPane.value = 'editor'
}

function openChange(path: string) {
  review.value = { type: 'workspace', path }
  compactPane.value = 'editor'
}

function applyPatch() {
  const patch = reviewingTurn.value?.patch
  if (!canWrite.value || !patch || patch.status !== 'pending' || reviewOutdated.value) return
  patch.status = 'applied'
  void openFile(patch.path)
  editFile(patch.after)
  recordWorkbenchOperation(CODING_WORKBENCH_ID, '应用代码改动')
  ElMessage.success('已应用到编辑器，可保存后运行检查。')
}

function discardPatch() {
  const patch = reviewingTurn.value?.patch
  if (!patch || patch.status !== 'pending') return
  patch.status = 'discarded'
  review.value = undefined
}

function runChecks() {
  if (!isSample.value) return
  checkedSource.value = checksSource.value
  outputOpen.value = true
  outputTab.value = 'checks'
  compactPane.value = 'editor'
  output.value.unshift(`库存搜索规则检查 · ${passed.value}/${checks.value.length} 项通过${getDraft(inventoryPath) ? ' · 已检查保存版本' : ''}`)
  recordWorkbenchOperation(CODING_WORKBENCH_ID, '运行项目规则检查')
}
</script>

<template>
  <div class="coding-workbench">
    <PageHeader :title="pageTitle">
      <template #actions>
        <button class="coding-button coding-repo-button" type="button" aria-label="切换仓库目录" :title="directory?.path ?? '切换仓库目录'" @click="showRepositories"><FolderOpen :size="15" aria-hidden="true" /><span class="coding-ellipsis">{{ currentName }}</span><ChevronDown :size="13" aria-hidden="true" /></button>
      </template>
    </PageHeader>
    <div class="page-body coding-body">
      <p v-if="storageFailed" class="coding-storage" role="alert">浏览器暂时无法保存 Coding 草稿和标签页。</p>
      <p v-if="migration.failed" class="coding-storage" role="alert">部分旧仓库迁移未完成，浏览器中的原有数据已保留。</p>
      <div v-if="!directory" class="coding-surface coding-editor-empty">
        <FolderOpen :size="25" aria-hidden="true" />
        <p>此仓库目录已不可访问</p>
        <button class="coding-button" type="button" @click="showRepositories">选择工作空间目录</button>
      </div>
      <div v-else class="coding-surface" :data-pane="compactPane">
        <nav class="coding-compact-nav" aria-label="编程工作区面板">
          <button v-for="item in [{ id: 'project', name: '项目', icon: Files }, { id: 'editor', name: '编辑器', icon: Terminal }, { id: 'assistant', name: '助理', icon: Sparkles }] as const" :key="item.id" type="button" :aria-pressed="compactPane === item.id" @click="compactPane = item.id"><component :is="item.icon" :size="15" aria-hidden="true" />{{ item.name }}</button>
        </nav>
        <div class="coding-grid">
          <aside class="coding-explorer" aria-label="项目文件">
            <nav class="coding-explorer-nav" aria-label="项目视图">
              <button v-for="tab in explorerTabs" :key="tab.id" type="button" :aria-pressed="explorer === tab.id" @click="explorer = tab.id"><component :is="tab.icon" :size="15" aria-hidden="true" />{{ tab.label }}<small v-if="tab.id === 'changes' && changedFiles.length">{{ changedFiles.length }}</small></button>
            </nav>
            <div v-if="explorer === 'files'" class="coding-explorer-content">
              <div class="coding-side-heading"><h2>资源管理器</h2><button v-if="canWrite" class="coding-icon-button" type="button" title="新建文件" aria-label="新建文件" @click="openNewFile"><FilePlus2 :size="16" aria-hidden="true" /></button></div>
              <p v-if="!tree.length" class="coding-side-note">当前目录暂无文本文件或子目录。</p>
              <button v-for="entry in tree" :key="entry.path" class="coding-tree-entry" type="button" :style="{ '--tree-depth': entry.depth }" :title="entry.path" :aria-expanded="entry.folder ? !closedFolders.has(entry.path) : undefined" :aria-current="!entry.folder && activePath === entry.path && !review ? 'page' : undefined" @click="entry.folder ? toggleFolder(entry.path) : openFile(entry.path)">
                <template v-if="entry.folder"><component :is="closedFolders.has(entry.path) ? ChevronRight : ChevronDown" :size="13" aria-hidden="true" /><component :is="closedFolders.has(entry.path) ? Folder : FolderOpen" :size="15" aria-hidden="true" /></template>
                <span v-else class="coding-file-mark" :data-language="codingLanguage(entry.path)">{{ codingFileMark(entry.path) }}</span>
                <span class="coding-ellipsis">{{ entry.name }}</span><i v-if="getDraft(entry.path)" class="coding-dirty-dot" aria-label="未保存"></i>
              </button>
            </div>
            <div v-else-if="explorer === 'search'" class="coding-explorer-content">
              <div class="coding-side-heading"><h2>项目搜索</h2></div>
              <label class="coding-search"><Search :size="15" aria-hidden="true" /><input v-model="query" type="search" aria-label="搜索项目文件" placeholder="搜索文件名或内容" maxlength="160" /></label>
              <p v-if="!matches.length" class="coding-side-note">{{ query.trim() ? '没有匹配结果' : '输入要查找的内容' }}</p>
              <button v-for="match in matches" :key="`${match.path}:${match.line}`" class="coding-result" type="button" @click="openFile(match.path, match.line, match.column, query.trim().length)"><strong>{{ codingFileName(match.path) }}{{ match.line ? `:${match.line}` : '' }}</strong><small>{{ match.preview || match.path }}</small></button>
            </div>
            <div v-else class="coding-explorer-content">
              <div class="coding-side-heading"><h2>工作区变更</h2></div>
              <p class="coding-side-note">{{ changedFiles.length ? '与项目初始版本比较' : '没有已保存的改动' }}</p>
              <button v-for="path in changedFiles" :key="path" class="coding-result" type="button" @click="openChange(path)"><strong>{{ codingFileName(path) }}</strong><small>{{ Object.hasOwn(initialFiles, path) && initialFiles[path] !== null ? '已修改' : '新增文件' }} · {{ path }}</small></button>
            </div>
          </aside>

          <div class="coding-center">
            <section class="coding-editor-pane" aria-label="代码编辑区">
              <div class="coding-tabs" aria-label="打开的文件">
                <div v-for="path in tabs" :key="path" class="coding-tab" :class="{ 'is-active': !review && path === activePath }">
                  <button type="button" :title="path" :aria-current="!review && path === activePath ? 'page' : undefined" @click="openFile(path)"><span class="coding-file-mark" :data-language="codingLanguage(path)">{{ codingFileMark(path) }}</span><span class="coding-ellipsis">{{ codingFileName(path) }}</span><i v-if="getDraft(path)" class="coding-dirty-dot" aria-label="未保存"></i></button>
                  <button type="button" class="coding-tab-close" :aria-label="`关闭 ${codingFileName(path)}`" @click="closeFile(path)"><X :size="13" aria-hidden="true" /></button>
                </div>
                <div v-if="comparison" class="coding-tab is-active"><span class="coding-diff-tab"><GitCompareArrows :size="14" aria-hidden="true" />差异</span><button type="button" class="coding-tab-close" aria-label="关闭差异" @click="review = undefined"><X :size="13" aria-hidden="true" /></button></div>
              </div>
              <template v-if="comparison">
                <div class="coding-editor-bar"><span class="coding-ellipsis" :title="comparison.path">{{ comparison.path }}</span><span class="coding-diff-totals"><b>+{{ diffTotals.added }}</b><b>−{{ diffTotals.removed }}</b></span></div>
                <div ref="diffView" class="coding-diff" aria-label="代码差异"><code v-for="(row, index) in diff" :key="index" :data-kind="row.kind"><span>{{ row.left }}</span><span>{{ row.right }}</span><span>{{ row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : '·' }}</span><span>{{ row.text }}</span></code></div>
                <footer v-if="reviewingTurn?.patch?.status === 'pending'" class="coding-review-actions"><span v-if="reviewOutdated" role="status">文件已变化，请重新生成建议。</span><button class="coding-button" type="button" @click="discardPatch">忽略改动</button><button class="coding-button coding-primary" type="button" :disabled="!canWrite || reviewOutdated" @click="applyPatch"><Check :size="15" aria-hidden="true" />应用到编辑器</button></footer>
              </template>
              <template v-else-if="activePath">
                <div class="coding-editor-bar">
                  <span class="coding-ellipsis" :title="activePath">{{ activePath.split('/').join(' / ') }}</span>
                  <div class="coding-pane-actions">
                    <button class="coding-inline-button" type="button" @click="quoteSelection"><Paperclip :size="14" aria-hidden="true" />引用选区</button>
                    <button v-if="canWrite" class="coding-button coding-small-button" :disabled="!dirty" type="button" title="保存文件（⌘ / Ctrl + S）" @click="saveFile"><Save :size="14" aria-hidden="true" />保存文件</button>
                  </div>
                </div>
                <CodingEditor ref="editor" :key="`${bindingKey}:${activePath}`" :path="activePath" :model-value="activeText" :readonly="!canWrite" @update:model-value="editFile" @save="saveFile" @reference="quoteSelection" @position="(line, column) => position = { line, column }" />
                <div class="coding-statusbar"><span>{{ !canWrite ? '只读' : dirty ? '未保存' : '已保存' }}</span><span>行 {{ position.line }}，列 {{ position.column }}</span><span>{{ codingLanguage(activePath) }}</span><span>UTF-8</span></div>
              </template>
              <div v-else class="coding-editor-empty"><Files :size="25" aria-hidden="true" /><p>从资源管理器打开一个文件</p><button v-if="isSample" class="coding-button" type="button" @click="openFile(inventoryPath)">打开 inventory.ts<ArrowRight :size="15" aria-hidden="true" /></button></div>
            </section>
            <section class="coding-output" aria-label="项目检查与输出">
              <header>
                <div class="coding-output-tabs"><button type="button" :aria-pressed="outputOpen && outputTab === 'checks'" @click="outputOpen = true; outputTab = 'checks'"><Check :size="15" aria-hidden="true" />检查<span v-if="isSample">{{ passed }}/{{ checks.length }}</span></button><button type="button" :aria-pressed="outputOpen && outputTab === 'output'" @click="outputOpen = true; outputTab = 'output'"><Terminal :size="15" aria-hidden="true" />输出</button></div>
                <div class="coding-pane-actions">
                  <button v-if="isSample" class="coding-button coding-primary coding-small-button" type="button" @click="runChecks"><Play :size="14" aria-hidden="true" />运行检查</button>
                  <button class="coding-icon-button" type="button" :aria-expanded="outputOpen" :aria-label="outputOpen ? '收起输出面板' : '展开输出面板'" @click="outputOpen = !outputOpen"><PanelBottom :size="16" aria-hidden="true" /></button>
                </div>
              </header>
              <div v-if="outputOpen && outputTab === 'checks'" class="coding-checks">
                <p v-if="!isSample" class="coding-check-hint">当前仓库暂无已配置的检查。</p>
                <p v-else-if="checkedSource !== checksSource || getDraft(inventoryPath)" class="coding-check-hint">{{ checkedSource !== checksSource ? '文件已更新，运行检查以刷新结果。' : '检查读取已保存的文件。' }}</p>
                <button v-for="check in checks" :key="check.name" type="button" class="coding-check" :data-result="check.passed ? 'pass' : 'fail'" @click="openFile(inventoryPath, check.line)"><component :is="check.passed ? Check : CircleAlert" :size="15" aria-hidden="true" /><strong>{{ check.name }}</strong><small>{{ check.detail }}</small><span>{{ check.passed ? '通过' : '待修复' }}</span></button>
              </div>
              <div v-else-if="outputOpen" class="coding-output-lines"><p v-if="!output.length">当前仓库暂无输出。</p><p v-for="(line, index) in output" :key="index">{{ line }}</p></div>
            </section>
          </div>

          <aside class="coding-assistant" aria-label="编程助理">
            <header class="coding-assistant-head"><div><span class="coding-assistant-icon"><Sparkles :size="16" aria-hidden="true" /></span><h2>编程助理</h2></div><WorkbenchAssistantSelect fallback-label="编程助理" /></header>
            <div ref="messages" class="coding-messages" role="log" aria-label="编程会话">
              <template v-if="!state.turns.length">
                <div class="coding-assistant-intro"><h3>从当前文件开始</h3><p>{{ isSample ? '提问、制定修改计划，或生成可审阅的代码改动。' : '在编辑器选中代码后，可将选区加入对话。' }}</p></div>
                <button v-if="isSample" class="coding-suggestion" type="button" @click="runSuggestedTask"><span class="coding-suggestion-icon"><Sparkles :size="16" aria-hidden="true" /></span><span><strong>修复库存搜索</strong><small>忽略首尾空格并支持 SKU 查询</small></span><ArrowRight :size="15" aria-hidden="true" /></button>
                <button v-if="isSample" class="coding-suggestion coding-secondary-suggestion" type="button" @click="mode = 'ask'; askAssistant('解释当前文件')"><span class="coding-suggestion-icon"><Files :size="16" aria-hidden="true" /></span><span><strong>解释当前文件</strong></span><ArrowRight :size="15" aria-hidden="true" /></button>
              </template>
              <article v-for="turn in state.turns" :key="turn.id" class="coding-turn">
                <div class="coding-user-message"><p>{{ turn.question }}</p><small v-if="turn.reference" :title="turn.reference.text">{{ referenceLabel(turn.reference) }}</small><small v-else-if="turn.path">{{ turn.path }}</small></div>
                <div class="coding-reply"><strong>{{ turn.assistant }}</strong><span>{{ codingModes[turn.mode] }}</span><span v-if="turn.model" class="coding-reply-model">{{ turn.model.name }}</span><p>{{ turn.answer }}</p></div>
                <button v-if="turn.patch" type="button" class="coding-patch-card" @click="openReview(turn.id)"><GitCompareArrows :size="17" aria-hidden="true" /><span><strong>{{ codingFileName(turn.patch.path) }}</strong><small>{{ { pending: '审阅差异', applied: '已应用', discarded: '已忽略' }[turn.patch.status] }}</small></span><ChevronRight :size="15" aria-hidden="true" /></button>
              </article>
            </div>
            <form class="coding-composer" @submit.prevent="askAssistant()">
              <div v-if="reference" class="coding-reference" :title="reference.text"><Paperclip :size="13" aria-hidden="true" /><span>{{ referenceLabel(reference) }}</span><button type="button" class="coding-icon-button" aria-label="移除代码引用" @click="reference = undefined"><X :size="13" aria-hidden="true" /></button></div>
              <div v-else-if="activePath" class="coding-composer-context" :title="activePath"><Files :size="13" aria-hidden="true" /><span>{{ activePath }}</span></div>
              <textarea ref="composer" v-model="question" rows="3" maxlength="1200" aria-label="输入编程问题" placeholder="说明你想了解或修改的内容…" @keydown.enter="composerShortcut"></textarea>
              <div class="coding-composer-actions">
                <select v-model="mode" aria-label="编程助理模式"><option v-for="(label, id) in codingModes" :key="id" :value="id">{{ label }}</option></select>
                <ComposerModelSelect v-model="composerModelId" :assistant="assistant" />
                <button class="coding-button coding-primary" type="submit" :disabled="!question.trim()" aria-label="发送编程问题"><ArrowUp :size="17" aria-hidden="true" /></button>
              </div>
            </form>
          </aside>
        </div>
      </div>
    </div>
    <el-dialog v-model="repositoryOpen" title="切换仓库目录" width="min(500px, 94vw)" append-to-body>
      <div class="coding-repo-dialog">
        <label class="coding-search">
          <Search :size="15" aria-hidden="true" />
          <input v-model="directorySearch" type="search" aria-label="搜索工作空间目录" placeholder="搜索工作空间目录" />
        </label>
        <div class="coding-repo-list">
          <section v-for="group in directoryOptions.filter(item => item.directories.length)" :key="group.name">
            <h3>{{ group.name }}</h3>
            <button v-for="item in group.directories" :key="workspaceDirectoryKey(item.binding)" type="button" class="coding-repo-option"
              :aria-current="bindingKey === workspaceDirectoryKey(item.binding) ? 'true' : undefined" @click="switchRepository(item.binding)">
              <Folder :size="17" aria-hidden="true" />
              <span><strong>{{ item.name }}<small v-if="item.readOnly"> · 只读</small></strong><small :title="item.path">{{ item.path }}</small></span>
              <Check v-if="bindingKey === workspaceDirectoryKey(item.binding)" :size="17" aria-hidden="true" />
            </button>
          </section>
          <p v-if="directoryOptions.every(group => !group.directories.length)" class="coding-repo-note">没有匹配的目录。</p>
        </div>
        <RouterLink v-if="directory && binding" class="coding-button coding-repo-link" :to="workspaceDirectoryLocation(binding)">
          <FolderOpen :size="15" aria-hidden="true" />在工作空间查看当前目录
        </RouterLink>
      </div>
    </el-dialog>
    <el-dialog v-if="canWrite" v-model="newFileOpen" title="新建文件" width="min(460px, 94vw)" append-to-body>
      <form class="coding-new-file" @submit.prevent="createFile"><label>项目相对路径<input v-model="newPath" maxlength="120" placeholder="src/format.ts" required @input="newError = ''" /></label><p v-if="newError" role="alert">{{ newError }}</p><div><button class="coding-button" type="button" @click="newFileOpen = false">取消</button><button class="coding-button coding-primary" type="submit" :disabled="!newPath.trim()"><Plus :size="15" aria-hidden="true" />创建文件</button></div></form>
    </el-dialog>
  </div>
</template>

<style src="./coding-workbench.css"></style>
