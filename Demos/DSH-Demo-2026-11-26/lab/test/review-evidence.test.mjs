// 第三方源码审查证据纯函数测试：缺 source、坏 commit/digest、证据合并、checks 校验。
// 模块不连库、不读文件，测试只做对象输入输出断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_IDS, REQUIRED_CHECKS, SOURCE_PROVIDERS,
  mergeReviewEvidence, normalizeReviewChecks, normalizeReviewEvidence, normalizeSourceSubmission,
  publisherTypeOf, requiresSourceReview, reviewEvidenceComplete, reviewEvidenceSummary,
  validateReviewEvidence, validateSourceSubmission,
} from '../platform/review-evidence.js';

const COMMIT = 'a'.repeat(40);
const COMMIT_64 = 'b'.repeat(64);
const DIGEST = 'c'.repeat(64);
const AT = '2026-11-23T08:00:00+08:00';

const source = (overrides = {}) => ({
  provider: 'gitea',
  repository: 'https://git.jianyun.run/jianyun/dsh-plugins',
  commit: COMMIT,
  digest: `sha256:${DIGEST}`,
  ...overrides,
});

const codeOf = fn => {
  try {
    fn();
    return 'NO_ERROR';
  } catch (error) {
    return error.code;
  }
};

test('缺少 source 返回稳定错误码 SOURCE_REQUIRED；required=false 时平台插件可放行', () => {
  assert.deepEqual(validateSourceSubmission({}), {
    ok: false,
    code: 'SOURCE_REQUIRED',
    errors: [{
      code: 'SOURCE_REQUIRED',
      field: 'source',
      message: '第三方分发必须提交源码：provider/repository/commit/digest 均不能为空',
    }],
  });
  assert.equal(codeOf(() => normalizeSourceSubmission({ source: null })), 'SOURCE_REQUIRED');
  assert.equal(validateSourceSubmission({}, { required: false }).ok, true);
  assert.equal(validateSourceSubmission({}, { required: false }).source, null);
  assert.equal(validateSourceSubmission({ source: 'not-an-object' }).code, 'SOURCE_INVALID');
});

test('normalizeSourceSubmission 规范化 provider、仓库、commit 与 digest', () => {
  const normalized = normalizeSourceSubmission({
    source: {
      provider: ' Gitea ',
      repository: 'https://git.jianyun.run/jianyun/dsh-plugins.git/',
      commit: COMMIT.toUpperCase(),
      digest: `SHA256:${DIGEST.toUpperCase()}`,
    },
  });
  assert.deepEqual(normalized, {
    provider: 'gitea',
    repository: 'https://git.jianyun.run/jianyun/dsh-plugins',
    commit: COMMIT,
    digest: `sha256:${DIGEST}`,
  });

  // 裸 64 位十六进制按 sha256；64 位 commit（sha256 仓库）也接受。
  assert.equal(normalizeSourceSubmission(source({ commit: COMMIT_64, digest: DIGEST })).digest, `sha256:${DIGEST}`);
  assert.equal(normalizeSourceSubmission(source({ commit: COMMIT_64 })).commit, COMMIT_64);
  // 也接受直接传 source 对象（不是 { source } 包一层）。
  assert.equal(normalizeSourceSubmission(source()).provider, 'gitea');
});

test('坏 commit：缺失、缩短、非十六进制、超长都给出明确错误码', () => {
  for (const value of [undefined, '', 'abc1234', 'z'.repeat(40), 'a'.repeat(39), 'a'.repeat(41), 'a'.repeat(80)]) {
    const result = validateSourceSubmission({ source: source({ commit: value }) });
    assert.equal(result.ok, false, `commit=${String(value)} 不应通过`);
    assert.match(result.code, /^SOURCE_COMMIT_(REQUIRED|INVALID)$/);
    assert.equal(result.errors[0].field, 'source.commit');
  }
  const missing = validateSourceSubmission({ source: source({ commit: undefined }) });
  assert.equal(missing.code, 'SOURCE_COMMIT_REQUIRED');
  const bad = validateSourceSubmission({ source: source({ commit: 'abc1234' }) });
  assert.equal(bad.code, 'SOURCE_COMMIT_INVALID');
  assert.match(bad.errors[0].message, /40 或 64 位十六进制/);
});

test('坏 digest：算法、长度、非十六进制都拒绝；sha512 规范化保留算法', () => {
  for (const value of [undefined, '', 'md5:' + DIGEST, 'sha256:' + 'c'.repeat(63), 'sha256:' + 'z'.repeat(64), 'c'.repeat(63), 'c'.repeat(128)]) {
    const result = validateSourceSubmission({ source: source({ digest: value }) });
    assert.equal(result.ok, false, `digest=${String(value)} 不应通过`);
    assert.match(result.code, /^SOURCE_DIGEST_(REQUIRED|INVALID)$/);
  }
  const sha512 = normalizeSourceSubmission(source({ digest: `SHA512:${'d'.repeat(128)}` }));
  assert.equal(sha512.digest, `sha512:${'d'.repeat(128)}`);
});

