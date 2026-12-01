<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, ArrowUp, CircleCheck, DataAnalysis, Document, Files, Paperclip, Reading, Star } from '@element-plus/icons-vue'
import { Clock, PanelRight } from 'lucide-vue-next'
import { ElMessage, ElOptionGroup } from 'element-plus'
import { api } from '@/backend'
import { usePlatformStore, type Assistant, type MessageMention } from '@/stores/platform'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'
import { usePersonalAutomationsStore } from '@/stores/personalAutomations'
import { automationChatExample, isAutomationRequest, parseAutomationRequest } from '@/automationChatRequest'
import ConversationArtifactDialog from '@/components/ConversationArtifactDialog.vue'
import MarkdownText from '@/components/MarkdownText.vue'
import MentionPicker, { type MentionCandidate } from '@/components/MentionPicker.vue'
import QuestionCard from '@/components/QuestionCard.vue'
import ConversationRightSidebar, { type SidebarLayout, type SidebarTab } from '@/components/ConversationRightSidebar.vue'

const platform = usePlatformStore()
const organization = useOrganizationAdminStore()
const automations = usePersonalAutomationsStore()
const route = useRoute()
const router = useRouter()
const selectedAssistant = ref('default')
const draft = ref('')
const attachedIds = ref<string[]>([])
// @ 提及 AI 员工：mentions 随消息提交，同时决定 chips 与消息流里的展示。
const mentions = ref<MessageMention[]>([])
const mentionOpen = ref(false)
const mentionQuery = ref('')
const mentionIndex = ref(0)
const mentionListId = 'conversation-mention-list'
const mentionPicker = ref<InstanceType<typeof MentionPicker>>()
const pendingId = ref('')
const artifactId = ref('')
const artifactOpen = ref(false)
const composer = ref<HTMLTextAreaElement>()
const threadEnd = ref<HTMLElement>()
const sidebarToggle = ref<HTMLButtonElement>()
const rightSidebar = ref<InstanceType<typeof ConversationRightSidebar>>()
const sidebarLayout = ref<SidebarLayout>({ open: false, tabs: ['guide'], active: 'guide' })

const sidebarExpanded = ref(false)
const sidebarBreakpoint = window.matchMedia('(max-width: 900px)')
const narrowScreen = ref(sidebarBreakpoint.matches)
const sidebarOverlay = computed(() => sidebarLayout.value.open && (sidebarExpanded.value || narrowScreen.value))
const sidebarCache = new Map<string, SidebarLayout>()

const requestedConversation = computed(() => typeof route.params.id === 'string' ? route.params.id : '')
const conversation = computed(() => platform.personalConversations.find((item) => item.id === requestedConversation.value))
const automationMode = computed(() => !requestedConversation.value && route.query.automation === '1')
const automationTaskIds = computed(() => new Set(automations.tasks.map(task => task.id)))
const artifact = computed(() => conversation.value?.messages.find(message => message.id === artifactId.value && message.role === 'assistant' && message.artifactName))
const sidebarSession = computed(() => conversation.value?.id ?? 'new')
// 组织助理不在个人 Host 的助理目录里：组织共享列表读企业服务助理目录（/api/org/assistants）。
const organizationAssistants = computed<Assistant[]>(() => organization.sharedOrganizationAssistants)
const selectableAssistants = computed<Assistant[]>(() => [
  ...platform.visibleAssistants,
  ...organizationAssistants.value.filter(item => !platform.visibleAssistants.some(known => known.id === item.id)),
])
// 已有会话优先按 assistantId 找助理；组织助理被停用/收回后回落到会话里保存的配置快照。
const activeAssistant = computed(() => {
  const id = conversation.value?.assistantId ?? selectedAssistant.value
  const found = selectableAssistants.value.find((item) => item.id === id)
  if (found) return found
  const snapshot = conversation.value?.assistant
  return snapshot ? { id: snapshot.id, userId: 'org', scope: 'organization' as const,
    name: snapshot.name, description: '', instructions: snapshot.instructions, resourceIds: [], allowedUserIds: [] } : undefined
})
const assistantGroups = computed(() => [
  { label: '平台默认', assistants: platform.visibleAssistants.filter(assistant => assistant.id === 'default') },
  { label: '个人配置', assistants: platform.myAssistants },
  { label: '组织共享', assistants: organizationAssistants.value },
  { label: '成员共享', assistants: platform.sharedAssistants.filter(assistant => assistant.scope !== 'organization') },
].filter(group => group.assistants.length))
const contextFile = computed(() => platform.myFiles.find(file => file.id === route.query.context))
const businessContext = computed(() => {
  const workbench = platform.visibleWorkbenches.find(item => item.id === route.query.workbench)
  const record = workbench?.records.find(item => item.id === route.query.record)
  return workbench && record ? { workbench, record } : undefined
})
const contextLabel = computed(() => contextFile.value?.name ?? businessContext.value?.record.title)
const attachedFiles = computed(() => platform.myFiles.filter((file) => attachedIds.value.includes(file.id)))
// 可 @ 的员工来自平台员工目录（已发布、当前成员可见），title 用员工角色。
const mentionCandidates = computed<MentionCandidate[]>(() => platform.visibleEmployees.map(employee => ({
  id: employee.id,
  name: employee.name,
  title: employee.role,
  description: employee.description,
})))

