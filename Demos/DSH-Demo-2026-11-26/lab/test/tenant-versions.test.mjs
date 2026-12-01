// 租户版本策略与兼容声明的纯函数测试（task-4）。
// 覆盖：旧启用值兼容、exact / range / latest-approved、通配范围、预发布、
//       服务范围、平台范围、DSH 范围、插件依赖、旧 services 声明、缺声明默认兼容、
//       错误码稳定且不抛未处理异常。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Fault } from '../enterprise/policy.js';
import {
  LEGACY_TENANT_POLICY,
  POLICY_MODES,
  checkCompatibility,
  filterAllowedVersions,
  latestVersionOf,
  manifestCompatibility,
  normalizePolicy,
  normalizeTenantEntry,
  normalizeVersionRange,
  satisfiesVersionRange,
  selectVersion,
  validatePolicy,
} from '../platform/tenant-versions.js';

// export.js 的 engines.dsh 基线；DSH 0.2.2 的 rc 版本号是真实形态。
const manifest = (extra = {}) => ({
  name: '@wanwu/example',
  version: '1.0.0',
  engines: { dsh: '>=0.2.2-rc.1 <0.3.0' },
  wanwu: {},
  ...extra,
});

test('租户启用记录：旧的角色数组补 latest-approved，保持接入前行为', () => {
  const entry = normalizeTenantEntry(['viewer', 'editor']);
  assert.deepEqual(entry, { roles: ['viewer', 'editor'], version: { mode: 'latest-approved' } });
  assert.deepEqual(entry.version, LEGACY_TENANT_POLICY);

  // 重复角色去重、顺序保留；空数组表示不启用。
  assert.deepEqual(normalizeTenantEntry(['editor', 'editor', 'viewer']).roles, ['editor', 'viewer']);
  assert.deepEqual(normalizeTenantEntry([]), { roles: [], version: { mode: 'latest-approved' } });

  // 旧值 + 已批准版本行：过滤结果与接入前 allowedVersions（全部已批准版本）一致。
  const approvedRows = ['0.1.0', '0.1.1', '0.2.0'].map(version => ({ version, review: { state: 'approved' } }));
  assert.deepEqual(filterAllowedVersions(approvedRows, entry.version), approvedRows);
});

test('租户启用记录：新对象保留显式版本策略，缺 version 仍按旧值处理', () => {
  const entry = normalizeTenantEntry({ roles: ['viewer'], version: { mode: 'range', range: '0.1.x' } });
  assert.deepEqual(entry.roles, ['viewer']);
  assert.deepEqual(entry.version, {
    mode: 'range', range: '0.1.x', normalizedRange: '>=0.1.0 <0.2.0', allowPrerelease: false,
  });
  assert.deepEqual(normalizeTenantEntry({ roles: ['org-admin'] }).version, { mode: 'latest-approved' });

  // 旧数组记录 + 平台显式给新默认（range）：老数据走 latest-approved，新记录走 range。
  const fallback = { mode: 'range', range: '1.x' };
  assert.deepEqual(normalizeTenantEntry(['viewer'], { fallback }).version.mode, 'latest-approved');
  assert.deepEqual(normalizeTenantEntry({ roles: ['viewer'] }, { fallback }).version.mode, 'range');
});

test('租户启用记录：无效输入抛稳定错误码，不抛未处理异常', () => {
  const codeOf = value => {
    try {
      normalizeTenantEntry(value);
      return null;
    } catch (error) {
      assert.ok(error instanceof Fault, '必须抛 Fault 而不是原始 TypeError');
      return error.code;
    }
  };
  assert.equal(codeOf('viewer'), 'INVALID_TENANT_ENTRY');
  assert.equal(codeOf({ version: { mode: 'exact', version: '1.0.0' } }), 'INVALID_TENANT_ENTRY');
  assert.equal(codeOf({ roles: 'viewer' }), 'INVALID_TENANT_ENTRY');
  assert.equal(codeOf(['viewer', 7]), 'INVALID_TENANT_ROLE');
  assert.equal(codeOf(['viewer', '  ']), 'INVALID_TENANT_ROLE');
  assert.throws(() => normalizeTenantEntry(['viewer'], { allowedRoles: ['editor'] }), { code: 'ROLE_NOT_ALLOWED' });
  assert.deepEqual(normalizeTenantEntry(['viewer'], { allowedRoles: ['viewer', 'editor'] }).roles, ['viewer']);
});

