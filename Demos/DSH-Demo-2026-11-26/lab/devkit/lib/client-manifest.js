// 客户端构建清单（L1）：`wanwu.client.json` 记录客户端产物实际注册的槽位、页面 ID 与路由。
//
// 格式（schemaVersion 1）：
//   {
//     "schemaVersion": 1,
//     "slots": [{ "name": "main", "id": "wanwu-resource-board" }],
//     "routes": ["/resource-board"]
//   }
//
// `slots[].name` 是 DSH 槽位名（如 `main`、`sidebar.panellist`），`slots[].id` 是
// `ctx.slots.register` 的 `key` 或 `id`（页面稳定标识）。打包时由 devkit 生成或校验；
// 平台发布扫描读取同版 tgz 中的这份文件，与 `capabilities.pages[]` / `mounts[]` 比对。
//
// 这里只做 L1（清单层）和共享的 L2 源文本扫描。读取函数允许文件缺失并返回 findings，
// 由调用方决定缺失是否阻断（历史包兼容与新版强制的差别在比较函数里按 capabilities 判断）。
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export const CLIENT_MANIFEST_FILENAME = 'wanwu.client.json';
export const CLIENT_MANIFEST_SCHEMA_VERSION = 1;
export const CLIENT_MANIFEST_BLOCKING = ['critical', 'high'];

export class ClientManifestError extends Error {
  constructor(message, { code = 'client-manifest-invalid', path } = {}) {
    super(message);
    this.name = 'ClientManifestError';
    this.code = code;
    if (path !== undefined) this.path = path;
  }
}

const finding = (severity, rule, detail, extra = {}) => ({ severity, rule, detail, ...extra });
export const isBlockingFindings = findings => findings.some(row => CLIENT_MANIFEST_BLOCKING.includes(row.severity));

const ROUTE = /^\/(?!\/)[^\s\\?#]*$/;

function checkRoute(value, path) {
  if (typeof value !== 'string' || !ROUTE.test(value)) throw new ClientManifestError(`${path} 必须是壳内绝对路径（以 / 开头，不含空白、反斜杠、? 或 #）`, { code: 'client-manifest-route', path });
  return value;
}

/**
 * 规范化并校验 `wanwu.client.json` 的对象值。
 * 结构错误抛出 ClientManifestError；槽位重复、与声明不一致属于比较阶段的 findings，不在这里拒绝。
 * @param {unknown} value - JSON 解析后的值。
 * @param {{ file?: string }} options - 诊断中使用的文件名。
 * @returns {{ schemaVersion: number, slots: Array<{name: string, id: string}>, routes: string[] }}
 */
export function normalizeClientManifest(value, { file = CLIENT_MANIFEST_FILENAME } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ClientManifestError(`${file} 必须是对象`, { code: 'client-manifest-shape', path: file });
  if (value.schemaVersion !== undefined && value.schemaVersion !== CLIENT_MANIFEST_SCHEMA_VERSION) throw new ClientManifestError(`${file} 的 schemaVersion 必须是 ${CLIENT_MANIFEST_SCHEMA_VERSION}`, { code: 'client-manifest-version', path: file });
  if (value.slots !== undefined && !Array.isArray(value.slots)) throw new ClientManifestError(`${file} 的 slots 必须是数组`, { code: 'client-manifest-slots', path: `${file}.slots` });
  if (value.routes !== undefined && !Array.isArray(value.routes)) throw new ClientManifestError(`${file} 的 routes 必须是数组`, { code: 'client-manifest-routes', path: `${file}.routes` });

  const slots = (value.slots ?? []).map((slot, index) => {
    const path = `${file}.slots[${index}]`;
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) throw new ClientManifestError(`${path} 必须是对象`, { code: 'client-manifest-slot-shape', path });
    if (typeof slot.name !== 'string' || !slot.name.trim()) throw new ClientManifestError(`${path}.name 必须是非空字符串`, { code: 'client-manifest-slot-name', path: `${path}.name` });
    if (typeof slot.id !== 'string' || !slot.id.trim()) throw new ClientManifestError(`${path}.id 必须是非空字符串`, { code: 'client-manifest-slot-id', path: `${path}.id` });
    return { name: slot.name.trim(), id: slot.id.trim() };
  });
  const routes = (value.routes ?? []).map((route, index) => checkRoute(route, `${file}.routes[${index}]`));
  return { schemaVersion: CLIENT_MANIFEST_SCHEMA_VERSION, slots, routes };
}

