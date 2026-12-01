<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Download, RefreshCw } from 'lucide-vue-next'
import { api } from '@/backend'
import { usePlatformStore } from '@/stores/platform'

// GET /api/tenant/plugins（仅租户管理员）：本租户启用的插件，以及平台插件目录视图。
// 目录里的 manifest 已被平台移除，只剩版本、审核状态与依赖，够界面展示与选择导出。
interface PluginVersion {
  version: string
  review?: { state?: string }
  dependencies?: string[]
  scan?: { blocked?: boolean }
}

interface PluginPackage {
  name: string
  kind?: string
  title?: { zh?: string; en?: string }
  description?: { zh?: string; en?: string }
  publisher?: { name?: string }
  versions: PluginVersion[]
}

interface TenantPluginsResponse {
  plugins: Record<string, string[]>
  catalog: PluginPackage[]
}

// 导出返回的交付清单：服务端会从勾选的根包出发自动补齐受管依赖。
interface ExportPackage {
  name: string
  version: string
  autoAdded?: boolean
  requestedBy?: string[]
}

interface ExportManifest {
  manifestVersion: number
  order?: string[]
  packages: ExportPackage[]
}

interface ExportOutcome {
  autoAdded: ExportPackage[]
  order: string[]
  packageCount: number
}

const roleLabels: Record<string, string> = { viewer: '查看', editor: '编辑', 'org-admin': '组织管理员' }

const platform = usePlatformStore()
// 租户管理员判断沿用管理后台的口径（平台管理人员不出现在本工作台账号里）。
const isTenantAdmin = computed(() => platform.currentUser.role === 'admin')

const catalog = ref<PluginPackage[]>([])
const enabled = ref<Record<string, string[]>>({})
const selected = ref<string[]>([])
const loading = ref(true)
const loadError = ref('')
const exporting = ref(false)
const exportError = ref('')
const exportResult = ref<ExportOutcome>()
const bytesFormat = new Intl.NumberFormat('zh-CN')

// 只有平台已批准的版本可以导出（与后端 409 NOT_APPROVED 的口径一致）。
// 租户管理员另外限本租户已启用的包（后端仍会按会话租户再校一次，前端只做提示与过滤）。
const exportable = computed(() => catalog.value
  .filter(pkg => !isTenantAdmin.value || (enabled.value[pkg.name]?.length ?? 0) > 0)
  .map(pkg => ({ pkg, versions: pkg.versions.filter(version => version.review?.state === 'approved') }))
  .filter(row => row.versions.length)
  .sort((first, second) => first.pkg.name.localeCompare(second.pkg.name)))
const enabledCount = computed(() => Object.keys(enabled.value).filter(name => enabled.value[name]?.length).length)

function versionKey(pkg: PluginPackage, version: PluginVersion) {
  return `${pkg.name}@${version.version}`
}

function packageTitle(pkg: PluginPackage) {
  return pkg.title?.zh || pkg.name
}

function packageDescription(pkg: PluginPackage) {
  return pkg.description?.zh ?? ''
}

function enabledRoles(name: string) {
  return (enabled.value[name] ?? []).map(role => roleLabels[role] ?? role).join('、')
}

// 勾选/取消一个可导出版本（name@version）。
function toggleVersion(key: string) {
  selected.value = selected.value.includes(key)
    ? selected.value.filter(item => item !== key)
    : [...selected.value, key]
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '—'
  if (value < 1024) return `${bytesFormat.format(value)} B`
  return `${bytesFormat.format(Math.round(value / 1024))} KB`
}

function localDate() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

async function loadCatalog() {
  loading.value = true
  loadError.value = ''
  try {
    const response = await api<TenantPluginsResponse>('/api/tenant/plugins')
    catalog.value = Array.isArray(response.catalog) ? response.catalog : []
    enabled.value = response.plugins ?? {}
    // 目录刷新后丢掉已不存在的选择，避免导出提交过期版本。
    const allowed = new Set(exportable.value.flatMap(row => row.versions.map(version => versionKey(row.pkg, version))))
    selected.value = selected.value.filter(key => allowed.has(key))
  } catch (cause) {
    catalog.value = []
    enabled.value = {}
    selected.value = []
    loadError.value = message(cause)
  } finally {
    loading.value = false
  }
}