test('validatePolicy：三种模式规范化，错误码稳定且不抛异常', () => {
  assert.deepEqual(normalizePolicy('1.2.3'), { mode: 'exact', version: '1.2.3' });
  assert.deepEqual(normalizePolicy({ version: '1.2.3' }), { mode: 'exact', version: '1.2.3' });
  assert.deepEqual(normalizePolicy({ mode: 'exact', version: '0.1.0-beta.1' }),
    { mode: 'exact', version: '0.1.0-beta.1' });
  assert.deepEqual(normalizePolicy('0.1.x'), {
    mode: 'range', range: '0.1.x', normalizedRange: '>=0.1.0 <0.2.0', allowPrerelease: false,
  });
  assert.deepEqual(normalizePolicy({ mode: 'range', range: '^1.2.0', allowPrerelease: true }), {
    mode: 'range', range: '^1.2.0', normalizedRange: '^1.2.0', allowPrerelease: true,
  });
  assert.deepEqual(normalizePolicy({ mode: 'latest-approved' }), { mode: 'latest-approved' });
  assert.deepEqual(normalizePolicy(undefined), { mode: 'latest-approved' });
  assert.deepEqual(POLICY_MODES, ['exact', 'range', 'latest-approved']);

  // 规范化是幂等的：已规范化策略再校验一次得到相同结果。
  const once = normalizePolicy({ mode: 'range', range: '0.1.x' });
  assert.deepEqual(normalizePolicy(once), once);

  const codeOf = value => {
    const result = validatePolicy(value, { fallback: null });
    assert.equal(result.valid, false);
    assert.equal(result.policy, null);
    return result.errors[0].code;
  };
  assert.equal(codeOf(undefined), 'POLICY_REQUIRED');
  assert.equal(codeOf({}), 'POLICY_REQUIRED');
  assert.equal(codeOf({ mode: 'pin' }), 'POLICY_MODE_UNSUPPORTED');
  assert.equal(codeOf({ mode: 'exact' }), 'POLICY_VERSION_INVALID');
  assert.equal(codeOf({ mode: 'exact', version: '1.2' }), 'POLICY_VERSION_INVALID');
  assert.equal(codeOf({ mode: 'range' }), 'POLICY_RANGE_INVALID');
  assert.equal(codeOf({ mode: 'range', range: 'latest' }), 'POLICY_RANGE_INVALID');
  assert.equal(codeOf({ mode: 'range', range: '0.1.x', allowPrerelease: 'yes' }), 'POLICY_SHAPE_INVALID');
  assert.equal(codeOf(7), 'POLICY_SHAPE_INVALID');
  assert.throws(() => normalizePolicy({ mode: 'pin' }), { code: 'POLICY_MODE_UNSUPPORTED', status: 400 });
});

test('版本范围写法：export.js 子集之外的 0.1.x / 1.2 先展开再比较', () => {
  assert.equal(normalizeVersionRange('0.1.x'), '>=0.1.0 <0.2.0');
  assert.equal(normalizeVersionRange('0.1.*'), '>=0.1.0 <0.2.0');
  assert.equal(normalizeVersionRange('1.x'), '>=1.0.0 <2.0.0');
  assert.equal(normalizeVersionRange('1.2'), '>=1.2.0 <1.3.0');
  assert.equal(normalizeVersionRange('1'), '>=1.0.0 <2.0.0');
  assert.equal(normalizeVersionRange('^1.2'), '^1.2.0');
  assert.equal(normalizeVersionRange('~1.2.0'), '~1.2.0');
  assert.equal(normalizeVersionRange('*'), '*');
  assert.equal(normalizeVersionRange('>=1.0.0 <2.0.0'), '>=1.0.0 <2.0.0');
  assert.equal(normalizeVersionRange('0.1.x || ^2.0.0'), '>=0.1.0 <0.2.0 || ^2.0.0');

  for (const bad of ['', 'latest', '0.1.2.3', '>=1.0.0 ||', 'workspace:*']) {
    assert.throws(() => normalizeVersionRange(bad), { code: 'INVALID_VERSION_RANGE' }, bad);
  }
  // 比较函数对无效输入返回 false，不抛异常。
  assert.equal(satisfiesVersionRange('1.0.0', 'latest'), false);
  assert.equal(satisfiesVersionRange('not-a-version', '1.x'), false);
});

