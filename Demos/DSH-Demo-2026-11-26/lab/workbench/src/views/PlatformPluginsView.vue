<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeftRight, RefreshCw, Save, Upload } from 'lucide-vue-next'
import { api } from '@/backend'
import {
  errorMessage, isPluginsNotConfigured, isScanBlocked, loadPluginCatalog, loadTenantPlugins, loadTenants,
  pluginRoleLabels, pluginRoles, reviewPluginVersion, saveTenantPlugins,
  type PluginPackage, type PluginReviewState, type PluginScanFinding, type PluginSubmission, type PluginVersion, type PluginVersionPolicy, type PlatformTenant,
} from '@/stores/platformAdmin'
import {
  evidenceBrief, evidenceOfSubmission, evidenceOfVersion, loadPlatformSubmissions, reviewCheckIds, reviewCheckLabels,
  reviewCheckStatusLabels, reviewCheckStatusTagTypes, reviewCheckStatuses, reviewEvidenceSummary, reviewSubmissionWithEvidence,
  saveSubmissionEvidence, sourceBrief, sourceOfSubmission, sourceOfVersion, sourceProviderLabels, sourceProviders,
  submissionPublisherType, validateSourceDraft,
  type ReviewCheck, type ReviewCheckStatus, type SourceProvider,
} from '@/platformReviewApi'

// 平台控制台 · 插件审核与租户分发（P 切片）。
// 上半是平台插件目录：每个版本一行，显示审核状态、依赖扫描结论，并对待审版本批准/驳回；
// 下半是按租户的角色分发：勾选 viewer/editor/org-admin，保存后后端补齐依赖并回传 addedDependencies。

const route = useRoute()
const router = useRouter()

// ---------- 插件目录 ----------
const catalog = ref<PluginPackage[]>([])
const importing = ref(false)
const importInput = ref<HTMLInputElement>()
const catalogLoading = ref(true)
const catalogLoaded = ref(false)
const catalogError = ref('')
const pluginsUnconfigured = ref(false)
// 每个版本（包名@版本）的备注输入与提交中状态。
const notes = reactive<Record<string, string>>({})
const reviewBusy = reactive<Record<string, boolean>>({})

const reviewLabels: Record<PluginReviewState, string> = { pending: '待审核', approved: '已批准', rejected: '已驳回' }
const reviewTagTypes: Record<PluginReviewState, 'info' | 'success' | 'danger'> = { pending: 'info', approved: 'success', rejected: 'danger' }
const severityLabels: Record<string, string> = { critical: '严重', high: '高危', medium: '中危', low: '提示' }
const severityTagTypes: Record<string, 'danger' | 'warning' | 'info'> = { critical: 'danger', high: 'danger', medium: 'warning', low: 'info' }

// 发布时间与审核时间统一按本地时间展示；缺失时明确写未记录，不拿当前时间冒充。
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function formatTime(value?: string) {
  if (!value) return '未记录'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date)
}

function packageTitle(pkg: PluginPackage) {
  return pkg.title?.zh || pkg.name
}

function versionKey(pkg: PluginPackage, version: PluginVersion) {
  return `${pkg.name}@${version.version}`
}

function reviewOf(version: PluginVersion) {
  return version.review?.state ?? 'pending'
}

// 扫描结论摘要：未通过时写明严重/高危条目，通过但有提示时给出条数。
function scanSummary(version: PluginVersion) {
  if (!version.scan) return '未扫描'
  if (version.scan.blocked) return '扫描未通过'
  const findings = version.scan.findings ?? []
  return findings.length ? `扫描通过 · ${findings.length} 项提示` : '扫描通过'
}

function blockedReason(version: PluginVersion) {
  const findings = version.scan?.findings ?? []
  const fatal = findings.filter(row => ['critical', 'high'].includes(row.severity))
  return fatal.map(row => `${severityLabels[row.severity] ?? row.severity}：${row.detail}`).join('；')
}

// 待审版本才能批准/驳回；已批准或已驳回的版本不再出现操作按钮。
function canReview(version: PluginVersion) {
  return reviewOf(version) === 'pending'
}

async function loadCatalog() {
  catalogLoading.value = true
  try {
    catalog.value = await loadPluginCatalog()
    catalogError.value = ''
    pluginsUnconfigured.value = false
  } catch (cause) {
    catalog.value = []
    pluginsUnconfigured.value = isPluginsNotConfigured(cause)
    catalogError.value = errorMessage(cause)
  } finally {
    catalogLoading.value = false
    catalogLoaded.value = true
  }
}

async function decide(pkg: PluginPackage, version: PluginVersion, decision: 'approved' | 'rejected') {
  const key = versionKey(pkg, version)
  if (reviewBusy[key]) return
  reviewBusy[key] = true
  try {
    await reviewPluginVersion({ name: pkg.name, version: version.version, decision, note: notes[key]?.trim() || undefined })
    ElMessage.success(decision === 'approved' ? `已批准 ${key}` : `已驳回 ${key}`)
    delete notes[key]
    // 审核结论与目录状态由平台服务维护，操作后重新拉取而不是本地改状态。
    await loadCatalog()
  } catch (cause) {
    // 扫描 blocked（409 SCAN_BLOCKED）时后端 message 已说明原因，原样展示。
    ElMessage.error(isScanBlocked(cause) ? `不能批准：${errorMessage(cause)}` : errorMessage(cause))
  } finally {
    reviewBusy[key] = false
  }
}

// ---------- 开发者提交审核 ----------
// 与上面的"目录审核"不同：这里审核开发者上传、尚未发布到私有仓库的包。
// 通过只是记审核结论，仍需发布到私有仓库才会进入分发目录（stub 仓库模式仅记录）。
const submissions = ref<PluginSubmission[]>([])
const submissionsLoading = ref(false)
const submissionsLoaded = ref(false)
const submissionsUnconfigured = ref(false)
const submissionsError = ref('')
const submissionNotes = reactive<Record<string, string>>({})
const submissionBusy = reactive<Record<string, boolean>>({})

// 交付包导入：只对平台管理员开放（指南 9.4）。这里只上传清单做校验，
// 目标环境仍需把包发布到私有仓库、重新扫描并人工审核后才可分发。
function pickImportFile() {
  if (importing.value) return
  importInput.value?.click()
}

async function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  let manifest: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(await file.text())
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('交付包清单必须是 JSON 对象')
    manifest = parsed as Record<string, unknown>
  } catch (cause) {
    ElMessage.error(`读取交付包失败：${errorMessage(cause)}`)
    return
  }
  const rows = Array.isArray(manifest.packages) ? manifest.packages as unknown[] : []
  try {
    await ElMessageBox.confirm(
      `已读取 ${file.name}，包含 ${rows.length} 个插件包。\n导入只校验摘要、必需依赖与安装顺序；不会自动发布或审核。`,
      '导入交付包', { confirmButtonText: '确认导入', cancelButtonText: '取消' })
  } catch { return }
  importing.value = true
  try {
    const response = await api<{ accepted?: Array<{ name: string; version: string }> }>('/api/plugins/import', { manifest })
    const accepted = Array.isArray(response.accepted) ? response.accepted : []
    ElMessage.success(`交付包校验通过，接受 ${accepted.length} 个插件包；目标环境需重新扫描与审核`)
  } catch (cause) {
    // 后端 message 含依赖路径（缺依赖包、版本冲突、顺序不对），原样展示。
    ElMessage.error(errorMessage(cause))
  } finally {
    importing.value = false
  }
}

