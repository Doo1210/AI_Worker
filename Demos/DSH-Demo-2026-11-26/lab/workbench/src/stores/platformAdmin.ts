// 平台管理员控制台（P 切片）的数据访问层。
//
// 平台管理员看的是跨租户的管理面：租户目录、插件审核与分发、全平台模型用量与审计。
// 这些接口都要求 platformAdmin（网关按会话实时判定），失败时直接把后端 message 抛给页面，
// 页面不再自己拼错误文案；需要区分状态的分支用 status/code 判断。
import { api, type ApiError } from '@/backend'

// ---------- 租户管理 ----------
// 租户状态由平台管理员切换：停用后该租户登录返回 403 TENANT_DISABLED，
// 已登录会话的后续请求返回 401 TENANT_DISABLED（网关按租户状态实时判定，不等会话过期）。
export type PlatformTenantStatus = 'active' | 'disabled'

// 租户配额：成员上限与每月 Token 上限（平台管理员按租户设定，后端 400 INVALID_QUOTA 兜底校验）。
export interface TenantQuota {
  members: number
  tokensPerMonth: number
}

export interface PlatformTenant {
  id: string
  name: string
  orgs: number
  users: number
  status: PlatformTenantStatus
  // 配额与到期日由企业服务按租户保存；旧数据缺失时页面按「—」显示，不猜测默认值。
  quota?: TenantQuota
  // 到期日只到天（YYYY-MM-DD），与后端一致；不是时间戳。
  renewalAt?: string
}

export interface TenantQuotaResult {
  id: string
  quota: TenantQuota
}

export interface TenantRenewResult {
  id: string
  renewalAt: string
}

export interface PlatformTenantCreated extends Omit<PlatformTenant, 'status'> {
  // 新建租户时同步创建的一级组织，后续给该租户配插件/成员都用它。
  defaultOrgId: string
}

export interface TenantStatusResult {
  id: string
  status: PlatformTenantStatus
}

// 租户成员目录（只读，不含业务数据）：姓名、账号状态、是否租户管理员、组织与角色。
// 组织只有 orgId——平台目录不持有客户组织名，页面直接显示 ID，不猜名称。
export interface TenantMember {
  id: string
  name: string
  status: string
  tenantAdmin: boolean
  memberships: { orgId: string; role: string }[]
}

export interface TenantMembers {
  tenantId: string
  members: TenantMember[]
}

// ---------- 平台审计（跨租户） ----------
export interface PlatformAuditRow {
  at: string
  userId: string
  tenantId: string
  orgId?: string
  hostId?: string
  action: string
  resourceId?: string
  result?: unknown
}

export interface PlatformAuditResponse {
  total: number
  rows: PlatformAuditRow[]
}

// ---------- 平台用量（模型网关） ----------
export interface PlatformUsageTotal {
  tenantId: string
  userId: string
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  delegated: number
}

export interface PlatformUsageRecord {
  at: string
  tenantId: string
  userId: string
  hostId?: string
  delegation?: unknown
  status?: number
  ms?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
}

export interface PlatformUsage {
  totals: PlatformUsageTotal[]
  recent?: PlatformUsageRecord[]
}

// 模型网关未启用时网关返回 available:false，页面只展示 reason。
export type PlatformUsageResponse =
  | { available: true; usage: PlatformUsage }
  | { available: false; reason?: string; usage?: undefined }

// ---------- 插件审核 ----------
export type PluginReviewState = 'pending' | 'approved' | 'rejected'

export interface PluginReview {
  state: PluginReviewState
  by?: string
  at?: string
  note?: string
}

export interface PluginScanFinding {
  severity: string
  detail: string
}

export interface PluginScan {
  blocked: boolean
  findings: PluginScanFinding[]
}

export interface PluginVersion {
  version: string
  publishedAt?: string
  dependencies?: string[]
  // 平台声明可被只读列表；engines 是插件包对运行时的版本要求。
  readOnlyTools?: string[]
  engines?: Record<string, string>
  review?: PluginReview
  scan?: PluginScan
}

export interface PluginPackage {
  name: string
  // platform 是平台控制面插件，只由运维部署，不能对租户启用。
  kind?: 'platform' | 'host'
  title?: { zh?: string; en?: string }
  description?: { zh?: string; en?: string }
  publisher?: { name?: string; type?: string }
  versions: PluginVersion[]
}

export interface PluginReviewResult {
  name: string
  version: string
  review: PluginReview
}

// ---------- 开发者提交审核 ----------
// 开发者上传 .tgz 后生成的提交记录：状态、提交人、扫描结论与审核意见。
// 与"从仓库目录审核已有版本"不同：这里审核的是尚未发布到私有仓库的包，通过后仍需发布才进入分发目录。
export interface PluginSubmission {
  id: string
  name: string
  version: string
  state: PluginReviewState
  submittedBy: string
  at: string
  scan: PluginScan
  manifest?: Record<string, unknown>
  review?: PluginReview | null
}