const examples = [
  { title: '整理会议纪要', text: '帮我把会议记录整理成纪要，列出决议、待办和负责人。', icon: Document },
  { title: '分析一组数据', text: '帮我分析业务数据，找出变化最明显的指标并说明可能的原因。', icon: DataAnalysis },
  { title: '起草工作汇报', text: '帮我起草一份周报，按本周成果、风险和下周计划组织。', icon: Reading },
]
const automationExamples = [{ title: automationChatExample, text: automationChatExample, icon: Clock }]
const automationStartFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function assistantLabel(assistant: Assistant) {
  if (assistant.scope === 'organization') return `${assistant.name} · 组织共享`
  if (assistant.userId === platform.currentUser.id) return assistant.name
  const owner = platform.users.find(user => user.id === assistant.userId)
  return `${assistant.name} · ${owner?.name ?? '成员'}共享`
}

function sidebarStorageKey(id: string) {
  return 'ai-worker-conversation-sidebar:' + platform.currentUser.id + ':' + id
}

function isSidebarTab(tab: unknown): tab is SidebarTab {
  return typeof tab === 'string' && /^(guide|files|terminal|browser|file:.+|artifact:.+)$/.test(tab)
}

function updateScreenSize(event: MediaQueryListEvent) {
  narrowScreen.value = event.matches
}

onMounted(() => sidebarBreakpoint.addEventListener('change', updateScreenSize))
onBeforeUnmount(() => sidebarBreakpoint.removeEventListener('change', updateScreenSize))

watch([() => sidebarLayout.value.open, sidebarOverlay], ([open, overlay], [wasOpen, wasOverlay]) => {
  if (open && (!wasOpen || (overlay && !wasOverlay))) {
    void nextTick(() => rightSidebar.value?.focusClose())
  }
})

watch(sidebarSession, (id) => {
  sidebarExpanded.value = false
  sidebarLayout.value = { open: false, tabs: ['guide'], active: 'guide' }
  const key = sidebarStorageKey(id)
  const cached = sidebarCache.get(key)
  if (cached) {
    sidebarLayout.value = cached
    return
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (saved && typeof saved.open === 'boolean' && Array.isArray(saved.tabs)
      && saved.tabs.every(isSidebarTab) && saved.tabs.includes(saved.active)) {
      sidebarLayout.value = saved
    }
  } catch {
    // The sidebar still works when browser storage is unavailable.
  }
}, { immediate: true })

function storeSidebarLayout(id: string, layout: SidebarLayout) {
  const key = sidebarStorageKey(id)
  sidebarCache.set(key, layout)
  try {
    sessionStorage.setItem(key, JSON.stringify(layout))
  } catch {
    // The current layout remains available while this conversation view is open.
  }
}

function updateSidebarLayout(layout: SidebarLayout) {
  const closed = sidebarLayout.value.open && !layout.open
  sidebarLayout.value = layout
  storeSidebarLayout(sidebarSession.value, layout)
  if (closed) {
    sidebarExpanded.value = false
    void nextTick(() => sidebarToggle.value?.focus({ preventScroll: true }))
  }
}

function toggleSidebar() {
  updateSidebarLayout({ ...sidebarLayout.value, open: !sidebarLayout.value.open })
}

