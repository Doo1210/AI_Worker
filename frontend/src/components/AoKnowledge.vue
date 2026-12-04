<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowDownLeft, ArrowUp, AtSign, BookOpen, Check, ChevronRight, Copy, FileText, History, MessageCircle, Plus, RefreshCw, Search, Sparkles } from 'lucide-vue-next'
import { ElMessage } from 'element-plus'
import ComposerModelSelect from '@/components/ComposerModelSelect.vue'
import { answerAoKnowledge, aoKnowledgeModes, aoKnowledgePrompts, aoKnowledgeSources, type AoKnowledgeConversation, type AoKnowledgeMode } from '@/stores/aoKnowledge'
import type { AoDocument, AoOperation, AoReference } from '@/stores/aoWorkbench'
import { makeId, usePlatformStore } from '@/stores/platform'
import { AO_WORKBENCH_ID } from '@/stores/workbenchScenarios'
import { useWorkbenchAssistant } from '@/workbenchAssistant'
import { recordWorkbenchOperation } from '@/workbenchUsage'

const props = defineProps<{ userId: string; document: AoDocument; operation?: AoOperation; startWithAo?: boolean }>()
const emit = defineEmits<{ preview: [reference: AoReference] }>()
const platform = usePlatformStore()
const { assistant } = useWorkbenchAssistant()
const storageKey = `ai-worker-ao-knowledge:${props.userId}`
const storeError = ref(false)
const modeDescriptions: Record<AoKnowledgeMode, string> = {
  quick: '直接给出与问题相关的工艺要点。',
  reasoning: '补充核对要点和可执行的检查项。',
  wiki: '查阅资料中的相关原文。',
}

function loadHistory(): { conversations: AoKnowledgeConversation[]; activeId?: string } {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (Array.isArray(stored?.conversations)) {
      return { ...stored, conversations: stored.conversations.filter((item: AoKnowledgeConversation) => item?.id && Array.isArray(item.turns)) }
    }
  } catch {
    // History is optional when browser storage is unavailable.
  }
  const examples = ['AO 工序正文应包含哪些内容？', '装配检验记录需要哪些字段？', '符合性审核和规范性审核有什么区别？']
  return {
    conversations: examples.map((question, index) => ({
      id: `ao-knowledge-example-${index}`,
      title: question,
      turns: [{ id: `ao-reply-example-${index}`, question, mode: 'quick', ...answerAoKnowledge(question, { mode: 'quick', sources: aoKnowledgeSources() }) }],
    })),
  }
}

const saved = loadHistory()
const conversations = ref(saved.conversations)
const activeId = ref(props.startWithAo ? '' : saved.activeId ?? '')
const activeConversation = computed(() => conversations.value.find(item => item.id === activeId.value))
const draftModelId = ref('')
const composerModelId = computed({
  get: () => activeConversation.value ? activeConversation.value.modelId ?? '' : draftModelId.value,
  set: (id: string) => {
    if (activeConversation.value) activeConversation.value.modelId = id || undefined
    else draftModelId.value = id
  },
})
const question = ref('')
const mode = ref<AoKnowledgeMode>(activeConversation.value?.turns.at(-1)?.mode ?? 'quick')
const withAo = ref(!!props.startWithAo || activeConversation.value?.turns.at(-1)?.context === props.document.id)
const scope = ref('')
const sources = computed(() => aoKnowledgeSources(withAo.value ? props.document.drawing : undefined))
const sourceKinds = computed(() => [...new Set(sources.value.map(item => item.kind))])
const filteredSources = computed(() => sources.value.filter(item => !scope.value || item.kind === scope.value))
const libraryOpen = ref(false)
const agentsOpen = ref(false)
const librarySearch = ref('')
const libraryResults = computed(() => {
  const query = librarySearch.value.trim().toLowerCase()
  return sources.value.filter(item => `${item.id} ${item.kind} ${item.title} ${item.section}`.toLowerCase().includes(query))
})
const historyOpen = ref(false)
const historySearch = ref('')
const searchOpen = ref(false)
const historyInput = ref<HTMLInputElement>()
const visibleConversations = computed(() => {
  const query = historySearch.value.trim().toLowerCase()
  return conversations.value.filter(item => item.title.toLowerCase().includes(query))
})
const promptIndex = ref(0)
const promptList = computed(() => aoKnowledgePrompts[promptIndex.value] ?? aoKnowledgePrompts[0])
const messages = ref<HTMLElement>()
const composer = ref<HTMLTextAreaElement>()
const copiedId = ref('')

