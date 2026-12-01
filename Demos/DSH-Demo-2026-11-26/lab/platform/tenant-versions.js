// 版本兼容声明与租户版本策略（纯函数，无状态、无网络、无文件访问）。
//
// 规则来源：docs/插件设计决策-2026-11-23.md 第 4 节（版本兼容声明与租户版本策略）、
//           docs/插件设计三问调研-2026-11-23.md 第 3 节；现行口径见 docs/当前决定与开放问题.md。
// 本模块只给 root 集成用（lab/platform/plugins.js 的 catalog / 审核 / 租户启用 / 市场索引），
// 不接 API 与 UI，也不改 export.js 的 semver 子集：范围比较复用 export.js 的
// parseVersion / compareVersions / parseRange / satisfiesRange，只在需要时做写法展开与预发布判定。
//
// ---------- 一、租户启用记录 ----------
// 旧值（接入前）：tenantPlugins 里是 `包名 → ["viewer","editor"]`。新值为：
//   { roles: ["viewer","editor"], version: { mode: 'latest-approved' } }
// 旧数组没有版本字段，normalizeTenantEntry 补 `{ mode: 'latest-approved' }` 以保持现状：
// latest-approved 只把「最新已批准版本」当上限，不淘汰更旧的已批准版本，因此接入后市场索引
// 仍然列出该包所有已批准版本（与接入前 allowedVersions 的行为一致），旧版本保留可回滚。
//
// ---------- 二、版本策略 ----------
//   exact            { mode: 'exact', version: '1.2.3' }                    锁定一个版本
//   range            { mode: 'range', range: '0.1.x', [allowPrerelease] }   范围内自动升级
//   latest-approved  { mode: 'latest-approved' }                            跟随最新已批准（上限）
// range 的写法在 export.js 子集（=、^、~、>=、>、<=、<、*，空格且、|| 或）之外，
// 额外支持 `1.2.x`、`1.2.*`、`1.2`、`1.x`、`1` 这类主/次版本通配，展开成 >=a.b.0 <a.(b+1).0
// 后再交给 satisfiesRange。文档示例「0.1.x」因此可用。
//
// 预发布（0.2.2-rc.1）按 npm semver 口径：预发布版本只有在范围里出现同 major.minor.patch
// 且带预发布段的比较边界时才满足范围（如 >=0.2.2-rc.1），否则默认排除；
// range 策略可用 allowPrerelease: true 放开（内部测试租户）。
//
// ---------- 三、兼容声明 ----------
// 读 `engines.dsh`、`wanwu.compatibility`（platform / services / plugins）和
// `wanwu.capabilities.services`（provides / injects，兼容 v1 的字符串列表与 v1.1 的带版本对象）。
// manifestCompatibility 只做结构解析与声明校验，不判兼容（不抛异常，问题进 issues）；
// checkCompatibility 返回不兼容项数组，每项 { code, field, expected, actual, message, severity }，
// 空数组表示兼容；缺声明按兼容处理。
//
// ---------- 错误码（Fault，HTTP 层转 400；message 可直接给前端） ----------
//   INVALID_TENANT_ENTRY / INVALID_TENANT_ROLE / ROLE_NOT_ALLOWED
//   POLICY_REQUIRED / POLICY_SHAPE_INVALID / POLICY_MODE_UNSUPPORTED
//   POLICY_VERSION_INVALID / POLICY_RANGE_INVALID / INVALID_VERSION_RANGE
//   INVALID_VERSION_LIST
// checkCompatibility 的项码见下方各分支；声明本身写错时为 COMPATIBILITY_DECLARATION_INVALID
// （manifest 不是对象为 MANIFEST_INVALID），审核应把非空数组视为不能批准（对应决策 4.3）。
//
// ---------- root 集成位置（详见交付报告，第 5 节） ----------
//   1. tenantPlugins 迁移：PUT /api/tenants/:id/plugins 用 normalizeTenantEntry 收旧数组与新对象；
//      内存里存 { roles, version }；withDependencies 补依赖时依赖沿用 latest-approved。
//   2. allowedVersions(tenantId, role)：对启用的包先取已批准版本，再
//      filterAllowedVersions(approvedRows, entry.version)；filterAllowedVersions 保留输入项，
//      可直接传 catalog 的版本行（对象带 version 字段），返回行数组。
//   3. marketIndex / registry gate：用同一个过滤结果，别在别处再列一次版本；
//      `dist-tags.latest` 用 selectVersion 或 latestVersionOf 计算，避免自己排序。
//   4. 审核（/api/review 与 submission review）：批准前 checkCompatibility(manifest, {
//      dshVersion: <DSH 版本>, platformVersion: <万悟平台版本>, services: <平台服务版本表> })，
//      非空则 409（建议码 COMPATIBILITY_BLOCKED）并把 items 原样给前端；dshVersion 不传则不判
//      engines.dsh（避免把万悟平台版本误当 DSH 版本）。
//   5. 租户启用/导出：validatePolicy 校验请求体；启用时用 selectVersion 判断策略内是否有
//      已批准且兼容的版本，没有则拒绝并列出策略与候选版本。
import { Fault } from '../enterprise/policy.js';
import { compareVersions, parseRange, parseVersion, satisfiesRange } from './export.js';

