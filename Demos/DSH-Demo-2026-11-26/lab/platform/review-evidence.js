// 第三方插件源码审查证据（纯函数：不连库、不读文件、不发网络请求）。
//
// 规则来源：docs/插件设计决策-2026-11-23.md 第 3 节、docs/插件设计三问调研-2026-11-23.md 第 2 节：
// 分发给租户的第三方版本必须提交源码并做源码审查；平台团队插件用 CI/代码评审替代；
// 批准必须绑定源码摘要，审核证据包含自动检查结果、审查人、时间与备注。
// 本模块只做规范化与校验，不下载源码、不做真实 SAST；持久化与 HTTP 路由由 platform/plugins.js 集成。
//
// ---------- 数据契约（root 接 API 时按此形状存储 / 返回） ----------
//
// SourceSubmission（提交与审核记录里的源码元数据）:
//   {
//     provider: 'gitea' | 'gitlab' | 'github' | 'git' | 'archive',
//     repository: string,  // 仓库 URL（https://、ssh://、git@host:path）或 org/repo；archive 时为源码包标识或 URL
//     commit: string,      // 构建 commit，40 或 64 位十六进制（规范化为小写；缩短 commit 不接受）
//     digest: string       // 源码摘要：'sha256:<64hex>' | 'sha512:<128hex>'；裸 64hex 按 sha256 规范化
//   }
//
// ReviewCheck（自动检查项）:
//   {
//     id: 'dependency' | 'sast' | 'secrets' | 'license' | 'obfuscation' | 'network' | 'client-slots',
//     status: 'pending' | 'passed' | 'warning' | 'failed' | 'skipped',
//     detail?: string,     // 结论 / 报告链接，最长 500 字
//     at?: string          // 该项检查时间（ISO 8601），可选
//   }
//
// ReviewEvidence（一条审核记录绑定的证据）:
//   {
//     source: SourceSubmission,   // 批准绑定的源码摘要（必需）
//     checks: ReviewCheck[],      // 自动检查项；同一 id 重复时后者覆盖前者
//     reviewer: string,           // 审查人（展示名或用户 id，最长 120 字）
//     at: string,                 // 证据更新时间（ISO 8601，规范化为 UTC）
//     note?: string               // 审查备注，最长 2000 字
//   }
//
// 存储形状（root 接 API 时）:
//   submissions: id → { ..., source: SourceSubmission|null, evidence: ReviewEvidence|null,
//                       review: { state, by, at, note }|null }
//   reviews（私有仓库已有版本）: "name@version" → { state, by, at, note,
//                       source: SourceSubmission|null, evidence: ReviewEvidence|null }
//   GET /api/submissions 与 GET /api/catalog 的每条提交 / 每个版本都原样返回 source 与 evidence。
//
// ---------- API 契约 ----------
//   POST /api/submissions  { tarball, preview, submittedBy?, source? }
//     - manifest.wanwu.publisher.type === 'third-party' 时 source 必填；缺失返回 400 SOURCE_REQUIRED。
//     - source 用 normalizeSourceSubmission({ source }) 规范化后存 record.source。
//   POST /api/submissions/:id/evidence  { source?, checks?, note? }（平台管理员；by 取会话身份，不信任请求体）
//     - previous = record.evidence；source 部分用 mergeReviewEvidence(previous, { source, checks, reviewer: by, at: now, note })。
//     - 只想补源码元数据时可只传 source：规范化后写 record.source，不产生 evidence。
//   POST /api/submissions/:id/review  { decision, note?, by, source?, checks? }
//     - 先按 evidence 规则合并 source/checks；批准前要求：第三方 source 存在，
//       且 reviewEvidenceSummary(evidence).complete === true；否则 409 REVIEW_EVIDENCE_INCOMPLETE。
//   POST /api/review  { name, version, decision, by, note, source?, checks? }
//     - 与 submissions/:id/review 同样合并后写入 reviews 记录。
//
// 稳定错误码（Fault.code；校验函数同时把它们放在 errors[].code）:
//   SOURCE_REQUIRED / SOURCE_INVALID / SOURCE_PROVIDER_REQUIRED / SOURCE_PROVIDER_INVALID /
//   SOURCE_REPOSITORY_REQUIRED / SOURCE_REPOSITORY_INVALID / SOURCE_COMMIT_REQUIRED / SOURCE_COMMIT_INVALID /
//   SOURCE_DIGEST_REQUIRED / SOURCE_DIGEST_INVALID /
//   REVIEWER_REQUIRED / REVIEWER_INVALID / AT_INVALID / NOTE_INVALID /
//   CHECKS_INVALID / CHECK_INVALID / CHECK_ID_REQUIRED / CHECK_ID_UNKNOWN /
//   CHECK_STATUS_REQUIRED / CHECK_STATUS_INVALID / CHECK_DETAIL_INVALID / CHECK_AT_INVALID / EVIDENCE_INVALID
//
// 函数返回约定：validateX(...) → { ok, code?, errors, source? / evidence? }（只校验，不抛异常）；
// normalizeX(...) → 规范化后的对象（失败抛 Fault，status=400，附 field/errors，HTTP 层可直接放行）。
import { Fault } from '../enterprise/policy.js';