test('provider 与 repository 校验：枚举、空白、非法协议', () => {
  assert.equal(validateSourceSubmission({ source: source({ provider: undefined }) }).code, 'SOURCE_PROVIDER_REQUIRED');
  assert.equal(validateSourceSubmission({ source: source({ provider: 'svn' }) }).code, 'SOURCE_PROVIDER_INVALID');
  assert.deepEqual(SOURCE_PROVIDERS, ['gitea', 'gitlab', 'github', 'git', 'archive']);
  assert.equal(validateSourceSubmission({ source: source({ repository: '' }) }).code, 'SOURCE_REPOSITORY_REQUIRED');
  assert.equal(validateSourceSubmission({ source: source({ repository: 'org/repo with space' }) }).code, 'SOURCE_REPOSITORY_INVALID');
  assert.equal(validateSourceSubmission({ source: source({ repository: 'javascript:alert(1)' }) }).code, 'SOURCE_REPOSITORY_INVALID');
  // scp 风格与 archive 标识可用。
  assert.equal(normalizeSourceSubmission(source({ repository: 'git@git.jianyun.run:jianyun/dsh-plugins.git' })).repository,
    'git@git.jianyun.run:jianyun/dsh-plugins');
  assert.equal(normalizeSourceSubmission(source({ provider: 'archive', repository: 'qk-weather-1.0.0-src.tar.gz' })).provider, 'archive');
});

test('checks 校验：非数组、未知 id、缺失/非法 status、非法 detail/at 都报错', () => {
  assert.equal(normalizeReviewChecks('nope').code, 'CHECKS_INVALID');
  assert.equal(normalizeReviewChecks([{ id: 'sast', status: 'passed' }, { id: 'unknown', status: 'passed' }]).code, 'CHECK_ID_UNKNOWN');
  assert.equal(normalizeReviewChecks([{ id: 'sast' }]).code, 'CHECK_STATUS_REQUIRED');
  assert.equal(normalizeReviewChecks([{ id: 'sast', status: 'maybe' }]).code, 'CHECK_STATUS_INVALID');
  assert.equal(normalizeReviewChecks([{ id: 'sast', status: 'passed', detail: 42 }]).code, 'CHECK_DETAIL_INVALID');
  assert.equal(normalizeReviewChecks([{ id: 'sast', status: 'passed', at: 'not-a-date' }]).code, 'CHECK_AT_INVALID');
  assert.equal(normalizeReviewChecks([null]).code, 'CHECK_INVALID');
  assert.deepEqual(CHECK_IDS, REQUIRED_CHECKS);
});

