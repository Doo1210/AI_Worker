<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowRight, BookOpen, Bot, Box, Cable, ChevronDown, CircleAlert, Download, FileText, FileUp, Layers, Lightbulb,
  LocateFixed, PanelLeftClose, PanelLeftOpen, Plus, Ruler, Save, Search, Send, Ship, SquareDashed, X, Zap,
} from 'lucide-vue-next'
import ComposerModelSelect from '@/components/ComposerModelSelect.vue'
import WorkbenchAssistantSelect from '@/components/WorkbenchAssistantSelect.vue'
import EtDrawingCanvas from '@/components/EtDrawingCanvas.vue'
import EidDeckCanvas from '@/components/EidDeckCanvas.vue'
import { parseDrawing, type Bounds, type DrawingEntity } from '@/components/etDrawing'
import {
  eidKinds, eidModes, eidRequiresSupply, eidRoomArea, eidSupplyOptions, eidSystems, eidUnbound, makeEidLayout, runEidCheck,
  type EidElement, type EidFinding, type EidKind, type EidLayout, type EidMode, type EidPoint, type EidSelection, type EidSystem,
} from '@/stores/eidWorkbench'
import { makeId, usePlatformStore, type ComposerModel } from '@/stores/platform'
import { EID_WORKBENCH_ID } from '@/stores/workbenchScenarios'
import { useWorkbenchAssistant } from '@/workbenchAssistant'
import { recordWorkbenchOperation } from '@/workbenchUsage'

const props = defineProps<{ userId: string; pageTitle: string }>()
const platform = usePlatformStore()
const { assistant } = useWorkbenchAssistant()
const systems = [{ id: 'primary', icon: Zap }, { id: 'secondary', icon: Cable }, { id: 'lighting', icon: Lightbulb }] as const
const layerOptions = { drawing: '船体底图', rooms: '舱室', elements: '元件', connections: '配电连接' } as const
const panels = [{ id: 'details', label: '详情', icon: FileText }, { id: 'unbound', label: '未绑定配电', icon: Cable }] as const
const checkTopics = { binding: '配电绑定检查', capacity: '负载容量检查', coverage: '灯具布置检查' } as const
type CheckTopic = keyof typeof checkTopics
type EidMeasure = 'point' | 'room'
interface ChatTurn { id: string; question: string; answer: string; scope: string; topic?: CheckTopic; system: EidSystem; items: EidFinding[]; model?: ComposerModel }
const storageKey = `ai-worker-eid-workbench:${props.userId}`
const copyLayout = (data: EidLayout): EidLayout => JSON.parse(JSON.stringify(data))

function loadWorkspace(): { saved: EidLayout; draft?: EidLayout; mode?: EidMode } {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (data?.saved?.decks?.length) return data
  } catch {
    // The workbench can open its default layout without browser storage.
  }
  return { saved: makeEidLayout() }
}

