<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Check, Copy, FileArchive, RefreshCw, Upload, X } from 'lucide-vue-next'
import {
  errorMessage, loadMySubmissions, submitPluginPackage,
  type PluginScanFinding, type PluginSubmission, type PluginSubmissionPreview, type PluginReviewState,
} from '@/stores/platformAdmin'

// 插件开发入口（工作台）：把「本地开发 → 提交 → 审核」串起来。
// 上半是三步说明（create / check / pack，命令可复制）；中间上传 .tgz，先解析并扫描、确认后正式提交；
// 下半是「我的提交」列表，显示状态、扫描摘要与驳回原因。

const steps = [
  { title: '生成插件工程', command: 'pnpm wanwu-plugin create my-plugin --name @qingkong/my-plugin --third-party', hint: '从模板生成可直接通过检查的插件工程，含 AGENTS.md / CLAUDE.md 与开发 skill。' },
  { title: '本地检查', command: 'pnpm wanwu-plugin check', hint: '与平台同一套依赖扫描规则；有严重或高危问题时退出码为 1，不能提交。' },
  { title: '打包', command: 'pnpm wanwu-plugin pack', hint: '检查通过后执行 npm pack，产出 <包名>-<版本>.tgz。' },
]

const copied = ref<number>()
async function copyCommand(index: number, command: string) {
  try {
    await navigator.clipboard.writeText(command)
    copied.value = index
    window.setTimeout(() => { if (copied.value === index) copied.value = undefined }, 1500)
  } catch {
    ElMessage.error('复制失败，请手动选择命令')
  }
}

const reviewLabels: Record<PluginReviewState, string> = { pending: '待审核', approved: '已通过', rejected: '已驳回' }
const reviewTagTypes: Record<PluginReviewState, 'info' | 'success' | 'danger'> = { pending: 'info', approved: 'success', rejected: 'danger' }
const severityLabels: Record<string, string> = { critical: '严重', high: '高危', medium: '中危', low: '提示' }
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function formatTime(value?: string) {
  if (!value) return '未记录'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date)
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value < 1024 * 1024 ? `${Math.max(1, Math.round(value / 1024))} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`
}

// 扫描摘要：未通过时列出严重/高危条目；通过但有提示时给条数。
function scanSummary(scan?: { blocked: boolean; findings: PluginScanFinding[] }) {
  if (!scan) return '未扫描'
  if (scan.blocked) return '扫描未通过'
  const findings = scan.findings ?? []
  return findings.length ? `扫描通过 · ${findings.length} 项提示` : '扫描通过'
}

function fatalReason(scan?: { findings: PluginScanFinding[] }) {
  return (scan?.findings ?? []).filter(row => ['critical', 'high'].includes(row.severity))
    .map(row => `${severityLabels[row.severity] ?? row.severity}：${row.detail}`).join('；')
}

// ---------- 上传与预览 ----------
const fileInput = ref<HTMLInputElement>()
const MAX_BYTES = 10 * 1024 * 1024
const pendingFile = ref<{ name: string; size: number; base64: string }>()
const preview = ref<PluginSubmissionPreview>()
const previewing = ref(false)
const submitting = ref(false)
const uploadError = ref('')

function toBase64(bytes: Uint8Array) {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(offset, offset + chunk)))
  }
  return btoa(binary)
}

function pickFile() {
  if (previewing.value || submitting.value) return
  uploadError.value = ''
  fileInput.value?.click()
}

// 选择文件后先请求后端 preview：只解析 package.json 并跑扫描，不创建提交。
async function readFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!/\.tgz$/i.test(file.name)) { uploadError.value = '请选择 .tgz 插件包'; return }
  if (file.size > MAX_BYTES) { uploadError.value = `插件包 ${formatBytes(file.size)}，超过 10MB 上限`; return }
  preview.value = undefined
  pendingFile.value = undefined
  previewing.value = true
  try {
    const base64 = toBase64(new Uint8Array(await file.arrayBuffer()))
    pendingFile.value = { name: file.name, size: file.size, base64 }
    const result = await submitPluginPackage(base64, { preview: true })
    preview.value = result as PluginSubmissionPreview
  } catch (cause) {
    uploadError.value = errorMessage(cause)
    pendingFile.value = undefined
  } finally {
    previewing.value = false
  }
}

function cancelPreview() {
  preview.value = undefined
  pendingFile.value = undefined
  uploadError.value = ''
}