test('checks 正常化：重复 id 后者覆盖，detail/at 规范化，未知字段忽略', () => {
  const result = normalizeReviewChecks([
    { id: 'dependency', status: 'warning', detail: ' 依赖有中危漏洞 ' },
    { id: ' sast ', status: 'passed', at: AT, extra: true },
    { id: 'dependency', status: 'passed' },
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.checks, [
    { id: 'dependency', status: 'passed' },
    { id: 'sast', status: 'passed', at: '2026-11-23T00:00:00.000Z' },
  ]);
});

test('normalizeReviewEvidence 校验 reviewer、at、note 与 source', () => {
  const checks = [{ id: 'dependency', status: 'passed' }, { id: 'sast', status: 'warning', detail: '人工复核' }];
  const evidence = normalizeReviewEvidence({ source: source(), checks, reviewer: ' 审核员甲 ', at: AT, note: ' 已核对构建产物 ' });
  assert.equal(evidence.reviewer, '审核员甲');
  assert.equal(evidence.at, '2026-11-23T00:00:00.000Z');
  assert.equal(evidence.note, '已核对构建产物');
  assert.equal(evidence.checks.length, 2);

  assert.equal(validateReviewEvidence({ source: source(), checks, reviewer: '', at: AT }).code, 'REVIEWER_REQUIRED');
  assert.equal(validateReviewEvidence({ source: source(), checks, reviewer: 'x'.repeat(121), at: AT }).code, 'REVIEWER_INVALID');
  assert.equal(validateReviewEvidence({ source: source(), checks, reviewer: '甲', at: 'bad' }).code, 'AT_INVALID');
  assert.equal(validateReviewEvidence({ source: source(), checks, reviewer: '甲', at: AT, note: 1 }).code, 'NOTE_INVALID');
  assert.equal(validateReviewEvidence({ source: source(), checks, reviewer: '甲', at: AT, note: 'x'.repeat(2001) }).code, 'NOTE_INVALID');
  assert.equal(validateReviewEvidence({ checks, reviewer: '甲', at: AT }).code, 'SOURCE_REQUIRED');
  assert.equal(validateReviewEvidence(null).code, 'EVIDENCE_INVALID');
});

test('mergeReviewEvidence：保留 source，checks 按 id 合并，note/reviewer/at 可更新且不修改入参', () => {
  const previous = {
    source: source(),
    checks: [
      { id: 'dependency', status: 'passed' },
      { id: 'sast', status: 'failed', detail: '发现动态执行' },
    ],
    reviewer: '审核员甲',
    at: '2026-11-23T08:00:00+08:00',
    note: '首次审查',
  };
  const input = {
    checks: [
      { id: 'sast', status: 'passed', detail: '补丁后复测通过' },
      { id: 'secrets', status: 'skipped', detail: '无凭证读取' },
    ],
    reviewer: '审核员乙',
    at: '2026-11-23T09:30:00+08:00',
    note: '复测通过',
  };
  const merged = mergeReviewEvidence(previous, input);
  assert.equal(merged.source.commit, COMMIT);
  assert.deepEqual(merged.checks.map(row => [row.id, row.status]), [
    ['dependency', 'passed'],
    ['sast', 'passed'],
    ['secrets', 'skipped'],
  ]);
  assert.equal(merged.reviewer, '审核员乙');
  assert.equal(merged.note, '复测通过');
  // 入参没有被改写。
  assert.equal(previous.checks[1].status, 'failed');
  assert.equal(previous.reviewer, '审核员甲');

  // 只提交 note 时保留旧 source/checks/reviewer。
  const noteOnly = mergeReviewEvidence(merged, { note: '补充备注', reviewer: merged.reviewer, at: merged.at });
  assert.equal(noteOnly.source.digest, merged.source.digest);
  assert.equal(noteOnly.checks.length, 3);
  assert.equal(noteOnly.note, '补充备注');

  // source 支持局部更新：只换新 commit，其余字段保留。
  const partialSource = mergeReviewEvidence(merged, { source: { commit: COMMIT_64 }, reviewer: '审核员乙', at: merged.at });
  assert.equal(partialSource.source.commit, COMMIT_64);
  assert.equal(partialSource.source.repository, merged.source.repository);
  assert.equal(partialSource.source.digest, merged.source.digest);
});

test('mergeReviewEvidence：previous 为空且本次没有 source 时返回 SOURCE_REQUIRED；非法 checks 拒绝', () => {
  assert.equal(codeOf(() => mergeReviewEvidence(null, { checks: [], reviewer: '甲', at: AT })), 'SOURCE_REQUIRED');
  assert.equal(codeOf(() => mergeReviewEvidence({ source: source() }, { checks: 'nope', reviewer: '甲', at: AT })), 'CHECKS_INVALID');
  const fromEmpty = mergeReviewEvidence(null, { source: source(), checks: [{ id: 'license', status: 'passed' }], reviewer: '甲', at: AT });
  assert.equal(fromEmpty.checks.length, 1);
});

test('reviewEvidenceSummary：required checks 未跑/失败/缺失时 complete=false', () => {
  const fullChecks = REQUIRED_CHECKS.map(id => ({ id, status: id === 'network' ? 'skipped' : 'passed' }));
  const complete = { source: source(), checks: fullChecks, reviewer: '甲', at: AT };
  const summary = reviewEvidenceSummary(complete);
  assert.equal(summary.total, 7);
  assert.equal(summary.passed, 6);
  assert.equal(summary.skipped, 1);
  assert.deepEqual(summary.missing, []);
  assert.equal(summary.complete, true);
  assert.equal(reviewEvidenceComplete(complete), true);

  const partial = reviewEvidenceSummary({ ...complete, checks: fullChecks.slice(0, 3) });
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.missing, ['license', 'obfuscation', 'network', 'client-slots']);

  const pending = reviewEvidenceSummary({ ...complete, checks: fullChecks.map(row => ({ ...row, status: row.id === 'sast' ? 'pending' : row.status })) });
  assert.ok(pending.missing.includes('sast'));
  assert.equal(pending.complete, false);

  const failed = reviewEvidenceSummary({ ...complete, checks: fullChecks.map(row => ({ ...row, status: row.id === 'secrets' ? 'failed' : row.status })) });
  assert.equal(failed.failed, 1);
  assert.equal(failed.complete, false);
  assert.equal(reviewEvidenceSummary(null).complete, false);
});

test('requiresSourceReview：只有 third-party 清单强制源码审查', () => {
  assert.equal(publisherTypeOf({ wanwu: { publisher: { type: 'third-party' } } }), 'third-party');
  assert.equal(requiresSourceReview({ wanwu: { publisher: { type: 'third-party' } } }), true);
  assert.equal(requiresSourceReview({ wanwu: { publisher: { type: 'platform' } } }), false);
  assert.equal(requiresSourceReview({}), false);
});
