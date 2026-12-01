// 插件平台审核页的源码审查 API 封装（仅审核页使用，不改 stores/platform.ts）。
//
// 数据契约与服务端 lab/platform/review-evidence.js 对齐：本文件是前端侧的镜像类型与轻量校验，
// 只收集元数据（源码 provider/repository/commit/digest、自动检查项、备注），不上传源码、不做真实 SAST。
// 后端持久化与 HTTP 路由由 root 接 platform/plugins.js 时实现，契约如下：
//
//   GET  /api/platform/submissions
//        → { submissions: SubmissionWithEvidence[] }
//   POST /api/platform/submissions/:id/evidence
//        body { source?, checks?, note? }，reviewer/at 由服务端按会话身份与当前时间补齐
//        → { id, name, version, source, evidence }
//   POST /api/platform/submissions/:id/review
//        body { decision, note?, source?, checks? }；服务端先合并证据再记录决定，第三方批准要求证据完整
//        → 现有审核响应 + { source?, evidence? }
//   POST /api/platform/plugins/review
//        body { name, version, decision, note?, source?, checks? }
//        → { name, version, review }
//
// 错误码（与 review-evidence.js 一致，用于页面提示）：
//   SOURCE_REQUIRED / SOURCE_PROVIDER_REQUIRED / SOURCE_PROVIDER_INVALID /
//   SOURCE_REPOSITORY_REQUIRED / SOURCE_REPOSITORY_INVALID /
//   SOURCE_COMMIT_REQUIRED / SOURCE_COMMIT_INVALID / SOURCE_DIGEST_REQUIRED / SOURCE_DIGEST_INVALID /
//   REVIEW_EVIDENCE_INCOMPLETE（批准时证据不完整）
import { api } from '@/backend'
import type { PluginPackage, PluginReview, PluginSubmission, PluginSubmissionList, PluginVersion } from '@/stores/platformAdmin'

export const sourceProviders = ['gitea', 'gitlab', 'github', 'git', 'archive'] as const
export type SourceProvider = (typeof sourceProviders)[number]
export const sourceProviderLabels: Record<string, string> = {
  gitea: 'Gitea',
  gitlab: 'GitLab',
  github: 'GitHub',
  git: '通用 Git',
  archive: '源码包',
}

export interface SourceSubmission {
  provider: SourceProvider
  repository: string
  commit: string
  digest: string
}

export const reviewCheckIds = ['dependency', 'sast', 'secrets', 'license', 'obfuscation', 'network', 'client-slots'] as const
export type ReviewCheckId = (typeof reviewCheckIds)[number]
// 检查项展示名；服务端只认 id，展示名仅用于页面。
export const reviewCheckLabels: Record<string, string> = {
  dependency: '依赖与漏洞',
  sast: 'SAST 静态扫描',
  secrets: '密钥扫描',
  license: '许可证',
  obfuscation: '混淆/动态执行',
  network: '网络端点',
  'client-slots': '客户端槽位',
}

export type ReviewCheckStatus = 'pending' | 'passed' | 'warning' | 'failed' | 'skipped'
export const reviewCheckStatuses: ReviewCheckStatus[] = ['pending', 'passed', 'warning', 'failed', 'skipped']
export const reviewCheckStatusLabels: Record<ReviewCheckStatus, string> = {
  pending: '待检查',
  passed: '通过',
  warning: '警告',
  failed: '失败',
  skipped: '跳过',
}
export const reviewCheckStatusTagTypes: Record<ReviewCheckStatus, 'info' | 'success' | 'warning' | 'danger'> = {
  pending: 'info',
  passed: 'success',
  warning: 'warning',
  failed: 'danger',
  skipped: 'info',
}

export interface ReviewCheck {
  id: ReviewCheckId
  status: ReviewCheckStatus
  detail?: string
  at?: string
}

export interface ReviewEvidence {
  source: SourceSubmission
  checks: ReviewCheck[]
  reviewer: string
  at: string
  note?: string
}

export interface ReviewEvidenceSummary {
  total: number
  pending: number
  passed: number
  warning: number
  failed: number
  skipped: number
  missing: string[]
  complete: boolean
}

// 服务端记录（root 接 API 后返回）在现有类型上增加 source/evidence；
// review 里也允许带 evidence，兼容「证据挂在审核记录下」的存储写法。
export type SubmissionWithEvidence = PluginSubmission & {
  source?: SourceSubmission | null
  evidence?: ReviewEvidence | null
  review?: (PluginReview & { evidence?: ReviewEvidence | null }) | null
}

export type PluginVersionWithEvidence = PluginVersion & {
  source?: SourceSubmission | null
  evidence?: ReviewEvidence | null
  review?: (PluginReview & { evidence?: ReviewEvidence | null }) | null
}