test('exact 策略：锁定单个版本，构建号忽略', () => {
  const versions = ['1.0.0', '1.0.1', '1.1.0', '1.0.0-rc.1'];
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'exact', version: '1.0.1' }), ['1.0.1']);
  assert.deepEqual(filterAllowedVersions(versions, '1.0.1'), ['1.0.1']);
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'exact', version: '9.9.9' }), []);
  assert.deepEqual(filterAllowedVersions(['1.2.3+sha.abc'], { mode: 'exact', version: '1.2.3' }), ['1.2.3+sha.abc']);
  assert.equal(selectVersion({ mode: 'exact', version: '1.0.0-rc.1' }, versions), '1.0.0-rc.1');
});

test('range 策略：0.1.x 锁次版本、^ 锁主版本，范围外不出现', () => {
  const versions = ['0.1.0', '0.1.5', '0.2.0', '1.0.0'];
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'range', range: '0.1.x' }), ['0.1.0', '0.1.5']);
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'range', range: '>=0.1.0 <0.2.0' }), ['0.1.0', '0.1.5']);
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'range', range: '^0.1.0' }), ['0.1.0', '0.1.5']);
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'range', range: '^1.0.0' }), ['1.0.0']);
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'range', range: '2.x' }), []);
  assert.equal(selectVersion({ mode: 'range', range: '0.1.x' }, versions), '0.1.5');
  assert.equal(selectVersion({ mode: 'range', range: '2.x' }, versions), null);

  // 目录行原样返回（root 集成可以直接传 pkg.versions）。
  const rows = versions.map(version => ({ version, publishedAt: `t-${version}` }));
  assert.deepEqual(filterAllowedVersions(rows, { mode: 'range', range: '0.1.x' }).map(row => row.version),
    ['0.1.0', '0.1.5']);
});

test('latest-approved：跟最新已批准版本为上限，更旧的已批准版本保留（保持现状、可回滚）', () => {
  const approved = ['1.0.0', '1.1.0', '1.2.0'];
  // 已批准集合：全部保留（接入前行为），安装/升级用 selectVersion 取最新。
  assert.deepEqual(filterAllowedVersions(approved, { mode: 'latest-approved' }), approved);
  assert.equal(selectVersion({ mode: 'latest-approved' }, approved), '1.2.0');
  // 显式给最新已批准版本：淘汰比它新的未批准版本，旧版本仍保留。
  assert.deepEqual(filterAllowedVersions(['1.0.0', '1.1.0', '1.2.0'], { mode: 'latest-approved' }, '1.1.0'),
    ['1.0.0', '1.1.0']);
  assert.equal(selectVersion({ mode: 'latest-approved' }, ['1.0.0', '1.1.0'], '1.1.0'), '1.1.0');
  assert.deepEqual(filterAllowedVersions([], { mode: 'latest-approved' }), []);
});