async function loadSubmissionQueue() {
  submissionsLoading.value = true
  try {
    submissions.value = (await loadPlatformSubmissions()).submissions ?? []
    submissionsError.value = ''
    submissionsUnconfigured.value = false
  } catch (cause) {
    submissions.value = []
    submissionsUnconfigured.value = isPluginsNotConfigured(cause)
    submissionsError.value = errorMessage(cause)
  } finally {
    submissionsLoading.value = false
    submissionsLoaded.value = true
  }
}

// 提交记录的扫描摘要：与目录版本同一套展示口径。
function submissionScanSummary(row: PluginSubmission) {
  if (!row.scan) return '未扫描'
  if (row.scan.blocked) return '扫描未通过'
  const findings = row.scan.findings ?? []
  return findings.length ? `扫描通过 · ${findings.length} 项提示` : '扫描通过'
}

function submissionFatalReason(row: PluginSubmission) {
  return (row.scan?.findings ?? []).filter(item => ['critical', 'high'].includes(item.severity))
    .map(item => `${severityLabels[item.severity] ?? item.severity}：${item.detail}`).join('；')
}

// 第三方提交必须提交源码并有完整审查证据；平台团队插件可用 CI/代码评审替代。
function isThirdPartySubmission(row: PluginSubmission) {
  return submissionPublisherType(row) === 'third-party'
}

function submissionSource(row: PluginSubmission) {
  return sourceOfSubmission(row)
}

function submissionEvidence(row: PluginSubmission) {
  return evidenceOfSubmission(row)
}

function submissionEvidenceComplete(row: PluginSubmission) {
  return reviewEvidenceSummary(submissionEvidence(row)).complete
}

async function decideSubmission(row: PluginSubmission, decision: 'approved' | 'rejected') {
  if (submissionBusy[row.id]) return
  if (decision === 'approved' && isThirdPartySubmission(row)) {
    if (!submissionSource(row)) {
      ElMessage.warning('第三方分发必须提交源码来源；请先填写源码与审查证据')
      openEvidenceDialog(row)
      return
    }
    if (!submissionEvidenceComplete(row)) {
      const summary = reviewEvidenceSummary(submissionEvidence(row))
      ElMessage.warning(summary.missing.length
        ? `审查证据不完整：缺少 ${summary.missing.join('、')}`
        : '审查证据不完整：存在失败检查项，或缺少审查人/时间')
      openEvidenceDialog(row)
      return
    }
  }
  submissionBusy[row.id] = true
  try {
    const result = await reviewSubmissionWithEvidence({ id: row.id, decision, note: submissionNotes[row.id]?.trim() || undefined })
    ElMessage.success(decision === 'approved' ? `已通过 ${row.name}@${row.version}` : `已驳回 ${row.name}@${row.version}`)
    // 通过时后端会带"需发布到私有仓库后才会进入分发目录"的说明，原样提示审核人。
    if (result.note) ElMessage.warning({ message: result.note, duration: 6000 })
    delete submissionNotes[row.id]
    await loadSubmissionQueue()
  } catch (cause) {
    ElMessage.error(isScanBlocked(cause) ? `不能通过：${errorMessage(cause)}` : errorMessage(cause))
  } finally {
    submissionBusy[row.id] = false
  }
}

// ---------- 源码与审查证据 ----------
// 只记录元数据：源码 provider/repository/commit/digest、自动检查项与备注；
// 不上传源码、不执行真实 SAST。服务端由 platformReviewApi 约定的接口持久化（root 接 platform/plugins.js）。
interface EvidenceCheckDraft {
  id: string
  status: ReviewCheckStatus
  detail: string
}

const evidenceOpen = ref(false)
const evidenceTarget = ref<PluginSubmission>()
const evidenceSaving = ref(false)
const evidenceTouched = ref(false)
const evidenceError = ref('')
const evidenceForm = reactive({
  provider: 'gitea' as SourceProvider,
  repository: '',
  commit: '',
  digest: '',
  note: '',
})
const evidenceChecks = ref<EvidenceCheckDraft[]>([])

const evidenceTitle = computed(() => evidenceTarget.value
  ? `源码与审查证据 · ${evidenceTarget.value.name}@${evidenceTarget.value.version}`
  : '源码与审查证据')
const sourceDraftValidation = computed(() => validateSourceDraft(evidenceForm))
const sourceDraftError = computed(() => evidenceTouched.value && !sourceDraftValidation.value.ok
  ? (sourceDraftValidation.value.errors[0]?.message ?? '源码信息不完整')
  : '')

function openEvidenceDialog(row: PluginSubmission) {
  const source = submissionSource(row)
  const evidence = submissionEvidence(row)
  evidenceForm.provider = source?.provider ?? 'gitea'
  evidenceForm.repository = source?.repository ?? ''
  evidenceForm.commit = source?.commit ?? ''
  evidenceForm.digest = source?.digest ?? ''
  evidenceForm.note = evidence?.note ?? ''
  evidenceChecks.value = reviewCheckIds.map((id): EvidenceCheckDraft => {
    const existing = evidence?.checks.find(check => check.id === id)
    if (existing) return { id, status: existing.status, detail: existing.detail ?? '' }
    // 依赖扫描已有真实结论，直接带入 dependency 检查项；其余自动检查仍需审核人填写。
    if (id === 'dependency' && row.scan) {
      const findings = row.scan.findings ?? []
      const fatal = findings.filter(item => ['critical', 'high'].includes(item.severity))
      return {
        id,
        status: row.scan.blocked ? 'failed' : findings.length ? 'warning' : 'passed',
        detail: fatal.length
          ? `依赖扫描：${fatal.map(item => `${item.severity}: ${item.detail}`).join('；')}`
          : findings.length ? `依赖扫描：${findings.length} 项提示` : '依赖扫描通过',
      }
    }
    return { id, status: 'pending', detail: '' }
  })
  evidenceTouched.value = false
  evidenceError.value = ''
  evidenceTarget.value = row
  evidenceOpen.value = true
}

async function saveEvidence() {
  if (!evidenceTarget.value || evidenceSaving.value) return
  evidenceTouched.value = true
  const validation = sourceDraftValidation.value
  if (!validation.ok || !validation.source) {
    evidenceError.value = validation.errors[0]?.message ?? '源码信息不完整'
    return
  }
  const checks: ReviewCheck[] = evidenceChecks.value
    .filter(row => row.status !== 'pending' || row.detail.trim())
    .map(row => ({
      id: row.id as ReviewCheck['id'],
      status: row.status,
      ...(row.detail.trim() ? { detail: row.detail.trim() } : {}),
    }))
  evidenceSaving.value = true
  evidenceError.value = ''
  try {
    await saveSubmissionEvidence(evidenceTarget.value.id, {
      source: validation.source,
      checks,
      ...(evidenceForm.note.trim() ? { note: evidenceForm.note.trim() } : {}),
    })
    ElMessage.success('已保存源码与审查证据')
    evidenceOpen.value = false
    await loadSubmissionQueue()
  } catch (cause) {
    evidenceError.value = errorMessage(cause)
  } finally {
    evidenceSaving.value = false
  }
}

// ---------- 版本详情抽屉 ----------
// 详情数据直接来自插件目录项（GET /api/platform/plugins），不额外请求后端。
const detailOpen = ref(false)
const detailPackage = ref<PluginPackage>()
const detailVersion = ref<PluginVersion>()

const detailTitle = computed(() => detailPackage.value && detailVersion.value
  ? `${detailPackage.value.name}@${detailVersion.value.version}`
  : '版本详情')
const detailFindings = computed(() => detailVersion.value?.scan?.findings ?? [])
const detailEngines = computed(() => Object.entries(detailVersion.value?.engines ?? {}))
const detailSource = computed(() => detailVersion.value ? sourceOfVersion(detailVersion.value) : null)
const detailEvidence = computed(() => detailVersion.value ? evidenceOfVersion(detailVersion.value) : null)
const detailChecks = computed(() => detailEvidence.value?.checks ?? [])