// ---------- 常量 ----------

export const POLICY_MODES = ['exact', 'range', 'latest-approved'];

// 旧租户记录（角色数组、没有版本字段）的默认策略：保持接入前的行为。
export const LEGACY_TENANT_POLICY = Object.freeze({ mode: 'latest-approved' });

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// 版本列表的项可以是字符串，也可以是带 version 字段的目录行（catalog 的版本行）。
function versionTextOf(value) {
  if (typeof value === 'string') return value.trim();
  if (isObject(value) && typeof value.version === 'string') return value.version.trim();
  return '';
}

// ---------- 版本范围：写法展开与比较 ----------

const PARTIAL_MAJOR = /^(\d+)$/;
const PARTIAL_MINOR = /^(\d+)\.(\d+)$/;
const WILDCARD_MAJOR = /^(\d+)\.(?:x|X|\*)$/;
const WILDCARD_MINOR = /^(\d+)\.(\d+)\.(?:x|X|\*)$/;
const ANY = /^(?:x|X|\*)$/;
const COMPARATOR = /^(>=|<=|>|<|=|\^|~)?(.+)$/;

const zeroFilled = (major, minor = 0) => `${major}.${minor}.0`;
const nextMajor = major => `${Number(major) + 1}.0.0`;
const nextMinor = (major, minor) => `${major}.${Number(minor) + 1}.0`;

// 展开单个 token。op 为显式比较符，raw 为去掉比较符后的版本写法。
// 返回比较符字符串数组；无法识别返回 null（由上层报 INVALID_VERSION_RANGE）。
function expandToken(op, raw) {
  const text = raw.trim();
  if (!text) return null;
  if (ANY.test(text)) return ['*'];
  if (WILDCARD_MINOR.test(text)) {
    const [, major, minor] = WILDCARD_MINOR.exec(text);
    // 0.1.x：>=0.1.0 <0.2.0（与显式范围等价的展开，便于 export.js 直接比较）
    return op === '=' ? [`>=${zeroFilled(major, minor)}`, `<${nextMinor(major, minor)}`]
      : [`${op}${zeroFilled(major, minor)}`];
  }
  if (WILDCARD_MAJOR.test(text)) {
    const [, major] = WILDCARD_MAJOR.exec(text);
    return op === '=' ? [`>=${zeroFilled(major)}`, `<${nextMajor(major)}`]
      : [`${op}${zeroFilled(major)}`];
  }
  if (PARTIAL_MAJOR.test(text)) {
    const [, major] = PARTIAL_MAJOR.exec(text);
    return op === '=' ? [`>=${zeroFilled(major)}`, `<${nextMajor(major)}`]
      : [`${op}${zeroFilled(major)}`];
  }
  if (PARTIAL_MINOR.test(text)) {
    const [, major, minor] = PARTIAL_MINOR.exec(text);
    return op === '=' ? [`>=${zeroFilled(major, minor)}`, `<${nextMinor(major, minor)}`]
      : [`${op}${zeroFilled(major, minor)}`];
  }
  // 完整版本（可带预发布/构建号）：原样交给 export.js。
  if (parseVersion(text)) return [`${op}${text}`];
  return null;
}