const restored = loadWorkspace()
const saved = ref(restored.saved)
const layout = ref(copyLayout(restored.draft ?? restored.saved))
const mode = ref<EidMode>(restored.mode ?? 'browse')
const system = ref<EidSystem>('primary')
const deckId = ref(layout.value.decks[0]!.id)
const deck = computed(() => layout.value.decks.find(item => item.id === deckId.value) ?? layout.value.decks[0]!)
const selection = ref<EidSelection>({ type: 'ship' })
const element = computed(() => selection.value.type === 'element' ? deck.value.elements.find(item => 'id' in selection.value && item.id === selection.value.id && item.system === system.value) : undefined)
const room = computed(() => deck.value.rooms.find(item => item.id === (element.value?.roomId ?? (selection.value.type === 'room' ? selection.value.id : ''))))
const scopedDecks = computed(() => selection.value.type === 'ship' ? layout.value.decks : [deck.value])
const elementList = computed(() => deck.value.elements.filter(item => item.system === system.value && (!room.value || item.roomId === room.value.id)))
const unbound = computed(() => deck.value.elements.filter(item => item.system === system.value && eidUnbound(deck.value, item)))
const supplyOptions = computed(() => element.value ? eidSupplyOptions(deck.value, element.value) : [])
const supply = computed(() => supplyOptions.value.find(item => item.id === element.value?.supplyId))
const scopedCount = computed(() => scopedDecks.value.reduce((total, item) => total + item.elements.filter(entry => entry.system === system.value).length, 0))
const dirty = computed(() => JSON.stringify(layout.value) !== JSON.stringify(saved.value))
const storageError = ref(false)
const panel = ref<typeof panels[number]['id']>('details')
const measuring = ref<EidMeasure>()
const layers = reactive({ drawing: true, rooms: true, elements: true, connections: true })
const layerMenu = ref(false)
const structureOpen = ref(false)
const structureCollapsed = ref(false)
const toolbarCollapsed = ref(false)
const legendVisible = ref(true)
const searchOpen = ref(false)
const searchText = ref('')
const searchResults = computed(() => {
  const term = searchText.value.trim().toLowerCase()
  if (!term) return []
  return layout.value.decks.flatMap(item => [
    { type: 'deck' as const, deckId: item.id, id: item.id, code: item.code, name: item.name, system: undefined },
    ...item.rooms.map(room => ({ type: 'room' as const, deckId: item.id, id: room.id, code: room.code, name: room.name, system: undefined })),
    ...item.elements.map(entry => ({ type: 'element' as const, deckId: item.id, id: entry.id, code: entry.code, name: entry.name, system: entry.system })),
  ]).filter(item => `${item.code} ${item.name}`.toLowerCase().includes(term)).slice(0, 24)
})
const addOpen = ref(false)
const kinds = computed<EidKind[]>(() => system.value === 'lighting' ? ['light'] : system.value === 'secondary' ? ['box', 'load'] : ['board', 'box', 'load'])
const elementForm = reactive<{ name: string; kind: EidKind; kw: number }>({ name: '', kind: 'load', kw: 1 })
const question = ref('')
const composerModelId = ref('')
const assistantOpen = ref(false)
const chat = ref<ChatTurn[]>([])
const chatInput = ref<HTMLInputElement>()
const chatMessages = ref<HTMLElement>()
const assistantTrigger = ref<HTMLButtonElement>()
const context = computed(() => [selection.value.type === 'ship' ? '全船' : deck.value.name, room.value?.name, element.value?.code, eidSystems[system.value]].filter(Boolean).join(' / '))
const backgroundOpen = ref(false)
const background = ref<{ name: string; entities: DrawingEntity[]; bounds: Bounds }>()
const previewSelection = ref<DrawingEntity[]>([])
const fileInput = ref<HTMLInputElement>()
const fileError = ref('')
const loadingDrawing = ref(false)

function persist(drawing: EidLayout, draft?: EidLayout, editing: EidMode = 'browse') {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ saved: drawing, draft, mode: editing }))
    storageError.value = false
    return true
  } catch {
    storageError.value = true
    return false
  }
}

watch([layout, mode], () => persist(saved.value, dirty.value ? layout.value : undefined, mode.value), { deep: true })

function selectObject(target: EidSelection, targetDeck = deck.value.id) {
  deckId.value = targetDeck
  selection.value = target
  panel.value = 'details'
  structureOpen.value = false
}

function selectSystem(next: EidSystem) {
  if (next === system.value) return
  system.value = next
  if (selection.value.type === 'element') selection.value = { type: 'deck', id: deck.value.id }
  measuring.value = undefined
}

function setMode(next: EidMode) {
  if (next === mode.value) return
  if (dirty.value) {
    ElMessage.info('请先保存布局或放弃修改，再切换模式。')
    return
  }
  mode.value = next
  measuring.value = undefined
}

function toggleMeasure(next: EidMeasure) {
  measuring.value = measuring.value === next ? undefined : next
  if (measuring.value === 'room') layers.rooms = true
}

function selectSearchResult(item: typeof searchResults.value[number]) {
  if (item.system) selectSystem(item.system)
  selectObject({ type: item.type, id: item.id }, item.deckId)
  searchOpen.value = false
}

function saveLayout() {
  const next = copyLayout(layout.value)
  if (dirty.value) next.revision += 1
  if (!persist(next)) return
  saved.value = next
  layout.value = copyLayout(next)
  mode.value = 'browse'
  recordWorkbenchOperation(EID_WORKBENCH_ID, '保存电气布局')
  ElMessage.success('布局已保存')
}