function scrollMessages() {
  if (messages.value) messages.value.scrollTop = messages.value.scrollHeight
}

onMounted(scrollMessages)

watch(sourceKinds, kinds => {
  if (scope.value && !kinds.includes(scope.value)) scope.value = ''
})

watch([conversations, activeId], () => {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ conversations: conversations.value, activeId: activeId.value }))
    storeError.value = false
  } catch {
    storeError.value = true
  }
}, { deep: true })

async function selectConversation(item?: AoKnowledgeConversation) {
  activeId.value = item?.id ?? ''
  draftModelId.value = ''
  if (item) {
    const last = item.turns.at(-1)
    mode.value = last?.mode ?? 'quick'
    withAo.value = last?.context === props.document.id
  }
  question.value = ''
  copiedId.value = ''
  historyOpen.value = false
  await nextTick()
  scrollMessages()
  if (!item) composer.value?.focus()
}

function choosePrompt(text: string) {
  question.value = text
  composer.value?.focus()
}

async function sendQuestion() {
  const text = question.value.trim()
  if (!text) return
  const current = activeConversation.value
  const result = answerAoKnowledge(text, {
    mode: mode.value,
    sources: filteredSources.value,
    document: withAo.value ? props.document : undefined,
    operation: withAo.value ? props.operation : undefined,
    previous: current?.turns.at(-1),
  })
  const model = platform.resolveComposerModel(assistant.value, composerModelId.value)
  const turn = { id: makeId('ao-answer'), question: text, mode: mode.value, model, ...result }
  if (current) {
    current.turns.push(turn)
    const index = conversations.value.indexOf(current)
    if (index > 0) conversations.value.unshift(...conversations.value.splice(index, 1))
  } else {
    const id = makeId('ao-knowledge')
    conversations.value.unshift({ id, title: text, modelId: draftModelId.value || undefined, turns: [turn] })
    activeId.value = id
    draftModelId.value = ''
  }
  question.value = ''
  recordWorkbenchOperation(AO_WORKBENCH_ID, '工艺知识问答')
  await nextTick()
  scrollMessages()
  composer.value?.focus({ preventScroll: true })
}

function submitOnEnter(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void sendQuestion()
}

function openLibrary() {
  librarySearch.value = ''
  libraryOpen.value = true
}

async function toggleSearch() {
  searchOpen.value = !searchOpen.value
  if (!searchOpen.value) { historySearch.value = ''; return }
  await nextTick()
  historyInput.value?.focus()
}

function chooseAgent(value: AoKnowledgeMode) {
  mode.value = value
  agentsOpen.value = false
}

async function copyAnswer(id: string, text: string, checks: string[]) {
  try {
    await navigator.clipboard.writeText([text, ...checks].join('\n'))
    copiedId.value = id
  } catch {
    ElMessage.warning('无法使用剪贴板，可选中文本后复制')
  }
}
</script>