test('预发布：同号预发布满足声明范围，跨号预发布按 npm 口径排除', () => {
  // DSH 兼容范围里显式写了 rc.1：rc.1 及更高的 rc 满足。
  assert.equal(satisfiesVersionRange('0.2.2-rc.1', '>=0.2.2-rc.1 <0.3.0'), true);
  assert.equal(satisfiesVersionRange('0.2.2-rc.2', '>=0.2.2-rc.1 <0.3.0'), true);
  assert.equal(satisfiesVersionRange('0.2.2-rc.0', '>=0.2.2-rc.1 <0.3.0'), false);
  // 低于同号正式版；范围边界不带预发布时，跨号的预发布（0.2.3-rc.1）不满足 npm 语义。
  assert.equal(satisfiesVersionRange('0.2.2-rc.1', '>=0.2.2 <0.3.0'), false);
  assert.equal(satisfiesVersionRange('0.2.3-rc.1', '>=0.2.2-rc.1 <0.3.0'), false);
  assert.equal(satisfiesVersionRange('0.2.2', '>=0.2.2-rc.1 <0.3.0'), true);

  // 租户 range 策略默认排除预发布，allowPrerelease 放开。
  const versions = ['0.1.0', '0.1.5-beta.1', '0.1.5'];
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'range', range: '0.1.x' }), ['0.1.0', '0.1.5']);
  assert.deepEqual(
    filterAllowedVersions(versions, { mode: 'range', range: '0.1.x', allowPrerelease: true }),
    ['0.1.0', '0.1.5-beta.1', '0.1.5'],
  );
  assert.equal(satisfiesVersionRange('0.1.5-beta.1', '0.1.x'), false);
  assert.equal(satisfiesVersionRange('0.1.5-beta.1', '0.1.x', { allowPrerelease: true }), true);
  // 显式写了预发布边界的范围按 npm 规则放行同号预发布。
  assert.equal(satisfiesVersionRange('0.1.0-beta.2', '>=0.1.0-beta.1 <0.1.0'), true);

  // exact 策略可以钉到预发布版本。
  assert.deepEqual(filterAllowedVersions(versions, { mode: 'exact', version: '0.1.5-beta.1' }), ['0.1.5-beta.1']);

  // latestVersionOf 按 semver 比较预发布：正式版高于同号预发布，rc.10 高于 rc.2。
  assert.equal(latestVersionOf(['1.0.0-rc.2', '1.0.0', '1.0.0-rc.10']), '1.0.0');
  assert.equal(latestVersionOf(['1.0.0-rc.2', '1.0.0-rc.10']), '1.0.0-rc.10');
});

test('manifestCompatibility：读 engines.dsh、compatibility 与版本化 services 声明', () => {
  const info = manifestCompatibility(manifest({
    wanwu: {
      compatibility: {
        platform: '>=1.0.0 <2.0.0',
        services: { wanwuDevices: '^1.0.0' },
        plugins: { '@wanwu/kb': '^1.0.0' },
      },
      capabilities: {
        services: {
          provides: [{ name: 'wanwuDevices', version: '1.2.0' }],
          injects: [{ name: 'wanwuEnterprise', range: '^1.0.0' }],
        },
      },
    },
  }));
  assert.equal(info.dsh, '>=0.2.2-rc.1 <0.3.0');
  assert.equal(info.platform, '>=1.0.0 <2.0.0');
  assert.deepEqual(info.services, { wanwuDevices: '^1.0.0' });
  assert.deepEqual(info.plugins, { '@wanwu/kb': '^1.0.0' });
  assert.deepEqual(info.provides, [{ name: 'wanwuDevices', version: '1.2.0' }]);
  assert.deepEqual(info.injects, [{ name: 'wanwuEnterprise', range: '^1.0.0', optional: false }]);
  assert.deepEqual(info.declared, { enginesDsh: true, platform: true, services: true, plugins: true });
  assert.deepEqual(info.issues, []);
});

test('manifestCompatibility：兼容 v1 字符串式 services 声明，并拒绝写错的范围', () => {
  const legacy = manifestCompatibility(manifest({
    wanwu: { capabilities: { services: { injects: ['connection', 'wanwuEnterprise'] } } },
  }));
  assert.deepEqual(legacy.injects, [
    { name: 'connection', range: null, optional: false },
    { name: 'wanwuEnterprise', range: null, optional: false },
  ]);
  assert.deepEqual(legacy.issues, []);

  const broken = manifestCompatibility(manifest({
    wanwu: { compatibility: { platform: 'latest', services: { wanwuDevices: 'workspace:*' }, plugins: ['@wanwu/kb'] } },
  }));
  const fields = broken.issues.map(row => row.field).sort();
  assert.deepEqual(fields, ['wanwu.compatibility.platform', 'wanwu.compatibility.services.wanwuDevices']);
  assert.equal(broken.issues.every(row => row.code === 'COMPATIBILITY_DECLARATION_INVALID'), true);

  // 非对象清单也不抛异常。
  const invalid = manifestCompatibility(null);
  assert.deepEqual(invalid.issues.map(row => row.code), ['MANIFEST_INVALID']);
});