export const SOURCE_PROVIDERS = ['gitea', 'gitlab', 'github', 'git', 'archive'];
export const CHECK_IDS = ['dependency', 'sast', 'secrets', 'license', 'obfuscation', 'network', 'client-slots'];
export const CHECK_STATUSES = ['pending', 'passed', 'warning', 'failed', 'skipped'];
// 设计决策第 3.3 节列出的自动检查项；证据完整 = 每一项都有非 pending 的结论，且没有 failed。
export const REQUIRED_CHECKS = [...CHECK_IDS];

const MAX_REPOSITORY_LENGTH = 500;
const MAX_DIGEST_LENGTH = 200;
const MAX_REVIEWER_LENGTH = 120;
const MAX_NOTE_LENGTH = 2000;
const MAX_CHECK_DETAIL_LENGTH = 500;
const COMMIT_PATTERN = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const DIGEST_PATTERN = /^(?:(sha256):([0-9a-f]{64})|(sha512):([0-9a-f]{128})|([0-9a-f]{64}))$/;
const REPOSITORY_URL_PATTERN = /^(?:https?:\/\/|ssh:\/\/)[^\s]+$/i;
// git@host:org/repo 形式（scp-like）；不接受带空白的值。
const REPOSITORY_SCP_PATTERN = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/;
// org/repo，允许 GitLab 的多级 group。
const REPOSITORY_SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => (typeof value === 'string' ? value.trim() : '');
const issue = (code, field, message) => ({ code, field, message });

// 单个字段错误 → Fault（HTTP 层按 400 返回）。附 field/errors 供上层定位与批量展示。
function faultOf(errors) {
  const first = errors[0];
  const error = new Fault(400, first.code, first.message);
  error.field = first.field;
  error.errors = errors;
  return error;
}

// 接受两种调用形式：{ source: {...} }（提交记录）或 { provider, repository, commit, digest }（源码对象本身）。
function sourceInputOf(input) {
  if (!isObject(input)) return undefined;
  if ('source' in input) return input.source;
  if (['provider', 'repository', 'commit', 'digest'].some(key => key in input)) return input;
  return undefined;
}

