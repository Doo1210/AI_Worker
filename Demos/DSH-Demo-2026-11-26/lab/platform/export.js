// 插件交付包导出与导入校验（H 切片）。
// 规则见 docs/插件开发与发布指南 第 9 节：只能从市场导出、自动补齐依赖、清单含 sha512 与依赖顺序、
// 首期只校验 sha512 不签名、导入只由平台管理员完成并重新扫描与人工审核。
// 这里只实现"打包清单 + 校验"，真正的发布到目标环境仓库仍由部署侧完成（原型不写远端）。
//
// 依赖闭包（2026-11-19）：从根包实际 dependencies 出发，在受管作用域内递归补齐依赖，每个包只收一次，
// 版本取"满足范围的最新已批准版本"，并按受依赖在前的顺序输出。失败带稳定错误码与依赖路径：
//   DEPENDENCY_MISSING             缺包（目录里没有这个包）
//   DEPENDENCY_NO_MATCHING_VERSION 目录里有该包，但没有满足范围的版本
//   DEPENDENCY_UNUPROVED           有满足范围的版本，但都未批准
//   DEPENDENCY_NOT_ALLOWED         已批准且满足范围，但不在允许范围（租户未启用/角色不允许）
//   DEPENDENCY_VERSION_CONFLICT    同一清单里已有版本不满足某条依赖范围（共享依赖或显式根包冲突）
//   DEPENDENCY_RANGE_UNSUPPORTED   semver 写法不在支持的子集内（不静默放行）
//   ORDER_INVALID                  导入校验时安装顺序不满足"被依赖在前"
import { createHash } from 'node:crypto';
import { Fault } from '../enterprise/policy.js';

export const DEFAULT_SCOPES = ['@wanwu/', '@qingkong/'];

const sha512 = buffer => createHash('sha512').update(buffer).digest('base64');
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

const label = row => `${row.name}@${row.version}`;
// 带错误码与依赖路径的异常；上层（HTTP 处理）按 status 转成 400/404/409，message 原样给前端。
const fail = (status, code, message, path = []) => {
  const error = new Fault(status, code, message);
  error.path = path;
  return error;
};

export const isManaged = (name, scopes = DEFAULT_SCOPES) => typeof name === 'string'
  && Array.isArray(scopes) && scopes.some(scope => name.startsWith(scope));