// 导出：按勾选的 name@version 拼查询参数，成功后用 Blob 下载交付清单 JSON。
// 服务端会从根包依赖出发自动补齐受管依赖，返回里带 autoAdded/requestedBy，这里列出补齐结果。
async function exportSelected() {
  if (!selected.value.length || exporting.value) return
  exporting.value = true
  exportError.value = ''
  exportResult.value = undefined
  try {
    const query = new URLSearchParams({ packages: selected.value.join(',') })
    const manifest = await api<ExportManifest>(`/api/plugins/export?${query.toString()}`)
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `wanwu-plugins-${localDate()}.json`
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    const packages = Array.isArray(manifest.packages) ? manifest.packages : []
    const autoAdded = packages.filter(row => row.autoAdded)
    exportResult.value = {
      autoAdded,
      order: Array.isArray(manifest.order) && manifest.order.length ? manifest.order : packages.map(row => row.name),
      packageCount: packages.length,
    }
    ElMessage.success(autoAdded.length
      ? `已导出 ${packages.length} 个插件包（自动补齐 ${autoAdded.length} 个依赖）`
      : `已导出 ${packages.length || selected.value.length} 个插件版本`)
  } catch (cause) {
    // 后端 message 含依赖路径（缺包、未批准、范围不满足、租户未启用等），原样展示，不只弹「导出失败」。
    exportError.value = message(cause)
    ElMessage.error(exportError.value)
  } finally {
    exporting.value = false
  }
}

onMounted(loadCatalog)
</script>

<template>
  <section class="page page-surface" aria-label="插件应用">
    <header class="plugins-header">
      <div class="plugins-intro">
        <h1 class="plugins-title">插件应用</h1>
        <p class="muted">本租户已启用的平台插件与市场目录。交付包只包含平台已批准的版本，用于离线环境或跨环境迁移。</p>
      </div>
      <div class="plugins-actions">
        <el-button :icon="RefreshCw" :loading="loading" @click="loadCatalog">刷新</el-button>
        <template v-if="isTenantAdmin">
          <el-button :icon="Download" :loading="exporting" :disabled="!selected.length" @click="exportSelected">导出交付包</el-button>
        </template>
      </div>
    </header>

    <p v-if="loading && !catalog.length" class="plugins-note muted">正在加载插件目录…</p>
    <section v-else-if="loadError" class="panel plugins-message">
      <p role="alert">插件目录加载失败：{{ loadError }}</p>
      <el-button :icon="RefreshCw" @click="loadCatalog">重试</el-button>
    </section>

    <template v-else>
      <p class="plugins-summary muted">
        {{ enabledCount }} 个插件已对本租户启用 · 已选 {{ selected.length }} 个已批准版本
        <template v-if="isTenantAdmin && selected.length">· <button type="button" class="plugins-clear" @click="selected = []">清空选择</button></template>
      </p>
      <p v-if="isTenantAdmin" class="plugins-summary muted">
        可导出项限本租户已启用的已批准版本；服务端会从所选包出发自动补齐受管依赖，租户范围外的依赖会明确报错。
      </p>

      <p v-if="exportError" class="plugins-note plugins-error" role="alert">导出失败：{{ exportError }}</p>

      <section v-if="exportResult" class="panel plugins-message" aria-labelledby="plugins-export-result">
        <h2 id="plugins-export-result" class="section-title">导出结果</h2>
        <p v-if="exportResult.autoAdded.length">
          已自动补齐 {{ exportResult.autoAdded.length }} 个依赖：
          <template v-for="(item, index) in exportResult.autoAdded" :key="`${item.name}@${item.version}`">
            <code>{{ item.name }}@{{ item.version }}</code>（被 {{ item.requestedBy?.join('、') || '所选插件' }} 依赖）{{ index === exportResult.autoAdded.length - 1 ? '' : '；' }}
          </template>
        </p>
        <p v-else class="muted">没有需要自动补齐的依赖：所选插件的受管依赖都已在清单里，或本身没有受管依赖。</p>
        <p class="muted">共 {{ exportResult.packageCount }} 个插件包；安装顺序（被依赖在前）：{{ exportResult.order.join(' → ') || '—' }}</p>
      </section>

      <div v-if="exportable.length" class="plugins-groups" role="group" aria-label="已批准版本">
        <section v-for="row in exportable" :key="row.pkg.name" class="plugin-card">
          <header class="plugin-card-head">
            <div class="plugin-card-title">
              <h2>{{ packageTitle(row.pkg) }}</h2>
              <p class="muted">
                <code>{{ row.pkg.name }}</code>
                <template v-if="packageDescription(row.pkg)"> · {{ packageDescription(row.pkg) }}</template>
              </p>
            </div>
            <div class="plugin-tags">
              <el-tag v-if="enabledRoles(row.pkg.name)" size="small" type="success" effect="light">已启用 · {{ enabledRoles(row.pkg.name) }}</el-tag>
              <el-tag v-else size="small" type="info" effect="plain">未启用</el-tag>
              <el-tag v-if="row.pkg.kind === 'platform'" size="small" type="warning" effect="plain">平台控制面</el-tag>
            </div>
          </header>
          <div class="plugin-versions">
            <el-checkbox
              v-for="version in row.versions"
              :key="versionKey(row.pkg, version)"
              :model-value="selected.includes(versionKey(row.pkg, version))"
              @change="toggleVersion(versionKey(row.pkg, version))"
            >
              <span class="plugin-version">{{ row.pkg.name }}@{{ version.version }}</span>
            </el-checkbox>
          </div>
        </section>
      </div>
      <el-empty v-else :image-size="84" description="还没有已批准的插件版本" />
    </template>
  </section>