export interface PluginSubmissionList {
  submissions: PluginSubmission[]
}

// 预览：只解析并扫描，不入库，供开发者确认包名/版本/扫描结论后再正式提交。
export interface PluginSubmissionPreview {
  preview: true
  name: string
  version: string
  manifest: Record<string, unknown>
  scan: PluginScan
}

// ---------- 租户插件分发 ----------
// { 包名: [角色...] }；角色空数组表示不启用。
// versionPolicies 为可选版本策略：exact / range / latest-approved；缺省由后端按 latest-approved 处理。
export type PluginVersionPolicy =
  | { mode: 'exact'; version: string }
  | { mode: 'range'; range: string; allowPrerelease?: boolean }
  | { mode: 'latest-approved' }

export interface TenantPluginMap {
  plugins: Record<string, string[]>
  versionPolicies?: Record<string, PluginVersionPolicy>
}

export interface TenantPluginsSaved extends TenantPluginMap {
  addedDependencies?: string[]
}

export const pluginRoles = ['viewer', 'editor', 'org-admin'] as const
export type PluginRole = (typeof pluginRoles)[number]

export const pluginRoleLabels: Record<PluginRole, string> = {
  viewer: '查看',
  editor: '编辑',
  'org-admin': '组织管理员',
}

// ---------- 平台配置（运行期） ----------
// 大部分值来自各进程的部署环境变量，网关只做读取聚合；运行期不可改，改部署配置后需重启对应进程。
// 例外是模型网关「上游」与私有仓库「仓库地址」：平台管理员可在这里热更新，保存后立即对后续请求生效。
// model/plugins 为 null 表示对应进程未启用（部署环境变量未配置或进程未启动）。
export interface PlatformGatewaySettings {
  publicUrl: string
  hostFlavor: string
  agentMode: boolean
  enterpriseUrl: string
}

export interface PlatformModelSettings {
  upstream: string
  startedAt: string
  protocol: string
}

export interface PlatformPluginsSettings {
  registryUrl: string
  publicUrl: string
  scopes: string[]
  // 已知问题依赖（漏洞/恶意包情报）的条数，不是插件版本数。
  advisories: number
}

// 计费单价（元 / 千 Token），来自网关进程的 BILLING_PRICE_PER_1K。
// 旧版本网关没有该字段，页面按「不可用」显示，不用 0 冒充。
export interface PlatformBillingSettings {
  pricePer1kTokens: number
}

export interface PlatformSettings {
  gateway: PlatformGatewaySettings
  model: PlatformModelSettings | null
  plugins: PlatformPluginsSettings | null
  billing?: PlatformBillingSettings
}

// 运行期可改的两项：只提交要改的字段，其余配置仍由部署环境决定。
export interface PlatformSettingsPatch {
  modelUpstream?: string
  registryUrl?: string
}

// ---------- 平台运维（健康检查与运行指标） ----------
// 健康检查逐项探测企业服务 / 模型网关 / 插件平台 / 网关；未启用的组件记 ok:false 并带 error。
export interface PlatformHealthCheck {
  // 后端固定为 enterprise/model/plugins/gateway；未知名称原样展示，不隐藏。
  name: string
  ok: boolean
  latencyMs: number
  error?: string
}

export interface PlatformHealth {
  at: string
  latencyMs: number
  ok: boolean
  checks: PlatformHealthCheck[]
}

// 运行指标是网关进程的即时快照：uptime/memory 为进程自身，hosts/tasks/tenants 为内存中的计数。
export interface PlatformMetrics {
  uptimeSeconds: number
  memoryBytes: number
  sessions: number
  hosts: { total: number; online: number }
  tasks: { scheduled: number; running: number }
  tenants: { total: number; disabled: number }
}

// ---------- 调用封装 ----------
// 所有失败都以 Error 抛出，message 为后端给出的中文说明（空/超长名称、扫描拦截、插件平台未配置等）。

export function loadTenants() {
  return api<PlatformTenant[]>('/api/platform/tenants')
}

export function createTenant(name: string) {
  return api<PlatformTenantCreated>('/api/platform/tenants', { name })
}

// 停用/启用租户：status 只接受 active/disabled，后端按 400 INVALID_STATUS、404 TENANT_NOT_FOUND 拒绝。
export function setTenantStatus(tenantId: string, status: PlatformTenantStatus) {
  return api<TenantStatusResult>(`/api/platform/tenants/${encodeURIComponent(tenantId)}/status`, { status })
}

export function loadTenantMembers(tenantId: string) {
  return api<TenantMembers>(`/api/platform/tenants/${encodeURIComponent(tenantId)}/members`)
}

// 配额修改只回传 { id, quota }，页面据此更新该行后仍以租户目录为准（审计由企业服务记录）。
export function updateTenantQuota(tenantId: string, quota: TenantQuota) {
  return api<TenantQuotaResult>(`/api/platform/tenants/${encodeURIComponent(tenantId)}/quota`, {
    members: quota.members,
    tokensPerMonth: quota.tokensPerMonth,
  })
}