function addSidebarReference(id: string) {
  if (contextFile.value?.id !== id && !attachedIds.value.includes(id)) attachedIds.value = [...attachedIds.value, id]
  if (sidebarOverlay.value) toggleSidebar()
  void nextTick(() => composer.value?.focus())
}

watch(
  () => [platform.currentUser.id, route.query.assistant, requestedConversation.value],
  () => {
    if (requestedConversation.value) return
    const candidate = route.query.assistant
    selectedAssistant.value = typeof candidate === 'string' && selectableAssistants.value.some((item) => item.id === candidate)
      ? candidate : 'default'
  },
  { immediate: true },
)

watch(() => platform.currentUser.id, () => {
  draft.value = ''
  attachedIds.value = []
  mentions.value = []
  closeMention()
})

// 等 v-model 把新值写回 textarea 后再读 selectionStart，才能准确判断 @ 触发位置。
// 输入框清空时一并清空已提及员工，避免发送没有正文的提及。
watch(draft, () => {
  if (!draft.value.trim()) mentions.value = []
  detectMention()
}, { flush: 'post' })

watch(requestedConversation, () => {
  artifactOpen.value = false
  artifactId.value = ''
})

watch(
  () => [conversation.value?.id, conversation.value?.messages.length, pendingId.value],
  () => nextTick(() => threadEnd.value?.scrollIntoView({ block: 'end', behavior: 'smooth' })),
)

function fillDraft(text: string) {
  draft.value = text
  nextTick(() => composer.value?.focus())
}

function toggleFile(id: string) {
  attachedIds.value = attachedIds.value.includes(id)
    ? attachedIds.value.filter((current) => current !== id)
    : [...attachedIds.value, id]
}

function closeMention() {
  mentionOpen.value = false
  mentionQuery.value = ''
  mentionIndex.value = 0
}

// 光标前是行首或空格后的 @（后面可继续输入过滤词）时打开员工列表。
function detectMention() {
  const element = composer.value
  const caret = element?.selectionStart
  if (!element || caret === null || caret === undefined) return
  const match = /(^|\s)@([^\s@]*)$/.exec(draft.value.slice(0, caret))
  if (!match) {
    closeMention()
    return
  }
  mentionQuery.value = match[2]
  mentionIndex.value = 0
  mentionOpen.value = true
}

// 用 @员工姓名 替换正在输入的 @过滤词，并把员工加入随消息提交的 mentions。
function applyMention(employee: MentionCandidate) {
  const element = composer.value
  if (!element) return
  const known = mentions.value.some(item => item.id === employee.id)
  if (!known && mentions.value.length >= 5) {
    ElMessage.warning('一条消息最多提及 5 位 AI 员工')
    closeMention()
    return
  }
  const caret = element.selectionStart ?? draft.value.length
  const match = /(^|\s)@([^\s@]*)$/.exec(draft.value.slice(0, caret))
  const at = match ? match.index + match[1].length : caret
  const inserted = `@${employee.name} `
  draft.value = draft.value.slice(0, at) + inserted + draft.value.slice(caret)
  if (!known) {
    mentions.value = [...mentions.value, { id: employee.id, name: employee.name }]
  }
  closeMention()
  const position = at + inserted.length
  void nextTick(() => {
    element.focus()
    element.setSelectionRange(position, position)
  })
}

function removeMention(id: string) {
  mentions.value = mentions.value.filter(item => item.id !== id)
}

function handleComposerKeydown(event: KeyboardEvent) {
  // 列表打开时优先交给列表处理 ↑/↓/Enter/Esc，避免 Enter 直接发送。
  if (mentionOpen.value && mentionPicker.value?.handleKeydown(event)) {
    event.preventDefault()
    return
  }
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void send()
}

function removeContext() {
  const query = { ...route.query }
  delete query.context
  delete query.workbench
  delete query.record
  void router.replace({ path: route.path, query })
}

function fileLabel(fileId: string) {
  return platform.myFiles.find((file) => file.id === fileId)?.name
}

function isSaved(messageId: string) {
  return platform.myFiles.some((file) => file.id === 'artifact-' + messageId)
}