// 只校验、不抛异常：返回第一个错误码（code）与全部错误（errors），便于 API 一次返回多个字段问题。
// required=false 时允许没有 source（平台团队插件可走 CI 替代源码审查）。
export function validateSourceSubmission(input, { required = true } = {}) {
  const raw = sourceInputOf(input);
  if (raw === undefined || raw === null) {
    if (!required) return { ok: true, source: null, errors: [] };
    return {
      ok: false,
      code: 'SOURCE_REQUIRED',
      errors: [issue('SOURCE_REQUIRED', 'source', '第三方分发必须提交源码：provider/repository/commit/digest 均不能为空')],
    };
  }
  if (!isObject(raw)) {
    return { ok: false, code: 'SOURCE_INVALID', errors: [issue('SOURCE_INVALID', 'source', 'source 必须是对象')] };
  }

  const errors = [];
  const provider = text(raw.provider).toLowerCase();
  if (!provider) errors.push(issue('SOURCE_PROVIDER_REQUIRED', 'source.provider', '缺少源码提供方（provider）'));
  else if (!SOURCE_PROVIDERS.includes(provider)) {
    errors.push(issue('SOURCE_PROVIDER_INVALID', 'source.provider', `provider 必须是 ${SOURCE_PROVIDERS.join(' / ')} 之一`));
  }

  // 仓库地址去掉尾部 .git 与斜杠，保留原大小写（部分托管平台的路径区分大小写）。
  let repository = text(raw.repository);
  if (repository) repository = repository.replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!repository) errors.push(issue('SOURCE_REPOSITORY_REQUIRED', 'source.repository', '缺少源码仓库或源码包标识（repository）'));
  else if (repository.length > MAX_REPOSITORY_LENGTH) {
    errors.push(issue('SOURCE_REPOSITORY_INVALID', 'source.repository', `repository 超过 ${MAX_REPOSITORY_LENGTH} 字`));
  } else if (provider === 'archive') {
    if (/\s/.test(repository)) errors.push(issue('SOURCE_REPOSITORY_INVALID', 'source.repository', '源码包标识不能包含空白'));
  } else if (!REPOSITORY_URL_PATTERN.test(repository) && !REPOSITORY_SCP_PATTERN.test(repository)
    && !REPOSITORY_SLUG_PATTERN.test(repository)) {
    errors.push(issue('SOURCE_REPOSITORY_INVALID', 'source.repository',
      'repository 必须是 https/ssh 仓库地址、git@host:path 或 org/repo'));
  }

  const commit = text(raw.commit).toLowerCase();
  if (!commit) errors.push(issue('SOURCE_COMMIT_REQUIRED', 'source.commit', '缺少构建 commit'));
  else if (!COMMIT_PATTERN.test(commit)) {
    errors.push(issue('SOURCE_COMMIT_INVALID', 'source.commit', 'commit 必须是 40 或 64 位十六进制（不接受缩短的 commit）'));
  }

  const digest = text(raw.digest).toLowerCase();
  if (!digest) errors.push(issue('SOURCE_DIGEST_REQUIRED', 'source.digest', '缺少源码摘要（digest）'));
  else if (digest.length > MAX_DIGEST_LENGTH) {
    errors.push(issue('SOURCE_DIGEST_INVALID', 'source.digest', `digest 超过 ${MAX_DIGEST_LENGTH} 字`));
  } else if (!DIGEST_PATTERN.test(digest)) {
    errors.push(issue('SOURCE_DIGEST_INVALID', 'source.digest',
      'digest 必须是 sha256:<64hex>、sha512:<128hex> 或裸 64 位十六进制'));
  }

  if (errors.length) return { ok: false, code: errors[0].code, errors };
  const match = DIGEST_PATTERN.exec(digest);
  const normalizedDigest = match[1] ? `${match[1]}:${match[2]}` : match[3] ? `${match[3]}:${match[4]}` : `sha256:${match[5]}`;
  return {
    ok: true,
    source: { provider, repository, commit, digest: normalizedDigest },
    errors: [],
  };
}

// 规范化并抛 Fault：给 HTTP 处理直接 `throw` 使用。
export function normalizeSourceSubmission(input, options = {}) {
  const result = validateSourceSubmission(input, options);
  if (!result.ok) throw faultOf(result.errors);
  return result.source;
}