function openDetails(pkg: PluginPackage, version: PluginVersion) {
  detailPackage.value = pkg
  detailVersion.value = version
  detailOpen.value = true
}

// ---------- 版本对比 ----------
// 差异全部从插件目录项（GET /api/platform/plugins）本地计算，不额外请求后端：
// 审核状态、是否 blocked、依赖与只读工具的增删、扫描 findings（按 severity+detail 多重集合比较）、engines。
// 方向固定为「左 → 右」：新增 = 右有左无，移除 = 左有右无；新增的扫描问题单独高亮。
const compareOpen = ref(false)
const comparePackage = ref<PluginPackage>()
const compareLeft = ref('')
const compareRight = ref('')

function openCompare(pkg: PluginPackage) {
  // 少于两个版本没有可对比对象，按钮在模板里已禁用，这里再挡一次。
  if (pkg.versions.length < 2) return
  comparePackage.value = pkg
  // 默认比最近两个版本：目录里版本按发布顺序排列，最后一个是最新（与后端 dist-tags 取法一致），
  // 右列取最新、左列取上一版。
  const latest = pkg.versions[pkg.versions.length - 1]
  const previous = pkg.versions[pkg.versions.length - 2]
  compareRight.value = latest.version
  compareLeft.value = previous.version
  compareOpen.value = true
}

const compareTitle = computed(() => comparePackage.value ? `${comparePackage.value.name} 版本对比` : '版本对比')
const compareOptions = computed(() => comparePackage.value?.versions ?? [])

function versionByNumber(version: string) {
  return comparePackage.value?.versions.find(row => row.version === version)
}

const compareLeftVersion = computed(() => compareLeft.value ? versionByNumber(compareLeft.value) : undefined)
const compareRightVersion = computed(() => compareRight.value ? versionByNumber(compareRight.value) : undefined)

const severityRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }

function sortFindings(findings: PluginScanFinding[]) {
  return findings
    .slice()
    .sort((first, second) => (severityRank[first.severity] ?? 9) - (severityRank[second.severity] ?? 9)
      || first.detail.localeCompare(second.detail))
}

function findingKey(finding: PluginScanFinding) {
  return `${finding.severity}::${finding.detail}`
}

// 字符串集合的增删：同一项重复出现只按一次计。
function diffList(left: string[] | undefined, right: string[] | undefined) {
  const leftSet = new Set(left ?? [])
  const rightSet = new Set(right ?? [])
  return {
    added: (right ?? []).filter(item => !leftSet.has(item)),
    removed: (left ?? []).filter(item => !rightSet.has(item)),
  }
}

// findings 按 severity+detail 当多重集合比较：重复条目逐条配对，多出来的记新增/移除。
function diffFindings(left: PluginScanFinding[] | undefined, right: PluginScanFinding[] | undefined) {
  const remaining = new Map<string, number>()
  for (const row of left ?? []) remaining.set(findingKey(row), (remaining.get(findingKey(row)) ?? 0) + 1)
  const added: PluginScanFinding[] = []
  let same = 0
  for (const row of right ?? []) {
    const key = findingKey(row)
    const count = remaining.get(key) ?? 0
    if (count > 0) {
      remaining.set(key, count - 1)
      same++
    } else {
      added.push(row)
    }
  }
  const removed: PluginScanFinding[] = []
  for (const row of left ?? []) {
    const key = findingKey(row)
    const count = remaining.get(key) ?? 0
    if (count > 0) {
      remaining.set(key, count - 1)
      removed.push(row)
    }
  }
  return { added: sortFindings(added), removed: sortFindings(removed), same }
}

function diffEngines(left: Record<string, string> | undefined, right: Record<string, string> | undefined) {
  const keys = [...new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})])].sort()
  return keys.map(key => ({
    key,
    left: left?.[key],
    right: right?.[key],
    changed: (left?.[key] ?? '') !== (right?.[key] ?? ''),
  }))
}

const compareDiff = computed(() => {
  const left = compareLeftVersion.value
  const right = compareRightVersion.value
  if (!left || !right) return null
  const leftReview = reviewOf(left)
  const rightReview = reviewOf(right)
  const leftBlocked = Boolean(left.scan?.blocked)
  const rightBlocked = Boolean(right.scan?.blocked)
  return {
    review: { left: leftReview, right: rightReview, changed: leftReview !== rightReview },
    blocked: { left: leftBlocked, right: rightBlocked, changed: leftBlocked !== rightBlocked },
    dependencies: diffList(left.dependencies, right.dependencies),
    tools: diffList(left.readOnlyTools, right.readOnlyTools),
    findings: diffFindings(left.scan?.findings, right.scan?.findings),
    engines: diffEngines(left.engines, right.engines),
  }
})

// 扫描明细只列有变化的条目（新增在前），未变的只给条数。
const findingRows = computed(() => {
  const diff = compareDiff.value?.findings
  if (!diff) return []
  return [
    ...diff.added.map(row => ({ ...row, state: 'added' as const })),
    ...diff.removed.map(row => ({ ...row, state: 'removed' as const })),
  ]
})

// ---------- 租户分发 ----------
const tenants = ref<PlatformTenant[]>([])
const tenantsError = ref('')
const tenantId = ref('')
const distribution = ref<Record<string, string[]>>({})
const versionPolicies = ref<Record<string, PluginVersionPolicy>>({})
const distLoading = ref(false)
const distError = ref('')
const saving = ref(false)
const addedDependencies = ref<string[]>([])

// 平台控制面插件（kind: platform）只由运维部署，不对租户分发，因此不在勾选列表里。
const distributable = computed(() => catalog.value
  .filter(pkg => pkg.kind !== 'platform')
  .slice()
  .sort((first, second) => first.name.localeCompare(second.name)))

const selectedTenant = computed(() => tenants.value.find(tenant => tenant.id === tenantId.value))

function rolesOf(name: string) {
  return distribution.value[name] ?? []
}

function policyOf(name: string): PluginVersionPolicy {
  return versionPolicies.value[name] ?? { mode: 'latest-approved' }
}

function policyLabel(name: string) {
  const policy = policyOf(name)
  if (policy.mode === 'exact') return `精确 ${policy.version}`
  if (policy.mode === 'range') return `范围 ${policy.range}`
  return '最新已批准'
}

function policyMode(name: string) {
  return policyOf(name).mode
}

function policyText(name: string) {
  const policy = policyOf(name)
  if (policy.mode === 'exact') return policy.version
  if (policy.mode === 'range') return policy.range
  return ''
}

function latestApprovedVersion(pkg: PluginPackage) {
  const versions = pkg.versions.filter(version => version.review?.state === 'approved').map(version => version.version)
  return versions.at(-1) ?? pkg.versions.at(-1)?.version ?? ''
}

function setPolicyMode(name: string, mode: PluginVersionPolicy['mode'], pkg: PluginPackage) {
  const next = { ...versionPolicies.value }
  if (mode === 'latest-approved') delete next[name]
  else if (mode === 'exact') next[name] = { mode, version: latestApprovedVersion(pkg) }
  else {
    const base = latestApprovedVersion(pkg).split('.')
    next[name] = { mode, range: `^${base[0] ?? '0'}.${base[1] ?? '0'}.0` }
  }
  versionPolicies.value = next
}

function setPolicyValue(name: string, value: string) {
  const current = policyOf(name)
  if (current.mode === 'exact') versionPolicies.value = { ...versionPolicies.value, [name]: { mode: 'exact', version: value } }
  else if (current.mode === 'range') versionPolicies.value = { ...versionPolicies.value, [name]: { mode: 'range', range: value } }
}