function expandAlternative(text) {
  if (!text) return null;
  const tokens = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    const match = COMPARATOR.exec(token);
    if (!match) return null;
    const expanded = expandToken(match[1] ?? '=', match[2]);
    if (!expanded) return null;
    tokens.push(...expanded);
  }
  return tokens.length ? tokens.join(' ') : null;
}

// 把租户策略里的范围写法（含 0.1.x / 1.2 通配）展开成 export.js 能解析的范围字符串。
// 无法识别时抛 Fault（INVALID_VERSION_RANGE），不静默放行。
export function normalizeVersionRange(value) {
  const text = String(value ?? '').trim();
  if (!text) throw new Fault(400, 'INVALID_VERSION_RANGE', '版本范围不能为空');
  const alternatives = [];
  for (const part of text.split('||')) {
    const alternative = expandAlternative(part.trim());
    if (!alternative) throw new Fault(400, 'INVALID_VERSION_RANGE', `不支持的版本范围写法「${text}」`);
    alternatives.push(alternative);
  }
  const normalized = alternatives.join(' || ');
  try {
    parseRange(normalized);
  } catch (error) {
    throw new Fault(400, 'INVALID_VERSION_RANGE', `不支持的版本范围写法「${text}」：${error.message}`);
  }
  return normalized;
}

// npm 的预发布规则：candidate 带预发布段时，范围里必须有一个「同 major.minor.patch 且带预发布段」的边界。
function prereleaseBoundaryMatches(candidate, alternatives) {
  return alternatives.some(comparators => comparators.some(({ version: bound }) => Array.isArray(bound?.pre)
    && bound.pre.length > 0
    && bound.major === candidate.major && bound.minor === candidate.minor && bound.patch === candidate.patch));
}

// 复用 export.js 的比较，补上 npm 口径的预发布排除；写法先经 normalizeVersionRange 展开。
// 范围写法无效或版本无效时返回 false（不抛异常，便于过滤/诊断）。
export function satisfiesVersionRange(version, range, { allowPrerelease = false } = {}) {
  const candidate = typeof version === 'string' ? parseVersion(version) : version;
  if (!candidate) return false;
  let alternatives;
  try {
    alternatives = typeof range === 'string' ? parseRange(normalizeVersionRange(range)) : range;
  } catch {
    return false;
  }
  if (!Array.isArray(alternatives)) return false;
  if (candidate.pre.length && !allowPrerelease && !prereleaseBoundaryMatches(candidate, alternatives)) return false;
  try {
    return satisfiesRange(candidate, alternatives);
  } catch {
    return false;
  }
}

// ---------- 二、版本策略 ----------

function policyFault(errors) {
  const error = new Fault(400, errors[0].code, errors.map(row => row.message).join('；'));
  error.details = errors;
  return error;
}

const invalidPolicy = (code, field, message) => ({ valid: false, policy: null, errors: [{ code, field, message }] });

const validPolicy = policy => ({ valid: true, policy, errors: [] });

function rangePolicy(range, normalizedRange, allowPrerelease) {
  return { mode: 'range', range, normalizedRange, allowPrerelease: Boolean(allowPrerelease) };
}