// ---------- 版本与范围 ----------
export function parseVersion(value) {
  const match = VERSION_PATTERN.exec(String(value ?? '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [] };
}

export function compareVersions(left, right) {
  const first = typeof left === 'string' ? parseVersion(left) : left;
  const second = typeof right === 'string' ? parseVersion(right) : right;
  if (!first || !second) throw new TypeError(`版本号无效：${left} / ${right}`);
  for (const key of ['major', 'minor', 'patch']) {
    if (first[key] !== second[key]) return first[key] < second[key] ? -1 : 1;
  }
  // 预发布版本低于同号正式版本；同有预发布时逐段比较（数字段按数值、字母段按字典序）。
  if (!first.pre.length && !second.pre.length) return 0;
  if (!first.pre.length) return 1;
  if (!second.pre.length) return -1;
  for (let index = 0; index < Math.max(first.pre.length, second.pre.length); index += 1) {
    const a = first.pre[index];
    const b = second.pre[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      if (Number(a) !== Number(b)) return Number(a) < Number(b) ? -1 : 1;
      continue;
    }
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

// 把单个比较符展开成基本比较。^ 与 ~ 按 npm 的常用口径展开（0.x 的 ^ 只放开末位）。
function comparatorsOf(op, version) {
  const upper = extra => ({ major: extra.major, minor: extra.minor, patch: extra.patch, pre: [] });
  switch (op) {
    case '=': return [{ op: '=', version }];
    case '>': case '>=': case '<': case '<=': return [{ op, version }];
    case '^':
      return [
        { op: '>=', version },
        { op: '<', version: upper(version.major > 0
          ? { major: version.major + 1, minor: 0, patch: 0 }
          : version.minor > 0
            ? { major: 0, minor: version.minor + 1, patch: 0 }
            : { major: 0, minor: 0, patch: version.patch + 1 }) },
      ];
    case '~':
      return [{ op: '>=', version }, { op: '<', version: upper({ major: version.major, minor: version.minor + 1, patch: 0 }) }];
    default: throw fail(400, 'DEPENDENCY_RANGE_UNSUPPORTED', `不支持的版本限定符：${op}`);
  }
}

// 支持的子集：精确版本、^、~、>=、>、<=、<、*，可用空格（且）与 ||（或）组合。
// 其他写法（workspace:*、file:、git:、latest、1.x、1.2 等）一律报错，不静默放行。
export function parseRange(range) {
  const text = String(range ?? '').trim();
  if (!text) throw fail(400, 'DEPENDENCY_RANGE_UNSUPPORTED', '依赖范围为空');
  const alternatives = [];
  for (const part of text.split('||')) {
    const normalized = part.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
    if (!normalized) throw fail(400, 'DEPENDENCY_RANGE_UNSUPPORTED', `依赖范围无效：${range}`);
    if (normalized === '*') { alternatives.push([]); continue; }
    const comparators = [];
    for (const token of normalized.split(/\s+/)) {
      const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
      const version = parseVersion(match?.[2]);
      if (!version) throw fail(400, 'DEPENDENCY_RANGE_UNSUPPORTED', `不支持的版本范围写法「${range}」`);
      comparators.push(...comparatorsOf(match[1] ?? '=', version));
    }
    alternatives.push(comparators);
  }
  return alternatives;
}

export function satisfiesRange(version, range) {
  const candidate = typeof version === 'string' ? parseVersion(version) : version;
  if (!candidate) return false;
  const alternatives = typeof range === 'string' ? parseRange(range) : range;
  return alternatives.some(comparators => comparators.every(({ op, version: bound }) => {
    const diff = compareVersions(candidate, bound);
    if (op === '=') return diff === 0;
    if (op === '>') return diff > 0;
    if (op === '>=') return diff >= 0;
    if (op === '<') return diff < 0;
    return diff <= 0;
  }));
}

// 依赖顺序：被依赖的包排在前面（只考虑清单里出现过的包）。
export function orderByDependencies(packages) {
  const byName = new Map(packages.map(row => [row.name, row]));
  const order = [];
  const visiting = new Set();
  const visit = (row, stack = []) => {
    if (!row || order.includes(row.name)) return;
    if (visiting.has(row.name)) return; // 环依赖：按首次出现顺序输出，交给审核人判断
    visiting.add(row.name);
    for (const dep of Object.keys(row.dependencies ?? {})) {
      if (byName.has(dep)) visit(byName.get(dep), [...stack, row.name]);
    }
    visiting.delete(row.name);
    order.push(row.name);
  };
  for (const row of packages) visit(row);
  return order;
}

// ---------- 导出闭包（纯函数） ----------
// 输入：roots（显式选中的 name@version）、catalog（平台目录：每包的各版本、依赖范围与审核状态）、
//       allowed(name, version)（可选，租户范围/角色允许）、scopes（受管作用域）。
// 输出：packages（按安装顺序，含 autoAdded / requestedBy / dependencyEdges）、order、autoAdded、roots。
export function resolveExportClosure({ roots, catalog, allowed, scopes = DEFAULT_SCOPES } = {}) {
  if (!Array.isArray(roots) || !roots.length) throw fail(400, 'INVALID_PACKAGES', '至少选择一个插件');
  const index = new Map(); // name → Map(version → catalog 版本行)
  for (const pkg of catalog ?? []) {
    if (!pkg?.name) continue;
    const versions = new Map();
    for (const row of pkg.versions ?? []) if (row?.version && !versions.has(row.version)) versions.set(row.version, row);
    index.set(pkg.name, versions);
  }

  const resolved = new Map(); // name → { name, version, autoAdded, requestedBy, edges, dependencies }
  const parents = new Map();  // name → 引入它的包名（根包为 null）
  const queue = [];
  const pathOf = name => {
    const chain = [];
    let cursor = name;
    for (let guard = 0; cursor && guard < 128; guard += 1) {
      const node = resolved.get(cursor);
      chain.unshift(`${cursor}@${node?.version ?? '?'}`);
      cursor = parents.get(cursor);
    }
    return chain;
  };

  for (const root of roots) {
    if (!root?.name || !root?.version) throw fail(400, 'INVALID_PACKAGES', '插件名与版本不能为空');
    const existing = resolved.get(root.name);
    if (existing) {
      if (existing.version !== root.version) {
        throw fail(409, 'DEPENDENCY_VERSION_CONFLICT',
          `同一交付清单不能包含 ${root.name} 的两个版本：${existing.version} 与 ${root.version}`,
          [`${root.name}@${existing.version}`, `${root.name}@${root.version}`]);
      }
      continue;
    }
    const versions = index.get(root.name);
    if (!versions?.has(root.version)) {
      throw fail(404, 'VERSION_NOT_FOUND', `${root.name}@${root.version} 不在平台目录`, [`${root.name}@${root.version}`]);
    }
    resolved.set(root.name, {
      name: root.name, version: root.version, autoAdded: false, requestedBy: [],
      edges: [], dependencies: versions.get(root.version).dependencies ?? {},
    });
    parents.set(root.name, null);
    queue.push(root.name);
  }

  while (queue.length) {
    const current = resolved.get(queue.shift());
    for (const [depName, rawRange] of Object.entries(current.dependencies)) {
      if (!isManaged(depName, scopes)) continue; // 受管作用域外的依赖不进交付包（由目标环境自己的仓库解析）
      const range = String(rawRange);
      const chain = [...pathOf(current.name), `${depName}（${range}）`];
      let alternatives;
      try { alternatives = parseRange(range); }
      catch { throw fail(400, 'DEPENDENCY_RANGE_UNSUPPORTED', `${chain.join(' → ')}：不支持的依赖范围写法`, chain); }

      const existing = resolved.get(depName);
      if (existing) {
        // 共享依赖或显式根包已确定版本：该版本必须同时满足这条范围。
        if (!satisfiesRange(existing.version, alternatives)) {
          throw fail(409, 'DEPENDENCY_VERSION_CONFLICT',
            `${label(current)} 要求 ${depName} ${range}，但已选版本是 ${depName}@${existing.version}（${chain.join(' → ')}）`, chain);
        }
        current.edges.push({ from: current.name, to: depName, range, selected: existing.version });
        existing.requestedBy = [...new Set([...existing.requestedBy, current.name])];
        continue;
      }

      const versions = index.get(depName);
      if (!versions?.size) {
        throw fail(404, 'DEPENDENCY_MISSING', `${chain.join(' → ')}：平台目录里没有这个包`, chain);
      }
      const available = [...versions.values()].map(row => row.version);
      const matching = [...versions.values()].filter(row => satisfiesRange(row.version, alternatives));
      if (!matching.length) {
        throw fail(409, 'DEPENDENCY_NO_MATCHING_VERSION',
          `${chain.join(' → ')}：没有满足该范围的版本（现有 ${available.join('、')}）`, chain);
      }
      const approved = matching.filter(row => row.review?.state === 'approved');
      if (!approved.length) {
        throw fail(409, 'DEPENDENCY_UNUPROVED',
          `${chain.join(' → ')}：满足范围的版本（${matching.map(row => row.version).join('、')}）都未批准`, chain);
      }
      const permitted = approved.filter(row => !allowed || allowed(depName, row.version) === true);
      if (!permitted.length) {
        throw fail(409, 'DEPENDENCY_NOT_ALLOWED',
          `${chain.join(' → ')}：已批准版本（${approved.map(row => row.version).join('、')}）不在本租户允许范围（未启用或角色不允许）`, chain);
      }
      permitted.sort((first, second) => compareVersions(first.version, second.version));
      const chosen = permitted.at(-1);
      resolved.set(depName, { name: depName, version: chosen.version, autoAdded: true, requestedBy: [current.name],
        edges: [], dependencies: chosen.dependencies ?? {} });
      parents.set(depName, current.name);
      current.edges.push({ from: current.name, to: depName, range, selected: chosen.version });
      queue.push(depName);
    }
  }

  // 安装顺序：被依赖在前；环依赖按首次出现顺序输出（导入校验里会提示环，见 verifyManifest）。
  const order = [];
  const done = new Set();
  const visiting = new Set();
  const visit = name => {
    if (done.has(name) || visiting.has(name)) return;
    visiting.add(name);
    for (const edge of resolved.get(name)?.edges ?? []) visit(edge.to);
    visiting.delete(name);
    done.add(name);
    order.push(name);
  };
  for (const root of roots) visit(root.name);
  for (const name of resolved.keys()) visit(name);

  const packages = order.map(name => {
    const node = resolved.get(name);
    return {
      name: node.name,
      version: node.version,
      autoAdded: node.autoAdded,
      requestedBy: node.requestedBy,
      dependencies: node.dependencies,
      dependencyEdges: node.edges,
      review: index.get(name)?.get(node.version)?.review ?? null,
    };
  });
  return {
    roots: packages.filter(row => !row.autoAdded).map(({ name, version }) => ({ name, version })),
    packages,
    order,
    autoAdded: packages.filter(row => row.autoAdded).map(({ name, version, requestedBy }) => ({ name, version, requestedBy })),
  };
}

// 拉取每个包的元数据与 tarball，生成交付清单。fetchJson/fetchBinary 由调用方注入（便于测试）。
// 传入 catalog 时先解析依赖闭包，只导出闭包内的包（依赖被自动补齐）；不传时保持旧行为（只导出显式包）。
export async function exportPackages({ packages, fetchJson, fetchBinary, catalog, allowed, scopes = DEFAULT_SCOPES }) {
  const closure = Array.isArray(catalog) ? resolveExportClosure({ roots: packages, catalog, allowed, scopes }) : null;
  const specs = closure ? closure.packages.map(({ name, version }) => ({ name, version })) : packages;
  if (!Array.isArray(specs) || !specs.length) throw fail(400, 'INVALID_PACKAGES', '至少选择一个插件');
  const rows = [];
  for (const { name, version } of specs) {
    if (!name || !version) throw fail(400, 'INVALID_PACKAGES', '插件名与版本不能为空');
    const packument = await fetchJson(name);
    const meta = packument?.versions?.[version];
    if (!meta) throw fail(404, 'VERSION_NOT_FOUND', `${name}@${version} 不存在或未发布`);
    const tarball = await fetchBinary(meta.dist.tarball);
    rows.push({
      name, version,
      dependencies: meta.dependencies ?? {},
      peerDependencies: meta.peerDependencies ?? {},
      sha512: sha512(tarball),
      bytes: Buffer.byteLength(tarball),
      tarball: Buffer.from(tarball).toString('base64'),
      manifest: {
        name: meta.name, version: meta.version, dependencies: meta.dependencies ?? {},
        dsh: meta.dsh ?? null, wanwu: meta.wanwu ?? null,
      },
    });
  }
  const byName = new Map(rows.map(row => [row.name, row]));
  for (const row of rows) {
    const node = closure?.packages.find(item => item.name === row.name);
    row.autoAdded = Boolean(node?.autoAdded);
    row.requestedBy = node?.requestedBy ?? rows
      .filter(candidate => Object.entries(candidate.dependencies ?? {}).some(([dep]) => dep === row.name))
      .map(candidate => candidate.name);
    row.dependencyEdges = Object.entries(row.dependencies)
      .filter(([dep]) => isManaged(dep, scopes) && byName.has(dep))
      .map(([dep, range]) => ({ from: row.name, to: dep, range: String(range), selected: byName.get(dep).version }));
    for (const edge of row.dependencyEdges) {
      if (!satisfiesRange(edge.selected, edge.range)) {
        throw fail(409, 'DEPENDENCY_VERSION_CONFLICT',
          `${label(row)} 要求 ${edge.to} ${edge.range}，交付清单里是 ${edge.to}@${edge.selected}`,
          [label(row), `${edge.to}@${edge.selected}`]);
      }
    }
  }
  return {
    manifestVersion: 1,
    createdAt: new Date().toISOString(),
    order: closure ? closure.order : orderByDependencies(rows),
    packages: rows,
  };
}

// 导入前校验：sha512 必须一致；缺包、版本不符、顺序不对都拒绝。返回可直接进入"人工审核"的包列表。
// catalog 为可选的"已批准"核对（目标端传入自己的目录时启用）。
// 旧清单没有 dependencies 字段时按"无依赖"处理，仍可校验（向后兼容）。
export function verifyManifest(manifest, { maxBytes = 20 * 1024 * 1024, catalog = null, scopes = DEFAULT_SCOPES } = {}) {
  if (!manifest || manifest.manifestVersion !== 1) throw fail(400, 'INVALID_MANIFEST', '交付清单版本不支持');
  if (!Array.isArray(manifest.packages) || !manifest.packages.length) throw fail(400, 'INVALID_MANIFEST', '交付清单为空');
  const order = Array.isArray(manifest.order) ? manifest.order : manifest.packages.map(row => row.name);
  if (new Set(order).size !== order.length) throw fail(400, 'ORDER_INVALID', '依赖顺序里有重复包');

  const byName = new Map();
  for (const row of manifest.packages) {
    if (!row?.name || !row?.version) throw fail(400, 'INVALID_MANIFEST', '包名或版本缺失');
    if (byName.has(row.name)) throw fail(400, 'ORDER_INVALID', `交付清单里有重复包 ${row.name}`);
    byName.set(row.name, row);
  }

  const verified = manifest.packages.map(row => {
    if (!row.tarball) throw fail(400, 'INVALID_MANIFEST', `${label(row)} 缺少 tarball`);
    const buffer = Buffer.from(row.tarball, 'base64');
    if (buffer.length > maxBytes) throw fail(400, 'INVALID_MANIFEST', `${label(row)} 超过体积上限`);
    const actual = sha512(buffer);
    if (actual !== row.sha512) throw fail(400, 'INVALID_MANIFEST', `${label(row)} 校验和不匹配`);
    return { name: row.name, version: row.version, sha512: actual, bytes: buffer.length };
  });

  const dependenciesOf = row => row.dependencies ?? row.manifest?.dependencies ?? {};

  // 必需依赖：清单里必须出现满足范围的版本（只核对受管作用域内的依赖）。
  for (const row of manifest.packages) {
    for (const [depName, rawRange] of Object.entries(dependenciesOf(row))) {
      if (!isManaged(depName, scopes)) continue;
      const range = String(rawRange);
      const target = byName.get(depName);
      if (!target) {
        throw fail(400, 'DEPENDENCY_MISSING',
          `${label(row)} 需要 ${depName}（${range}），交付清单里没有；请从源端重新导出以自动补齐`,
          [label(row), depName]);
      }
      let satisfied;
      try { satisfied = satisfiesRange(target.version, range); }
      catch { throw fail(400, 'DEPENDENCY_RANGE_UNSUPPORTED', `${label(row)} 依赖 ${depName} 的范围「${range}」不受支持`, [label(row), depName]); }
      if (!satisfied) {
        throw fail(409, 'DEPENDENCY_VERSION_CONFLICT',
          `${label(row)} 要求 ${depName} ${range}，交付清单里是 ${depName}@${target.version}`,
          [label(row), `${depName}@${target.version}`]);
      }
    }
  }

  // 可选：目标端目录核对（包存在且已批准）。
  if (catalog) {
    const index = new Map((catalog ?? []).filter(pkg => pkg?.name).map(pkg => [pkg.name,
      new Map((pkg.versions ?? []).map(row => [row.version, row]))]));
    for (const row of manifest.packages) {
      const found = index.get(row.name)?.get(row.version);
      if (!found) throw fail(404, 'DEPENDENCY_MISSING', `${label(row)} 在目标目录里不存在`, [label(row)]);
      if (found.review?.state !== 'approved') throw fail(409, 'DEPENDENCY_UNUPROVED', `${label(row)} 未批准，不能导入`, [label(row)]);
    }
  }

  // 安装顺序：被依赖的包必须排在前面；环依赖无法同时满足先后，跳过该边。
  const position = new Map(order.map((name, index) => [name, index]));
  for (const row of manifest.packages) {
    if (!position.has(row.name)) throw fail(400, 'ORDER_INVALID', `依赖顺序里缺少 ${row.name}`, [label(row)]);
  }
  const reachable = (start, goal, seen = new Set()) => {
    if (start === goal) return true;
    if (seen.has(start)) return false;
    seen.add(start);
    const row = byName.get(start);
    if (!row) return false;
    return Object.keys(dependenciesOf(row)).some(dep => byName.has(dep) && reachable(dep, goal, seen));
  };
  for (const row of manifest.packages) {
    for (const depName of Object.keys(dependenciesOf(row))) {
      if (!byName.has(depName) || !isManaged(depName, scopes)) continue;
      if (reachable(depName, row.name)) continue; // 环：导入时另行提示，不在这里判死
      if (position.get(depName) > position.get(row.name)) {
        throw fail(400, 'ORDER_INVALID',
          `安装顺序里 ${depName}@${byName.get(depName).version} 必须排在 ${label(row)} 之前`,
          [label(row), depName]);
      }
    }
  }
  return verified;
}