function toggleRole(name: string, role: string, checked: boolean) {
  const current = new Set(distribution.value[name] ?? [])
  if (checked) current.add(role)
  else current.delete(role)
  const next = { ...distribution.value }
  if (current.size) next[name] = pluginRoles.filter(item => current.has(item))
  else delete next[name]
  distribution.value = next
  addedDependencies.value = []
}

async function loadTenantsForDistribution() {
  try {
    tenants.value = await loadTenants()
    tenantsError.value = ''
  } catch (cause) {
    tenants.value = []
    tenantsError.value = errorMessage(cause)
  }
}

async function loadDistribution() {
  addedDependencies.value = []
  distError.value = ''
  if (!tenantId.value) {
    distribution.value = {}
    return
  }
  distLoading.value = true
  try {
    const response = await loadTenantPlugins(tenantId.value)
    distribution.value = { ...response.plugins }
    versionPolicies.value = { ...(response.versionPolicies ?? {}) }
  } catch (cause) {
    distribution.value = {}
    distError.value = isPluginsNotConfigured(cause) ? '插件平台未配置，无法读取租户分发' : errorMessage(cause)
  } finally {
    distLoading.value = false
  }
}

// 切换租户：地址栏保留 ?tenant=，刷新/复制链接后仍停在同一租户。
function selectTenant(id: string) {
  const { tenant: _ignored, ...rest } = route.query
  void router.replace({ query: id ? { ...rest, tenant: id } : rest })
  void loadDistribution()
}

function applyQueryTenant() {
  const fromQuery = typeof route.query.tenant === 'string' ? route.query.tenant : ''
  if (fromQuery) {
    tenantId.value = fromQuery
    void loadDistribution()
  }
}

async function saveDistribution() {
  if (!tenantId.value || saving.value) return
  saving.value = true
  distError.value = ''
  try {
    // 只提交有角色的插件；被依赖的插件由平台自动补齐。
    const payload = Object.fromEntries(Object.entries(distribution.value).filter(([, roles]) => roles.length))
    const policies = Object.fromEntries(Object.entries(versionPolicies.value).filter(([name]) => payload[name]?.length))
    const response = await saveTenantPlugins(tenantId.value, payload, policies)
    distribution.value = { ...response.plugins }
    versionPolicies.value = { ...(response.versionPolicies ?? {}) }
    addedDependencies.value = response.addedDependencies ?? []
    ElMessage.success(addedDependencies.value.length
      ? `已保存，并自动启用依赖：${addedDependencies.value.join('、')}`
      : '已保存对租户的插件分发')
  } catch (cause) {
    const message = errorMessage(cause)
    distError.value = message
    ElMessage.error(message)
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  await Promise.all([loadCatalog(), loadTenantsForDistribution(), loadSubmissionQueue()])
  applyQueryTenant()
})

// 从租户管理页带着 ?tenant= 跳进来时，只在未选中同一租户的情况下跟随地址变化。
watch(() => route.query.tenant, value => {
  const next = typeof value === 'string' ? value : ''
  if (next === tenantId.value) return
  if (next && tenants.value.some(tenant => tenant.id === next)) {
    tenantId.value = next
    void loadDistribution()
  }
})
</script>