function replyToAutomation(text: string, previousRequest?: string) {
  if (previousRequest && /^取消(?:创建|设置)?[。！!]*$/.test(text)) return { text: '已取消创建。' }
  const request = previousRequest ? previousRequest + '\n' + text : text
  const taskDraft = parseAutomationRequest(text) ?? parseAutomationRequest(request)
  const task = taskDraft && automations.save(taskDraft)
  if (task) {
    const start = automationStartFormat.format(new Date(task.startAt))
    const repeat = { once: '仅一次', daily: '每天重复', weekly: '每周重复' }[task.frequency]
    return { text: `已创建自动化任务「${task.name}」。\n计划从 ${start} 开始，${repeat}。`, automationTaskId: task.id }
  }
  return {
    text: `请补充任务内容和具体时间。可以设置仅一次、每天或每周。比如「${automationChatExample}」`,
    automationRequest: request,
  }
}

async function send() {
  const text = draft.value.trim()
  if (!text || pendingId.value || conversation.value?.status === 'running') return
  if (!activeAssistant.value) {
    ElMessage.warning('当前助理已不可用，请重新选择助理')
    return
  }
  const references = attachedFiles.value.map((file) => file.id)
  if (contextFile.value && !references.includes(contextFile.value.id)) references.push(contextFile.value.id)
  const business = businessContext.value
  const message = business
    ? `引用业务记录：${business.workbench.name} / ${business.record.id} ${business.record.title}\n当前状态：${business.record.status}\n${business.record.detail}\n\n${text}`
    : text
  const previousReply = conversation.value?.messages.at(-1)
  const previousRequest = previousReply?.role === 'assistant' ? previousReply.automationRequest : undefined
  const scheduling = automationMode.value || !!previousRequest || isAutomationRequest(text)
  const sentMentions = [...mentions.value]
  pendingId.value = 'creating'
  try {
    // 组织助理不在个人 Host 的助理目录里：创建会话时把配置快照（id/name/instructions）传给 Host；
    // 个人助理与平台默认仍按 assistantId 创建。
    const selected = selectableAssistants.value.find((item) => item.id === selectedAssistant.value)
    const title = text.replace(/\s+/g, ' ').slice(0, 28)
    const id = conversation.value?.id ?? (selected?.scope === 'organization'
      ? await platform.createConversationWithAssistant(
        { id: selected.id, name: selected.name, instructions: selected.instructions }, title)
      : await platform.createConversation(selectedAssistant.value, title))
    pendingId.value = id
    draft.value = ''
    attachedIds.value = []
    mentions.value = []
    closeMention()
    if (!conversation.value) {
      storeSidebarLayout(id, sidebarLayout.value)
      await router.replace('/work/chat/' + id)
    }
    await platform.sendConversationMessage(id, message, references, sentMentions,
      scheduling ? () => replyToAutomation(text, previousRequest) : undefined)
  } catch (error) {
    draft.value = text
    attachedIds.value = references
    mentions.value = sentMentions
    ElMessage.error((error as Error).message)
  } finally {
    pendingId.value = ''
  }
}

function openArtifact(messageId: string) {
  artifactId.value = messageId
  artifactOpen.value = true
}

async function decideApproval(id: string, allow: boolean) {
  if (!conversation.value) return
  await api(`/api/personal/conversations/${conversation.value.id}/approval`, { id, allow })
}

async function submitQuestion(pending: { id: string }, answers: { id: string; selected: string[]; custom?: string }[], skip = false) {
  if (!conversation.value) return
  await api(`/api/personal/conversations/${conversation.value.id}/question`, { id: pending.id, answers })
  await refreshCurrentConversation()
  ElMessage.success(skip ? '已跳过本轮提问' : '已提交回答')
}

async function refreshCurrentConversation() {
  if (!conversation.value) return
  Object.assign(conversation.value, await api(`/api/personal/conversations/${conversation.value.id}`))
}

async function cancel() {
  if (conversation.value) await api(`/api/personal/conversations/${conversation.value.id}/cancel`, {})
}
</script>