async function confirmSubmit() {
  if (!pendingFile.value || submitting.value) return
  submitting.value = true
  try {
    const result = await submitPluginPackage(pendingFile.value.base64) as PluginSubmission
    ElMessage.success(`已提交 ${result.name}@${result.version}，等待平台审核`)
    cancelPreview()
    await loadMine()
  } catch (cause) {
    // 重复提交 409、包名非法 400、扫描拦截等 message 来自后端，原样展示。
    uploadError.value = errorMessage(cause)
    ElMessage.error(uploadError.value)
  } finally {
    submitting.value = false
  }
}

// ---------- 我的提交 ----------
const submissions = ref<PluginSubmission[]>([])
const listLoading = ref(false)
const listError = ref('')

async function loadMine() {
  listLoading.value = true
  listError.value = ''
  try {
    submissions.value = (await loadMySubmissions()).submissions ?? []
  } catch (cause) {
    submissions.value = []
    listError.value = errorMessage(cause)
  } finally {
    listLoading.value = false
  }
}

const pendingCount = computed(() => submissions.value.filter(row => row.state === 'pending').length)

onMounted(loadMine)
</script>

<template>
  <section class="page page-surface plugin-dev" aria-label="插件开发">
    <header class="dev-header">
      <div class="dev-intro">
        <h1 class="dev-title">插件开发</h1>
        <p class="muted">在本地用开发套件编写、检查、打包插件，再上传 <code>.tgz</code> 提交平台审核。通过后由租户管理员按角色启用。</p>
      </div>
      <el-button :icon="RefreshCw" :loading="listLoading" @click="loadMine">刷新我的提交</el-button>
    </header>

    <!-- 三步说明 -->
    <section class="dev-steps" aria-labelledby="dev-steps-title">
      <h2 id="dev-steps-title" class="dev-section-title">开发三步</h2>
      <ol class="dev-step-list">
        <li v-for="(step, index) in steps" :key="step.title" class="dev-step">
          <span class="dev-step-index">{{ index + 1 }}</span>
          <div class="dev-step-body">
            <h3 class="dev-step-title">{{ step.title }}</h3>
            <p class="dev-step-hint muted">{{ step.hint }}</p>
            <div class="dev-command">
              <code>{{ step.command }}</code>
              <el-button size="small" :icon="copied === index ? Check : Copy" @click="copyCommand(index, step.command)">
                {{ copied === index ? '已复制' : '复制' }}
              </el-button>
            </div>
          </div>
        </li>
      </ol>
    </section>

    <!-- 上传与确认 -->
    <section class="dev-section" aria-labelledby="dev-upload-title">
      <h2 id="dev-upload-title" class="dev-section-title">提交插件包</h2>
      <div class="dev-upload">
        <el-button type="primary" :icon="Upload" :loading="previewing" @click="pickFile">选择 .tgz 插件包</el-button>
        <input ref="fileInput" class="dev-file" type="file" accept=".tgz,application/gzip" aria-label="选择插件包" @change="readFile" />
        <span class="muted dev-upload-hint">仅支持 <code>.tgz</code>，包体不超过 10MB。上传后先解析包名/版本并扫描，确认后再提交。</span>
      </div>

      <p v-if="uploadError" class="dev-alert" role="alert">{{ uploadError }}</p>

      <article v-if="preview" class="dev-preview panel" aria-label="确认提交">
        <header class="dev-preview-head">
          <div>
            <h3 class="dev-preview-title"><FileArchive :size="16" aria-hidden="true" /> {{ preview.name }}@{{ preview.version }}</h3>
            <p class="muted">文件 {{ pendingFile?.name }} · {{ formatBytes(pendingFile?.size ?? 0) }}</p>
          </div>
          <el-tag :type="preview.scan.blocked ? 'danger' : 'success'" effect="light">
            {{ preview.scan.blocked ? '扫描未通过（不能批准）' : scanSummary(preview.scan) }}
          </el-tag>
        </header>
        <p v-if="preview.scan.blocked" class="dev-alert">不能提交：{{ fatalReason(preview.scan) || '存在严重或高危问题' }}</p>
        <ul v-else-if="preview.scan.findings?.length" class="dev-findings">
          <li v-for="(finding, index) in preview.scan.findings" :key="index">
            <span class="dev-finding-level">{{ severityLabels[finding.severity] ?? finding.severity }}</span>{{ finding.detail }}
          </li>
        </ul>
        <p v-else class="muted">依赖扫描未发现问题。</p>
        <div class="dev-preview-actions">
          <el-button :icon="X" @click="cancelPreview">取消</el-button>
          <el-button type="primary" :icon="Check" :loading="submitting" :disabled="preview.scan.blocked" @click="confirmSubmit">确认提交</el-button>
        </div>
      </article>
    </section>

    <!-- 我的提交 -->
    <section class="dev-section" aria-labelledby="dev-mine-title">
      <h2 id="dev-mine-title" class="dev-section-title">我的提交 <span class="muted dev-count">{{ submissions.length }} 条 · 待审核 {{ pendingCount }}</span></h2>

      <p v-if="listError" class="dev-alert" role="alert">提交列表加载失败：{{ listError }}</p>
      <p v-else-if="listLoading && !submissions.length" class="muted">正在加载提交记录…</p>

      <div v-else-if="submissions.length" class="dev-table-wrap">
        <table class="dev-table">
          <thead>
            <tr>
              <th scope="col">包名</th>
              <th scope="col">版本</th>
              <th scope="col">提交时间</th>
              <th scope="col">状态</th>
              <th scope="col">扫描问题摘要</th>
              <th scope="col">驳回原因</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in submissions" :key="row.id">
              <th scope="row"><code>{{ row.name }}</code></th>
              <td>{{ row.version }}</td>
              <td>{{ formatTime(row.at) }}</td>
              <td><el-tag size="small" :type="reviewTagTypes[row.state]" effect="light">{{ reviewLabels[row.state] }}</el-tag></td>
              <td>
                <span :class="{ 'dev-blocked': row.scan?.blocked }">{{ scanSummary(row.scan) }}</span>
                <span v-if="row.scan?.findings?.length" class="dev-finding-summary muted">{{ row.scan.findings.map(item => item.detail).join('；') }}</span>
              </td>
              <td>
                <span v-if="row.state === 'rejected' && row.review?.note" class="dev-reject">{{ row.review.note }}</span>
                <span v-else-if="row.review?.note" class="muted">{{ row.review.note }}</span>
                <span v-else class="muted">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <el-empty v-else-if="!listLoading" :image-size="84" description="还没有提交记录，先打包并上传 .tgz" />
    </section>
  </section>