test('checkCompatibility：缺声明默认兼容', () => {
  const bare = { name: '@wanwu/example', version: '0.1.0' };
  assert.deepEqual(checkCompatibility(bare, {
    dshVersion: '0.2.2-rc.1', platformVersion: '1.0.0', services: {}, plugins: {},
  }), []);
  // 有声明但调用方没给目标版本/服务表：无法校验的部分不报不兼容（审核时只传清单也能用）。
  assert.deepEqual(checkCompatibility(manifest({
    wanwu: { compatibility: { platform: '>=1.0.0 <2.0.0', services: { wanwuDevices: '^1.0.0' } } },
  }), {}), []);
});

test('checkCompatibility：平台范围不满足返回 PLATFORM_VERSION_UNSUPPORTED', () => {
  const declared = manifest({ wanwu: { compatibility: { platform: '>=1.0.0 <2.0.0' } } });
  assert.deepEqual(checkCompatibility(declared, { platformVersion: '1.9.0' }), []);
  const items = checkCompatibility(declared, { platformVersion: '2.1.0' });
  assert.equal(items.length, 1);
  assert.deepEqual(
    { code: items[0].code, field: items[0].field, expected: items[0].expected, actual: items[0].actual },
    { code: 'PLATFORM_VERSION_UNSUPPORTED', field: 'wanwu.compatibility.platform',
      expected: '>=1.0.0 <2.0.0', actual: '2.1.0' },
  );
  assert.equal(items[0].severity, 'blocking');
  assert.match(items[0].message, /万悟平台/);
});

test('checkCompatibility：服务范围不满足与缺服务分别有稳定错误码', () => {
  const declared = manifest({
    wanwu: {
      compatibility: { services: { wanwuDevices: '^1.0.0' } },
      capabilities: { services: { injects: [{ name: 'wanwuEnterprise', range: '^1.0.0', optional: false }] } },
    },
  });
  // 都满足。
  assert.deepEqual(checkCompatibility(declared, {
    services: { wanwuDevices: '1.4.0', wanwuEnterprise: '1.0.0' },
  }), []);
  // 服务版本超出契约范围。
  const wrong = checkCompatibility(declared, { services: { wanwuDevices: '2.0.0', wanwuEnterprise: '1.0.0' } });
  assert.equal(wrong.length, 1);
  assert.deepEqual(
    { code: wrong[0].code, field: wrong[0].field, expected: wrong[0].expected, actual: wrong[0].actual },
    { code: 'SERVICE_VERSION_UNSUPPORTED', field: 'wanwu.compatibility.services.wanwuDevices',
      expected: '^1.0.0', actual: '2.0.0' },
  );
  // 目标环境没有该服务。
  const missing = checkCompatibility(declared, { services: {} });
  assert.deepEqual(missing.map(row => row.code), ['SERVICE_UNAVAILABLE', 'SERVICE_UNAVAILABLE']);
  assert.deepEqual(missing.map(row => row.field), [
    'wanwu.compatibility.services.wanwuDevices',
    'wanwu.capabilities.services.injects.wanwuEnterprise',
  ]);
  // optional 的注入服务缺失不算不兼容（版本化声明也一样）。
  const optional = manifest({ wanwu: { capabilities: { services: { injects: [{ name: 'wanwuEnterprise', optional: true }] } } } });
  assert.deepEqual(checkCompatibility(optional, { services: {} }), []);
  // 旧字符串式 injects 只判是否存在。
  const legacy = manifest({ wanwu: { capabilities: { services: { injects: ['connection'] } } } });
  assert.deepEqual(checkCompatibility(legacy, { services: { connection: '0.0.1' } }), []);
  assert.deepEqual(checkCompatibility(legacy, { services: {} }).map(row => row.code), ['SERVICE_UNAVAILABLE']);
  // 服务版本无法识别时给 SERVICE_VERSION_INVALID。
  assert.deepEqual(checkCompatibility(legacy, { services: { connection: 'unknown' } }).map(row => row.code),
    ['SERVICE_VERSION_INVALID']);
});