/**
 * DSH 客户端入口固定在 package.json 的 exports["./client"]（与 dsh-client-modules 一致）。
 * 只解析条件对象，不加载插件代码。
 * @param {object} manifest - package.json 对象。
 * @returns {string | undefined} 相对包根目录的客户端 bundle 路径。
 */
export function clientExportOf(manifest) {
  const pick = value => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = pick(item);
        if (found) return found;
      }
      return undefined;
    }
    if (value && typeof value === 'object') {
      for (const key of ['node', 'import', 'default', 'require']) {
        const found = pick(value[key]);
        if (found) return found;
      }
    }
    return undefined;
  };
  return pick(manifest?.exports?.['./client']);
}

/**
 * 读取包目录或指定文件。文件缺失不是异常：返回 present:false，交给比较函数按包类型决定级别。
 * @param {string} target - 包目录或 `wanwu.client.json` 路径。
 * @returns {{ file: string, present: boolean, manifest: object | null, findings: object[] }}
 */
export function readClientManifest(target) {
  const file = target.endsWith('.json') ? target : join(target, CLIENT_MANIFEST_FILENAME);
  if (!existsSync(file)) return { file, present: false, manifest: null, findings: [] };
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    return {
      file, present: true, manifest: null,
      findings: [finding('high', 'client-manifest-json', `${CLIENT_MANIFEST_FILENAME} 不是合法 JSON：${error.message}`, { scope: 'client', path: CLIENT_MANIFEST_FILENAME })],
    };
  }
  try { return { file, present: true, manifest: normalizeClientManifest(raw, { file: CLIENT_MANIFEST_FILENAME }), findings: [] }; }
  catch (error) {
    if (!(error instanceof ClientManifestError)) throw error;
    return {
      file, present: true, manifest: null,
      findings: [finding('high', 'client-manifest-shape', error.message, { scope: 'client', path: error.path ?? CLIENT_MANIFEST_FILENAME })],
    };
  }
}

/**
 * 从 `wanwu.capabilities.pages[]` 与 `mounts[]` 提取声明槽位。无效项单独返回，便于调用方
 * 生成带范围（scope/index/path）的 finding。
 * @param {object} manifest - package.json 对象。
 * @returns {{ entries: Array<object>, invalid: Array<object> }}
 */
export function capabilitySlotEntries(manifest) {
  const caps = manifest?.wanwu?.capabilities;
  const entries = [];
  const invalid = [];
  if (caps === undefined) return { entries, invalid };
  if (!caps || typeof caps !== 'object' || Array.isArray(caps)) {
    invalid.push({ scope: 'capabilities', index: null, path: 'wanwu.capabilities', detail: 'wanwu.capabilities 必须是对象' });
    return { entries, invalid };
  }
  for (const scope of ['pages', 'mounts']) {
    const list = caps[scope];
    if (list === undefined) continue;
    const listPath = `wanwu.capabilities.${scope}`;
    if (!Array.isArray(list)) {
      invalid.push({ scope, index: null, path: listPath, detail: `${listPath} 必须是数组` });
      continue;
    }
    list.forEach((row, index) => {
      const path = `${listPath}[${index}]`;
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        invalid.push({ scope, index, path, detail: `${path} 必须是对象` });
        return;
      }
      const missing = [];
      if (typeof row.id !== 'string' || !row.id.trim()) missing.push('id');
      if (typeof row.slot !== 'string' || !row.slot.trim()) missing.push('slot');
      if (missing.length) {
        invalid.push({ scope, index, path, detail: `${path} 缺少非空 ${missing.join('、')}` });
        return;
      }
      entries.push({
        scope, index, path,
        id: row.id.trim(),
        slot: row.slot.trim(),
        ...(typeof row.route === 'string' ? { route: row.route } : {}),
        ...(typeof row.surface === 'string' ? { surface: row.surface } : {}),
      });
    });
  }
  return { entries, invalid };
}