</template>

<style scoped>
.plugin-dev { display: grid; gap: 14px; }
.dev-header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 14px 16px 0; }
.dev-title { margin: 0 0 6px; font-size: 19px; font-weight: 700; }
.dev-intro p { margin: 0; max-width: 760px; line-height: 1.6; }
.dev-section { padding: 0 16px 16px; }
.dev-section + .dev-section { border-top: 1px solid var(--line); padding-top: 14px; }
.dev-section-title { margin: 0 0 10px; font-size: 15px; font-weight: 660; }
.dev-count { margin-left: 6px; font-size: 12px; font-weight: 400; }
.dev-steps { padding: 0 16px 16px; }
.dev-step-list { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
.dev-step { display: flex; gap: 10px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); padding: 12px 14px; }
.dev-step-index { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; flex: none; border-radius: 50%; background: var(--accent); color: #fff; font-size: 12px; font-weight: 700; }
.dev-step-body { min-width: 0; flex: 1; display: grid; gap: 5px; }
.dev-step-title { margin: 0; font-size: 14px; font-weight: 660; }
.dev-step-hint { margin: 0; font-size: 12px; line-height: 1.6; }
.dev-command { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dev-command code { flex: 1; min-width: 0; padding: 6px 9px; border: 1px solid var(--line); border-radius: 8px; background: var(--canvas); font-size: 12px; overflow-wrap: anywhere; }
.dev-command :deep(.el-button) { margin: 0; }
.dev-upload { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.dev-file { display: none; }
.dev-upload-hint { font-size: 12px; line-height: 1.6; }
.dev-alert { margin: 10px 0 0; padding: 8px 10px; border-radius: 8px; background: #fff4f2; color: #b42318; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.dev-preview { margin-top: 12px; padding: 12px 14px; }
.dev-preview-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
.dev-preview-title { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 15px; font-weight: 660; overflow-wrap: anywhere; }
.dev-preview-head p { margin: 4px 0 0; font-size: 12px; }
.dev-findings { margin: 10px 0 0; padding-left: 16px; font-size: 12px; line-height: 1.7; }
.dev-finding-level { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 6px; background: var(--soft); font-weight: 600; }
.dev-preview-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.dev-table-wrap { overflow-x: auto; }
.dev-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
.dev-table th, .dev-table td { padding: 9px 11px; border-top: 1px solid var(--line); vertical-align: top; }
.dev-table thead th { background: var(--canvas); color: var(--muted); font-size: 12px; font-weight: 600; }
.dev-table tbody th { font-weight: 500; }
.dev-blocked { color: #b42318; font-weight: 600; }
.dev-finding-summary { display: block; margin-top: 4px; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.dev-reject { color: #b42318; overflow-wrap: anywhere; }

@media (max-width: 700px) {
  .dev-header, .dev-section, .dev-steps { padding-inline: 12px; }
}
</style>
