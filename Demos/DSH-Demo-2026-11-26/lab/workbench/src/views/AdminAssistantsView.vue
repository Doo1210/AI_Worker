<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElDrawer, ElMessage } from 'element-plus'
import { ChatLineRound, Plus, Search } from '@element-plus/icons-vue'
import { usePlatformStore } from '@/stores/platform'
import { useOrganizationAdminStore, type ServerAssistant } from '@/stores/organizationAdmin'

const store = usePlatformStore()
const organization = useOrganizationAdminStore()
const route = useRoute()
const isAdmin = computed(() => store.currentUser.role === 'admin')
const query = ref('')
const editorOpen = ref(false)
const editingId = ref<string>()
const saving = ref(false)
const publishing = ref(false)
const statusChanging = ref(false)
const trialPrompt = ref('')
const trialResult = ref('')
const draft = reactive({
  name: '', description: '', instructions: '', resourceIds: [] as string[], allowedUserIds: [] as string[],
})
const editing = computed(() => organization.serverAssistants.find(item => item.id === editingId.value))
const canEdit = computed(() => editingId.value ? organization.canConfigureCapability(editingId.value) : isAdmin.value)
const canPublish = computed(() => Boolean(editingId.value && organization.canPublishCapability(editingId.value)))
// 组织助理可引用的组织资源以企业服务能力目录为准（模型/技能/MCP/知识/工具五类）。
const organizationResourceTypes = ['模型', '技能', 'MCP', '知识', '工具']
const organizationResources = computed(() => organization.capabilities
  .filter(item => organizationResourceTypes.includes(item.type))
  .map(item => ({ id: item.id, name: item.name, type: item.type,
    status: item.enabled ? (item.ready ? '可用' : '未连接') : '停用' })))
// 列表来自企业服务 /api/org/assistants?all=1：管理员看本组织范围全部（含草稿、停用），
// 其他账号只看到自己保有配置权或发布权的助理。
const listedAssistants = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase()
  return organization.serverAssistants.filter(item =>
    (organization.canConfigureCapability(item.id) || organization.canPublishCapability(item.id))
    && [item.name, item.description].some(value => value.toLocaleLowerCase().includes(keyword)))
})

watch(() => store.currentUser.id, () => {
  editorOpen.value = false
  editingId.value = undefined
  query.value = ''
})

function statusLabel(assistant: ServerAssistant) {
  return assistant.status === 'published' ? '已发布' : assistant.status === 'disabled' ? '已停用' : '草稿'
}

// 发布版本号：在已有小版本号基础上递增（首次为 1.0.0）；企业服务对重复版本返回 409 VERSION_TAKEN。
function nextVersion(assistant?: ServerAssistant) {
  const minors = (assistant?.versions.map(item => Number(item.version.split('.')[1])) ?? [])
    .filter(minor => Number.isFinite(minor))
  return `1.${(minors.length ? Math.max(...minors) : -1) + 1}.0`
}