// 校验策略值，不抛异常：返回 { valid, policy, errors }，errors 每项 { code, field, message }。
// value 缺省（undefined / null / 空字符串 / 无 mode 字段的对象）时使用 fallback；
// fallback 传 null 表示「必须有策略」（写 API 时用，缺字段直接报 POLICY_REQUIRED）。
export function validatePolicy(value, { fallback = LEGACY_TENANT_POLICY } = {}) {
  const useFallback = () => {
    if (fallback === null) return invalidPolicy('POLICY_REQUIRED', 'version', '缺少版本策略（exact、range 或 latest-approved）');
    const result = fallback === LEGACY_TENANT_POLICY
      ? validPolicy({ mode: 'latest-approved' })
      : validatePolicy(fallback, { fallback: null });
    if (!result.valid) return invalidPolicy('POLICY_REQUIRED', 'version', '默认版本策略无效');
    return validPolicy(result.policy);
  };

  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return useFallback();

  // 字符串简写：能解析成版本就是 exact，否则按范围写法解析（如 "0.1.x"、"^1.2.0"）。
  if (typeof value === 'string') {
    const text = value.trim();
    if (parseVersion(text)) return validPolicy({ mode: 'exact', version: text });
    try {
      return validPolicy(rangePolicy(text, normalizeVersionRange(text)));
    } catch (error) {
      return invalidPolicy('POLICY_INVALID', 'version', `版本策略无法识别：${text}（${error.message}）`);
    }
  }

  if (!isObject(value)) return invalidPolicy('POLICY_SHAPE_INVALID', 'version', '版本策略必须是字符串或对象');

  let mode = value.mode;
  if (mode === undefined || mode === null || mode === '') {
    if (value.version !== undefined) mode = 'exact';
    else if (value.range !== undefined) mode = 'range';
    else return useFallback();
  }
  if (typeof mode !== 'string' || !POLICY_MODES.includes(mode)) {
    return invalidPolicy('POLICY_MODE_UNSUPPORTED', 'mode',
      `不支持的版本策略模式「${String(mode)}」；可用 exact、range、latest-approved`);
  }

  if (mode === 'exact') {
    const version = typeof value.version === 'string' ? value.version.trim() : '';
    if (!version) return invalidPolicy('POLICY_VERSION_INVALID', 'version', 'exact 策略需要 version（如 1.2.3）');
    if (!parseVersion(version)) return invalidPolicy('POLICY_VERSION_INVALID', 'version', `exact 策略的版本号无效：${value.version}`);
    return validPolicy({ mode: 'exact', version });
  }

  if (mode === 'range') {
    const range = typeof value.range === 'string' ? value.range.trim() : '';
    if (!range) {
      return invalidPolicy('POLICY_RANGE_INVALID', 'range',
        'range 策略需要 range（如 0.1.x、1.2、^1.2.0、>=1.0.0 <2.0.0）');
    }
    let normalizedRange;
    try {
      normalizedRange = normalizeVersionRange(range);
    } catch (error) {
      return invalidPolicy('POLICY_RANGE_INVALID', 'range', `range 策略的范围无法解析：${range}（${error.message}）`);
    }
    if (value.allowPrerelease !== undefined && typeof value.allowPrerelease !== 'boolean') {
      return invalidPolicy('POLICY_SHAPE_INVALID', 'allowPrerelease', 'allowPrerelease 必须是布尔值');
    }
    return validPolicy(rangePolicy(range, normalizedRange, value.allowPrerelease));
  }

  // latest-approved 没有范围字段；多余字段忽略，保持结构稳定。
  return validPolicy({ mode: 'latest-approved' });
}

// 规范化策略；无效时抛 Fault（错误码稳定，message 可直接给前端，details 含逐项错误）。
export function normalizePolicy(value, options = {}) {
  const result = validatePolicy(value, options);
  if (!result.valid) throw policyFault(result.errors);
  return result.policy;
}

// ---------- 一、租户启用记录 ----------

// 兼容两代租户启用记录：
//   旧：["viewer","editor"]            → { roles: [...], version: { mode: 'latest-approved' } }
//   新：{ roles, version }             → 规范化后的同形对象（version 缺省按旧值处理）
// allowedRoles 传入时校验角色是否在允许集合内（根集成传 ROLES）。
export function normalizeTenantEntry(value, { fallback = LEGACY_TENANT_POLICY, allowedRoles } = {}) {
  const normalizeRoles = raw => {
    if (!Array.isArray(raw)) throw new Fault(400, 'INVALID_TENANT_ENTRY', '租户启用记录的角色必须是数组');
    const roles = [];
    for (const role of raw) {
      if (typeof role !== 'string' || !role.trim()) {
        throw new Fault(400, 'INVALID_TENANT_ROLE', '租户启用记录的角色必须是非空字符串');
      }
      const text = role.trim();
      if (roles.includes(text)) continue;
      if (Array.isArray(allowedRoles) && !allowedRoles.includes(text)) {
        throw new Fault(400, 'ROLE_NOT_ALLOWED', `未知角色：${text}；可用角色：${allowedRoles.join('、')}`);
      }
      roles.push(text);
    }
    return roles;
  };

  if (Array.isArray(value)) {
    // 数组是接入前的旧记录，没有版本字段：固定用 latest-approved，不跟随调用方给新记录的默认值。
    return { roles: normalizeRoles(value), version: normalizePolicy(LEGACY_TENANT_POLICY) };
  }
  if (!isObject(value)) {
    throw new Fault(400, 'INVALID_TENANT_ENTRY', '租户启用记录必须是角色数组或 { roles, version } 对象');
  }
  if (value.roles === undefined) throw new Fault(400, 'INVALID_TENANT_ENTRY', '租户启用记录缺少 roles');
  return { roles: normalizeRoles(value.roles), version: normalizePolicy(value.version, { fallback }) };
}

