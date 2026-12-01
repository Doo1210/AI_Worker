<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { RefreshCw, Save } from 'lucide-vue-next'
import {
  errorMessage, isInvalidAddress, isSettingsDisabled, loadPlatformSettings, savePlatformSettings,
  type PlatformSettings,
} from '@/stores/platformAdmin'

// 平台控制台 · 平台配置（P 切片）：汇总网关、模型网关、插件平台生效中的配置。
// 这些值大多来自各进程的部署环境变量，网关只做读取聚合；运行期不可改，
// 页面在每个值旁标注来源变量名，改动需改部署配置并重启对应进程（网关 / 模型网关 / 插件平台）后生效。
//
// 例外是模型网关「上游」与私有仓库「仓库地址」：两者支持运行期热更新——
// 保存后立即对下游进程生效（不重启），因此这里提供输入框与「保存」按钮，
// 保存前二次确认，失败时直接展示后端 message（未启用时 409，按「未启用，无法修改」提示）。
const settings = ref<PlatformSettings>()
const loading = ref(true)
const loaded = ref(false)
const error = ref('')

// 可编辑项：默认填当前生效值，保存成功后用后端返回的 settings 覆盖。
const modelUpstream = ref('')
const registryUrl = ref('')
const savingModel = ref(false)
const savingRegistry = ref(false)
const modelError = ref('')
const registryError = ref('')

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const priceFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })

// 协议按实现名展示：未知值原样输出，不臆造说明。
const protocolLabels: Record<string, string> = { anthropic: 'Anthropic Messages' }

const gateway = computed(() => settings.value?.gateway)
// model/plugins 为 null 表示对应进程未启用（环境变量未配置或进程未启动）。
const model = computed(() => settings.value?.model ?? null)
const plugins = computed(() => settings.value?.plugins ?? null)
// 计费单价来自网关进程的 BILLING_PRICE_PER_1K；旧版本网关没有该字段时按不可用显示。
const billing = computed(() => settings.value?.billing ?? null)
// 作用域列表单独收敛成数组：模板里 v-for 不直接对可能为 null 的 plugins 取值。
const pluginScopes = computed(() => plugins.value?.scopes ?? [])
// 模型网关是否已启用（但配置读不到）：模板里嵌套 v-else 不直接对可能为 null 的 gateway 取值。
const modelUnreadable = computed(() => Boolean(gateway.value?.agentMode))

function formatTime(value: string | undefined) {
  if (!value) return '未记录'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date)
}

function protocolLabel(value: string | undefined) {
  if (!value) return '—'
  return protocolLabels[value] ? `${protocolLabels[value]}（${value}）` : value
}

function priceText(value: number) {
  return Number.isFinite(value) ? priceFormat.format(value) : '—'
}

// 地址比较时忽略末尾斜杠：后端分别存 origin（上游）与去掉末尾斜杠的仓库地址。
function normalizeAddress(value: string) {
  return value.trim().replace(/\/+$/, '')
}

// 与后端一致地只接受 http(s) 地址，避免把明显写错的串提交上去。
function validAddress(value: string) {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname)
  } catch {
    return false
  }
}

// 用一次读取同时刷新只读值与两个输入框；刷新失败时保留已显示的内容。
function applySettings(next: PlatformSettings) {
  settings.value = next
  modelUpstream.value = next.model?.upstream ?? ''
  registryUrl.value = next.plugins?.registryUrl ?? ''
}

async function load() {
  loading.value = true
  try {
    applySettings(await loadPlatformSettings())
    error.value = ''
  } catch (cause) {
    // 刷新失败时保留已显示的配置，避免把已读到的值清空。
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
    loaded.value = true
  }
}

// 保存失败：后端 message 原样展示；未启用（409 MODEL_DISABLED / PLUGINS_DISABLED）额外标注无法修改。
function saveErrorText(cause: unknown) {
  const message = errorMessage(cause)
  if (isSettingsDisabled(cause)) return `未启用，无法修改：${message}`
  if (isInvalidAddress(cause)) return `地址非法：${message}`
  return message
}