<template>
  <div
    class="page-surface conversation-layout"
    :class="{ 'has-sidebar': sidebarLayout.open, 'sidebar-expanded': sidebarExpanded }"
    @keydown.esc="sidebarLayout.open && toggleSidebar()"
  >
    <div class="conversation-main" :inert="sidebarOverlay">
      <div v-show="!sidebarLayout.open" class="sidebar-control">
        <button
          ref="sidebarToggle"
          class="icon-button sidebar-toggle"
          type="button"
          aria-label="展开右侧栏"
          title="展开右侧栏"
          aria-expanded="false"
          aria-controls="conversation-right-sidebar"
          @click="toggleSidebar"
        ><PanelRight :size="18" aria-hidden="true" /></button>
      </div>
      <div class="page-body conversation-page" :class="{ 'with-thread': conversation }">
        <section v-if="!conversation" class="welcome">
          <div class="assistant-mark" aria-hidden="true"><el-icon><Star /></el-icon></div>
          <h1>{{ automationMode ? '创建自动化任务' : '我可以帮你做什么？' }}</h1>
          <p>{{ automationMode ? '告诉助理什么时候运行、要做什么。' : '整理资料、分析数据、起草文档，或直接说说你的想法。' }}</p>
        </section>

        <template v-else>
          <section class="thread" :aria-label="'会话消息 · ' + conversation.title" aria-live="polite">
            <article v-for="message in conversation.messages" :key="message.id" class="message" :class="'is-' + message.role">
              <div v-if="message.role === 'assistant'" class="message-avatar" aria-hidden="true"><el-icon><Star /></el-icon></div>
              <div class="message-body">
                <div v-if="message.role === 'assistant'" class="message-author">{{ activeAssistant?.name ?? '助理' }}</div>
                <MarkdownText class="message-text" :text="message.text" />
                <div v-if="message.role === 'user' && message.mentions?.length" class="message-mentions" aria-label="本条消息提及的 AI 员工">
                  <span v-for="mention in message.mentions" :key="mention.id" class="mention-chip is-static">
                    <el-icon><Star /></el-icon>@{{ mention.name }}
                  </span>
                </div>
                <div v-if="message.references?.length" class="message-references">
                  <template v-for="(reference, index) in message.references" :key="index">
                    <button v-if="fileLabel(reference)" type="button" @click="rightSidebar?.openFile(reference)">
                      <el-icon><Paperclip /></el-icon>{{ fileLabel(reference) }}
                    </button>
                    <span v-else><el-icon><Paperclip /></el-icon>引用文件</span>
                  </template>
                </div>
                <button v-if="message.artifactName" class="artifact" type="button" @click="openArtifact(message.id)">
                  <el-icon><component :is="isSaved(message.id) ? CircleCheck : Document" /></el-icon>
                  <span>{{ fileLabel('artifact-' + message.id) ?? message.artifactName }}</span>
                  <strong>{{ isSaved(message.id) ? '已保存 · 查看' : '预览与编辑' }}</strong>
                </button>
                <RouterLink v-if="message.automationTaskId && automationTaskIds.has(message.automationTaskId)"
                  class="artifact" :to="{ name: 'personal-automations', query: { task: message.automationTaskId } }">
                  <Clock :size="15" aria-hidden="true" /><strong>查看自动化任务</strong>
                </RouterLink>
              </div>
            </article>
            <div v-if="pendingId === conversation.id" class="reply-status"><span class="reply-dot"></span>{{ activeAssistant?.name ?? '助理' }}正在处理</div>
            <details v-if="conversation.toolCalls?.length" class="tool-progress">
              <summary>工具调用（{{ conversation.toolCalls.length }}）</summary>
              <div v-for="tool in conversation.toolCalls" :key="tool.id">{{ tool.name }} · {{ tool.status === 'completed' ? '已完成' : '处理中' }}</div>
            </details>
            <QuestionCard v-for="pending in conversation.questions ?? []" :key="pending.id" :pending="pending"
              :author="activeAssistant?.name" @submit="(answers, skip) => submitQuestion(pending, answers, skip)" />
            <div v-for="approval in conversation.approvals" :key="approval.id" class="panel approval-card">
              <strong>{{ approval.toolName }}</strong><p>{{ approval.reason }}</p>
              <el-button @click="decideApproval(approval.id, false)">拒绝</el-button>
              <el-button type="primary" @click="decideApproval(approval.id, true)">允许本次</el-button>
            </div>
            <p v-if="conversation.error" role="alert">{{ conversation.error }}</p>
            <el-button v-if="conversation.status === 'running'" @click="cancel">停止生成</el-button>
            <div ref="threadEnd" class="thread-end"></div>
          </section>
        </template>

        <section class="composer-section" aria-label="发送消息">
          <div v-if="conversation && !activeAssistant" class="assistant-unavailable">
            该助理当前不可用。<RouterLink to="/work/chat">新建会话</RouterLink>可选择其他助理继续。
          </div>
          <form v-else class="composer" @submit.prevent="send">
            <MentionPicker
              v-if="mentionOpen"
              ref="mentionPicker"
              :employees="mentionCandidates"
              :query="mentionQuery"
              v-model:active-index="mentionIndex"
              :list-id="mentionListId"
              @select="applyMention"
              @close="closeMention"
            />
            <div v-if="mentions.length" class="mentions" aria-label="已提及的 AI 员工">
              <button v-for="mention in mentions" :key="mention.id" type="button" class="mention-chip remove-mention"
                :aria-label="'移除 @' + mention.name" @click="removeMention(mention.id)">
                <el-icon><Star /></el-icon>@{{ mention.name }}<span aria-hidden="true">×</span>
              </button>
            </div>
            <div v-if="contextLabel || attachedFiles.length" class="attachments">
              <button v-if="contextLabel" class="file-chip remove-file" type="button" aria-label="移除引用上下文" @click="removeContext">
                <el-icon><Paperclip /></el-icon>{{ contextLabel }}<span aria-hidden="true">×</span>
              </button>
              <button v-for="file in attachedFiles" :key="file.id" type="button" class="file-chip remove-file"
                :aria-label="'移除引用 ' + file.name" @click="toggleFile(file.id)">
                <el-icon><Document /></el-icon>{{ file.name }}<span aria-hidden="true">×</span>
              </button>
            </div>
            <textarea ref="composer" v-model="draft"
              :placeholder="conversation ? '继续补充你的要求…' : automationMode ? '输入执行时间和任务内容…' : '输入你想完成的工作，输入 @ 可提及 AI 员工…'"
              aria-label="工作内容" rows="2" role="combobox" aria-autocomplete="list" aria-haspopup="listbox"
              :aria-expanded="mentionOpen" :aria-controls="mentionOpen ? mentionListId : undefined"
              :aria-activedescendant="mentionOpen ? mentionPicker?.activeOptionId : undefined"
              @keydown="handleComposerKeydown"></textarea>
            <div class="composer-controls">
              <div class="composer-options">
                <el-select v-if="!conversation" v-model="selectedAssistant" aria-label="选择助理" class="assistant-select">
                  <el-option-group v-for="group in assistantGroups" :key="group.label" :label="group.label">
                    <el-option v-for="assistant in group.assistants" :key="assistant.id" :value="assistant.id" :label="assistantLabel(assistant)" />
                  </el-option-group>
                </el-select>
                <span v-else class="composer-assistant"><el-icon><Star /></el-icon>{{ activeAssistant?.name ?? '个人助理' }}</span>
                <el-popover placement="top-start" :width="260" trigger="click">
                  <template #reference>
                    <button class="attach-button" type="button"><el-icon><Paperclip /></el-icon><span>引用文件</span></button>
                  </template>
                  <div class="attach-list">
                    <strong>个人工作空间</strong>
                    <button v-for="file in platform.myFiles" :key="file.id" class="attach-item" type="button"
                      :aria-pressed="attachedIds.includes(file.id)" @click="toggleFile(file.id)">
                      <el-icon><component :is="attachedIds.includes(file.id) ? CircleCheck : Files" /></el-icon>
                      <span>{{ file.name }}</span>
                    </button>
                    <p v-if="!platform.myFiles.length" class="muted">暂无文件。<router-link to="/work/workspace">前往工作空间上传</router-link></p>
                  </div>
                </el-popover>
              </div>
              <button type="submit" class="send-button" aria-label="发送消息" :disabled="!draft.trim() || !!pendingId || conversation?.status === 'running'"><el-icon><ArrowUp /></el-icon></button>
            </div>
          </form>
        </section>

        <section v-if="!conversation" class="examples" aria-label="工作示例">
          <button v-for="example in automationMode ? automationExamples : examples" :key="example.title" type="button" @click="fillDraft(example.text)">
            <el-icon><component :is="example.icon" /></el-icon>
            {{ example.title }}
            <el-icon class="example-arrow"><ArrowRight /></el-icon>
          </button>
        </section>
      </div>
    </div>
    <ConversationRightSidebar
      v-show="sidebarLayout.open"
      :key="sidebarSession"
      ref="rightSidebar"
      class="conversation-sidebar"
      :layout="sidebarLayout"
      :conversation="conversation"
      :expanded="sidebarExpanded"
      @update:layout="updateSidebarLayout"
      @close="toggleSidebar"
      @expand="sidebarExpanded = !sidebarExpanded"
      @reference="addSidebarReference"
      @edit-artifact="openArtifact"
    />
    <ConversationArtifactDialog
      v-if="conversation"
      v-model="artifactOpen"
      :conversation-id="conversation.id"
      :message="artifact"
    />
  </div>
