// 插件工具作用域（scopes）纯函数：平台市场快照 → Host 实际安装 → 会话允许清单。
//
// 约定：
//   - `shared`：所有会话可见；`capability:<id>`：只在对应能力（工作台、助理、员工）的会话可见；
//   - `shared` 必须显式声明，不能靠省略字段默认全局；历史包缺 scopes 的单项按 `["shared"]` 兼容；
//   - 市场快照形状：{ 包名: { 版本: { 工具名: ["shared" | "capability:<id>", ...] } } }。
//
// 本模块不依赖 DSH 运行时，便于平台侧与 Host 侧共用，也便于纯函数测试。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SHARED_SCOPE = 'shared';
export const CAPABILITY_PREFIX = 'capability:';
// 平台管理的包名作用域：未在平台快照中批准的版本不能凭包内自述扩大工具作用域。
// 与平台 PLUGIN_SCOPES 默认值保持一致；需要时可由调用方覆盖。
export const DEFAULT_MANAGED_SCOPES = ['@wanwu/', '@qingkong/'];

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// 规范化单个工具的 scopes：只保留 shared / capability:<非空 id>，去重；无有效项按 shared 兼容。
export function normalizeScopes(value) {
  const scopes = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (typeof item !== 'string') continue;
    const scope = item.trim();
    if (scope !== SHARED_SCOPE) {
      if (!scope.startsWith(CAPABILITY_PREFIX) || scope.length === CAPABILITY_PREFIX.length) continue;
    }
    if (!scopes.includes(scope)) scopes.push(scope);
  }
  return scopes.length ? scopes : [SHARED_SCOPE];
}

// 从包清单派生工具作用域声明。`wanwu.capabilities.tools` 是唯一来源；
// 历史包没有 capabilities.tools 时退回 `wanwu.readOnlyTools`（只认识只读工具），一律按 shared 兼容。
export function toolScopesOf(manifest) {
  const tools = manifest?.wanwu?.capabilities?.tools;
  const result = {};
  if (Array.isArray(tools)) {
    for (const tool of tools) {
      if (!tool || typeof tool.name !== 'string' || !tool.name.trim()) continue;
      result[tool.name.trim()] = normalizeScopes(tool.scopes);
    }
    return result;
  }
  if (Array.isArray(manifest?.wanwu?.readOnlyTools)) {
    for (const name of manifest.wanwu.readOnlyTools) {
      if (typeof name === 'string' && name.trim()) result[name.trim()] = [SHARED_SCOPE];
    }
  }
  return result;
}

// 规范化平台下发的快照，丢弃形状不对的包/版本/工具，避免坏数据把工具意外放成全量可见。
export function normalizeToolScopeMap(raw) {
  const result = {};
  if (!isObject(raw)) return result;
  for (const [pkg, versions] of Object.entries(raw)) {
    if (typeof pkg !== 'string' || !pkg || !isObject(versions)) continue;
    const byVersion = {};
    for (const [version, tools] of Object.entries(versions)) {
      if (typeof version !== 'string' || !version || !isObject(tools)) continue;
      const byTool = {};
      for (const [tool, scopes] of Object.entries(tools)) {
        if (typeof tool !== 'string' || !tool) continue;
        byTool[tool] = normalizeScopes(scopes);
      }
      byVersion[version] = byTool;
    }
    result[pkg] = byVersion;
  }
  return result;
}

const isManaged = (name, managedScopes) => managedScopes.some(scope => name.startsWith(scope));