async function saveModelUpstream() {
  const current = model.value
  if (!current || savingModel.value) return
  const value = normalizeAddress(modelUpstream.value)
  if (!value) {
    modelError.value = '请填写上游地址'
    return
  }
  if (value === normalizeAddress(current.upstream)) {
    modelError.value = ''
    ElMessage.info('与当前生效的上游地址相同，未提交修改')
    return
  }
  if (!validAddress(value)) {
    modelError.value = '上游地址格式无效，需要是 http(s) 地址，例如 https://api.example.com'
    return
  }
  try {
    await ElMessageBox.confirm(
      `将把模型网关上游从「${current.upstream}」改为「${value}」。这是运行期热更新：保存后立即对之后发起的模型请求生效，无需重启进程，已建立的连接不受影响。`,
      '修改模型上游？',
      { confirmButtonText: '保存并生效', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  savingModel.value = true
  modelError.value = ''
  try {
    applySettings(await savePlatformSettings({ modelUpstream: value }))
    ElMessage.success('已更新模型上游，后续请求立即使用新地址')
  } catch (cause) {
    modelError.value = saveErrorText(cause)
    ElMessage.error(modelError.value)
  } finally {
    savingModel.value = false
  }
}

async function saveRegistryUrl() {
  const current = plugins.value
  if (!current || savingRegistry.value) return
  const value = normalizeAddress(registryUrl.value)
  if (!value) {
    registryError.value = '请填写仓库地址'
    return
  }
  if (value === normalizeAddress(current.registryUrl)) {
    registryError.value = ''
    ElMessage.info('与当前生效的仓库地址相同，未提交修改')
    return
  }
  if (!validAddress(value)) {
    registryError.value = '仓库地址格式无效，需要是 http(s) 地址，例如 http://registry.internal:4873'
    return
  }
  try {
    await ElMessageBox.confirm(
      `将把私有仓库地址从「${current.registryUrl}」改为「${value}」。这是运行期热更新：插件平台之后从新地址读取版本与元数据，租户已启用的插件分发关系不变。`,
      '修改私有仓库地址？',
      { confirmButtonText: '保存并生效', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  savingRegistry.value = true
  registryError.value = ''
  try {
    applySettings(await savePlatformSettings({ registryUrl: value }))
    ElMessage.success('已更新私有仓库地址，后续版本读取使用新地址')
  } catch (cause) {
    registryError.value = saveErrorText(cause)
    ElMessage.error(registryError.value)
  } finally {
    savingRegistry.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page page-surface">
    <div class="page-toolbar platform-toolbar">
      <div class="platform-heading">
        <h1>平台配置</h1>
        <p class="muted">网关、模型网关与插件平台当前生效的配置。模型上游与私有仓库地址可在运行期修改，其余项只读。</p>
      </div>
      <div class="page-toolbar-controls">
        <el-button :icon="RefreshCw" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <p class="settings-callout" role="note">
      这些配置来自部署环境变量，页面上只读；改动需更新部署配置并重启对应进程
      （网关 / 模型网关 / 插件平台）后才会生效，每项右侧标注了来源变量名。
      例外是模型网关的「上游」与私有仓库的「仓库地址」：这两项支持运行期热更新，
      保存后立即对后续请求生效，无需重启进程。
    </p>

    <p v-if="error" class="platform-alert" role="alert">平台配置加载失败：{{ error }}</p>

    <p v-if="loading && !loaded" class="platform-note muted">正在加载平台配置…</p>
    <template v-else-if="gateway">
      <!-- 网关：所有请求的入口，负责登录、拉起用户 Host 与签发短时凭证。 -->
      <section class="settings-section" aria-labelledby="settings-gateway-title">
        <h2 id="settings-gateway-title" class="settings-title">网关</h2>
        <div class="settings-table-wrap">
          <table class="platform-table settings-table">
            <tbody>
              <tr>
                <th scope="row">公开地址</th>
                <td><code class="settings-value">{{ gateway.publicUrl }}</code> <span class="settings-source">PUBLIC_URL</span></td>
                <td class="settings-hint">客户端访问网关的对外地址；未设置时取当前请求来源。</td>
              </tr>
              <tr>
                <th scope="row">Host 档位</th>
                <td><code class="settings-value">{{ gateway.hostFlavor }}</code> <span class="settings-source">HOST_FLAVOR</span></td>
                <td class="settings-hint">用户 Host 使用的 DSH 档位（slim / web / agent）。</td>
              </tr>
              <tr>
                <th scope="row">模型网关</th>
                <td>
                  <el-tag size="small" :type="gateway.agentMode ? 'success' : 'info'" effect="light">
                    {{ gateway.agentMode ? '已启用' : '未启用' }}
                  </el-tag>
                  <span class="settings-source">MODEL_GATEWAY_URL</span>
                </td>
                <td class="settings-hint">启用后模型调用经模型网关转发并记用量；未启用时该地址为空。</td>
              </tr>
              <tr>
                <th scope="row">企业服务地址</th>
                <td><code class="settings-value">{{ gateway.enterpriseUrl }}</code> <span class="settings-source">ENTERPRISE_URL</span></td>
                <td class="settings-hint">资源读写与权限判定的唯一入口。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 模型网关：唯一持有模型 Key 的进程；上游地址可在运行期热更新。 -->
      <section class="settings-section" aria-labelledby="settings-model-title">
        <h2 id="settings-model-title" class="settings-title">
          模型网关
          <el-tag v-if="!model" size="small" type="info" effect="light">
            {{ gateway.agentMode ? '配置不可读' : '未启用' }}
          </el-tag>
        </h2>
        <div v-if="model" class="settings-table-wrap">
          <table class="platform-table settings-table">
            <tbody>
              <tr>
                <th scope="row">上游</th>
                <td>
                  <div class="settings-edit-row">
                    <el-input
                      v-model="modelUpstream"
                      class="settings-edit-input"
                      placeholder="https://api.example.com"
                      aria-label="模型网关上游地址"
                      :disabled="savingModel"
                      @keyup.enter="saveModelUpstream"
                    />
                    <el-button
                      type="primary"
                      :icon="Save"
                      :loading="savingModel"
                      @click="saveModelUpstream"
                    >保存</el-button>
                  </div>
                  <span class="settings-source">MODEL_UPSTREAM</span>
                  <p v-if="modelError" class="settings-field-error" role="alert">{{ modelError }}</p>
                </td>
                <td class="settings-hint">
                  模型请求实际转发的上游地址（含协议与端口）。运行期可改：保存后立即热更新，只影响之后发起的请求。
                </td>
              </tr>
              <tr>
                <th scope="row">启动时间</th>
                <td>
                  <time :datetime="model?.startedAt">{{ formatTime(model?.startedAt) }}</time>
                  <span class="settings-source">进程启动时间</span>
                </td>
                <td class="settings-hint">模型网关进程的启动时刻；重启后重新计时。</td>
              </tr>
              <tr>
                <th scope="row">协议</th>
                <td><code class="settings-value">{{ protocolLabel(model?.protocol) }}</code> <span class="settings-source">网关实现</span></td>
                <td class="settings-hint">模型网关转发使用的上游协议。</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="settings-empty muted">
          <template v-if="modelUnreadable">
            未能读取模型网关配置：网关已启用模型转发，但模型网关未返回配置（可能进程未启动或未就绪）。可刷新重试。
          </template>
          <template v-else>
            模型网关未启用：未配置 MODEL_GATEWAY_URL。启用后需要重启网关让其生效。
          </template>
        </p>
      </section>

      <!-- 插件平台与私有仓库：扫描、审核与按租户×角色分发；仓库地址可在运行期热更新。 -->
      <section class="settings-section" aria-labelledby="settings-plugins-title">
        <h2 id="settings-plugins-title" class="settings-title">
          插件平台与私有仓库
          <el-tag v-if="!plugins" size="small" type="info" effect="light">未启用</el-tag>
        </h2>
        <div v-if="plugins" class="settings-table-wrap">
          <table class="platform-table settings-table">
            <tbody>
              <tr>
                <th scope="row">仓库地址</th>
                <td>
                  <div class="settings-edit-row">
                    <el-input
                      v-model="registryUrl"
                      class="settings-edit-input"
                      placeholder="http://registry.internal:4873"
                      aria-label="私有仓库地址"
                      :disabled="savingRegistry"
                      @keyup.enter="saveRegistryUrl"
                    />
                    <el-button
                      type="primary"
                      :icon="Save"
                      :loading="savingRegistry"
                      @click="saveRegistryUrl"
                    >保存</el-button>
                  </div>
                  <span class="settings-source">REGISTRY_URL</span>
                  <p v-if="registryError" class="settings-field-error" role="alert">{{ registryError }}</p>
                </td>
                <td class="settings-hint">
                  私有 npm 仓库（Verdaccio）的内部地址，插件平台从这里读取版本。运行期可改：保存后立即热更新，影响之后的版本读取。
                </td>
              </tr>
              <tr>
                <th scope="row">公开地址</th>
                <td><code class="settings-value">{{ plugins?.publicUrl }}</code> <span class="settings-source">PUBLIC_URL</span></td>
                <td class="settings-hint">租户 Host 访问插件平台与仓库入口的地址。</td>
              </tr>
              <tr>
                <th scope="row">作用域</th>
                <td>
                  <span class="settings-chips">
                    <code v-for="scope in pluginScopes" :key="scope">{{ scope }}</code>
                  </span>
                  <span class="settings-source">PLUGIN_SCOPES</span>
                </td>
                <td class="settings-hint">平台管理与扫描的包作用域；不在作用域内的包不会被分发。</td>
              </tr>
              <tr>
                <th scope="row">已知问题依赖</th>
                <td>
                  <strong class="settings-value">{{ plugins?.advisories }}</strong> 条
                  <span class="settings-source">ADVISORIES_FILE</span>
                </td>
                <td class="settings-hint">漏洞与恶意包情报的条目数，扫描时据此判定严重/高危。</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="settings-empty muted">
          插件平台未启用或配置不可读：未配置 PLUGINS_URL、插件平台进程未启动，或读取配置失败。
          启用后需要重启网关让其生效，读取失败可直接刷新重试。
        </p>
      </section>

      <!-- 计费：平台用量页的「估算费用」按这里的单价折算，只做参考，不是账单金额。 -->
      <section class="settings-section" aria-labelledby="settings-billing-title">
        <h2 id="settings-billing-title" class="settings-title">计费</h2>
        <div v-if="billing" class="settings-table-wrap">
          <table class="platform-table settings-table">
            <tbody>
              <tr>
                <th scope="row">单价</th>
                <td>
                  <strong class="settings-value">{{ priceText(billing.pricePer1kTokens) }}</strong> 元 / 千 Token
                  <span class="settings-source">BILLING_PRICE_PER_1K</span>
                </td>
                <td class="settings-hint">
                  平台用量页的「估算费用」= 输入与输出 Token 合计 × 单价 ÷ 1000；按平台配置估算，非账单。
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="settings-empty muted">
          未读取到计费单价：网关未返回 billing 字段。平台用量页的「估算费用」会显示为不可用，其它用量统计不受影响。
        </p>
      </section>
    </template>
    <el-empty
      v-else-if="loaded"
      :image-size="84"
      :description="error ? '平台配置加载失败，请刷新重试' : '还没有平台配置'"
    />
  </div>
</template>

<style scoped>
.settings-callout {
  margin: 0 16px 14px;
  padding: 11px 14px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  border-radius: 8px;
  background: var(--canvas);
  font-size: 13px;
  line-height: 1.7;
}
.settings-section { padding: 0 16px 18px; }
.settings-section + .settings-section { border-top: 1px solid var(--line); padding-top: 14px; }
.settings-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 14px; font-weight: 660; }
.settings-table-wrap { overflow-x: auto; }
.settings-table { width: 100%; }
.settings-table th { width: 132px; }
.settings-table td:nth-child(2) { width: 44%; }
.settings-value { font-variant-numeric: tabular-nums; }
.settings-source {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--canvas);
  color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  white-space: nowrap;
}
/* 可编辑项：输入框与保存按钮同一行，来源标签单独占一行，校验/后端错误就地显示。 */
.settings-edit-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 6px; }
.settings-edit-row :deep(.el-button) { margin: 0; }
.settings-edit-input { width: min(320px, 100%); }
.settings-field-error { margin: 6px 0 0; color: #b42318; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.settings-chips { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.settings-chips code { padding: 1px 6px; border: 1px solid var(--line); border-radius: 5px; background: var(--canvas); font-size: 12px; }
.settings-hint { color: var(--muted); font-size: 12px; line-height: 1.6; }
.settings-empty {
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--canvas);
  font-size: 13px;
  line-height: 1.6;
}

@media (max-width: 700px) {
  .settings-callout { margin-inline: 12px; }
  .settings-section { padding-inline: 12px; }
  .settings-table th { width: auto; }
  .settings-table td:nth-child(2) { width: auto; }
  .settings-edit-input { width: 100%; }
  .settings-edit-row :deep(.el-button) { flex: none; }
}
</style>