export interface SubmissionEvidenceResult {
  id: string
  name: string
  version: string
  source?: SourceSubmission | null
  evidence?: ReviewEvidence | null
}

export interface SubmissionEvidenceInput {
  source?: SourceSubmission
  checks?: ReviewCheck[]
  note?: string
}

export interface ReviewInputIssue {
  code: string
  field: string
  message: string
}

export interface SourceValidation {
  ok: boolean
  source: SourceSubmission | null
  errors: ReviewInputIssue[]
}

export function loadPlatformSubmissions() {
  return api<PluginSubmissionList>('/api/platform/submissions')
}

export function loadSubmissionEvidence(submissionId: string) {
  return api<SubmissionEvidenceResult>(`/api/platform/submissions/${encodeURIComponent(submissionId)}/evidence`)
}

export function saveSubmissionEvidence(submissionId: string, input: SubmissionEvidenceInput) {
  return api<SubmissionEvidenceResult>(`/api/platform/submissions/${encodeURIComponent(submissionId)}/evidence`, {
    ...(input.source ? { source: input.source } : {}),
    ...(input.checks ? { checks: input.checks } : {}),
    ...(input.note ? { note: input.note } : {}),
  })
}

export function reviewSubmissionWithEvidence(input: {
  id: string
  decision: 'approved' | 'rejected'
  note?: string
  source?: SourceSubmission
  checks?: ReviewCheck[]
}) {
  return api<SubmissionEvidenceResult & { state: PluginSubmission['state']; review: PluginReview; note?: string }>(
    `/api/platform/submissions/${encodeURIComponent(input.id)}/review`,
    {
      decision: input.decision,
      ...(input.note ? { note: input.note } : {}),
      ...(input.source ? { source: input.source } : {}),
      ...(input.checks ? { checks: input.checks } : {}),
    },
  )
}

export function reviewPluginVersionWithEvidence(input: {
  name: string
  version: string
  decision: 'approved' | 'rejected'
  note?: string
  source?: SourceSubmission
  checks?: ReviewCheck[]
}) {
  return api<{ name: string; version: string; review: PluginReview }>('/api/platform/plugins/review', {
    name: input.name,
    version: input.version,
    decision: input.decision,
    ...(input.note ? { note: input.note } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.checks ? { checks: input.checks } : {}),
  })
}

export function sourceOfSubmission(row: PluginSubmission): SourceSubmission | null {
  const extended = row as SubmissionWithEvidence
  return extended.source ?? extended.review?.evidence?.source ?? null
}

export function evidenceOfSubmission(row: PluginSubmission): ReviewEvidence | null {
  const extended = row as SubmissionWithEvidence
  return extended.evidence ?? extended.review?.evidence ?? null
}

export function sourceOfVersion(version: PluginVersion): SourceSubmission | null {
  const extended = version as PluginVersionWithEvidence
  return extended.source ?? extended.review?.evidence?.source ?? null
}

export function evidenceOfVersion(version: PluginVersion): ReviewEvidence | null {
  const extended = version as PluginVersionWithEvidence
  return extended.evidence ?? extended.review?.evidence ?? null
}

// 提交记录是否为第三方（wanwu.publisher.type === 'third-party'）；平台团队插件可用 CI/代码评审替代。
export function submissionPublisherType(row: PluginSubmission): 'third-party' | 'platform' {
  const manifest = row.manifest
  if (!manifest || typeof manifest !== 'object') return 'platform'
  const wanwu = (manifest as Record<string, unknown>).wanwu
  if (!wanwu || typeof wanwu !== 'object') return 'platform'
  const publisher = (wanwu as Record<string, unknown>).publisher
  if (!publisher || typeof publisher !== 'object') return 'platform'
  return (publisher as Record<string, unknown>).type === 'third-party' ? 'third-party' : 'platform'
}

export function requiresSourceReview(row: PluginSubmission): boolean {
  return submissionPublisherType(row) === 'third-party'
}

// 前端镜像服务端 normalizeSourceSubmission 的规则：用于保存前就地提示，服务端仍是最终校验。
const commitPattern = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
const digestPattern = /^(?:(sha256):([0-9a-f]{64})|(sha512):([0-9a-f]{128})|([0-9a-f]{64}))$/
const repositoryUrlPattern = /^(?:https?:\/\/|ssh:\/\/)[^\s]+$/i
const repositoryScpPattern = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/
const repositorySlugPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/