<template>
  <div class="page page-surface platform-plugins">
    <div class="page-toolbar platform-toolbar">
      <div class="platform-heading">
        <h1>插件审核</h1>
        <p class="muted">平台插件目录的审核结论，以及按租户×角色分发。扫描未通过的版本不能批准；第三方分发必须提交源码并记录审查证据。</p>
      </div>
      <div class="page-toolbar-controls">
        <el-button :icon="RefreshCw" :loading="catalogLoading" @click="loadCatalog">刷新目录</el-button>
        <el-button :icon="Upload" :loading="importing" @click="pickImportFile">导入交付包</el-button>
        <input ref="importInput" type="file" accept="application/json,.json" style="display: none" aria-label="选择交付包清单" @change="onImportFile" />
      </div>
    </div>

    <!-- 提交审核：开发者上传的待审包，与下方目录审核并存 -->
    <section class="platform-section" aria-labelledby="platform-submissions-title">
      <div class="platform-section-head">
        <h2 id="platform-submissions-title" class="platform-section-title">开发者提交审核</h2>
        <el-button size="small" :icon="RefreshCw" :loading="submissionsLoading" @click="loadSubmissionQueue">刷新</el-button>
      </div>
      <p class="platform-note muted">
        开发者从「插件开发」页或 CLI 上传的包。通过后仍需发布到私有仓库才会进入分发目录；当前 stub 仓库模式仅记录审核结论。
        第三方（wanwu.publisher.type = third-party）必须提交源码 provider/repository/commit/digest 并完成源码审查，
        平台团队插件可用 CI 与代码评审替代；本页只记录元数据与证据，不上传源码、不执行真实 SAST。
      </p>

      <div v-if="submissionsUnconfigured" class="platform-message" role="alert">
        <p>插件平台未配置，暂时无法读取提交队列。</p>
        <el-button :icon="RefreshCw" @click="loadSubmissionQueue">刷新</el-button>
      </div>
      <p v-else-if="submissionsError" class="platform-alert" role="alert">提交队列加载失败：{{ submissionsError }}</p>
      <p v-else-if="submissionsLoading && !submissions.length" class="platform-note muted">正在加载提交队列…</p>
      <div v-else-if="submissions.length" class="platform-table-wrap">
        <table class="platform-table">
          <thead>
            <tr>
              <th scope="col">包名</th>
              <th scope="col">版本</th>
              <th scope="col">提交人</th>
              <th scope="col">提交时间</th>
              <th scope="col">扫描结论</th>
              <th scope="col">源码</th>
              <th scope="col">审查证据</th>
              <th scope="col">状态</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in submissions" :key="row.id">
              <th scope="row"><code>{{ row.name }}</code></th>
              <td>{{ row.version }}</td>
              <td>{{ row.submittedBy }}</td>
              <td>{{ formatTime(row.at) }}</td>
              <td>
                <span :class="{ 'platform-scan-blocked': row.scan?.blocked }">{{ submissionScanSummary(row) }}</span>
                <p v-if="row.scan?.blocked" class="platform-scan-reason">
                  不能通过：{{ submissionFatalReason(row) || '存在严重或高危问题' }}
                </p>
                <p v-else-if="row.scan?.findings?.length" class="platform-scan-hint muted">
                  {{ row.scan.findings.map(item => item.detail).join('；') }}
                </p>
              </td>
              <td>
                <span :class="{ 'platform-scan-blocked': isThirdPartySubmission(row) && !submissionSource(row) }">
                  {{ sourceBrief(submissionSource(row)) }}
                </span>
                <span v-if="submissionSource(row)" class="platform-review-note">
                  commit {{ submissionSource(row)?.commit }} · digest {{ submissionSource(row)?.digest }}
                </span>
                <p v-if="isThirdPartySubmission(row) && !submissionSource(row)" class="platform-scan-reason">
                  第三方分发必须提交源码
                </p>
              </td>
              <td>
                <span>{{ evidenceBrief(submissionEvidence(row)) }}</span>
                <span v-if="submissionEvidence(row)?.reviewer" class="platform-review-note">
                  审查人：{{ submissionEvidence(row)?.reviewer }} · {{ formatTime(submissionEvidence(row)?.at) }}
                </span>
              </td>
              <td>
                <el-tag size="small" :type="reviewTagTypes[row.state]" effect="light">{{ reviewLabels[row.state] }}</el-tag>
                <span v-if="row.review?.note" class="platform-review-note">备注：{{ row.review.note }}</span>
              </td>
              <td>
                <div v-if="row.state === 'pending'" class="platform-version-actions">
                  <el-button size="small" @click="openEvidenceDialog(row)">源码与证据</el-button>
                  <el-input
                    v-model="submissionNotes[row.id]"
                    size="small"
                    maxlength="120"
                    placeholder="备注（可选）"
                    :aria-label="`${row.name}@${row.version} 审核备注`"
                  />
                  <el-button
                    size="small"
                    type="primary"
                    :disabled="Boolean(row.scan?.blocked)"
                    :loading="submissionBusy[row.id]"
                    @click="decideSubmission(row, 'approved')"
                  >通过</el-button>
                  <el-button
                    size="small"
                    :loading="submissionBusy[row.id]"
                    @click="decideSubmission(row, 'rejected')"
                  >驳回</el-button>
                </div>
                <span v-else class="muted">已处理</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <el-empty v-else-if="submissionsLoaded && !submissionsError" :image-size="72" description="没有开发者提交" />
    </section>

    <!-- 上半：插件目录与审核 -->
    <section class="platform-section" aria-labelledby="platform-catalog-title">
      <h2 id="platform-catalog-title" class="platform-section-title">插件目录</h2>

      <div v-if="pluginsUnconfigured" class="platform-message" role="alert">
        <p>插件平台未配置，暂时无法读取插件目录与审核状态。</p>
        <el-button :icon="RefreshCw" @click="loadCatalog">刷新</el-button>
      </div>
      <p v-else-if="catalogError" class="platform-alert" role="alert">插件目录加载失败：{{ catalogError }}</p>

      <p v-if="catalogLoading && !catalog.length" class="platform-note muted">正在加载插件目录…</p>
      <div v-else-if="catalog.length" class="platform-plugin-list">
        <article v-for="pkg in catalog" :key="pkg.name" class="platform-plugin-card">
          <header class="platform-plugin-head">
            <div>
              <h3>{{ packageTitle(pkg) }}</h3>
              <p class="muted">
                <code>{{ pkg.name }}</code>
                <template v-if="pkg.publisher?.name"> · {{ pkg.publisher.name }}</template>
              </p>
            </div>
            <div class="platform-plugin-head-actions">
              <el-tag size="small" :type="pkg.kind === 'platform' ? 'warning' : 'info'" effect="plain">
                {{ pkg.kind === 'platform' ? '平台控制面' : '租户插件' }}
              </el-tag>
              <el-button
                size="small"
                :icon="ArrowLeftRight"
                :disabled="pkg.versions.length < 2"
                :title="pkg.versions.length < 2 ? '至少需要两个版本才能做版本对比' : '对比该插件的两个版本'"
                @click="openCompare(pkg)"
              >版本对比</el-button>
            </div>
          </header>

          <table class="platform-table platform-version-table">
            <thead>
              <tr>
                <th scope="col">版本</th>
                <th scope="col">审核状态</th>
                <th scope="col">依赖扫描</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="version in pkg.versions" :key="versionKey(pkg, version)">
                <th scope="row" class="platform-version">{{ version.version }}</th>
                <td>
                  <el-tag size="small" :type="reviewTagTypes[reviewOf(version)]" effect="light">{{ reviewLabels[reviewOf(version)] }}</el-tag>
                  <span v-if="version.review?.note" class="platform-review-note">备注：{{ version.review.note }}</span>
                </td>
                <td>
                  <span :class="{ 'platform-scan-blocked': version.scan?.blocked }">{{ scanSummary(version) }}</span>
                  <p v-if="version.scan?.blocked" class="platform-scan-reason">
                    不能批准：{{ blockedReason(version) || '存在严重或高危问题' }}
                  </p>
                  <p v-else-if="version.scan?.findings?.length" class="platform-scan-hint muted">
                    {{ version.scan.findings.map(row => row.detail).join('；') }}
                  </p>
                </td>
                <td>
                  <div class="platform-version-actions">
                    <el-button size="small" @click="openDetails(pkg, version)">详情</el-button>
                    <template v-if="canReview(version)">
                      <el-input
                        v-model="notes[versionKey(pkg, version)]"
                        size="small"
                        maxlength="120"
                        placeholder="备注（可选）"
                        :aria-label="`${versionKey(pkg, version)} 的审核备注`"
                      />
                      <el-button
                        size="small"
                        type="primary"
                        :disabled="Boolean(version.scan?.blocked)"
                        :loading="reviewBusy[versionKey(pkg, version)]"
                        @click="decide(pkg, version, 'approved')"
                      >批准</el-button>
                      <el-button
                        size="small"
                        :loading="reviewBusy[versionKey(pkg, version)]"
                        @click="decide(pkg, version, 'rejected')"
                      >驳回</el-button>
                    </template>
                    <span v-else class="muted">已处理</span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </article>
      </div>
      <el-empty v-else-if="catalogLoaded && !catalogError" :image-size="84" description="插件目录为空" />
    </section>

    <!-- 下半：租户插件分发 -->
    <section class="platform-section" aria-labelledby="platform-distribution-title">
      <h2 id="platform-distribution-title" class="platform-section-title">租户分发</h2>
      <div class="platform-distribution-bar">
        <el-select
          v-model="tenantId"
          placeholder="选择租户"
          aria-label="选择租户"
          class="platform-tenant-select"
          @change="selectTenant"
        >
          <el-option v-for="tenant in tenants" :key="tenant.id" :label="`${tenant.name}（${tenant.id}）`" :value="tenant.id" />
        </el-select>
        <el-button
          type="primary"
          :icon="Save"
          :loading="saving"
          :disabled="!tenantId || distLoading"
          @click="saveDistribution"
        >保存分发</el-button>
        <span v-if="selectedTenant" class="muted platform-count">
          {{ Object.keys(distribution).filter(name => distribution[name].length).length }} 个插件已启用
        </span>
      </div>

      <p v-if="tenantsError" class="platform-alert" role="alert">租户列表加载失败：{{ tenantsError }}</p>
      <p v-if="distError" class="platform-alert" role="alert">{{ distError }}</p>
      <p v-if="addedDependencies.length" class="platform-alert platform-alert-success" role="status">
        已自动启用依赖：{{ addedDependencies.join('、') }}
      </p>

      <el-empty v-if="!tenantId" :image-size="84" description="选择租户后，为每个插件勾选可用的组织角色（查看 / 编辑 / 组织管理员）" />
      <p v-else-if="distLoading" class="platform-note muted">正在加载该租户的插件分发…</p>
      <div v-else-if="distributable.length" class="platform-table-wrap">
        <table class="platform-table">
          <thead>
            <tr>
              <th scope="col">插件</th>
              <th v-for="role in pluginRoles" :key="role" scope="col" class="platform-role-col">{{ pluginRoleLabels[role] }}</th>
              <th scope="col">版本策略</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="pkg in distributable" :key="pkg.name">
              <th scope="row">
                <span class="platform-plugin-name">{{ packageTitle(pkg) }}</span>
                <code class="platform-plugin-package">{{ pkg.name }}</code>
              </th>
              <td v-for="role in pluginRoles" :key="role" class="platform-role-col">
                <el-checkbox
                  :model-value="rolesOf(pkg.name).includes(role)"
                  :aria-label="`${pkg.name} ${pluginRoleLabels[role]}`"
                  @change="(checked: string | number | boolean) => toggleRole(pkg.name, role, Boolean(checked))"
                />
              </td>
              <td class="platform-policy-col">
                <el-select
                  :model-value="policyMode(pkg.name)"
                  size="small"
                  :aria-label="`${pkg.name} 版本策略`"
                  @change="(mode: string) => setPolicyMode(pkg.name, mode as PluginVersionPolicy['mode'], pkg)"
                >
                  <el-option label="最新已批准" value="latest-approved" />
                  <el-option label="版本范围" value="range" />
                  <el-option label="精确版本" value="exact" />
                </el-select>
                <el-input
                  v-if="policyMode(pkg.name) !== 'latest-approved'"
                  size="small"
                  class="platform-policy-input"
                  :model-value="policyText(pkg.name)"
                  :placeholder="policyMode(pkg.name) === 'exact' ? '1.2.3' : '^1.2.0 / 1.x'"
                  @update:model-value="(value: string) => setPolicyValue(pkg.name, value)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <el-empty v-else-if="!distLoading" :image-size="84" description="没有可分发的插件" />
    </section>

    <!-- 版本详情：数据来自插件目录项本身，展示发布时间、审核备注、依赖、只读工具、扫描明细与 engines。 -->
    <el-drawer v-model="detailOpen" :title="detailTitle" size="min(100vw, 540px)" append-to-body>
      <div v-if="detailPackage && detailVersion" class="plugin-detail">
        <header class="plugin-detail-head">
          <div>
            <h3 class="plugin-detail-title">{{ packageTitle(detailPackage) }}</h3>
            <p class="muted plugin-detail-sub">
              <code>{{ detailPackage.name }}</code>
              <template v-if="detailPackage.publisher?.name"> · {{ detailPackage.publisher.name }}</template>
            </p>
          </div>
          <el-tag size="small" :type="detailVersion.scan?.blocked ? 'danger' : 'success'" effect="light">
            {{ detailVersion.scan?.blocked ? '扫描拦截（不能批准）' : '未被拦截' }}
          </el-tag>
        </header>

        <dl class="plugin-detail-grid">
          <div>
            <dt>版本</dt>
            <dd><code>{{ detailVersion.version }}</code></dd>
          </div>
          <div>
            <dt>发布时间</dt>
            <dd><time :datetime="detailVersion.publishedAt">{{ formatTime(detailVersion.publishedAt) }}</time></dd>
          </div>
          <div>
            <dt>审核状态</dt>
            <dd>
              <el-tag size="small" :type="reviewTagTypes[reviewOf(detailVersion)]" effect="light">
                {{ reviewLabels[reviewOf(detailVersion)] }}
              </el-tag>
              <span v-if="detailVersion.review?.note" class="plugin-detail-line">备注：{{ detailVersion.review?.note }}</span>
              <span v-if="detailVersion.review?.by || detailVersion.review?.at" class="plugin-detail-line muted">
                审核人：{{ detailVersion.review?.by ?? '—' }} · {{ formatTime(detailVersion.review?.at) }}
              </span>
            </dd>
          </div>
          <div>
            <dt>是否 blocked</dt>
            <dd>{{ detailVersion.scan?.blocked ? '是' : '否' }}</dd>
          </div>
        </dl>

        <section class="plugin-detail-section" aria-labelledby="plugin-detail-source">
          <h4 id="plugin-detail-source">源码（第三方必填）</h4>
          <dl v-if="detailSource" class="plugin-detail-grid">
            <div>
              <dt>provider</dt>
              <dd><code>{{ detailSource.provider }}</code></dd>
            </div>
            <div>
              <dt>repository</dt>
              <dd><code>{{ detailSource.repository }}</code></dd>
            </div>
            <div>
              <dt>commit</dt>
              <dd><code>{{ detailSource.commit }}</code></dd>
            </div>
            <div>
              <dt>digest</dt>
              <dd><code>{{ detailSource.digest }}</code></dd>
            </div>
          </dl>
          <p v-else class="muted">未记录源码来源；第三方插件没有源码摘要不能批准。</p>
        </section>

        <section class="plugin-detail-section" aria-labelledby="plugin-detail-evidence">
          <h4 id="plugin-detail-evidence">审查证据</h4>
          <template v-if="detailEvidence">
            <p>{{ evidenceBrief(detailEvidence) }}</p>
            <p class="plugin-detail-line muted">审查人：{{ detailEvidence.reviewer }} · {{ formatTime(detailEvidence.at) }}</p>
            <p v-if="detailEvidence.note" class="plugin-detail-line">备注：{{ detailEvidence.note }}</p>
            <div v-if="detailChecks.length" class="platform-table-wrap plugin-finding-wrap">
              <table class="platform-table">
                <thead>
                  <tr>
                    <th scope="col">检查项</th>
                    <th scope="col">状态</th>
                    <th scope="col">明细</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="check in detailChecks" :key="check.id">
                    <td>{{ reviewCheckLabels[check.id] ?? check.id }}</td>
                    <td>
                      <el-tag size="small" :type="reviewCheckStatusTagTypes[check.status]" effect="light">
                        {{ reviewCheckStatusLabels[check.status] }}
                      </el-tag>
                    </td>
                    <td class="plugin-finding-detail">{{ check.detail || '—' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
          <p v-else class="muted">未记录审查证据。</p>
        </section>

        <section class="plugin-detail-section" aria-labelledby="plugin-detail-deps">
          <h4 id="plugin-detail-deps">依赖（{{ detailVersion.dependencies?.length ?? 0 }}）</h4>
          <p v-if="detailVersion.dependencies?.length" class="plugin-chips">
            <code v-for="dep in detailVersion.dependencies" :key="dep">{{ dep }}</code>
          </p>
          <p v-else class="muted">没有平台作用域内的依赖。</p>
        </section>

        <section class="plugin-detail-section" aria-labelledby="plugin-detail-tools">
          <h4 id="plugin-detail-tools">只读工具（{{ detailVersion.readOnlyTools?.length ?? 0 }}）</h4>
          <p v-if="detailVersion.readOnlyTools?.length" class="plugin-chips">
            <code v-for="tool in detailVersion.readOnlyTools" :key="tool">{{ tool }}</code>
          </p>
          <p v-else class="muted">未声明只读工具。</p>
        </section>

        <section class="plugin-detail-section" aria-labelledby="plugin-detail-scan">
          <h4 id="plugin-detail-scan">扫描结论</h4>
          <p :class="{ 'platform-scan-blocked': detailVersion.scan?.blocked }">{{ scanSummary(detailVersion) }}</p>
          <p v-if="detailVersion.scan?.blocked" class="plugin-detail-line plugin-detail-danger">
            不能批准：{{ blockedReason(detailVersion) || '存在严重或高危问题' }}
          </p>
          <div v-if="detailFindings.length" class="platform-table-wrap plugin-finding-wrap">
            <table class="platform-table">
              <thead>
                <tr>
                  <th scope="col">级别</th>
                  <th scope="col">明细</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(finding, index) in detailFindings" :key="`${finding.severity}-${index}`">
                  <td>
                    <el-tag size="small" :type="severityTagTypes[finding.severity] ?? 'info'" effect="light">
                      {{ severityLabels[finding.severity] ?? finding.severity }}
                    </el-tag>
                  </td>
                  <td class="plugin-finding-detail">{{ finding.detail }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="muted">没有发现问题。</p>
        </section>

        <section class="plugin-detail-section" aria-labelledby="plugin-detail-engines">
          <h4 id="plugin-detail-engines">运行要求（engines）</h4>
          <p v-if="detailEngines.length" class="plugin-chips">
            <code v-for="[key, value] in detailEngines" :key="key">{{ key }} {{ value }}</code>
          </p>
          <p v-else class="muted">未声明 engines。</p>
        </section>
      </div>
    </el-drawer>

    <!-- 版本对比：左右两列选版本，差异全部从目录数据本地计算（方向固定为「左 → 右」）。 -->
    <el-dialog v-model="compareOpen" :title="compareTitle" width="min(920px, calc(100vw - 28px))" append-to-body>
      <div v-if="comparePackage" class="version-compare">
        <div class="compare-selectors">
          <div class="compare-select">
            <span class="compare-select-label">左（基准版本）</span>
            <el-select v-model="compareLeft" aria-label="左侧版本" placeholder="选择版本">
              <el-option v-for="version in compareOptions" :key="version.version" :label="version.version" :value="version.version" />
            </el-select>
          </div>
          <ArrowLeftRight :size="18" class="compare-arrow" aria-hidden="true" />
          <div class="compare-select">
            <span class="compare-select-label">右（对比版本）</span>
            <el-select v-model="compareRight" aria-label="右侧版本" placeholder="选择版本">
              <el-option v-for="version in compareOptions" :key="version.version" :label="version.version" :value="version.version" />
            </el-select>
          </div>
        </div>
        <p class="compare-note muted">
          差异按「左 → 右」计算：新增 = 右侧有、左侧没有；移除 = 左侧有、右侧没有。
          结论直接取自插件目录，纯前端比较，不额外请求后端。
        </p>
        <p v-if="compareLeft === compareRight" class="compare-hint" role="status">左右选的是同一个版本，差异为空。</p>

        <template v-if="compareDiff">
          <h4 class="compare-title">审核与扫描状态</h4>
          <div class="platform-table-wrap compare-table-wrap">
            <table class="platform-table compare-table">
              <thead>
                <tr>
                  <th scope="col">项目</th>
                  <th scope="col">左 · {{ compareLeft }}</th>
                  <th scope="col">右 · {{ compareRight }}</th>
                  <th scope="col">变化</th>
                </tr>
              </thead>
              <tbody>
                <tr :class="{ 'compare-changed': compareDiff.review.changed }">
                  <th scope="row">审核状态</th>
                  <td>
                    <el-tag size="small" :type="reviewTagTypes[compareDiff.review.left]" effect="light">
                      {{ reviewLabels[compareDiff.review.left] }}
                    </el-tag>
                  </td>
                  <td>
                    <el-tag size="small" :type="reviewTagTypes[compareDiff.review.right]" effect="light">
                      {{ reviewLabels[compareDiff.review.right] }}
                    </el-tag>
                  </td>
                  <td>{{ compareDiff.review.changed ? '有变化' : '无变化' }}</td>
                </tr>
                <tr :class="{ 'compare-changed': compareDiff.blocked.changed }">
                  <th scope="row">是否 blocked</th>
                  <td>{{ compareDiff.blocked.left ? '是' : '否' }}</td>
                  <td>{{ compareDiff.blocked.right ? '是' : '否' }}</td>
                  <td>{{ compareDiff.blocked.changed ? '有变化' : '无变化' }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h4 class="compare-title">依赖</h4>
          <div class="compare-diff-grid">
            <div class="compare-diff-col compare-added">
              <span class="compare-diff-label">新增（{{ compareDiff.dependencies.added.length }}）</span>
              <p v-if="compareDiff.dependencies.added.length" class="plugin-chips">
                <code v-for="dep in compareDiff.dependencies.added" :key="`add-dep-${dep}`">{{ dep }}</code>
              </p>
              <p v-else class="muted">没有新增依赖</p>
            </div>
            <div class="compare-diff-col compare-removed">
              <span class="compare-diff-label">移除（{{ compareDiff.dependencies.removed.length }}）</span>
              <p v-if="compareDiff.dependencies.removed.length" class="plugin-chips">
                <code v-for="dep in compareDiff.dependencies.removed" :key="`remove-dep-${dep}`">{{ dep }}</code>
              </p>
              <p v-else class="muted">没有移除依赖</p>
            </div>
          </div>

          <h4 class="compare-title">只读工具</h4>
          <div class="compare-diff-grid">
            <div class="compare-diff-col compare-added">
              <span class="compare-diff-label">新增（{{ compareDiff.tools.added.length }}）</span>
              <p v-if="compareDiff.tools.added.length" class="plugin-chips">
                <code v-for="tool in compareDiff.tools.added" :key="`add-tool-${tool}`">{{ tool }}</code>
              </p>
              <p v-else class="muted">没有新增只读工具</p>
            </div>
            <div class="compare-diff-col compare-removed">
              <span class="compare-diff-label">移除（{{ compareDiff.tools.removed.length }}）</span>
              <p v-if="compareDiff.tools.removed.length" class="plugin-chips">
                <code v-for="tool in compareDiff.tools.removed" :key="`remove-tool-${tool}`">{{ tool }}</code>
              </p>
              <p v-else class="muted">没有移除只读工具</p>
            </div>
          </div>

          <h4 class="compare-title">扫描 findings</h4>
          <p class="compare-note muted">
            按「级别 + 明细」比较：新增 {{ compareDiff.findings.added.length }} 项、移除
            {{ compareDiff.findings.removed.length }} 项、未变 {{ compareDiff.findings.same }} 项。
          </p>
          <div v-if="findingRows.length" class="platform-table-wrap compare-table-wrap">
            <table class="platform-table compare-table">
              <thead>
                <tr>
                  <th scope="col">变化</th>
                  <th scope="col">级别</th>
                  <th scope="col">明细</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(row, index) in findingRows"
                  :key="`${row.state}-${row.severity}-${index}`"
                  :class="{ 'compare-finding-added': row.state === 'added' }"
                >
                  <td>
                    <el-tag size="small" :type="row.state === 'added' ? 'danger' : 'info'" effect="light">
                      {{ row.state === 'added' ? '新增问题' : '已移除' }}
                    </el-tag>
                  </td>
                  <td>
                    <el-tag size="small" :type="severityTagTypes[row.severity] ?? 'info'" effect="light">
                      {{ severityLabels[row.severity] ?? row.severity }}
                    </el-tag>
                  </td>
                  <td class="plugin-finding-detail">{{ row.detail }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="muted">两个版本的扫描 findings 一致，没有新增或移除的问题。</p>

          <h4 class="compare-title">运行要求（engines）</h4>
          <div v-if="compareDiff.engines.length" class="platform-table-wrap compare-table-wrap">
            <table class="platform-table compare-table">
              <thead>
                <tr>
                  <th scope="col">键</th>
                  <th scope="col">左 · {{ compareLeft }}</th>
                  <th scope="col">右 · {{ compareRight }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in compareDiff.engines" :key="row.key" :class="{ 'compare-changed': row.changed }">
                  <th scope="row"><code>{{ row.key }}</code></th>
                  <td>{{ row.left ?? '—' }}</td>
                  <td>{{ row.right ?? '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="muted">两个版本都未声明 engines。</p>
        </template>
        <p v-else class="muted">请选择两个版本后查看差异。</p>
      </div>
    </el-dialog>

    <!-- 源码与审查证据：只填元数据，提交给平台审核服务持久化；不上传源码、不执行真实 SAST。 -->
    <el-dialog v-model="evidenceOpen" :title="evidenceTitle" width="min(760px, calc(100vw - 28px))" append-to-body>
      <div v-if="evidenceTarget" class="review-evidence-form">
        <p class="platform-note muted">
          记录第三方提交的源码来源与自动检查结论。第三方批准必须绑定源码摘要并通过全部检查项；
          平台团队插件可用 CI 与代码评审替代。当前只保存元数据，不接收源码文件；审查人与时间由服务端按当前会话记录。
        </p>
        <div class="review-evidence-grid">
          <label class="review-evidence-field">
            <span>源码提供方</span>
            <el-select v-model="evidenceForm.provider" aria-label="源码提供方">
              <el-option v-for="provider in sourceProviders" :key="provider" :label="sourceProviderLabels[provider]" :value="provider" />
            </el-select>
          </label>
          <label class="review-evidence-field">
            <span>仓库 / 源码包标识</span>
            <el-input v-model="evidenceForm.repository" maxlength="500" placeholder="https://git.example.com/org/repo 或 org/repo" />
          </label>
          <label class="review-evidence-field">
            <span>构建 commit</span>
            <el-input v-model="evidenceForm.commit" maxlength="64" placeholder="40 或 64 位十六进制" />
          </label>
          <label class="review-evidence-field">
            <span>源码摘要 digest</span>
            <el-input v-model="evidenceForm.digest" maxlength="200" placeholder="sha256:<64hex> 或 sha512:<128hex>" />
          </label>
        </div>
        <p v-if="sourceDraftError" class="platform-alert" role="alert">{{ sourceDraftError }}</p>

        <section class="review-evidence-checks" aria-labelledby="review-evidence-checks-title">
          <h4 id="review-evidence-checks-title">自动检查项（{{ evidenceChecks.length }}）</h4>
          <div v-for="check in evidenceChecks" :key="check.id" class="review-evidence-check">
            <code class="review-evidence-check-name">{{ reviewCheckLabels[check.id] ?? check.id }}</code>
            <el-select v-model="check.status" size="small" :aria-label="`${reviewCheckLabels[check.id] ?? check.id} 状态`">
              <el-option v-for="status in reviewCheckStatuses" :key="status" :label="reviewCheckStatusLabels[status]" :value="status" />
            </el-select>
            <el-input v-model="check.detail" size="small" maxlength="500" placeholder="结论或报告链接（可选）" />
          </div>
        </section>

        <label class="review-evidence-field">
          <span>审核备注</span>
          <el-input v-model="evidenceForm.note" type="textarea" :rows="3" maxlength="2000" placeholder="审查结论、证据链接等（可选）" />
        </label>
        <p v-if="evidenceError" class="platform-alert" role="alert">{{ evidenceError }}</p>
      </div>
      <template #footer>
        <el-button @click="evidenceOpen = false">取消</el-button>
        <el-button type="primary" :loading="evidenceSaving" @click="saveEvidence">保存源码与证据</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.platform-section { padding: 0 16px 18px; }
.platform-section + .platform-section { border-top: 1px solid var(--line); padding-top: 16px; }
.platform-section-title { margin: 0 0 10px; font-size: 15px; font-weight: 660; }
.platform-section-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.platform-section-head .platform-section-title { margin-bottom: 0; }
.platform-section-head :deep(.el-button) { margin: 0; }
.platform-plugin-list { display: grid; gap: 12px; }
.platform-plugin-card { border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; background: var(--surface); }
.platform-plugin-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
.platform-plugin-head h3 { margin: 0; font-size: 15px; font-weight: 660; overflow-wrap: anywhere; }
.platform-plugin-head p { margin: 4px 0 0; font-size: 12px; overflow-wrap: anywhere; }
.platform-version-table { margin-top: 10px; }
.platform-version { white-space: nowrap; font-variant-numeric: tabular-nums; }
.platform-review-note { display: block; margin-top: 4px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.platform-scan-blocked { color: #b42318; font-weight: 600; }
.platform-scan-reason { margin: 4px 0 0; color: #b42318; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.platform-scan-hint { margin: 4px 0 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.platform-version-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.platform-version-actions :deep(.el-input) { width: 150px; }
.platform-version-actions :deep(.el-button) { margin: 0; }
.platform-distribution-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; }
.platform-policy-col { min-width: 180px; }
.platform-policy-col :deep(.el-select) { width: 100%; }
.platform-policy-input { margin-top: 6px; }
.platform-distribution-bar :deep(.el-button) { margin: 0; }
.platform-tenant-select { width: min(280px, 100%); }
.platform-count { font-size: 12px; white-space: nowrap; }
.platform-role-col { width: 96px; text-align: center; }
.platform-plugin-name { display: block; font-weight: 600; }
.platform-plugin-package { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }

/* 版本详情抽屉 */
.plugin-detail { display: grid; gap: 16px; }
.plugin-detail-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
.plugin-detail-title { margin: 0; font-size: 16px; font-weight: 660; overflow-wrap: anywhere; }
.plugin-detail-sub { margin: 4px 0 0; font-size: 12px; overflow-wrap: anywhere; }
.plugin-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap: 10px 14px; margin: 0; }
.plugin-detail-grid dt { color: var(--muted); font-size: 12px; }
.plugin-detail-grid dd { margin: 3px 0 0; font-size: 13px; overflow-wrap: anywhere; }
.plugin-detail-line { display: block; margin-top: 4px; font-size: 12px; line-height: 1.6; }
.plugin-detail-danger { color: #b42318; }
.plugin-detail-section h4 { margin: 0 0 5px; font-size: 13px; font-weight: 660; }
.plugin-detail-section p { margin: 0; line-height: 1.6; overflow-wrap: anywhere; }
.plugin-chips { display: flex; flex-wrap: wrap; gap: 5px; margin: 0; }
.plugin-chips code { padding: 2px 6px; border: 1px solid var(--line); border-radius: 6px; background: var(--canvas); font-size: 12px; }
.plugin-finding-wrap { padding: 8px 0 0; }
.plugin-finding-detail { color: var(--muted); line-height: 1.6; overflow-wrap: anywhere; }

/* 源码与审查证据表单 */
.review-evidence-form { display: grid; gap: 14px; }
.review-evidence-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 10px 14px; }
.review-evidence-field { display: grid; gap: 5px; color: var(--muted); font-size: 12px; }
.review-evidence-field :deep(.el-select) { width: 100%; }
.review-evidence-checks { display: grid; gap: 8px; }
.review-evidence-checks h4 { margin: 0; font-size: 13px; font-weight: 660; }
.review-evidence-check { display: grid; grid-template-columns: minmax(96px, 140px) 120px minmax(0, 1fr); align-items: center; gap: 8px; }
.review-evidence-check-name { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }

/* 版本对比弹窗 */
.platform-plugin-head-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.platform-plugin-head-actions :deep(.el-button) { margin: 0; }
.version-compare { display: grid; gap: 10px; }
.compare-selectors { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
.compare-select { display: grid; gap: 4px; min-width: min(200px, 100%); }
.compare-select-label { color: var(--muted); font-size: 12px; }
.compare-arrow { color: var(--muted); margin-bottom: 8px; }
.compare-note { margin: 0; font-size: 12px; line-height: 1.6; }
.compare-hint { margin: 0; color: #b42318; font-size: 12px; }
.compare-title { margin: 8px 0 0; font-size: 13px; font-weight: 660; }
.compare-table-wrap { padding: 0; overflow-x: auto; }
.compare-table { font-size: 12px; }
/* 有变化的行用左侧色条标出；新增的扫描问题整行浅红底。 */
.compare-changed { background: var(--soft); }
.compare-changed td:last-child { color: #b42318; font-weight: 600; }
.compare-finding-added { background: #fff4f2; }
.compare-diff-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 8px; }
.compare-diff-col { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; background: var(--canvas); }
.compare-diff-col p { margin: 6px 0 0; }
.compare-diff-label { font-size: 12px; font-weight: 600; }
.compare-added .compare-diff-label { color: #1c7a4c; }
.compare-removed .compare-diff-label { color: var(--muted); }

@media (max-width: 700px) {
  .platform-section { padding-inline: 12px; }
  .platform-role-col { width: 68px; }
  .platform-version-actions :deep(.el-input) { width: 100%; }
  .compare-select { min-width: 100%; }
  .compare-arrow { display: none; }
  .review-evidence-check { grid-template-columns: 1fr; align-items: stretch; }
}
</style>