// ---------- 三、版本过滤与选择 ----------

// 返回输入里命中策略的项（字符串或目录行原样返回，顺序保持）。
//   exact：版本相等（构建号忽略，与 export.js 一致）；
//   range：满足范围；预发布默认排除，策略 allowPrerelease: true 时放开；
//   latest-approved：不超过「最新已批准版本」上限；未传 latestApproved 时取输入里最大版本。
// 旧租户记录（默认 latest-approved）传已批准版本行时原样返回，接入后市场索引不变。
export function filterAllowedVersions(versions, policy, latestApproved) {
  if (!Array.isArray(versions)) throw new Fault(400, 'INVALID_VERSION_LIST', '版本列表必须是数组');
  const normalized = normalizePolicy(policy);
  const rows = [];
  for (const item of versions) {
    const parsed = parseVersion(versionTextOf(item));
    if (parsed) rows.push({ item, parsed });
  }
  if (!rows.length) return [];

  if (normalized.mode === 'exact') {
    const target = parseVersion(normalized.version);
    return rows.filter(row => compareVersions(row.parsed, target) === 0).map(row => row.item);
  }
  if (normalized.mode === 'range') {
    return rows
      .filter(row => satisfiesVersionRange(row.parsed, normalized.normalizedRange, { allowPrerelease: normalized.allowPrerelease }))
      .map(row => row.item);
  }

  const explicitCeiling = versionTextOf(latestApproved);
  const ceilingText = parseVersion(explicitCeiling) ? explicitCeiling : latestVersionOf(versions);
  const ceiling = parseVersion(ceilingText);
  if (!ceiling) return rows.map(row => row.item);
  return rows.filter(row => compareVersions(row.parsed, ceiling) <= 0).map(row => row.item);
}

// 输入里的最大版本（按 semver 预发布规则），找不到返回 null。市场索引 dist-tags.latest 用它。
export function latestVersionOf(versions) {
  let best = null;
  for (const item of Array.isArray(versions) ? versions : []) {
    const text = versionTextOf(item);
    const parsed = parseVersion(text);
    if (!parsed) continue;
    if (!best || compareVersions(parsed, best.parsed) > 0) best = { parsed, text };
  }
  return best?.text ?? null;
}

// 策略解析出的单一版本（安装/升级/降级与启用检查用）；没有命中返回 null。
export function selectVersion(policy, versions, latestApproved) {
  return latestVersionOf(filterAllowedVersions(versions, policy, latestApproved));
}

// ---------- 四、兼容声明 ----------

const rangeTextOf = value => (typeof value === 'string' ? value.trim() : '');

function versionMapOf(value) {
  if (value === undefined || value === null) return null; // 未提供：不判（审核时没有服务注册表）
  if (value instanceof Map) return new Map([...value].map(([name, row]) => [String(name), row]));
  if (!isObject(value)) return null; // 调用方传错类型时不参与检查，也不抛异常
  return new Map(Object.entries(value));
}