/** 便捷视图：只返回有效的声明槽位。 */
export function declaredSlotsOf(manifest) {
  return capabilitySlotEntries(manifest).entries;
}

/**
 * L1：把 `wanwu.client.json` 与实际能力声明比对。
 * 规则：
 * - 声明了 pages/mounts 却缺清单 → high（新版阻断）；
 * - 客户端清单多出未声明槽位、声明槽位未注册、同 id 槽位不一致 → high；
 * - 历史包（没有 wanwu.capabilities）缺清单 → medium，不阻断；
 * - 路由缺失 → high，客户端多出路由 → medium。
 * @param {object} manifest - package.json 对象。
 * @param {object | null | undefined} clientManifest - 已解析或未规范化的清单对象。
 * @param {{ file?: string }} options
 * @returns {object[]} findings；每条带 severity/rule/detail 与 scope/path/index 范围信息。
 */
export function compareClientManifest(manifest, clientManifest, { file = CLIENT_MANIFEST_FILENAME } = {}) {
  const findings = [];
  const add = (severity, rule, detail, extra = {}) => findings.push(finding(severity, rule, detail, extra));
  const hasClient = manifest?.dsh?.client !== undefined;
  const capsDeclared = manifest?.wanwu?.capabilities !== undefined;
  const { entries, invalid } = capabilitySlotEntries(manifest);
  for (const row of invalid) add('high', 'declaration-slot-shape', row.detail, { scope: row.scope, path: row.path, index: row.index });

  let client = null;
  let shapeError = false;
  if (clientManifest !== null && clientManifest !== undefined) {
    try { client = normalizeClientManifest(clientManifest, { file }); }
    catch (error) {
      if (!(error instanceof ClientManifestError)) throw error;
      shapeError = true;
      add('high', 'client-manifest-shape', error.message, { scope: 'client', path: error.path ?? file });
    }
  }
  if (shapeError) return findings;

  if (!client) {
    // 历史包没有 capabilities：清单缺失只提示审核人；新版声明了页面/挂载时缺清单阻断。
    if (entries.length) add('high', 'client-manifest-missing', `capabilities.pages/mounts 声明了 ${entries.length} 个槽位，但包内没有 ${file}`, { scope: 'declaration', path: file });
    else if (hasClient && capsDeclared) add('high', 'client-manifest-missing', `客户端插件必须提供 ${file}，列出实际注册的槽位`, { scope: 'client', path: file });
    else if (hasClient) add('medium', 'client-manifest-missing', `客户端插件没有 ${file}，无法核对槽位（历史包兼容）`, { scope: 'client', path: file });
    return findings;
  }

  if (!hasClient) add('medium', 'client-manifest-without-client', `包内有 ${file} 但 package.json 未声明 dsh.client`, { scope: 'client', path: file });

  const seenClient = new Set();
  client.slots.forEach((slot, index) => {
    const key = `${slot.name}\0${slot.id}`;
    if (seenClient.has(key)) add('high', 'client-slot-duplicate', `${file} 重复声明槽位 ${slot.name}（${slot.id}）`, { scope: 'client', path: `${file}.slots[${index}]`, index });
    else seenClient.add(key);
  });

  for (const scope of ['pages', 'mounts']) {
    const seen = new Set();
    for (const entry of entries.filter(row => row.scope === scope)) {
      const key = `${entry.slot}\0${entry.id}`;
      if (seen.has(key)) add('high', 'declaration-slot-duplicate', `${entry.path} 重复声明槽位 ${entry.slot}（${entry.id}）`, { scope, path: entry.path, index: entry.index });
      else seen.add(key);
    }
  }
  const mountIds = new Set();
  for (const entry of entries.filter(row => row.scope === 'mounts')) {
    if (mountIds.has(entry.id)) add('high', 'mount-id-duplicate', `${entry.path} 的挂载入口 id ${entry.id} 重复`, { scope: 'mounts', path: entry.path, index: entry.index });
    else mountIds.add(entry.id);
  }

  // 历史包：没有 capabilities 时只提示“无法比对”，不把清单里实际注册的槽位当成越界。
  if (!capsDeclared) {
    if (client.slots.length) add('medium', 'slot-declaration-absent', `包未声明 wanwu.capabilities.pages/mounts，无法核对客户端清单中的 ${client.slots.length} 个槽位（历史包兼容）`, { scope: 'client', path: file });
    return findings;
  }

  const pairKey = (slot, id) => `${slot}\0${id}`;
  const declaredByPair = new Map(entries.map(entry => [pairKey(entry.slot, entry.id), entry]));
  const clientByPair = new Map(client.slots.map(slot => [pairKey(slot.name, slot.id), slot]));
  const declaredById = new Map();
  const clientById = new Map();
  for (const entry of entries) declaredById.set(entry.id, [...(declaredById.get(entry.id) ?? []), entry]);
  client.slots.forEach((slot, index) => clientById.set(slot.id, [...(clientById.get(slot.id) ?? []), { ...slot, index }]));

  const mismatchedIds = new Set();
  for (const entry of entries) {
    if (clientByPair.has(pairKey(entry.slot, entry.id))) continue;
    const actual = clientById.get(entry.id);
    if (actual) {
      mismatchedIds.add(entry.id);
      add('high', 'slot-mismatch', `${entry.path} 声明 ${entry.id} 注册在槽位 ${entry.slot}，客户端清单为 ${actual.map(row => row.name).join('、')}`, {
        scope: entry.scope, path: entry.path, index: entry.index, range: { source: entry.path },
      });
    } else {
      add('high', 'slot-declared-not-registered', `${entry.path} 声明 ${entry.id}@${entry.slot}，但客户端清单没有该注册`, {
        scope: entry.scope, path: entry.path, index: entry.index, range: { source: entry.path },
      });
    }
  }
  for (const [clientIndex, slot] of client.slots.entries()) {
    if (declaredByPair.has(pairKey(slot.name, slot.id))) continue;
    const declaredForId = declaredById.get(slot.id);
    if (!declaredForId) {
      add('high', 'slot-undeclared', `客户端清单注册了未声明的槽位 ${slot.name}（${slot.id}）`, {
        scope: 'client', path: `${file}.slots[${clientIndex}]`, range: { source: `${file}.slots[${clientIndex}]` },
      });
      continue;
    }
    if (!mismatchedIds.has(slot.id)) {
      mismatchedIds.add(slot.id);
      add('high', 'slot-mismatch', `客户端清单注册 ${slot.id}@${slot.name}，声明中为 ${declaredForId.map(row => row.slot).join('、')}`, {
        scope: 'client', path: `${file}.slots[${clientIndex}]`, range: { source: `${file}.slots[${clientIndex}]` },
      });
    }
  }

  const declaredRoutes = new Map();
  for (const entry of entries.filter(row => row.route !== undefined)) {
    if (!declaredRoutes.has(entry.id)) declaredRoutes.set(entry.id, []);
    declaredRoutes.get(entry.id).push(entry.route);
  }
  for (const [id, routes] of declaredRoutes) if (new Set(routes).size > 1) add('high', 'declaration-route-conflict', `同一入口 ${id} 声明了多个路由：${[...new Set(routes)].join('、')}`, { scope: 'declaration', path: `wanwu.capabilities.${id}` });
  const clientRoutes = new Set(client.routes);
  for (const entry of entries.filter(row => row.route !== undefined)) {
    if (!clientRoutes.has(entry.route)) add('high', 'route-missing', `${entry.path} 声明路由 ${entry.route}，但 ${file} 的 routes 没有列出`, { scope: entry.scope, path: entry.path, index: entry.index, range: { source: entry.path } });
  }
  const declaredRouteSet = new Set([...declaredRoutes.values()].flat());
  client.routes.forEach((route, index) => {
    if (!declaredRouteSet.has(route)) add('medium', 'route-undeclared', `${file}.routes[${index}] 的 ${route} 未在 capabilities.pages/mounts 声明（可能是内部路由，建议审核人确认）`, { scope: 'client', path: `${file}.routes[${index}]`, index });
  });

  return findings;
}