// 写失败时优先展示企业服务返回的 message。
function failureMessage(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

function openEditor(assistant?: ServerAssistant) {
  if (assistant ? !organization.canConfigureCapability(assistant.id) && !organization.canPublishCapability(assistant.id) : !isAdmin.value) return
  editingId.value = assistant?.id
  trialPrompt.value = ''
  trialResult.value = ''
  Object.assign(draft, {
    name: assistant?.name ?? '',
    description: assistant?.description ?? '',
    instructions: assistant?.instructions ?? '',
    resourceIds: [...(assistant?.resourceIds ?? [])],
    allowedUserIds: [...(assistant?.allowedUserIds ?? [])],
  })
  editorOpen.value = true
}

// 新建走 /api/org/assistants（草稿），保存走 /api/org/assistants/:id；两次成功都刷新组织数据。
async function saveAssistant() {
  if (!canEdit.value || saving.value) return
  const name = draft.name.trim()
  if (!name) {
    ElMessage.warning('请输入助理名称')
    return
  }
  const id = editingId.value
  saving.value = true
  try {
    const description = draft.description.trim()
    const instructions = draft.instructions.trim()
    let saved = id
      ? await organization.saveAssistant(id, {
          name, description, instructions,
          resourceIds: [...draft.resourceIds], allowedUserIds: [...draft.allowedUserIds],
        })
      : await organization.createAssistant({ name, description, instructions })
    // 新建接口只收名称、说明与指令：资源和成员在拿到 id 后补一次保存。
    if (!id && (draft.resourceIds.length || draft.allowedUserIds.length)) {
      saved = await organization.saveAssistant(saved.id, {
        resourceIds: [...draft.resourceIds], allowedUserIds: [...draft.allowedUserIds],
      })
    }
    editingId.value = saved.id
    // 用服务端回写的字段刷新草稿，避免下次保存时用空值覆盖成员与资源（新建时尤其明显）。
    Object.assign(draft, {
      name: saved.name,
      description: saved.description,
      instructions: saved.instructions,
      resourceIds: [...saved.resourceIds],
      allowedUserIds: [...saved.allowedUserIds],
    })
    ElMessage.success(id ? '已保存助理配置' : '已新建组织助理草稿')
  } catch (cause) {
    ElMessage.error(failureMessage(cause, '保存失败，请重新打开配置后重试'))
  } finally {
    saving.value = false
  }
}

// 发布版本：把当前配置固化成新版本并设为生效版本；重复版本由后端返回 409。
async function publish() {
  const assistant = editing.value
  if (!assistant || publishing.value) return
  const version = nextVersion(assistant)
  publishing.value = true
  try {
    await organization.publishAssistantVersion(assistant.id, version)
    ElMessage.success(`已发布版本 ${version}`)
  } catch (cause) {
    ElMessage.error(failureMessage(cause, '发布失败，请检查版本号后重试'))
  } finally {
    publishing.value = false
  }
}

// 启停：启用写 published、停用写 disabled；没有已发布版本时后端返回 409 NO_VERSION。
async function changeStatus(status: ServerAssistant['status']) {
  const assistant = editing.value
  if (!assistant || statusChanging.value) return
  statusChanging.value = true
  try {
    await organization.setAssistantStatus(assistant.id, status)
    ElMessage.success(status === 'published' ? '已启用组织助理' : '已停用组织助理')
  } catch (cause) {
    ElMessage.error(failureMessage(cause, '状态变更失败，请检查发布与版本状态'))
  } finally {
    statusChanging.value = false
  }
}

// 本地模拟，不接模型：只把试用任务和指令首行拼成一句回执，便于核对指令措辞。
function runTrial() {
  if (!canEdit.value || !trialPrompt.value.trim()) return
  const guidance = draft.instructions.trim().split('\n')[0] || '先核对所需资料，再整理处理步骤。'
  trialResult.value = '收到试用任务「' + trialPrompt.value.trim() + '」。' + guidance
}

watch(() => route.query.assistant, id => {
  const assistant = organization.serverAssistants.find(item => item.id === id)
  if (assistant) openEditor(assistant)
}, { immediate: true })

onMounted(() => {
  // 登录时组织数据加载失败（或本页直接打开）时补一次，列表与权限都来自服务端。
  if (!organization.serverAssistants.length) void organization.loadOrganization()
})
</script>

<template>
  <div class="page page-surface">
      <section aria-label="组织助理列表">
        <div class="page-toolbar page-tab-toolbar assistant-filters">
          <div class="page-toolbar-filters">
            <el-input v-model="query" :prefix-icon="Search" aria-label="搜索组织助理" placeholder="搜索助理名称或用途" clearable />
          </div>
          <div v-if="isAdmin" class="page-toolbar-controls">
            <el-button type="primary" :icon="Plus" @click="openEditor()">新建组织助理</el-button>
          </div>
        </div>
        <template v-if="listedAssistants.length">
          <div class="assistant-columns" aria-hidden="true"><span>助理</span><span>生效版本</span><span>操作</span></div>
          <ul class="assistant-rows">
            <li v-for="assistant in listedAssistants" :key="assistant.id" class="assistant-row">
              <div class="assistant-summary">
                <span class="assistant-icon" aria-hidden="true"><el-icon><ChatLineRound /></el-icon></span>
                <div>
                  <strong>{{ assistant.name }}</strong>
                  <p v-if="assistant.description" class="muted">{{ assistant.description }}</p>
                </div>
              </div>
              <div class="assistant-recipients">
                <span class="recipient-label">生效版本</span>
                <span>{{ assistant.activeVersion || '尚未发布' }}</span>
                <p class="muted">{{ statusLabel(assistant) }}</p>
              </div>
              <el-button link type="primary" :aria-label="`配置${assistant.name}`" @click="openEditor(assistant)">配置</el-button>
            </li>
          </ul>
        </template>
        <el-empty v-else :image-size="84" :description="organization.organizationError
          ? '组织助理加载失败：' + organization.organizationError
          : query.trim() ? '没有匹配的组织助理' : '还没有组织助理'" />
      </section>

      <ElDrawer v-model="editorOpen" :title="editingId ? '配置组织助理' : '新建组织助理'" size="min(100vw, 520px)" append-to-body>
        <el-form v-if="canEdit" id="organization-assistant-editor" label-position="top" class="assistant-editor" @submit.prevent="saveAssistant">
          <el-form-item label="助理名称" required>
            <el-input v-model="draft.name" placeholder="例如 客户支持助理" maxlength="30" />
          </el-form-item>
          <el-form-item label="用途说明">
            <el-input v-model="draft.description" type="textarea" :rows="2" placeholder="说明这个助理能协助成员完成哪些工作" maxlength="200" />
          </el-form-item>
          <el-form-item label="工作指令">
            <el-input v-model="draft.instructions" type="textarea" :rows="4" placeholder="填写助理的工作步骤、规则或交付要求" />
          </el-form-item>
          <el-form-item label="组织资源">
            <el-select v-model="draft.resourceIds" multiple filterable collapse-tags collapse-tags-tooltip placeholder="选择组织资源" no-data-text="暂无组织资源">
              <el-option v-for="resource in organizationResources" :key="resource.id" :value="resource.id" :label="`${resource.name} · ${resource.type}${resource.status === '可用' ? '' : ` · ${resource.status}`}`" />
            </el-select>
            <p class="field-note">成员使用助理时，资源仍按成员已有权限和连接状态使用；不在本地资源目录里的已绑定资源按原值保留。</p>
          </el-form-item>
          <el-form-item label="试用任务">
            <el-input v-model="trialPrompt" placeholder="输入一项样例任务" />
            <el-button :disabled="!trialPrompt.trim()" @click="runTrial">运行本地模拟试用</el-button>
            <p class="field-note">本地模拟：只回显工作指令首行，不调用模型，也不产生会话。</p>
            <p v-if="trialResult" class="field-note">{{ trialResult }}</p>
          </el-form-item>
        </el-form>
        <p v-if="editing" class="field-note">
          已发布版本 · {{ editing.versions.map(item => item.version).join('、') || '暂无' }}
          <template v-if="editing.activeVersion"> · 当前生效 {{ editing.activeVersion }}</template>
        </p>
        <template #footer>
          <el-button @click="editorOpen = false">关闭</el-button>
          <el-button v-if="canEdit && editing?.status === 'published'" :loading="statusChanging" @click="changeStatus('disabled')">停用助理</el-button>
          <el-button v-else-if="canEdit && editing" :loading="statusChanging" @click="changeStatus('published')">启用助理</el-button>
          <el-button v-if="canPublish" :loading="publishing" @click="publish">发布版本 {{ nextVersion(editing) }}</el-button>
          <el-button v-if="canEdit" type="primary" native-type="submit" form="organization-assistant-editor" :loading="saving">保存配置</el-button>
        </template>
      </ElDrawer>
  </div>
</template>

<style scoped>
.assistant-filters .el-input { width: min(100%, 190px); }
.assistant-columns, .assistant-row {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) 3rem;
  align-items: center;
  gap: 18px;
  padding: 12px 16px;
}
.assistant-columns > :last-child, .assistant-row > :last-child { justify-self: end; }
.assistant-columns {
  color: var(--muted);
  background: var(--canvas);
  font-size: 12px;
  font-weight: 600;
  border-top: 1px solid var(--line);
}
.assistant-rows { margin: 0; padding: 0; list-style: none; }
.assistant-row { min-height: 67px; border-top: 1px solid var(--line); }
.assistant-summary { display: flex; align-items: center; gap: 10px; min-width: 0; }
.assistant-summary > div { min-width: 0; overflow-wrap: anywhere; }
.assistant-summary p, .assistant-recipients p { margin: 4px 0 0; font-size: 12px; }
.assistant-icon {
  display: grid;
  place-items: center;
  flex: 0 0 34px;
  height: 34px;
  border-radius: 8px;
  color: var(--accent);
  background: var(--soft);
}
.assistant-recipients { min-width: 0; font-size: 13px; }
.assistant-recipients p { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recipient-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.assistant-editor .el-select { width: 100%; }
.field-note { width: 100%; margin: 5px 0 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
@media (max-width: 650px) {
  .assistant-columns { display: none; }
  .assistant-row { grid-template-columns: minmax(0, 1fr) auto; gap: 6px 14px; }
  .assistant-row .el-button { grid-row: 1; grid-column: 2; }
  .assistant-recipients { grid-row: 2; grid-column: 1 / -1; padding-left: 44px; }
  .recipient-label { position: static; clip-path: none; margin-right: 6px; color: var(--muted); }
}
</style>