// 解析当前 profile 实际安装的插件工具作用域。
// 只把「平台快照里已批准的包名@版本」当作可信声明；平台作用域包若不在快照中（未批准/快照故障），
// 其自带工具记为 null（默认不可见），个人插件（非平台作用域）按自身声明解析，缺省 shared。
// 返回 Map(工具名 → scopes[] | null)；同名工具以先解析到的为准（工具名按平台约定全局唯一）。
export function resolveInstalledToolScopes(dshHome, snapshot, { managedScopes = DEFAULT_MANAGED_SCOPES } = {}) {
  const result = new Map();
  const trusted = normalizeToolScopeMap(snapshot);
  const profile = join(dshHome, 'profiles', 'wanwu-user');
  let deps = {};
  let bundles = [];
  try {
    const profileManifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
    deps = profileManifest.dependencies ?? {};
    bundles = profileManifest.dsh?.profile?.bundles ?? [];
  } catch {}
  // 市场安装的插件写在 dependencies；平台基础包与 extraBundles 写在 dsh.profile.bundles。
  // 两边都要看，否则 extraBundles 里的插件工具会被当成内置工具而绕过作用域。
  const candidates = [...new Set([...Object.keys(deps), ...bundles])].filter(pkg => !pkg.startsWith('@deepseek-ai/'));
  for (const pkg of candidates) {
    let manifest;
    try { manifest = JSON.parse(readFileSync(join(profile, 'node_modules', pkg, 'package.json'), 'utf8')); } catch { continue; }
    if (manifest.name !== pkg) continue;
    const spec = deps[pkg];
    // 仓库安装的依赖通常记录确切版本，必须与实际清单一致；link:/file: 等本地安装（个人插件）没有可比版本。
    const registrySpec = typeof spec === 'string' && !/^[a-z+]+:/i.test(spec);
    const pinned = registrySpec && /^\d+\.\d+\.\d+/.test(spec);
    if (pinned && manifest.version !== spec) continue; // 实际安装版本与声明不一致，不采信
    const declared = toolScopesOf(manifest);
    // 范围安装（如 ^1.0.0）按实际安装版本查快照，避免整包被当成未批准。
    const approved = registrySpec ? trusted[pkg]?.[pinned ? spec : manifest.version] : undefined;
    const names = new Set([...Object.keys(declared), ...Object.keys(approved ?? {})]);
    for (const name of names) {
      if (result.has(name)) continue;
      if (approved) result.set(name, approved[name] ?? null);
      else if (isManaged(pkg, managedScopes)) result.set(name, null); // 未批准的平台包：默认隐藏其工具
      else result.set(name, declared[name] ?? [SHARED_SCOPE]);
    }
  }
  return result;
}

// 能力 id 归一化：前端路由里的工作台 id 是能力目录 id 去掉 `cap-` 的短形式（如 workbench-cost ↔
// cap-workbench-cost）；运行时同时接受原值和 `cap-` 前缀变体，避免两套 id 对不上导致工具全被裁剪。
export function capabilityVariants(capabilityId) {
  if (typeof capabilityId !== 'string' || !capabilityId.trim()) return [];
  const id = capabilityId.trim();
  return [...new Set([id, id.startsWith('cap-') ? id.slice(4) : `cap-${id}`])];
}

export function matchesCapability(scopes, capabilityId) {
  if (scopes === null) return false; // null = 所属平台版本未批准，默认不可见
  const list = normalizeScopes(scopes);
  if (list.includes(SHARED_SCOPE)) return true;
  return capabilityVariants(capabilityId).some(id => list.includes(`${CAPABILITY_PREFIX}${id}`));
}

// 会话允许清单：DSH 内置读类/通用工具 + shared 插件工具 + 当前能力匹配的插件工具。
export function allowedToolNames({ builtin = [], pluginToolScopes = new Map(), capabilityId } = {}) {
  const allowed = new Set(builtin);
  const entries = pluginToolScopes instanceof Map ? pluginToolScopes.entries() : Object.entries(pluginToolScopes ?? {});
  for (const [tool, scopes] of entries) if (matchesCapability(scopes, capabilityId)) allowed.add(tool);
  return [...allowed].sort();
}

// 执行期兜底：作用域不匹配时返回可直接展示给模型/审计的中文原因。
export function toolScopeDenialReason({ name, scopes, capabilityId } = {}) {
  if (scopes === null) return `工具 ${name} 所属的插件版本未在平台批准快照中，当前 Host 按默认隐藏处理。`;
  const list = normalizeScopes(scopes);
  if (matchesCapability(list, capabilityId)) return undefined;
  const current = capabilityId ? `capability:${capabilityId}` : '无（普通会话只允许 shared 工具）';
  return `工具 ${name} 不在当前会话的能力范围内（工具作用域：${list.join('、')}；当前能力：${current}）。请在对应的工作台、助理或员工会话中使用。`;
}