// 读声明，返回结构化对象；只解析不判兼容，声明写错进 issues（不抛异常）。
//   {
//     dsh, platform,                       // 原始范围文本，缺省为 null
//     services, plugins,                   // name → 原始范围文本
//     provides: [{ name, version }],       // capabilities.services.provides
//     injects:  [{ name, range, optional }], // capabilities.services.injects（旧字符串项 range 为 null）
//     declared: { enginesDsh, platform, services, plugins },
//     issues:   [{ code, field, message }], // MANIFEST_INVALID / COMPATIBILITY_DECLARATION_INVALID
//   }
export function manifestCompatibility(manifest) {
  const issues = [];
  const issue = (field, message, code = 'COMPATIBILITY_DECLARATION_INVALID') => issues.push({ code, field, message });
  const result = {
    dsh: null,
    platform: null,
    services: {},
    plugins: {},
    provides: [],
    injects: [],
    declared: { enginesDsh: false, platform: false, services: false, plugins: false },
    issues,
  };
  if (!isObject(manifest)) {
    issue('manifest', '插件清单必须是对象', 'MANIFEST_INVALID');
    return result;
  }

  // engines.dsh
  const engines = manifest.engines;
  if (engines !== undefined && !isObject(engines)) issue('engines', 'engines 必须是对象');
  if (isObject(engines) && engines.dsh !== undefined) {
    const dsh = rangeTextOf(engines.dsh);
    if (!dsh) {
      issue('engines.dsh', 'engines.dsh 必须是非空字符串');
    } else {
      try {
        normalizeVersionRange(dsh);
        result.dsh = dsh;
        result.declared.enginesDsh = true;
      } catch (error) {
        issue('engines.dsh', `engines.dsh 的版本范围无法解析：${error.message}`);
      }
    }
  }

  // wanwu.compatibility
  const wanwu = manifest.wanwu;
  if (wanwu !== undefined && !isObject(wanwu)) issue('wanwu', 'wanwu 必须是对象');
  const compatibility = isObject(wanwu) ? wanwu.compatibility : undefined;
  if (compatibility !== undefined && !isObject(compatibility)) issue('wanwu.compatibility', 'wanwu.compatibility 必须是对象');

  if (isObject(compatibility) && compatibility.platform !== undefined) {
    const platform = rangeTextOf(compatibility.platform);
    if (!platform) {
      issue('wanwu.compatibility.platform', 'wanwu.compatibility.platform 必须是非空字符串');
    } else {
      try {
        normalizeVersionRange(platform);
        result.platform = platform;
        result.declared.platform = true;
      } catch (error) {
        issue('wanwu.compatibility.platform', `wanwu.compatibility.platform 的版本范围无法解析：${error.message}`);
      }
    }
  }

  // name → 范围：文档用对象映射 { 名称: 范围 }；数组 [{ name, range }] 也接受（range 缺省为任意版本）。
  const readNamedRanges = (value, field) => {
    const map = {};
    const add = (name, rawRange, rangeField) => {
      const key = name.trim();
      if (!key) { issue(rangeField, '名称不能为空'); return; }
      const text = rawRange === undefined ? '*' : rangeTextOf(rawRange);
      if (!text) { issue(rangeField, '版本范围必须是非空字符串'); return; }
      map[key] = text;
      try {
        normalizeVersionRange(text);
      } catch (error) {
        issue(rangeField, `版本范围无法解析：${error.message}`);
      }
    };
    if (value === undefined) return map;
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        if (typeof item === 'string') { add(item, undefined, `${field}[${index}]`); continue; }
        if (!isObject(item) || typeof item.name !== 'string') { issue(`${field}[${index}]`, '每项需要 name'); continue; }
        add(item.name, item.range, `${field}[${index}].range`);
      }
      return map;
    }
    if (!isObject(value)) { issue(field, '必须是对象（名称 → 范围）或数组'); return map; }
    for (const [name, rawRange] of Object.entries(value)) add(name, rawRange, `${field}.${name}`);
    return map;
  };

  if (isObject(compatibility)) {
    result.services = readNamedRanges(compatibility.services, 'wanwu.compatibility.services');
    result.plugins = readNamedRanges(compatibility.plugins, 'wanwu.compatibility.plugins');
  }
  result.declared.services = Object.keys(result.services).length > 0;
  result.declared.plugins = Object.keys(result.plugins).length > 0;

  // capabilities.services：v1 的 ["connection"] 与 v1.1 的 [{ name, version/range, optional }] 都接受。
  const capabilities = isObject(wanwu) ? wanwu.capabilities : undefined;
  const servicesDecl = isObject(capabilities) ? capabilities.services : undefined;
  if (servicesDecl !== undefined && !isObject(servicesDecl)) {
    issue('wanwu.capabilities.services', 'wanwu.capabilities.services 必须是对象');
  } else if (isObject(servicesDecl)) {
    const provides = servicesDecl.provides;
    if (provides !== undefined && !Array.isArray(provides)) {
      issue('wanwu.capabilities.services.provides', 'provides 必须是数组');
    } else {
      for (const [index, item] of (Array.isArray(provides) ? provides : []).entries()) {
        if (typeof item === 'string') {
          if (!item.trim()) { issue(`wanwu.capabilities.services.provides[${index}]`, '服务名不能为空'); continue; }
          result.provides.push({ name: item.trim(), version: null });
          continue;
        }
        if (!isObject(item) || typeof item.name !== 'string' || !item.name.trim()) {
          issue(`wanwu.capabilities.services.provides[${index}]`, '每项需要 name');
          continue;
        }
        const version = item.version === undefined ? null : rangeTextOf(item.version);
        if (version !== null && !parseVersion(version)) {
          issue(`wanwu.capabilities.services.provides[${index}].version`, `提供的服务版本无效：${item.version}`);
        }
        result.provides.push({ name: item.name.trim(), version: version || null });
      }
    }

    const injects = servicesDecl.injects;
    if (injects !== undefined && !Array.isArray(injects)) {
      issue('wanwu.capabilities.services.injects', 'injects 必须是数组');
    } else {
      for (const [index, item] of (Array.isArray(injects) ? injects : []).entries()) {
        if (typeof item === 'string') {
          if (!item.trim()) { issue(`wanwu.capabilities.services.injects[${index}]`, '服务名不能为空'); continue; }
          result.injects.push({ name: item.trim(), range: null, optional: false });
          continue;
        }
        if (!isObject(item) || typeof item.name !== 'string' || !item.name.trim()) {
          issue(`wanwu.capabilities.services.injects[${index}]`, '每项需要 name');
          continue;
        }
        let range = null;
        if (item.range !== undefined) {
          const text = rangeTextOf(item.range);
          if (!text) {
            issue(`wanwu.capabilities.services.injects[${index}].range`, 'range 必须是非空字符串');
          } else {
            range = text;
            try {
              normalizeVersionRange(text);
            } catch (error) {
              issue(`wanwu.capabilities.services.injects[${index}].range`, `版本范围无法解析：${error.message}`);
            }
          }
        }
        let optional = false;
        if (item.optional !== undefined) {
          if (typeof item.optional !== 'boolean') {
            issue(`wanwu.capabilities.services.injects[${index}].optional`, 'optional 必须是布尔值');
          } else {
            optional = item.optional;
          }
        }
        result.injects.push({ name: item.name.trim(), range, optional });
      }
    }
  }

  return result;
}