// 续期：在后端保存的到期日上顺延 months 个月，返回新的到期日（YYYY-MM-DD）。
export function renewTenant(tenantId: string, months: number) {
  return api<TenantRenewResult>(`/api/platform/tenants/${encodeURIComponent(tenantId)}/renew`, { months })
}

export function loadPlatformSettings() {
  return api<PlatformSettings>('/api/platform/settings')
}

// 运行期修改模型上游 / 私有仓库地址：成功时后端返回更新后的完整 settings。
// 未启用对应组件时返回 409 MODEL_DISABLED / PLUGINS_DISABLED，地址非法返回 400。
export function savePlatformSettings(patch: PlatformSettingsPatch) {
  return api<PlatformSettings>('/api/platform/settings', patch)
}

export function loadPlatformHealth() {
  return api<PlatformHealth>('/api/platform/health')
}

export function loadPlatformMetrics() {
  return api<PlatformMetrics>('/api/platform/metrics')
}

export function loadPlatformAudit(options: { tenantId?: string; limit?: number } = {}) {
  const params = new URLSearchParams()
  if (options.tenantId) params.set('tenantId', options.tenantId)
  if (options.limit) params.set('limit', String(options.limit))
  const query = params.toString()
  return api<PlatformAuditResponse>(`/api/platform/audit${query ? `?${query}` : ''}`)
}

export function loadPlatformUsage() {
  return api<PlatformUsageResponse>('/api/platform/usage')
}

export function loadPluginCatalog() {
  return api<PluginPackage[]>('/api/platform/plugins')
}

export function reviewPluginVersion(input: {
  name: string
  version: string
  decision: 'approved' | 'rejected'
  note?: string
}) {
  return api<PluginReviewResult>('/api/platform/plugins/review', {
    name: input.name,
    version: input.version,
    decision: input.decision,
    ...(input.note ? { note: input.note } : {}),
  })
}

export function loadTenantPlugins(tenantId: string) {
  return api<TenantPluginMap>(`/api/platform/tenants/${encodeURIComponent(tenantId)}/plugins`)
}

// 开发者提交：preview=true 只解析扫描，不创建记录；不带 preview 才正式提交。
export function submitPluginPackage(tarball: string, options: { preview?: boolean } = {}) {
  return api<PluginSubmission | PluginSubmissionPreview>('/api/plugins/submissions', {
    tarball,
    ...(options.preview ? { preview: true } : {}),
  })
}

// 我的提交（开发者页）：网关按会话身份过滤，只返回本人的提交。
export function loadMySubmissions() {
  return api<PluginSubmissionList>('/api/plugins/submissions')
}

// 平台审核队列：全部提交（含扫描结论），仅平台管理员。
export function loadSubmissions() {
  return api<PluginSubmissionList>('/api/platform/submissions')
}

export function reviewSubmission(input: { id: string; decision: 'approved' | 'rejected'; note?: string }) {
  return api<{ id: string; name: string; version: string; state: PluginReviewState; review: PluginReview; note?: string }>(
    `/api/platform/submissions/${encodeURIComponent(input.id)}/review`,
    { decision: input.decision, ...(input.note ? { note: input.note } : {}) },
  )
}

export function saveTenantPlugins(tenantId: string, plugins: Record<string, string[]>, versionPolicies?: Record<string, PluginVersionPolicy>) {
  // PUT：保留已启用插件之外的其它租户设置由后端合并，这里只提交完整映射。
  return api<TenantPluginsSaved>(`/api/platform/tenants/${encodeURIComponent(tenantId)}/plugins`, {
    plugins,
    ...(versionPolicies ? { versionPolicies } : {}),
  }, 'PUT')
}

// ---------- 错误判定 ----------
export function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

// 插件平台未配置：网关在 PLUGINS_URL 缺席时返回 503 PLUGINS_NOT_CONFIGURED。
export function isPluginsNotConfigured(cause: unknown) {
  const error = cause as ApiError | undefined
  return error?.status === 503 || error?.code === 'PLUGINS_NOT_CONFIGURED'
}

// 扫描未通过导致批准被拒：409 SCAN_BLOCKED。
export function isScanBlocked(cause: unknown) {
  const error = cause as ApiError | undefined
  return error?.status === 409 && error?.code === 'SCAN_BLOCKED'
}

// 运行期修改配置时组件未启用：409 MODEL_DISABLED / PLUGINS_DISABLED（页面按「未启用，无法修改」提示）。
export function isSettingsDisabled(cause: unknown) {
  const error = cause as ApiError | undefined
  return error?.status === 409 || error?.code === 'MODEL_DISABLED' || error?.code === 'PLUGINS_DISABLED'
}

// 地址格式错误：400 INVALID_UPSTREAM / INVALID_REGISTRY。
export function isInvalidAddress(cause: unknown) {
  const error = cause as ApiError | undefined
  return error?.status === 400 && ['INVALID_UPSTREAM', 'INVALID_REGISTRY'].includes(error?.code ?? '')
}