// ---------- L2：客户端产物中的字面量槽位扫描 ----------

function positionAt(source, index) {
  let line = 1;
  let column = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === '\n') { line += 1; column = 1; } else column += 1;
  }
  return { line, column };
}

function rangeAt(source, index, length) {
  return { start: positionAt(source, index), end: positionAt(source, index + Math.max(1, length)) };
}

function literalValue(raw) {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  const quote = text[0];
  if (quote !== '"' && quote !== "'" && quote !== '`') return undefined;
  let end = -1;
  for (let i = 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === quote) { end = i; break; }
  }
  if (end === -1 || text.slice(end + 1).trim() !== '') return undefined;
  const inner = text.slice(1, end);
  if (quote === '`' && inner.includes('${')) return undefined;
  return inner;
}

function findClose(source, start, open, close) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(text, separator = ',') {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
    else if (ch === separator && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

function objectProperties(text) {
  const props = new Map();
  const body = text.trim().replace(/^\{/, '').replace(/\}$/, '');
  for (const part of splitTopLevel(body)) {
    let depth = 0;
    let quote = null;
    let colon = -1;
    for (let i = 0; i < part.length; i++) {
      const ch = part[i];
      if (quote) {
        if (ch === '\\') { i += 1; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
      if (ch === '(' || ch === '{' || ch === '[') depth += 1;
      else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
      else if (ch === ':' && depth === 0) { colon = i; break; }
    }
    if (colon === -1) continue;
    const key = part.slice(0, colon).trim().replace(/^['"]|['"]$/g, '');
    if (!/^[A-Za-z_$][\w$]*$/.test(key)) continue;
    props.set(key, part.slice(colon + 1).trim());
  }
  return props;
}

// 只做最小的字符串常量传播：`const panel = 'wanwu-resource-board'` 后再 `key: panel`
// 仍算字面量；拼接、函数返回值等保持 dynamic。
function collectStringConstants(source) {
  const constants = new Map();
  const pattern = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\$])*`)\s*(?=[;,)\n}])/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const value = literalValue(match[2]);
    if (value !== undefined) constants.set(match[1], value);
  }
  return constants;
}

function firstArgument(source, start) {
  let i = start;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  const begin = i;
  if (source[i] === '{' || source[i] === '[' || source[i] === '(') {
    const open = source[i];
    const close = open === '{' ? '}' : open === '[' ? ']' : ')';
    const end = findClose(source, i, open, close);
    if (end === -1) return { kind: 'expression', text: source.slice(begin), index: begin };
    return { kind: open === '{' ? 'object' : 'expression', text: source.slice(begin, end + 1), index: begin, end };
  }
  let depth = 0;
  let quote = null;
  for (; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') {
      if (depth === 0) break;
      depth -= 1;
    } else if (ch === ',' && depth === 0) break;
  }
  return { kind: 'expression', text: source.slice(begin, i).trim(), index: begin };
}

/**
 * L2：从客户端产物源码抓 `slots.register({ name, key|id }, ...)` 与 `slots.inject(name, ...)` 的字面量。
 * 明显不一致会在后面的 compareClientSource 里按 high/medium 报；动态拼接只产生提示 finding，不阻断。
 * @param {string} source - 客户端 bundle 文本。
 * @param {{ file?: string }} options
 * @returns {{ file: string, calls: object[], registrations: object[], injections: object[], findings: object[] }}
 */
export function scanClientSlots(source, { file = 'client.js' } = {}) {
  const calls = [];
  const registrations = [];
  const injections = [];
  const findings = [];
  const constants = collectStringConstants(source);
  const literalOf = raw => {
    const direct = literalValue(raw);
    if (direct !== undefined) return direct;
    if (typeof raw !== 'string') return undefined;
    return constants.get(raw.trim());
  };
  const pattern = /\bslots\s*\.\s*(register|inject)\s*\(/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const method = match[1];
    const line = positionAt(source, match.index).line;
    const arg = firstArgument(source, match.index + match[0].length);
    if (method === 'inject') {
      const slot = arg.kind === 'expression' ? literalOf(arg.text) : undefined;
      const record = { kind: 'inject', index: match.index, line, slot, slotDynamic: slot === undefined, range: rangeAt(source, match.index, match[0].length) };
      calls.push(record);
      injections.push(record);
      if (slot === undefined) findings.push(finding('low', 'client-inject-dynamic', `${file}:${line} 的 slots.inject 槽位不是字符串字面量，静态扫描无法确认，需审核人人工核验`, { scope: 'source', path: `${file}:${line}`, range: record.range }));
      continue;
    }
    const props = arg.kind === 'object' ? objectProperties(arg.text) : new Map();
    const slotRaw = props.get('name');
    const slot = literalOf(slotRaw);
    const idRaws = [props.get('key'), props.get('id')].filter(value => value !== undefined);
    const ids = [...new Set(idRaws.map(value => literalOf(value)).filter(value => value !== undefined))];
    const idDynamic = idRaws.length > 0 && idRaws.some(value => literalOf(value) === undefined);
    const record = { kind: 'register', index: match.index, line, slot, ids, slotDynamic: slot === undefined, idDynamic, range: rangeAt(source, match.index, match[0].length) };
    calls.push(record);
    registrations.push(record);
    if (slot === undefined) findings.push(finding('medium', 'client-slot-dynamic', `${file}:${line} 的 slots.register 槽位名不是字符串字面量，静态扫描无法确认，需审核人人工核验`, { scope: 'source', path: `${file}:${line}`, range: record.range }));
    if (idDynamic) findings.push(finding('low', 'client-slot-id-dynamic', `${file}:${line} 的 slots.register 页面 id 是动态表达式，需审核人人工核验`, { scope: 'source', path: `${file}:${line}`, range: record.range }));
  }
  return { file, calls, registrations, injections, findings };
}

/**
 * 用 L2 扫描结果与声明/清单比对。客户端清单存在时以清单为基准，否则以 capabilities 为基准。
 * @param {object} manifest - package.json 对象。
 * @param {object | null | undefined} clientManifest - 客户端清单。
 * @param {ReturnType<typeof scanClientSlots>} scanned - 扫描结果。
 * @param {{ file?: string }} options
 * @returns {object[]}
 */
export function compareClientSource(manifest, clientManifest, scanned, { file = scanned.file ?? 'client.js' } = {}) {
  const findings = [];
  const add = (severity, rule, detail, extra = {}) => findings.push(finding(severity, rule, detail, extra));
  let client = null;
  if (clientManifest !== null && clientManifest !== undefined) {
    try { client = normalizeClientManifest(clientManifest); } catch { client = null; }
  }
  const expected = client
    ? client.slots.map(slot => ({ slot: slot.name, id: slot.id, path: `${CLIENT_MANIFEST_FILENAME}.slots` }))
    : declaredSlotsOf(manifest);
  if (!expected.length) return findings;
  const expectedSlots = new Set(expected.map(entry => entry.slot));
  const registrations = (scanned.registrations ?? []).filter(record => typeof record.slot === 'string');
  const hasDynamic = (scanned.registrations ?? []).some(record => record.slotDynamic);

  for (const record of registrations) {
    const forSlot = expected.filter(entry => entry.slot === record.slot);
    if (!forSlot.length) {
      add('high', client ? 'client-slot-undeclared' : 'slot-source-undeclared', `${file}:${record.line} 注册了清单外槽位 ${record.slot}`, { scope: 'source', path: `${file}:${record.line}`, range: record.range });
      continue;
    }
    if (record.ids.length && !forSlot.some(entry => record.ids.includes(entry.id))) {
      add('high', client ? 'client-slot-id-mismatch' : 'slot-source-id-mismatch', `${file}:${record.line} 槽位 ${record.slot} 注册的 id 为 ${record.ids.join('、')}，清单/声明为 ${forSlot.map(entry => entry.id).join('、')}`, { scope: 'source', path: `${file}:${record.line}`, range: record.range });
    } else if (!record.ids.length && record.idDynamic) {
      add('medium', 'client-slot-id-unverified', `${file}:${record.line} 槽位 ${record.slot} 的页面 id 是动态表达式，需审核人人工核验`, { scope: 'source', path: `${file}:${record.line}`, range: record.range });
    } else if (!record.ids.length) {
      add('medium', 'client-slot-id-unverified', `${file}:${record.line} 槽位 ${record.slot} 的注册没有 key/id，无法与清单中的页面 id ${forSlot.map(entry => entry.id).join('、')} 对齐`, { scope: 'source', path: `${file}:${record.line}`, range: record.range });
    }
  }

  for (const entry of expected) {
    const forSlot = registrations.filter(record => record.slot === entry.slot);
    if (!forSlot.length) {
      if (!hasDynamic) add('medium', 'client-slot-unverified', `清单声明槽位 ${entry.slot}（${entry.id}），但客户端产物中没有找到字面量 slots.register（可能经包装函数或条件注册）`, { scope: 'client', path: file });
      continue;
    }
    // 同一槽位可能注册多个页面；只要有一个能解析出 id 的注册与声明不匹配，就报缺失。
    const resolved = forSlot.filter(record => record.ids.length > 0);
    if (resolved.length && !resolved.some(record => record.ids.includes(entry.id))) {
      add('high', client ? 'client-slot-missing' : 'slot-source-missing', `${file} 清单声明槽位 ${entry.slot}（${entry.id}），客户端字面量只注册了 ${resolved.map(record => record.ids.join('、')).join('；')}`, { scope: 'client', path: file });
    }
  }

  for (const record of scanned.injections ?? []) {
    if (typeof record.slot === 'string' && !expectedSlots.has(record.slot)) {
      add('medium', 'client-inject-undeclared', `${file}:${record.line} 在清单外槽位 ${record.slot} 上 inject（可能是父槽位依赖，需审核人确认）`, { scope: 'source', path: `${file}:${record.line}`, range: record.range });
    }
  }
  return findings;
}

/**
 * 便捷入口（devkit 本地检查）：读包目录的清单并与 package.json 比对。
 * @param {string} dir - 包目录。
 * @param {object} manifest - package.json 对象。
 */
export function checkClientManifest(dir, manifest) {
  const read = readClientManifest(dir);
  const findings = [...read.findings];
  if (!read.findings.some(row => row.severity === 'high')) findings.push(...compareClientManifest(manifest, read.manifest));
  return { present: read.present, manifest: read.manifest, file: read.file, blocked: isBlockingFindings(findings), findings };
}

/**
 * 在真实包目录上跑完整 L1 + L2：读取 wanwu.client.json、比对 capabilities，
 * 再按 exports['./client'] 读客户端产物并做字面量槽位扫描。平台解包 tgz 后也可以直接复用。
 * @param {string} dir - 包根目录。
 * @param {object} manifest - package.json 对象。
 */
export function checkSlotArtifacts(dir, manifest) {
  const client = checkClientManifest(dir, manifest);
  const findings = [...client.findings];
  const add = (severity, rule, detail, extra = {}) => findings.push(finding(severity, rule, detail, extra));
  if (manifest?.dsh?.client !== undefined) {
    const clientEntry = clientExportOf(manifest);
    if (!clientEntry) {
      add('high', 'client-entry-missing', 'package.json 声明 dsh.client，但 exports 缺少 "./client" 入口', { scope: 'client', path: 'package.json.dsh.client' });
    } else {
      const root = resolve(dir);
      const clientFile = resolve(root, clientEntry);
      if (clientFile !== root && !clientFile.startsWith(`${root}${sep}`)) {
        add('high', 'client-entry-outside', `客户端入口 ${clientEntry} 越出包目录`, { scope: 'client', path: `package.json.exports["./client"]` });
      } else if (!existsSync(clientFile)) {
        add('high', 'client-entry-missing', `客户端产物 ${clientEntry} 不存在`, { scope: 'client', path: `package.json.exports["./client"]` });
      } else {
        const file = relative(root, clientFile);
        const scanned = scanClientSlots(readFileSync(clientFile, 'utf8'), { file });
        findings.push(...scanned.findings);
        findings.push(...compareClientSource(manifest, client.manifest, scanned, { file }));
      }
    }
  }
  return { present: client.present, manifest: client.manifest, blocked: isBlockingFindings(findings), findings };
}