</template>

<style scoped>
.conversation-layout { display: grid; grid-template-columns: minmax(0, 1fr); }
.conversation-layout.has-sidebar:not(.sidebar-expanded) { grid-template-columns: minmax(0, 1fr) clamp(300px, 36%, 460px); }
.conversation-main { display: flex; flex-direction: column; min-width: 0; }
.sidebar-control { position: sticky; top: 0; z-index: 2; display: flex; justify-content: flex-end; height: 0; }
.sidebar-toggle {
  flex: none;
  width: 30px;
  height: 30px;
  padding: 0;
  color: var(--muted);
  margin: 6px 6px 0 0;
  background: var(--surface);
}
.conversation-sidebar {
  position: sticky;
  top: 0;
  height: calc(var(--shell-body-height, 100dvh) - var(--content-padding-top) - var(--content-padding-bottom) - 2px);
  align-self: start;
  border-inline-start: 1px solid var(--line);
}
.sidebar-expanded .conversation-sidebar { position: fixed; inset: 0; z-index: 22; height: auto; border: 0; }
.conversation-page {
  display: flex;
  flex: 1;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  max-width: 860px;
  margin-inline: auto;
  color: var(--text);
}
.welcome { margin-top: auto; margin-bottom: 30px; text-align: center; }
.assistant-mark { display: grid; place-items: center; width: 50px; height: 50px; margin: 0 auto 19px; color: var(--accent); background: #edf2ff; border: 1px solid #dbe5ff; border-radius: 17px; box-shadow: 0 5px 15px #2647af0c; }
.assistant-mark .el-icon { font-size: 25px; transform: rotate(-12deg); }
.welcome h1 { margin: 0; font-size: clamp(25px, 4vw, 36px); font-weight: 650; letter-spacing: -.045em; line-height: 1.35; }
.welcome p { margin: 10px 0 0; color: var(--muted); font-size: 14px; }
.composer-section { position: relative; }
.assistant-unavailable { padding: 12px 14px; color: var(--muted); background: var(--surface); border: 1px solid var(--line); border-radius: 9px; }
.assistant-unavailable a { color: var(--accent); }
.composer { position: relative; padding: 14px; background: var(--surface); border: 1px solid var(--line); border-radius: 17px; box-shadow: 0 10px 30px #1829430a; }
.composer:focus-within { border-color: #9fb1ed; }
.composer textarea { display: block; width: 100%; border: 0; outline: none; resize: vertical; min-height: 62px; max-height: 240px; padding: 6px; color: var(--text); background: transparent; font: inherit; line-height: 1.6; }
.composer textarea::placeholder { color: var(--muted); }
.composer-controls, .composer-options, .composer-assistant, .attach-button { display: flex; align-items: center; gap: 9px; }
.composer-controls { justify-content: space-between; }
.assistant-select { width: 146px; min-width: 0; }
.composer-options { min-width: 0; }
.attach-button, .composer-assistant { border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 13px; padding: 8px; border-radius: 7px; white-space: nowrap; }
.attach-button:hover, .attach-button:focus-visible { background: var(--soft); color: var(--accent); cursor: pointer; }
.send-button { display: grid; place-items: center; flex-shrink: 0; width: 35px; height: 35px; color: #fff; background: var(--accent); border: none; border-radius: 10px; font-size: 20px; cursor: pointer; }
.send-button:disabled { opacity: .4; cursor: default; }
.attachments, .message-references { display: flex; flex-wrap: wrap; gap: 7px; margin-bottom: 5px; }
.mentions, .message-mentions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.message-mentions { margin-top: 8px; margin-bottom: 0; }
.mention-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 3px 8px; overflow-wrap: anywhere; color: #3552a5; background: #edf2ff; border: 1px solid #dbe5ff; border-radius: 999px; font-size: 12px; }
.mention-chip.is-static { background: #ffffffcc; }
.remove-mention { cursor: pointer; font: inherit; }
.remove-mention:hover, .remove-mention:focus-visible { border-color: #9fb1ed; background: #e3eaff; }
.file-chip, .message-references > * { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; overflow-wrap: anywhere; padding: 4px 8px; border: 1px solid var(--line); border-radius: 7px; background: var(--soft); color: var(--muted); font-size: 12px; text-align: left; }
.message-references button:hover { color: var(--accent); border-color: #c7d5ff; }
.remove-file { cursor: pointer; }
.attach-list { max-height: 280px; overflow: auto; }
.attach-list strong { display: block; margin: 3px 4px 8px; }
.attach-item { width: 100%; display: flex; align-items: center; gap: 8px; border: 0; padding: 7px; border-radius: 7px; background: transparent; color: var(--text); text-align: left; cursor: pointer; }
.attach-item:hover, .attach-item[aria-pressed="true"] { background: var(--soft); color: var(--accent); }
.examples { display: flex; flex-wrap: wrap; justify-content: center; gap: 9px; margin-top: 16px; margin-bottom: auto; }
.examples button { display: flex; align-items: center; gap: 8px; padding: 9px 13px; color: var(--text); background: var(--surface); border: 1px solid var(--line); border-radius: 9px; cursor: pointer; font: inherit; font-size: 13px; }
.examples button > .el-icon:first-child { color: var(--accent); }
.examples button:hover { border-color: #aebff1; background: #f6f8ff; }
.example-arrow { color: var(--muted); margin-left: 1px; }
.thread { flex: 1; padding: 16px 0 12px; }
.message { display: flex; gap: 10px; margin-bottom: 19px; }
.message-body { min-width: 0; max-width: min(85%, 700px); }
.message-avatar { display: grid; place-items: center; flex: 0 0 29px; height: 29px; color: var(--accent); background: #edf2ff; border-radius: 8px; }
.message-author { margin: 1px 0 6px; font-weight: 650; font-size: 13px; }
.message-text { overflow-wrap: anywhere; }
.tool-progress { margin: 12px 0; color: var(--muted); font-size: 13px; line-height: 1.8; }
.approval-card { margin: 14px 0; padding: 16px; }
.is-user { justify-content: flex-end; }
.is-user .message-body { background: #eef2ff; padding: 10px 14px; border-radius: 12px 12px 3px 12px; }
.message-references { margin-top: 8px; margin-bottom: 0; }
.artifact { display: inline-flex; align-items: center; gap: 9px; padding: 9px 11px; margin-top: 11px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text); cursor: pointer; font: inherit; font-size: 13px; text-align: left; }
.artifact strong { color: var(--accent); font-size: 12px; white-space: nowrap; }
.reply-status { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; margin: 7px 0 16px; }
.reply-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); animation: pulse 1.4s infinite; }
.thread-end { scroll-margin-bottom: 148px; }
.with-thread .composer-section { position: sticky; bottom: 0; padding: 9px 0 5px; background: var(--surface); }
@keyframes pulse { 50% { opacity: .35; } }
@media (max-width: 900px) {
  .conversation-layout.has-sidebar:not(.sidebar-expanded) { grid-template-columns: minmax(0, 1fr); }
  .conversation-sidebar { position: fixed; inset: 0; z-index: 22; height: auto; border: 0; }
}
@media (max-width: 560px) {
  .welcome { margin-bottom: 22px; }
  .composer { padding: 11px; }
  .assistant-select { width: 123px; }
  .composer-assistant { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  .composer-assistant > .el-icon { flex-shrink: 0; }
  .attach-button { padding-inline: 4px; }
  .examples { gap: 6px; }
  .examples button { padding-inline: 9px; }
  .example-arrow { display: none; }
}
</style>