const normalizeIso = value => {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

// 校验并规范化 checks 列表；重复 id 后者覆盖前者，顺序取首次出现的位置。
export function normalizeReviewChecks(value) {
  if (value === undefined || value === null) return { ok: true, checks: [], errors: [] };
  if (!Array.isArray(value)) {
    return { ok: false, code: 'CHECKS_INVALID', errors: [issue('CHECKS_INVALID', 'checks', 'checks 必须是数组')] };
  }
  const errors = [];
  const byId = new Map();
  value.forEach((row, index) => {
    const field = `checks[${index}]`;
    if (!isObject(row)) {
      errors.push(issue('CHECK_INVALID', field, '检查项必须是对象'));
      return;
    }
    const id = text(row.id).toLowerCase();
    if (!id) errors.push(issue('CHECK_ID_REQUIRED', `${field}.id`, '缺少检查项 id'));
    else if (!CHECK_IDS.includes(id)) {
      errors.push(issue('CHECK_ID_UNKNOWN', `${field}.id`, `未知检查项 ${id}；可用：${CHECK_IDS.join('、')}`));
    }

    const status = text(row.status).toLowerCase();
    if (!status) errors.push(issue('CHECK_STATUS_REQUIRED', `${field}.status`, '缺少检查状态 status'));
    else if (!CHECK_STATUSES.includes(status)) {
      errors.push(issue('CHECK_STATUS_INVALID', `${field}.status`, `status 必须是 ${CHECK_STATUSES.join(' / ')} 之一`));
    }

    let detail;
    if (row.detail !== undefined && row.detail !== null) {
      if (typeof row.detail !== 'string') errors.push(issue('CHECK_DETAIL_INVALID', `${field}.detail`, 'detail 必须是字符串'));
      else {
        detail = row.detail.trim();
        if (detail.length > MAX_CHECK_DETAIL_LENGTH) {
          errors.push(issue('CHECK_DETAIL_INVALID', `${field}.detail`, `detail 超过 ${MAX_CHECK_DETAIL_LENGTH} 字`));
        }
      }
    }

    let at;
    if (row.at !== undefined && row.at !== null) {
      at = normalizeIso(row.at);
      if (!at) errors.push(issue('CHECK_AT_INVALID', `${field}.at`, 'at 必须是合法的 ISO 8601 时间'));
    }

    if (id && CHECK_IDS.includes(id) && status && CHECK_STATUSES.includes(status)) {
      const check = { id, status };
      if (detail) check.detail = detail;
      if (at) check.at = at;
      byId.set(id, check);
    }
  });
  if (errors.length) return { ok: false, code: errors[0].code, errors };
  return { ok: true, checks: [...byId.values()], errors: [] };
}

function validateEvidence(input, { previous = null } = {}) {
  if (!isObject(input)) {
    return { ok: false, code: 'EVIDENCE_INVALID', errors: [issue('EVIDENCE_INVALID', 'evidence', '审查证据必须是对象')] };
  }
  const base = isObject(previous) ? previous : {};
  const errors = [];

  const sourceInput = input.source !== undefined && input.source !== null ? input.source : base.source;
  const sourceResult = validateSourceSubmission({ source: sourceInput }, { required: true });
  errors.push(...sourceResult.errors);

  const reviewer = text(input.reviewer !== undefined ? input.reviewer : base.reviewer);
  if (!reviewer) errors.push(issue('REVIEWER_REQUIRED', 'reviewer', '缺少审查人 reviewer'));
  else if (reviewer.length > MAX_REVIEWER_LENGTH) {
    errors.push(issue('REVIEWER_INVALID', 'reviewer', `reviewer 超过 ${MAX_REVIEWER_LENGTH} 字`));
  }

  const atRaw = input.at !== undefined ? input.at : base.at;
  const at = normalizeIso(atRaw);
  if (!at) errors.push(issue('AT_INVALID', 'at', '缺少合法的证据时间 at（ISO 8601）'));

  const noteRaw = input.note !== undefined ? input.note : base.note;
  let note;
  if (noteRaw !== undefined && noteRaw !== null) {
    if (typeof noteRaw !== 'string') errors.push(issue('NOTE_INVALID', 'note', 'note 必须是字符串'));
    else {
      note = noteRaw.trim();
      if (note.length > MAX_NOTE_LENGTH) errors.push(issue('NOTE_INVALID', 'note', `note 超过 ${MAX_NOTE_LENGTH} 字`));
    }
  }

  const checksInput = input.checks !== undefined ? input.checks : base.checks;
  const checkResult = normalizeReviewChecks(checksInput ?? []);
  errors.push(...checkResult.errors);

  if (errors.length) return { ok: false, code: errors[0].code, errors };
  const evidence = { source: sourceResult.source, checks: checkResult.checks, reviewer, at };
  if (note) evidence.note = note;
  return { ok: true, evidence, errors: [] };
}

// 只校验、不抛异常。previous 用于补齐更新时未提交的字段（source/reviewer/at/note/checks）。
export function validateReviewEvidence(input, options = {}) {
  return validateEvidence(input, options);
}

// 规范化并抛 Fault。
export function normalizeReviewEvidence(input, options = {}) {
  const result = validateEvidence(input, options);
  if (!result.ok) throw faultOf(result.errors);
  return result.evidence;
}

// 把本次提交合并到已有证据：source/reviewer/at/note 未提交时保留旧值；checks 按 id 覆盖，未出现的旧检查项保留。
export function mergeReviewEvidence(previous, input) {
  const base = isObject(previous) ? previous : {};
  const patch = isObject(input) ? input : {};
  if (patch.checks !== undefined && patch.checks !== null && !Array.isArray(patch.checks)) {
    throw faultOf([issue('CHECKS_INVALID', 'checks', 'checks 必须是数组')]);
  }
  const checks = new Map();
  const collect = list => {
    for (const row of Array.isArray(list) ? list : []) {
      if (!isObject(row)) continue;
      const id = text(row.id).toLowerCase();
      if (!id) continue;
      checks.set(id, { ...(checks.get(id) ?? {}), ...row, id });
    }
  };
  collect(base.checks);
  collect(patch.checks);
  // source 支持局部更新：已有源码元数据时，本次只传变化的字段（如新 commit/digest）。
  const source = isObject(patch.source) && isObject(base.source)
    ? { ...base.source, ...patch.source }
    : patch.source !== undefined && patch.source !== null ? patch.source : base.source;
  const merged = {
    source,
    checks: [...checks.values()],
    reviewer: patch.reviewer !== undefined ? patch.reviewer : base.reviewer,
    at: patch.at !== undefined ? patch.at : base.at,
  };
  const note = patch.note !== undefined ? patch.note : base.note;
  if (note !== undefined) merged.note = note;
  return normalizeReviewEvidence(merged);
}

// 证据摘要：UI / 审核门槛共用。complete 表示批准所需的最低证据已齐备。
export function reviewEvidenceSummary(evidence) {
  const checks = Array.isArray(evidence?.checks) ? evidence.checks : [];
  const counts = { total: checks.length, pending: 0, passed: 0, warning: 0, failed: 0, skipped: 0 };
  for (const check of checks) {
    if (Object.prototype.hasOwnProperty.call(counts, check?.status)) counts[check.status] += 1;
  }
  const byId = new Map(checks.map(check => [check.id, check]));
  const missing = REQUIRED_CHECKS.filter(id => !byId.has(id) || byId.get(id).status === 'pending');
  const hasBase = Boolean(evidence?.source && evidence?.reviewer && evidence?.at);
  return { ...counts, missing, complete: hasBase && counts.failed === 0 && missing.length === 0 };
}

export function reviewEvidenceComplete(evidence) {
  return reviewEvidenceSummary(evidence).complete;
}

// 第三方（wanwu.publisher.type === 'third-party'）必须源码审查；平台团队插件由 CI/代码评审替代。
export function publisherTypeOf(manifest) {
  const type = manifest?.wanwu?.publisher?.type;
  return type === 'third-party' ? 'third-party' : 'platform';
}

export function requiresSourceReview(manifest) {
  return publisherTypeOf(manifest) === 'third-party';
}