// 只校验源码草稿，不抛异常；返回第一个错误码与全部错误，供表单提示。
export function validateSourceDraft(input: {
  provider?: string
  repository?: string
  commit?: string
  digest?: string
}): SourceValidation {
  const errors: ReviewInputIssue[] = []
  const provider = String(input.provider ?? '').trim().toLowerCase()
  if (!provider) errors.push({ code: 'SOURCE_PROVIDER_REQUIRED', field: 'provider', message: '缺少源码提供方（provider）' })
  else if (!(sourceProviders as readonly string[]).includes(provider)) {
    errors.push({ code: 'SOURCE_PROVIDER_INVALID', field: 'provider', message: `provider 必须是 ${sourceProviders.join(' / ')} 之一` })
  }

  let repository = String(input.repository ?? '').trim()
  if (repository) repository = repository.replace(/\/+$/, '').replace(/\.git$/i, '')
  if (!repository) errors.push({ code: 'SOURCE_REPOSITORY_REQUIRED', field: 'repository', message: '缺少源码仓库或源码包标识（repository）' })
  else if (repository.length > 500) {
    errors.push({ code: 'SOURCE_REPOSITORY_INVALID', field: 'repository', message: 'repository 超过 500 字' })
  } else if (provider === 'archive') {
    if (/\s/.test(repository)) errors.push({ code: 'SOURCE_REPOSITORY_INVALID', field: 'repository', message: '源码包标识不能包含空白' })
  } else if (!repositoryUrlPattern.test(repository) && !repositoryScpPattern.test(repository) && !repositorySlugPattern.test(repository)) {
    errors.push({ code: 'SOURCE_REPOSITORY_INVALID', field: 'repository', message: 'repository 必须是 https/ssh 仓库地址、git@host:path 或 org/repo' })
  }

  const commit = String(input.commit ?? '').trim().toLowerCase()
  if (!commit) errors.push({ code: 'SOURCE_COMMIT_REQUIRED', field: 'commit', message: '缺少构建 commit' })
  else if (!commitPattern.test(commit)) {
    errors.push({ code: 'SOURCE_COMMIT_INVALID', field: 'commit', message: 'commit 必须是 40 或 64 位十六进制（不接受缩短的 commit）' })
  }

  const digest = String(input.digest ?? '').trim().toLowerCase()
  if (!digest) errors.push({ code: 'SOURCE_DIGEST_REQUIRED', field: 'digest', message: '缺少源码摘要（digest）' })
  else if (!digestPattern.test(digest)) {
    errors.push({ code: 'SOURCE_DIGEST_INVALID', field: 'digest', message: 'digest 必须是 sha256:<64hex>、sha512:<128hex> 或裸 64 位十六进制' })
  }

  if (errors.length) return { ok: false, source: null, errors }
  const match = digestPattern.exec(digest)
  const normalizedDigest = match?.[1]
    ? `${match[1]}:${match[2]}`
    : match?.[3]
      ? `${match[3]}:${match[4]}`
      : `sha256:${match?.[5]}`
  return {
    ok: true,
    source: { provider: provider as SourceProvider, repository, commit, digest: normalizedDigest },
    errors: [],
  }
}

export function reviewEvidenceSummary(evidence: ReviewEvidence | null | undefined): ReviewEvidenceSummary {
  const checks = Array.isArray(evidence?.checks) ? evidence.checks : []
  const counts = { total: checks.length, pending: 0, passed: 0, warning: 0, failed: 0, skipped: 0 }
  for (const check of checks) {
    if (check.status in counts) counts[check.status] += 1
  }
  const byId = new Map(checks.map(check => [check.id, check]))
  const missing = reviewCheckIds.filter(id => !byId.has(id) || byId.get(id)?.status === 'pending')
  const hasBase = Boolean(evidence?.source && evidence?.reviewer && evidence?.at)
  return { ...counts, missing, complete: hasBase && counts.failed === 0 && missing.length === 0 }
}

// 审核页展示用的短摘要。
export function sourceBrief(source: SourceSubmission | null): string {
  if (!source) return '未提交源码'
  return `${sourceProviderLabels[source.provider] ?? source.provider} · ${source.repository}@${source.commit.slice(0, 12)}`
}

export function evidenceBrief(evidence: ReviewEvidence | null): string {
  if (!evidence) return '未记录审查证据'
  const summary = reviewEvidenceSummary(evidence)
  const parts = [`检查 ${summary.total} 项`, `通过 ${summary.passed}`]
  if (summary.warning) parts.push(`警告 ${summary.warning}`)
  if (summary.failed) parts.push(`失败 ${summary.failed}`)
  if (summary.skipped) parts.push(`跳过 ${summary.skipped}`)
  if (summary.missing.length) parts.push(`待补 ${summary.missing.length}`)
  return parts.join(' · ')
}