async function discardLayout() {
  if (dirty.value) {
    try {
      await ElMessageBox.confirm('将还原到最近一次保存的布局。', '放弃修改', { type: 'warning', confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' })
    } catch {
      return
    }
  }
  layout.value = copyLayout(saved.value)
  mode.value = 'browse'
  selection.value = { type: 'deck', id: deck.value.id }
}

function moveObject(target: { type: 'room' | 'element'; id: string }, offset: EidPoint) {
  if (target.type === 'room' && mode.value === 'room') {
    const active = deck.value.rooms.find(item => item.id === target.id)
    if (!active) return
    active.x += offset.x
    active.y += offset.y
    for (const item of deck.value.elements.filter(entry => entry.roomId === active.id)) {
      item.x += offset.x
      item.y += offset.y
    }
  } else if (target.type === 'element' && mode.value === 'element') {
    const active = deck.value.elements.find(item => item.id === target.id && item.system === system.value)
    if (!active) return
    active.x += offset.x
    active.y += offset.y
  }
}

function changeName(target: { name: string }, event: Event) {
  const input = event.target as HTMLInputElement
  target.name = input.value.trim() || target.name
  input.value = target.name
}

function changePower(target: EidElement, event: Event) {
  const input = event.target as HTMLInputElement
  if (Number.isFinite(input.valueAsNumber) && input.valueAsNumber >= 0 && input.valueAsNumber <= 10000) target.kw = input.valueAsNumber
  input.value = String(target.kw)
}

function changeSupply(target: EidElement, value: string) {
  if (mode.value !== 'element' || (value && !eidSupplyOptions(deck.value, target).some(item => item.id === value))) return
  target.supplyId = value
}

function openAddElement() {
  elementForm.name = ''
  elementForm.kind = system.value === 'lighting' ? 'light' : 'load'
  elementForm.kw = system.value === 'lighting' ? .04 : 1
  addOpen.value = true
}

function addElement() {
  const activeRoom = room.value
  const name = elementForm.name.trim()
  if (!activeRoom || mode.value !== 'element' || !name || !Number.isFinite(elementForm.kw) || elementForm.kw < 0 || elementForm.kw > 10000) return
  const existing = deck.value.elements.filter(item => item.roomId === activeRoom.id && item.system === system.value).length
  const prefix = { board: 'MSB', box: 'DB', load: 'EQ', light: 'L' }[elementForm.kind]
  let serial = deck.value.elements.length + 1
  while (deck.value.elements.some(item => item.code === `${prefix}-${deck.value.code}-${serial}`)) serial += 1
  const item: EidElement = {
    id: makeId('eid-element'), code: `${prefix}-${deck.value.code}-${serial}`, name, kind: elementForm.kind, system: system.value,
    roomId: activeRoom.id, kw: elementForm.kw, supplyId: '',
    x: activeRoom.x + activeRoom.width * (.32 + (existing % 3) * .22), y: activeRoom.y + activeRoom.height * (existing % 6 >= 3 ? .8 : .61),
  }
  deck.value.elements.push(item)
  selectObject({ type: 'element', id: item.id })
  addOpen.value = false
}

function scrollChat() {
  if (chatMessages.value) chatMessages.value.scrollTop = chatMessages.value.scrollHeight
}

async function openAssistant() {
  assistantOpen.value = true
  await nextTick()
  scrollChat()
  chatInput.value?.focus({ preventScroll: true })
}

async function closeAssistant() {
  assistantOpen.value = false
  await nextTick()
  assistantTrigger.value?.focus({ preventScroll: true })
}

async function addChat(turn: Omit<ChatTurn, 'id'>) {
  chat.value.push({ ...turn, id: makeId('eid-chat') })
  question.value = ''
  await nextTick()
  scrollChat()
  chatInput.value?.focus({ preventScroll: true })
}

function inspect(topic: CheckTopic, text: string = checkTopics[topic], model?: ComposerModel) {
  const roomScope = selection.value.type === 'room' ? room.value : undefined
  const checkSystem = topic === 'coverage' ? 'lighting' : system.value
  const items = runEidCheck(topic, scopedDecks.value, checkSystem, roomScope?.id)
  void addChat({
    question: text, topic, system: checkSystem, items, model,
    scope: [selection.value.type === 'ship' ? '全船' : deck.value.name, roomScope?.name, eidSystems[checkSystem]].filter(Boolean).join(' / '),
    answer: items.length ? `${checkTopics[topic]}发现 ${items.length} 项。点击问题可定位到对应对象。` : `${checkTopics[topic]}已完成，当前范围内未发现问题。`,
  })
  recordWorkbenchOperation(EID_WORKBENCH_ID, checkTopics[topic])
}

function ask() {
  const text = question.value.trim()
  if (!text) return
  const model = platform.resolveComposerModel(assistant.value, composerModelId.value)
  const previous = [...chat.value].reverse().find(turn => turn.topic)?.topic
  if (/绑定|未接|供电/.test(text)) inspect('binding', text, model)
  else if (/负载|功率|容量/.test(text)) inspect('capacity', text, model)
  else if (/照明|灯具|照度/.test(text)) inspect('coverage', text, model)
  else if (/配电/.test(text)) inspect('binding', text, model)
  else if (previous && /再查|再看|详细|还有|继续/.test(text)) inspect(previous, text, model)
  else void addChat({ question: text, answer: '可以检查配电绑定、负载容量或灯具布置。请选择甲板或舱室，再描述要检查的内容。', scope: context.value, system: system.value, items: [], model })
}

function locateFinding(finding: EidFinding, targetSystem: EidSystem) {
  const targetDeck = layout.value.decks.find(item => item.id === finding.deckId)
  if (!(finding.type === 'room' ? targetDeck?.rooms : targetDeck?.elements)?.some(item => item.id === finding.id)) {
    ElMessage.info('当前布局中找不到该对象。')
    return
  }
  selectSystem(targetSystem)
  selectObject({ type: finding.type, id: finding.id }, finding.deckId)
  void closeAssistant()
}

async function loadDrawing(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  fileError.value = ''
  if (!/\.dxf$/i.test(file.name) || file.size > 4_000_000) {
    fileError.value = '请选择 4 MB 以内的 ASCII DXF 文件。'
    return
  }
  loadingDrawing.value = true
  try {
    const { entities, bounds } = parseDrawing(await file.text())
    background.value = { name: file.name, entities, bounds }
    previewSelection.value = []
  } catch (error) {
    fileError.value = error instanceof Error ? error.message : '未读取到可预览的 DXF 图元。'
  } finally {
    loadingDrawing.value = false
  }
}

function exportList() {
  const rows = [['甲板', '舱室', '系统', '编号', '名称', '类别', '功率或容量 kW', '上级配电']]
  for (const currentDeck of scopedDecks.value) {
    for (const item of currentDeck.elements.filter(entry => entry.system === system.value)) {
      rows.push([currentDeck.name, currentDeck.rooms.find(entry => entry.id === item.roomId)?.name ?? '', eidSystems[item.system], item.code, item.name,
        eidKinds[item.kind], String(item.kw), eidSupplyOptions(currentDeck, item).find(entry => entry.id === item.supplyId)?.code ?? (eidRequiresSupply(item) ? '待绑定' : '')])
    }
  }
  const csvCell = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`
  const url = URL.createObjectURL(new Blob(['\ufeff', rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `海研07-${selection.value.type === 'ship' ? '全船' : deck.value.code}-${eidSystems[system.value]}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  recordWorkbenchOperation(EID_WORKBENCH_ID, '导出电气元件清单')
}
</script>

<template>
  <div class="eid-workbench" @keydown.esc="assistantOpen && closeAssistant()">
    <header class="eid-project-bar">
      <div class="eid-project">
        <span class="eid-project-icon"><Ship :size="20" aria-hidden="true" /></span>
        <div><h1>{{ pageTitle }}</h1><small>海研 07 · EL-0701 · A.{{ layout.revision }}</small></div>
      </div>
      <div class="eid-project-actions">
        <button class="eid-button eid-icon-button" type="button" aria-label="搜索图纸对象" title="搜索图纸对象" @click="searchText = ''; searchOpen = true"><Search :size="17" aria-hidden="true" /></button>
        <nav class="eid-systems" aria-label="电气系统">
          <button v-for="item in systems" :key="item.id" :aria-current="system === item.id ? 'page' : undefined" type="button" @click="selectSystem(item.id)">
            <component :is="item.icon" :size="15" aria-hidden="true" />{{ eidSystems[item.id] }}
          </button>
        </nav>
      </div>
    </header>
    <div class="eid-body">
      <p v-if="storageError" class="eid-storage-error" role="alert">浏览器无法保存布局。请保留当前页面后重试。</p>
      <div class="eid-workspace" :class="{ 'eid-tree-collapsed': structureCollapsed }">
        <button type="button" class="eid-button eid-toggle-tree" :aria-expanded="structureOpen" aria-controls="eid-structure" @click="structureOpen = !structureOpen"><Layers :size="16" aria-hidden="true" />{{ structureOpen ? '收起结构树' : '展开结构树' }}<ChevronDown :size="15" aria-hidden="true" /></button>
        <aside id="eid-structure" class="eid-tree" :class="{ 'eid-tree-open': structureOpen }" aria-label="结构树">
          <header class="eid-tree-head">
            <button type="button" class="eid-button eid-open-drawing" @click="backgroundOpen = true"><FileUp :size="16" aria-hidden="true" />底图预览</button>
            <button type="button" class="eid-button eid-icon-button eid-collapse-tree" :aria-label="structureCollapsed ? '展开左侧结构树' : '收起左侧结构树'" :title="structureCollapsed ? '展开左侧结构树' : '收起左侧结构树'" aria-controls="eid-tree-content" :aria-expanded="!structureCollapsed" @click="structureCollapsed = !structureCollapsed">
              <component :is="structureCollapsed ? PanelLeftOpen : PanelLeftClose" :size="17" aria-hidden="true" />
            </button>
          </header>
          <div id="eid-tree-content" class="eid-tree-content">
            <button type="button" class="eid-tree-row eid-ship-row" :aria-pressed="selection.type === 'ship'" @click="selectObject({ type: 'ship' })"><Ship :size="15" aria-hidden="true" /><strong>全船</strong><small>{{ layout.decks.length }} 甲板</small></button>
            <div v-for="item in layout.decks" :key="item.id" class="eid-tree-group">
              <button type="button" class="eid-tree-row eid-deck-row" :aria-expanded="item.id === deck.id" :aria-pressed="selection.type === 'deck' && item.id === deck.id" @click="selectObject({ type: 'deck', id: item.id }, item.id)">
                <ChevronDown :size="14" aria-hidden="true" /><strong>{{ item.name }}</strong><small>{{ item.code }}</small>
              </button>
              <div v-if="item.id === deck.id" class="eid-tree-rooms">
                <button v-for="cabin in item.rooms" :key="cabin.id" type="button" class="eid-tree-row eid-room-row" :aria-pressed="room?.id === cabin.id" @click="selectObject({ type: 'room', id: cabin.id }, item.id)">
                  <SquareDashed :size="14" aria-hidden="true" /><span>{{ cabin.name }}</span><small>{{ cabin.code.slice(-2) }}</small>
                </button>
              </div>
            </div>
          </div>
        </aside>

        <section class="eid-plan" aria-label="电气布置画布">
          <header class="eid-plan-header" aria-label="画布工具栏" :class="{ 'eid-toolbar-collapsed': toolbarCollapsed }">
            <div v-if="!toolbarCollapsed" id="eid-toolbar-tools" class="eid-ribbon">
              <div class="eid-edit-controls" role="group" aria-label="画布模式">
                <div class="eid-mode">
                  <button type="button" :aria-pressed="mode === 'room'" @click="setMode(mode === 'room' ? 'browse' : 'room')"><SquareDashed :size="15" aria-hidden="true" />{{ eidModes.room }}</button>
                  <button type="button" :aria-pressed="mode === 'element'" @click="setMode(mode === 'element' ? 'browse' : 'element')"><Box :size="15" aria-hidden="true" />{{ eidModes.element }}</button>
                </div>
                <button class="eid-tool" type="button" :disabled="mode === 'browse'" @click="saveLayout"><Save :size="18" aria-hidden="true" />保存<span class="eid-sr-only">布局</span></button>
                <button v-if="mode !== 'browse'" class="eid-tool" type="button" @click="discardLayout"><X :size="17" aria-hidden="true" />放弃<span class="eid-sr-only">修改</span></button>
                <span v-if="dirty" class="eid-pill eid-warning">未保存</span>
              </div>
              <div class="eid-tools" role="group" aria-label="画布操作">
                <button class="eid-tool" type="button" :aria-pressed="measuring === 'point'" @click="toggleMeasure('point')"><Ruler :size="19" aria-hidden="true" />测量点距</button>
                <button class="eid-tool" type="button" :aria-pressed="measuring === 'room'" @click="toggleMeasure('room')"><SquareDashed :size="19" aria-hidden="true" />舱室间测距</button>
                <button class="eid-tool" type="button" :aria-expanded="layerMenu" aria-controls="eid-layers" @click="layerMenu = !layerMenu"><Layers :size="19" aria-hidden="true" />图层设置</button>
                <button class="eid-tool" type="button" :aria-pressed="legendVisible" @click="legendVisible = !legendVisible"><BookOpen :size="19" aria-hidden="true" />显示图例</button>
                <button class="eid-tool" type="button" @click="exportList"><Download :size="18" aria-hidden="true" />导出清单</button>
                <div v-if="layerMenu" id="eid-layers" class="eid-layer-menu">
                  <label v-for="(label, id) in layerOptions" :key="id"><input v-model="layers[id]" type="checkbox" />{{ label }}</label>
                </div>
              </div>
            </div>
            <h2 v-else>画布工具</h2>
            <button class="eid-tool eid-ribbon-toggle" type="button" aria-controls="eid-toolbar-tools" :aria-expanded="!toolbarCollapsed" :aria-label="toolbarCollapsed ? '展开工具栏' : '收起工具栏'" :title="toolbarCollapsed ? '展开工具栏' : '收起工具栏'" @click="toolbarCollapsed = !toolbarCollapsed; layerMenu = false"><ChevronDown :size="16" aria-hidden="true" /></button>
          </header>
          <EidDeckCanvas :deck="deck" :system="system" :mode="mode" :selection="selection" :layers="layers" :measuring="measuring" @select="selectObject($event)" @move="moveObject">
            <div class="eid-drawing-scope"><span class="eid-deck-code">{{ deck.code }}</span><span>{{ deck.name }}</span></div>
            <div v-if="legendVisible" class="eid-legend"><span><i></i>舱室</span><span><i></i>电气元件</span><span><i></i>待绑定</span></div>
          </EidDeckCanvas>
        </section>

        <aside class="eid-inspector" aria-label="对象详情">
          <nav class="eid-panel-tabs" aria-label="设计侧栏">
            <button v-for="item in panels" :key="item.id" type="button" :aria-current="panel === item.id ? 'page' : undefined" @click="panel = item.id"><component :is="item.icon" :size="15" aria-hidden="true" />{{ item.label }}<small v-if="item.id === 'unbound' && unbound.length">{{ unbound.length }}</small></button>
          </nav>
          <div v-if="panel === 'details'" class="eid-breadcrumb" aria-label="当前对象路径">
            <button type="button" @click="selectObject({ type: 'ship' })">全船</button>
            <template v-if="selection.type !== 'ship'"><span>/</span><button type="button" @click="selectObject({ type: 'deck', id: deck.id })">{{ deck.name }}</button></template>
            <template v-if="room"><span>/</span><button type="button" @click="selectObject({ type: 'room', id: room.id })">{{ room.name }}</button></template>
            <template v-if="element"><span>/</span><span>{{ element.code }}</span></template>
          </div>
          <div v-if="panel === 'details'" class="eid-inspector-body">
            <div class="eid-object-title"><span>{{ element?.code ?? room?.code ?? (selection.type === 'ship' ? 'EL-0701' : deck.code) }}</span><h2>{{ element?.name ?? room?.name ?? (selection.type === 'ship' ? '全船' : deck.name) }}</h2><small>{{ element ? eidKinds[element.kind] : room ? '舱室' : eidSystems[system] }}</small></div>
            <template v-if="element">
              <dl class="eid-facts"><dt>安装位置</dt><dd>{{ room?.name ?? '未分配' }}</dd><dt>{{ element.kind === 'board' || element.kind === 'box' ? '容量' : '额定功率' }}</dt><dd>{{ element.kw }} kW</dd><template v-if="eidRequiresSupply(element)"><dt>上级配电</dt><dd :class="{ 'eid-warning-text': !supply }">{{ supply?.code ?? '待绑定' }}</dd></template></dl>
              <div v-if="mode === 'element'" class="eid-fields">
                <label>元件名称<input class="eid-input" :value="element.name" maxlength="60" @change="changeName(element, $event)" /></label>
                <label>功率或容量 (kW)<input class="eid-input" type="number" min="0" max="10000" step=".01" :value="element.kw" @change="changePower(element, $event)" /></label>
                <label v-if="eidRequiresSupply(element)">绑定供电设备<select class="eid-input" :value="element.supplyId" @change="changeSupply(element, ($event.target as HTMLSelectElement).value)"><option value="">待绑定</option><option v-for="item in supplyOptions" :key="item.id" :value="item.id">{{ item.code }} · {{ item.name }}</option></select></label>
              </div>
              <button v-else-if="mode === 'browse' && eidRequiresSupply(element)" class="eid-button" type="button" @click="setMode('element')"><Cable :size="15" aria-hidden="true" />编辑配电</button>
            </template>
            <template v-else>
              <dl v-if="room" class="eid-facts"><dt>所属甲板</dt><dd>{{ deck.name }}</dd><dt>舱室面积</dt><dd>{{ eidRoomArea(room).toFixed(1) }} m²</dd><dt>当前系统元件</dt><dd>{{ elementList.length }}</dd></dl>
              <dl v-else class="eid-facts"><dt>{{ selection.type === 'ship' ? '甲板数' : '甲板编号' }}</dt><dd>{{ selection.type === 'ship' ? layout.decks.length : deck.code }}</dd><dt>舱室数</dt><dd>{{ scopedDecks.reduce((sum, item) => sum + item.rooms.length, 0) }}</dd><dt>当前系统元件</dt><dd>{{ scopedCount }}</dd></dl>
              <div v-if="room && mode === 'room'" class="eid-fields"><label>舱室名称<input class="eid-input" :value="room.name" maxlength="60" @change="changeName(room, $event)" /></label></div>
              <div v-if="selection.type !== 'ship'" class="eid-inspector-section">
                <div class="eid-section-heading"><h3>元件清单</h3><button v-if="room && mode === 'element'" type="button" class="eid-button" @click="openAddElement"><Plus :size="14" aria-hidden="true" />{{ system === 'lighting' ? '添加灯具' : '添加元件' }}</button></div>
                <button v-for="item in elementList" :key="item.id" type="button" class="eid-object-row" @click="selectObject({ type: 'element', id: item.id })"><Box :size="15" aria-hidden="true" /><span><strong>{{ item.name }}</strong><small>{{ item.code }} · {{ eidKinds[item.kind] }}</small></span><ArrowRight :size="15" aria-hidden="true" /></button>
                <p v-if="!elementList.length" class="eid-muted">当前范围暂无元件。</p>
              </div>
            </template>
          </div>
          <div v-else class="eid-inspector-body">
            <h2>{{ deck.name }}待绑定元件</h2><p class="eid-muted">{{ eidSystems[system] }} · {{ unbound.length }} 项</p>
            <button v-for="item in unbound" :key="item.id" type="button" class="eid-object-row" @click="selectObject({ type: 'element', id: item.id })"><CircleAlert :size="16" aria-hidden="true" /><span><strong>{{ item.name }}</strong><small>{{ item.code }}</small></span><LocateFixed :size="15" aria-hidden="true" /></button>
            <p v-if="!unbound.length" class="eid-muted">当前甲板没有待绑定元件。</p>
          </div>
        </aside>
      </div>
    </div>

    <button v-if="!assistantOpen" ref="assistantTrigger" class="eid-assistant-trigger" type="button" aria-label="打开机器人助手" title="机器人助手" @click="openAssistant"><Bot :size="23" aria-hidden="true" /></button>
    <section v-else class="eid-assistant-window" role="dialog" aria-labelledby="eid-assistant-title">
      <header><div><Bot :size="19" aria-hidden="true" /><h2 id="eid-assistant-title">机器人助手</h2></div><button type="button" class="eid-button eid-icon-button" aria-label="关闭机器人助手" title="关闭" @click="closeAssistant"><X :size="17" aria-hidden="true" /></button></header>
      <div class="eid-assistant-context"><p class="eid-muted">{{ context }}</p><WorkbenchAssistantSelect fallback-label="电气设计助理" /></div>
      <div ref="chatMessages" class="eid-chat" role="log" aria-label="机器人助手对话" aria-live="polite">
        <p v-if="!chat.length" class="eid-chat-empty">可以询问当前图纸中的配电绑定、负载容量和灯具布置。</p>
        <div v-for="turn in chat" :key="turn.id" class="eid-chat-turn">
          <p class="eid-chat-user">{{ turn.question }}</p>
          <div class="eid-chat-answer"><small>{{ turn.scope }}<span v-if="turn.model" class="eid-chat-model"> · {{ turn.model.name }}</span></small><p>{{ turn.answer }}</p>
            <button v-for="finding in turn.items" :key="finding.id" type="button" class="eid-object-row" @click="locateFinding(finding, turn.system)"><CircleAlert :size="15" aria-hidden="true" /><span><strong>{{ finding.title }}</strong><small>{{ finding.detail }}</small></span><LocateFixed :size="14" aria-hidden="true" /></button>
          </div>
        </div>
      </div>
      <div class="eid-assistant-composer">
        <div class="eid-quick-checks"><button v-for="(label, id) in checkTopics" :key="id" type="button" class="eid-button" @click="inspect(id)">{{ label }}</button></div>
        <form class="eid-question" @submit.prevent="ask">
          <input ref="chatInput" v-model="question" aria-label="向机器人助手提问" maxlength="160" placeholder="询问当前图纸…" />
          <div class="eid-question-actions">
            <ComposerModelSelect v-model="composerModelId" :assistant="assistant" />
            <button type="submit" :disabled="!question.trim()" aria-label="发送设计问题"><Send :size="16" aria-hidden="true" /></button>
          </div>
        </form>
      </div>
    </section>

    <el-dialog v-model="searchOpen" title="搜索图纸对象" width="min(480px, 94vw)" append-to-body>
      <div class="eid-search-results">
        <input v-model="searchText" class="eid-input" aria-label="输入甲板、舱室或元件" placeholder="输入甲板、舱室或元件名称和编号" />
        <button v-for="item in searchResults" :key="`${item.type}-${item.id}`" type="button" class="eid-object-row" @click="selectSearchResult(item)"><Search :size="15" aria-hidden="true" /><span><strong>{{ item.name }}</strong><small>{{ item.code }}{{ item.system ? ` · ${eidSystems[item.system]}` : '' }}</small></span><LocateFixed :size="15" aria-hidden="true" /></button>
        <p v-if="searchText.trim() && !searchResults.length" class="eid-muted">没有匹配的图纸对象。</p>
      </div>
    </el-dialog>

    <el-dialog v-model="addOpen" title="新增电气元件" width="min(440px, 94vw)" append-to-body>
      <form class="eid-fields" @submit.prevent="addElement">
        <label>元件类别<select v-model="elementForm.kind" class="eid-input"><option v-for="kind in kinds" :key="kind" :value="kind">{{ eidKinds[kind] }}</option></select></label>
        <label>名称<input v-model="elementForm.name" class="eid-input" required maxlength="60" /></label>
        <label>功率或容量 (kW)<input v-model.number="elementForm.kw" class="eid-input" type="number" required min="0" max="10000" step=".01" /></label>
        <div class="eid-dialog-actions"><button class="eid-button" type="button" @click="addOpen = false">取消</button><button class="eid-button eid-primary" type="submit" :disabled="!elementForm.name.trim()">添加</button></div>
      </form>
    </el-dialog>
    <el-dialog v-model="backgroundOpen" title="底图预览" width="min(780px, 94vw)" append-to-body>
      <div class="eid-drawing-dialog">
        <div class="eid-dialog-toolbar"><input ref="fileInput" type="file" accept=".dxf" hidden @change="loadDrawing" /><button class="eid-button eid-primary" type="button" :disabled="loadingDrawing" @click="fileInput?.click()"><FileUp :size="16" aria-hidden="true" />选择 DXF</button><span>{{ background?.name ?? '在浏览器中查看本地 ASCII DXF' }}</span></div>
        <p v-if="fileError" role="alert" class="eid-warning-text">{{ fileError }}</p>
        <EtDrawingCanvas v-if="background" :drawing="background" :selection="previewSelection" :loading="loadingDrawing" preview-only @select="previewSelection = $event" />
      </div>
    </el-dialog>
  </div>
</template>

<style src="./eid-workbench.css"></style>