<template>
  <div class="page-body ao-knowledge-page">
    <p v-if="storeError" class="ao-storage-error" role="alert">浏览器无法保存会话，刷新后可能丢失本次对话。</p>
    <div class="ao-card ao-chat">
      <div class="ao-chat-mobile-controls">
        <button class="ao-button" type="button" aria-controls="ao-chat-history" :aria-expanded="historyOpen" @click="historyOpen = !historyOpen"><History :size="16" aria-hidden="true" />问答导航</button>
        <button class="ao-button" type="button" @click="selectConversation()"><Plus :size="16" aria-hidden="true" />新对话</button>
      </div>
      <aside id="ao-chat-history" class="ao-chat-history" :class="{ 'ao-chat-history-open': historyOpen }" aria-label="历史会话">
        <div class="ao-chat-sidebar-title"><strong>工艺知识助理</strong><button class="ao-icon" type="button" aria-label="搜索历史会话" aria-controls="ao-chat-history-search" :aria-expanded="searchOpen" @click="toggleSearch"><Search :size="17" aria-hidden="true" /></button></div>
        <nav class="ao-chat-nav" aria-label="问答工具">
          <button class="ao-chat-new" type="button" :aria-current="!activeConversation ? 'page' : undefined" @click="selectConversation()"><Plus :size="17" aria-hidden="true" />新对话</button>
          <button type="button" @click="openLibrary"><BookOpen :size="17" aria-hidden="true" />知识库</button>
          <button type="button" @click="agentsOpen = true"><Sparkles :size="17" aria-hidden="true" />智能体</button>
        </nav>
        <h3>历史会话</h3>
        <input v-if="searchOpen" id="ao-chat-history-search" ref="historyInput" v-model="historySearch" class="ao-input" aria-label="搜索历史会话" placeholder="搜索对话标题" />
        <div v-if="visibleConversations.length" class="ao-chat-history-list">
          <button v-for="item in visibleConversations" :key="item.id" type="button" :aria-current="item.id === activeId ? 'true' : undefined" :title="item.title" @click="selectConversation(item)">
            <MessageCircle :size="15" aria-hidden="true" /><span>{{ item.title }}</span>
          </button>
        </div>
        <p v-else class="ao-muted">{{ conversations.length ? '没有匹配的会话。' : '暂无历史会话' }}</p>
      </aside>
      <section class="ao-chat-main" :class="{ 'ao-chat-is-new': !activeConversation }" aria-label="工艺知识问答">
        <header v-if="activeConversation" class="ao-chat-header">
          <MessageCircle :size="17" aria-hidden="true" /><h2>{{ activeConversation.title }}</h2>
        </header>
        <div v-if="activeConversation" ref="messages" class="ao-chat-messages" role="log" aria-label="问答消息" aria-live="polite">
          <div v-for="turn in activeConversation.turns" :key="turn.id" class="ao-chat-turn">
            <p class="ao-chat-user">{{ turn.question }}</p>
            <div class="ao-chat-reply">
              <div class="ao-chat-avatar"><MessageCircle :size="16" aria-hidden="true" /></div>
              <div class="ao-chat-answer">
                <div class="ao-chat-byline"><strong>工艺知识助理</strong><small>{{ aoKnowledgeModes[turn.mode] }}</small><small v-if="turn.model" class="ao-chat-model">{{ turn.model.name }}</small><span v-if="turn.context" class="ao-badge">{{ turn.context }}</span></div>
                <p>{{ turn.text }}</p>
                <ul v-if="turn.checks.length"><li v-for="check in turn.checks" :key="check">{{ check }}</li></ul>
                <button v-if="turn.source" class="ao-chat-citation" type="button" @click="emit('preview', turn.source)"><FileText :size="15" aria-hidden="true" /><span><strong>{{ turn.source.title }}</strong><small>{{ turn.source.id }} · {{ turn.source.section }}</small></span><ChevronRight :size="15" aria-hidden="true" /></button>
                <button class="ao-icon" type="button" :aria-label="copiedId === turn.id ? '已复制回答' : '复制回答'" :title="copiedId === turn.id ? '已复制' : '复制回答'" @click="copyAnswer(turn.id, turn.text, turn.checks)"><component :is="copiedId === turn.id ? Check : Copy" :size="15" aria-hidden="true" /></button>
              </div>
            </div>
          </div>
        </div>
        <section v-else class="ao-chat-start" aria-labelledby="ao-chat-welcome-title">
          <h2 id="ao-chat-welcome-title">你想查哪项工艺知识？</h2>
          <div class="ao-chat-suggestions-head"><h3>你可以这样问</h3><button type="button" class="ao-icon" aria-label="换一批推荐问题" title="换一批" @click="promptIndex = (promptIndex + 1) % aoKnowledgePrompts.length"><RefreshCw :size="15" aria-hidden="true" /></button></div>
          <div class="ao-chat-prompts">
            <button v-for="prompt in promptList" :key="prompt" type="button" @click="choosePrompt(prompt)"><span>{{ prompt }}</span><ArrowDownLeft :size="14" aria-hidden="true" /></button>
          </div>
        </section>
        <form class="ao-chat-compose" @submit.prevent="sendQuestion">
          <textarea ref="composer" v-model="question" rows="3" maxlength="600" aria-label="输入工艺问题" :placeholder="activeConversation ? '输入追问…' : '输入问题或描述任务…'" @keydown.enter="submitOnEnter"></textarea>
          <div class="ao-chat-compose-actions">
            <label class="ao-chat-select"><Sparkles :size="14" aria-hidden="true" /><select v-model="mode" aria-label="问答模式"><option v-for="(label, id) in aoKnowledgeModes" :key="id" :value="id">{{ label }}</option></select></label>
            <button class="ao-icon ao-chat-context" type="button" aria-label="带入当前 AO" :aria-pressed="withAo" :title="withAo ? '移除当前 AO' : '带入当前 AO'" @click="withAo = !withAo"><AtSign :size="17" aria-hidden="true" /></button>
            <label class="ao-chat-select"><BookOpen :size="14" aria-hidden="true" /><select v-model="scope" aria-label="知识库范围"><option value="">全部资料</option><option v-for="kind in sourceKinds" :key="kind" :value="kind">{{ kind }}</option></select></label>
            <ComposerModelSelect v-model="composerModelId" :assistant="assistant" />
            <button class="ao-chat-send" type="submit" :disabled="!question.trim()" aria-label="发送" title="发送"><ArrowUp :size="18" aria-hidden="true" /></button>
          </div>
          <div v-if="withAo" class="ao-chat-context-name">{{ document.id }} · {{ document.title }}</div>
        </form>
      </section>
    </div>
    <el-dialog v-model="libraryOpen" title="工艺知识库" width="min(520px, 94vw)" append-to-body>
      <div class="ao-dialog-content">
        <input v-model="librarySearch" class="ao-input" placeholder="按文件编号、名称或类别查找" aria-label="搜索工艺知识库" />
        <div class="ao-file-list">
          <button v-for="item in libraryResults" :key="item.id" type="button" class="ao-file" @click="libraryOpen = false; emit('preview', item)">
            <FileText :size="18" aria-hidden="true" /><span><strong>{{ item.title }}</strong><small>{{ item.kind }} · {{ item.id }}</small></span><ChevronRight :size="16" aria-hidden="true" />
          </button>
          <p v-if="!libraryResults.length" class="ao-muted">没有匹配的资料。</p>
        </div>
      </div>
    </el-dialog>
    <el-dialog v-model="agentsOpen" title="选择智能体" width="min(440px, 94vw)" append-to-body>
      <div class="ao-file-list"><button v-for="(label, id) in aoKnowledgeModes" :key="id" class="ao-file" type="button" :aria-current="mode === id ? 'true' : undefined" @click="chooseAgent(id)">
        <Sparkles :size="16" aria-hidden="true" /><span><strong>{{ label }}</strong><small>{{ modeDescriptions[id] }}</small></span><Check v-if="mode === id" :size="16" aria-hidden="true" /><ChevronRight v-else :size="16" aria-hidden="true" />
      </button></div>
    </el-dialog>
  </div>
</template>

<style src="./ao-knowledge.css"></style>