test('checkCompatibility：DSH 范围、插件依赖范围与声明错误', () => {
  // engines.dsh 对照 dshVersion；不传 dshVersion 不判（避免把万悟平台版本当 DSH 版本）。
  const declared = manifest({
    engines: { dsh: '>=0.2.2-rc.1 <0.3.0' },
    wanwu: { compatibility: { plugins: { '@wanwu/device': '^1.0.0' } } },
  });
  assert.deepEqual(checkCompatibility(declared, { platformVersion: '9.9.9', dshVersion: '0.2.2-rc.2' }), []);
  assert.deepEqual(checkCompatibility(declared, { platformVersion: '9.9.9' }), []);
  const dsh = checkCompatibility(declared, { dshVersion: '0.3.0' });
  assert.deepEqual({ code: dsh[0].code, field: dsh[0].field, actual: dsh[0].actual },
    { code: 'DSH_VERSION_UNSUPPORTED', field: 'engines.dsh', actual: '0.3.0' });
  const rc = checkCompatibility(declared, { dshVersion: '0.2.2-rc.0' });
  assert.deepEqual(rc.map(row => row.code), ['DSH_VERSION_UNSUPPORTED']);

  // 插件依赖：满足、版本不满足、缺插件。
  assert.deepEqual(checkCompatibility(declared, { plugins: { '@wanwu/device': '1.2.0' } }), []);
  assert.deepEqual(checkCompatibility(declared, { plugins: { '@wanwu/device': '2.0.0' } }).map(row => row.code),
    ['PLUGIN_VERSION_UNSUPPORTED']);
  assert.deepEqual(checkCompatibility(declared, { plugins: {} }).map(row => row.code), ['PLUGIN_UNAVAILABLE']);

  // 声明本身写错：checkCompatibility 也返回可阻断项，且不重复报同一问题。
  const broken = checkCompatibility(manifest({ wanwu: { compatibility: { platform: 'latest' } } }),
    { platformVersion: '1.0.0' });
  assert.deepEqual(broken.map(row => ({ code: row.code, field: row.field })),
    [{ code: 'COMPATIBILITY_DECLARATION_INVALID', field: 'wanwu.compatibility.platform' }]);
});

test('纯函数边界：不抛未处理异常，目录行与字符串都接受', () => {
  for (const value of [undefined, null, [], {}, 0, 'x', () => {}, Symbol('v')]) {
    assert.doesNotThrow(() => manifestCompatibility(value));
    assert.doesNotThrow(() => checkCompatibility(value, { dshVersion: '0.2.2', platformVersion: '1.0.0' }));
  }
  // filterAllowedVersions 的输入必须是数组；策略无效抛 Fault（由 HTTP 层转 400）。
  assert.throws(() => filterAllowedVersions('1.0.0', { mode: 'latest-approved' }), { code: 'INVALID_VERSION_LIST' });
  assert.throws(() => filterAllowedVersions(['1.0.0'], { mode: 'pin' }), { code: 'POLICY_MODE_UNSUPPORTED' });
  // 非版本项被忽略，不抛异常。
  assert.deepEqual(filterAllowedVersions(['1.0.0', 'latest', { version: 7 }, null], { mode: 'latest-approved' }), ['1.0.0']);
  // latestApproved 无效时回退为输入中的最大版本。
  assert.deepEqual(filterAllowedVersions(['1.0.0', '1.1.0'], { mode: 'latest-approved' }, 'bad'), ['1.0.0', '1.1.0']);
});