// 判兼容：返回不兼容项数组（空数组=兼容）。缺声明、未提供目标版本/服务表的部分不判。
// options:
//   dshVersion       实际 DSH 版本（检查 engines.dsh；不传则不判）
//   platformVersion  实际万悟平台版本（检查 wanwu.compatibility.platform；不传则不判）
//   services         目标环境服务版本表 { 服务名: "1.2.0" | { version } }；不传则不判服务契约。
//                    传对象（含空对象）即表示「已知道目标服务」，声明所需但缺失的会报 SERVICE_UNAVAILABLE。
//   plugins          目标环境已安装插件版本表（检查 wanwu.compatibility.plugins）；不传则不判。
// 每项：{ code, field, expected, actual, message, severity: 'blocking' }。
export function checkCompatibility(manifest, { platformVersion, dshVersion, services, plugins } = {}) {
  const info = manifestCompatibility(manifest);
  const items = [];
  const push = (code, field, expected, actual, message) => items.push({
    code, field, expected: expected ?? null, actual: actual ?? null, message, severity: 'blocking',
  });

  // 声明本身写错（manifest 不是对象、范围写法无法解析）：审核应阻断。
  for (const issue of info.issues) push(issue.code, issue.field, null, null, issue.message);

  const checkVersionDeclaration = (declared, actualRaw, { field, option, rangeCode, invalidCode, title }) => {
    const actual = versionTextOf(actualRaw);
    if (!declared || !actual) return; // 未声明或未给目标版本：默认兼容（无法校验的部分不报不兼容）
    if (!parseVersion(actual)) {
      push(invalidCode, option, declared, String(actual), `无法识别的${title}版本：${actual}`);
      return;
    }
    if (!satisfiesVersionRange(actual, declared)) {
      push(rangeCode, field, declared, actual, `插件要求${title} ${declared}，当前是 ${actual}`);
    }
  };

  checkVersionDeclaration(info.dsh, dshVersion, {
    field: 'engines.dsh', option: 'options.dshVersion', rangeCode: 'DSH_VERSION_UNSUPPORTED',
    invalidCode: 'DSH_VERSION_INVALID', title: ' DSH',
  });
  checkVersionDeclaration(info.platform, platformVersion, {
    field: 'wanwu.compatibility.platform', option: 'options.platformVersion', rangeCode: 'PLATFORM_VERSION_UNSUPPORTED',
    invalidCode: 'PLATFORM_VERSION_INVALID', title: '万悟平台',
  });

  // 服务契约：wanwu.compatibility.services（权威）与 capabilities.services.injects（兼容旧声明）合并成
  // 「服务名 → 要求」。同一服务只报一次；目标环境服务表未提供时整体跳过。
  const serviceMap = versionMapOf(services);
  if (serviceMap) {
    const requirements = new Map();
    for (const inject of info.injects) {
      requirements.set(inject.name, {
        range: inject.range, optional: inject.optional,
        field: `wanwu.capabilities.services.injects.${inject.name}`,
      });
    }
    for (const [name, range] of Object.entries(info.services)) {
      const existing = requirements.get(name);
      requirements.set(name, {
        range, optional: existing?.optional ?? false, field: `wanwu.compatibility.services.${name}`,
      });
    }
    for (const [name, requirement] of [...requirements.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      const actual = versionTextOf(serviceMap.get(name));
      if (!actual) {
        if (requirement.optional) continue;
        push('SERVICE_UNAVAILABLE', requirement.field, requirement.range ?? '任意版本', null,
          `当前环境没有插件要求的服务 ${name}（需要 ${requirement.range ?? '任意版本'}）`);
        continue;
      }
      if (!parseVersion(actual)) {
        push('SERVICE_VERSION_INVALID', requirement.field, requirement.range ?? '任意版本', actual,
          `服务 ${name} 的版本无法识别：${actual}`);
        continue;
      }
      if (!requirement.range) continue;
      try {
        normalizeVersionRange(requirement.range); // 声明写错的已在 issues 里报过，这里不重复判不兼容
      } catch {
        continue;
      }
      if (!satisfiesVersionRange(actual, requirement.range)) {
        push('SERVICE_VERSION_UNSUPPORTED', requirement.field, requirement.range, actual,
          `插件要求服务 ${name} ${requirement.range}，当前是 ${actual}`);
      }
    }
  }

  // 插件依赖契约：wanwu.compatibility.plugins，对照已安装插件版本表。
  const pluginMap = versionMapOf(plugins);
  if (pluginMap) {
    for (const [name, range] of Object.entries(info.plugins).sort(([left], [right]) => left.localeCompare(right))) {
      const actual = versionTextOf(pluginMap.get(name));
      const field = `wanwu.compatibility.plugins.${name}`;
      if (!actual) {
        push('PLUGIN_UNAVAILABLE', field, range, null, `当前环境没有插件要求的依赖插件 ${name}（需要 ${range}）`);
        continue;
      }
      if (!parseVersion(actual)) {
        push('PLUGIN_VERSION_INVALID', field, range, actual, `依赖插件 ${name} 的版本无法识别：${actual}`);
        continue;
      }
      try {
        normalizeVersionRange(range);
      } catch {
        continue;
      }
      if (!satisfiesVersionRange(actual, range)) {
        push('PLUGIN_VERSION_UNSUPPORTED', field, range, actual, `插件要求依赖插件 ${name} ${range}，当前是 ${actual}`);
      }
    }
  }

  return items;
}