</template>

<style scoped>
.plugins-header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 14px 16px; }
.plugins-title { margin: 0 0 6px; font-size: 19px; font-weight: 700; }
.plugins-intro p { margin: 0; max-width: 680px; line-height: 1.6; }
.plugins-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.plugins-actions > .el-button { margin: 0; }
.plugins-file { display: none; }
.plugins-summary { margin: 0; padding: 0 16px 10px; font-size: 12px; }
.plugins-clear { padding: 0; border: 0; background: transparent; color: var(--accent); font: inherit; cursor: pointer; text-decoration: underline; }
.plugins-note { margin: 0; padding: 12px 16px; }
.plugins-error { color: #b42318; }
.plugins-message { margin: 0 16px 12px; padding: 14px 16px; }
.plugins-message p { margin: 0; line-height: 1.6; }
.plugins-message p + p { margin-top: 6px; }
.plugins-message > .el-button { margin-top: 10px; }
.plugins-message-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
.plugins-table-wrap { overflow-x: auto; margin-top: 10px; }
.plugins-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
.plugins-table th, .plugins-table td { padding: 9px 11px; border-top: 1px solid var(--line); white-space: nowrap; }
.plugins-table thead th { background: var(--canvas); color: var(--muted); font-size: 12px; font-weight: 600; }
.plugins-table td { color: var(--muted); }
.plugins-groups { display: grid; gap: 12px; padding: 0 16px 16px; }
.plugin-card { border: 1px solid var(--line); border-radius: 12px; background: var(--surface); padding: 13px 15px; }
.plugin-card-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
.plugin-card-title { min-width: 0; }
.plugin-card-title h2 { margin: 0; font-size: 15px; font-weight: 660; overflow-wrap: anywhere; }
.plugin-card-title p { margin: 4px 0 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.plugin-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.plugin-versions { display: grid; gap: 4px; margin-top: 10px; }
.plugin-versions > * { height: auto; margin: 0; white-space: normal; }
.plugin-version { font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }

@media (max-width: 700px) {
  .plugins-header { padding: 12px; }
  .plugins-summary { padding: 0 12px 8px; }
  .plugins-message { margin: 0 12px 10px; padding: 12px; }
  .plugins-groups { padding: 0 12px 12px; }
  .plugins-actions > .el-button { margin: 0; }
}
</style>
