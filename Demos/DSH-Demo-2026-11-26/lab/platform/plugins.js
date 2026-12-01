// 插件平台（Agent 原型）：插件从发布到用户安装之间的关口。
//   1. 发布：平台与第三方开发者把插件包发布到私有 npm 仓库（Verdaccio），作用域见 PLUGIN_SCOPES；
//   2. 依赖扫描（必做）：每个版本自动扫描清单——已知恶意/有漏洞的依赖、安装脚本、平台仓库不提供的外部依赖、
//      非可选的外部对等依赖、是否为 DSH 插件包。有严重或高危问题的版本不能被批准；第三方分发另做源码审查证据；
//   3. 平台审核：每个版本默认"待审核"，平台管理员批准后才可分发；
//   4. 租户按角色启用：租户管理员为每个插件选择哪些组织角色（查看、编辑、组织管理员）可用，并可选 exact/range/latest-approved 版本策略；被依赖的插件自动随之启用；
//   5. 按租户×角色分发：生成 DSH 插件市场索引（format 1）与仓库入口，入口只放行"已批准且对该角色启用（含依赖）"的版本，
//      其他包一律 404。入口令牌按"租户×角色"签发，用户改了入口路径也拿不到别的角色的插件。
//
// 环境变量：REGISTRY_URL（Verdaccio，内部）、PUBLIC_URL（租户容器访问本服务的地址）、PLATFORM_KEY（网关调用管理接口）、
//          REGISTRY_KEY（与网关共享，派生仓库入口令牌）、PLUGIN_SCOPES（默认 "@wanwu/,@qingkong/"）、
//          ADVISORIES_FILE（已知问题依赖清单）、SUBMISSIONS_FILE（开发者提交记录落盘，可选）、
//          PLATFORM_VERSION / DSH_VERSION / PLATFORM_SERVICES（兼容检查输入）、
//          PLUGINS_PORT（默认 7400）、BIND_HOST。
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demand } from '../enterprise/policy.js';
import { safeEqual } from '../enterprise/credential.js';
import { announce, call, readJson, send, serve } from '../enterprise/http.js';
import { registryToken } from './tokens.js';
import { readOnlyToolsOf, scanManifest } from '../devkit/lib/scan.js';
import { checkSlotArtifacts } from '../devkit/lib/client-manifest.js';
import { toolScopesOf } from '../bundle/src/tool-scope.js';
import { mergeReviewEvidence, requiresSourceReview, reviewEvidenceSummary, validateSourceSubmission } from './review-evidence.js';
import { checkCompatibility, filterAllowedVersions, normalizeTenantEntry, normalizePolicy } from './tenant-versions.js';
import { exportPackages, verifyManifest } from './export.js';

const env = process.env;
for (const key of ['REGISTRY_URL', 'PUBLIC_URL', 'PLATFORM_KEY', 'REGISTRY_KEY']) demand(env[key], 500, 'CONFIG', `缺少 ${key}`);
let registryUrl = env.REGISTRY_URL;
new URL(registryUrl); // 启动时校验格式
const publicUrl = env.PUBLIC_URL.replace(/\/$/, '');
const SCOPES = (env.PLUGIN_SCOPES || '@wanwu/,@qingkong/').split(',');
const ROLES = ['viewer', 'editor', 'org-admin'];
const PLATFORM_VERSION = env.PLATFORM_VERSION || '1.0.0';
const DSH_VERSION = env.DSH_VERSION || '0.2.2-rc.1';
const PLATFORM_SERVICES = (() => { if (!env.PLATFORM_SERVICES) return undefined; try { return JSON.parse(env.PLATFORM_SERVICES); } catch { return undefined; } })();
const compatibilityOf = manifest => checkCompatibility(manifest, { platformVersion: PLATFORM_VERSION, dshVersion: DSH_VERSION, services: PLATFORM_SERVICES });
// 已知问题依赖：{ 包名: { 版本: 说明 } }；生产中对接漏洞库与恶意包情报
const advisories = env.ADVISORIES_FILE ? JSON.parse(readFileSync(env.ADVISORIES_FILE, 'utf8')) : {};

const reviews = new Map();        // "name@version" → { state, by, at, note }
const tenantPlugins = new Map();  // 租户ID → Map(包名 → { roles, version })
const audit = [];                 // 审核、启用与仓库访问记录
const log = entry => { audit.push({ at: new Date().toISOString(), ...entry }); if (audit.length > 500) audit.shift(); };

// ---------- 开发者提交 ----------
// 开发者在工作台/CLI 上传 .tgz 后进入这里，形成"待审核"记录；平台管理员的审核队列读这里。
// 与"从私有仓库目录批准已有版本"（reviews）并存：提交审核通过只记录结论，插件仍需发布到私有仓库
// 才会进入 catalog() 与分发目录（stub 仓库模式下仅记录审核结果，参见响应说明）。
//   submissions: id → { id, name, version, manifest, scan, state, submittedBy, at, review?, tarballPath? }
//   SUBMISSIONS_FILE 可选：把提交记录（不含 tarball 内容）落盘，服务重启后仍可查看。
const submissions = new Map();
const SUBMISSIONS_FILE = env.SUBMISSIONS_FILE;
const MAX_TARBALL_BYTES = 10 * 1024 * 1024; // 包体上限 10MB
function saveSubmissions() {
  if (!SUBMISSIONS_FILE) return;
  try {
    // 不落 tarball（可能很大且重启后临时路径失效）；审核只需状态与扫描结论。
    writeFileSync(SUBMISSIONS_FILE, JSON.stringify([...submissions.values()].map(({ tarballPath, ...row }) => row), null, 2));
  } catch { /* 落盘失败不影响内存中的提交 */ }
}
if (SUBMISSIONS_FILE && existsSync(SUBMISSIONS_FILE)) {
  try {
    for (const row of JSON.parse(readFileSync(SUBMISSIONS_FILE, 'utf8'))) if (row?.id) submissions.set(row.id, row);
  } catch { /* 忽略损坏的提交文件 */ }
}
// 对外视图：不含 tarball 临时路径；manifest 完整保留（供审核页展示，不含密钥）。
const submissionView = row => ({
  id: row.id, name: row.name, version: row.version, state: row.state, submittedBy: row.submittedBy, at: row.at,
  scan: row.scan, manifest: row.manifest, review: row.review ?? null,
  source: row.source ?? null, evidence: row.evidence ?? null, slot: row.slot ?? null,
});

const PACKAGE_NAME = /^@[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*$/;
const PACKAGE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

// 安全解包：只用系统 tar 解到临时目录，且只读取根目录 package.json（兼容 npm 包的 package/ 前缀）。
// 防路径穿越：不遍历解包目录，只取两个固定候选文件；解包内容一律当不可信数据。
function unpackSubmission(base64) {
  let bytes;
  try { bytes = Buffer.from(String(base64 ?? ''), 'base64'); } catch { demand(false, 400, 'INVALID_TARBALL', '插件包 base64 无效'); }
  if (!bytes || !bytes.length) demand(false, 400, 'INVALID_TARBALL', '缺少插件包内容');
  if (bytes.length > MAX_TARBALL_BYTES) demand(false, 413, 'PACKAGE_TOO_LARGE', '插件包超过 10MB 上限');
  const dir = mkdtempSync(join(tmpdir(), 'wanwu-submit-'));
  const tgz = join(dir, 'submission.tgz');
  const extract = join(dir, 'extract');
  mkdirSync(extract, { recursive: true });
  writeFileSync(tgz, bytes);
  try {
    execFileSync('tar', ['-xzf', tgz, '-C', extract], { stdio: 'pipe' });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    demand(false, 400, 'INVALID_TARBALL', `无法解包（需要有效的 .tgz）：${String(error.stderr ?? error.message).trim().slice(0, 200)}`);
  }
  const candidates = [join(extract, 'package.json'), join(extract, 'package', 'package.json')];
  const manifestPath = candidates.find(file => existsSync(file));
  if (!manifestPath) { rmSync(dir, { recursive: true, force: true }); demand(false, 400, 'INVALID_TARBALL', '插件包根目录没有 package.json'); }
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); }
  catch { rmSync(dir, { recursive: true, force: true }); demand(false, 400, 'INVALID_TARBALL', 'package.json 不是合法的 JSON'); }
  let slot;
  try { slot = checkSlotArtifacts(manifestPath === join(extract, 'package.json') ? extract : join(extract, 'package'), manifest); }
  catch (error) { slot = { blocked: true, present: false, findings: [{ severity: 'high', rule: 'client-manifest', detail: error.message }] }; }
  rmSync(extract, { recursive: true, force: true });
  return { dir, tgz, manifest, slot };
}

const CATEGORIES = {
  knowledge: { title: { en: 'Knowledge', zh: '知识' } },
  device: { title: { en: 'Devices', zh: '设备' } },
  connector: { title: { en: 'Connectors', zh: '连接器' } },
  report: { title: { en: 'Reports', zh: '报表' } },
};
const TENANT_TITLE = { 'tenant-a': '云川集团', 'tenant-b': '星海制造' };
const managed = name => SCOPES.some(scope => name.startsWith(scope));

// ---------- 依赖扫描 ----------
// 规则与开发者本地的 `wanwu-plugin check` 共用（devkit/lib/scan.js）。
const scan = manifest => scanManifest(manifest, { scopes: SCOPES, advisories });

// ---------- 读取私有仓库 ----------
async function packument(name) {
  const { status, body } = await call(`${registryUrl}/${name.replace('/', '%2f')}`);
  return status === 200 ? body : null;
}
let catalogCache = { at: 0, value: null };
async function catalog() {
  if (catalogCache.value && Date.now() - catalogCache.at < 2000) return catalogCache.value;
  const names = new Set();
  for (const scope of SCOPES) {
    const { body } = await call(`${registryUrl}/-/v1/search?text=${encodeURIComponent(scope)}&size=250`);
    for (const row of body.objects ?? []) if (managed(row.package.name)) names.add(row.package.name);
  }
  const packages = [];
  for (const name of [...names].sort()) {
    const doc = await packument(name);
    if (!doc) continue;
    const versions = Object.values(doc.versions).map(manifest => ({
      version: manifest.version,
      publishedAt: doc.time?.[manifest.version],
      dependencies: Object.keys(manifest.dependencies ?? {}).filter(managed),
      engines: manifest.engines ?? {},
      readOnlyTools: readOnlyToolsOf(manifest),
      // 工具作用域声明：从 capabilities.tools[].scopes 派生；历史包缺 scopes 的单项按 ["shared"] 兼容。
      // 只随已批准版本下发到市场索引，Host 再与实际安装的包名/版本匹配。
      toolScopes: toolScopesOf(manifest),
      capabilities: manifest.wanwu?.capabilities ?? null,
      compatibility: compatibilityOf(manifest),
      scan: scan(manifest),
      review: reviews.get(`${name}@${manifest.version}`) ?? { state: 'pending' },
      manifest,
    }));
    const latest = versions.at(-1).manifest;
    packages.push({ name, kind: latest.wanwu?.kind === 'platform' ? 'platform' : 'host', title: latest.wanwu?.title, description: latest.wanwu?.description, category: latest.wanwu?.category,
      publisher: latest.wanwu?.publisher ?? { name: latest.author ?? '未知', type: 'third-party' }, versions });
  }
  catalogCache = { at: Date.now(), value: packages };
  return packages;
}
const approved = pkg => pkg.versions.filter(row => row.review.state === 'approved');

// 对某租户某角色可分发的版本：对该角色启用的插件的已批准版本，加上它们依赖的已批准版本（递归）。
async function allowedVersions(tenantId, role) {
  const packages = new Map((await catalog()).map(pkg => [pkg.name, pkg]));
  const allowed = new Map(); // name → Set(version)
  const visit = (name, policy) => {
    // 平台控制面插件（身份连接器等）只由运维部署到平台进程，不经租户市场与仓库入口分发
    if (allowed.has(name) || !packages.has(name) || packages.get(name).kind === 'platform') return;
    const rows = approved(packages.get(name));
    const selected = filterAllowedVersions(rows, policy ?? { mode: 'latest-approved' }, rows.at(-1)?.version)
      .filter(row => !compatibilityOf(row.manifest).length);
    allowed.set(name, new Set(selected.map(row => row.version)));
    for (const row of selected) row.dependencies.forEach(dep => visit(dep, { mode: 'latest-approved' }));
  };
  for (const [name, entry] of tenantPlugins.get(tenantId) ?? []) {
    const roles = Array.isArray(entry) ? entry : entry.roles;
    if (!roles?.includes(role)) continue;
    visit(name, Array.isArray(entry) ? undefined : entry.version);
  }
  return allowed;
}

// 启用时补齐依赖：被依赖的插件对依赖方的所有角色可用；依赖沿用 latest-approved。
async function withDependencies(plugins) {
  const packages = new Map((await catalog()).map(pkg => [pkg.name, pkg]));
  const result = new Map();
  const visit = (name, entry) => {
    const normalized = normalizeTenantEntry(entry, { allowedRoles: ROLES });
    const current = result.get(name);
    const roles = [...new Set([...(current?.roles ?? []), ...normalized.roles])].filter(role => ROLES.includes(role));
    if (current && roles.length === current.roles.length) return;
    const version = current?.version ?? normalized.version;
    result.set(name, { roles, version });
    const rows = approved(packages.get(name) ?? { versions: [] });
    const selected = filterAllowedVersions(rows, version, rows.at(-1)?.version);
    for (const row of selected) row.dependencies.forEach(dep => visit(dep, { roles, version: { mode: 'latest-approved' } }));
  };
  for (const [name, entry] of Object.entries(plugins)) visit(name, entry);
  return result;
}

// ---------- 市场索引（DSH plugin market index format 1） ----------
async function marketIndex(tenantId, role) {
  const allowed = await allowedVersions(tenantId, role);
  const packages = (await catalog()).filter(pkg => allowed.get(pkg.name)?.size);
  const titleOf = name => packages.find(pkg => pkg.name === name)?.title?.zh ?? name;
  return {
    format: 1,
    title: { en: `Wanwu enterprise plugins (${tenantId}, ${role})`, zh: `万悟企业插件 · ${TENANT_TITLE[tenantId] ?? tenantId}` },
    description: { en: 'Plugins scanned and reviewed by the platform, enabled for your role by your tenant administrator.', zh: '经平台扫描与审核、由本租户管理员对你的角色启用的插件。' },
    metadata: {
      categories: CATEGORIES,
      // Host 启动时取得的审核快照；工具声明来自平台清单，不能由本地包自行扩大。
      wanwuReadOnlyPlugins: Object.fromEntries(packages.map(pkg => [pkg.name, Object.fromEntries(
        pkg.versions.filter(row => allowed.get(pkg.name).has(row.version)).map(row => [row.version, row.readOnlyTools]),
      )])),
      // 运行时工具作用域：{ 包名: { 版本: { 工具名: ["shared" | "capability:<id>"] } } }。
      // 只包含本租户×角色可分发的已批准版本；Host 按实际安装版本匹配后裁剪每个会话的可见工具。
      wanwuToolScopes: Object.fromEntries(packages.map(pkg => [pkg.name, Object.fromEntries(
        pkg.versions.filter(row => allowed.get(pkg.name).has(row.version)).map(row => [row.version, row.toolScopes]),
      )])),
    },
    plugins: packages.map(pkg => {
      const versions = pkg.versions.filter(row => allowed.get(pkg.name).has(row.version));
      const deps = [...new Set(versions.flatMap(row => row.dependencies))];
      const note = deps.length ? { zh: `\n依赖：${deps.map(titleOf).join('、')}（需一并安装）`, en: `\nRequires: ${deps.join(', ')}` } : { zh: '', en: '' };
      return {
        name: pkg.name,
        title: pkg.title ?? { en: pkg.name },
        description: { en: `${pkg.description?.en ?? ''}${note.en}`, zh: `${pkg.description?.zh ?? ''}${note.zh}` },
        author: pkg.publisher.name,
        metadata: { ...(CATEGORIES[pkg.category] ? { category: pkg.category } : {}), keywords: ['wanwu', pkg.publisher.type, ...deps] },
        versions: versions.map(row => ({
          version: row.version,
          publishTimestamp: Math.floor(new Date(row.publishedAt ?? Date.now()).getTime() / 1000),
          source: { type: 'npm', registry: `${publicUrl}/registry/${tenantId}/${role}/` },
          ...(row.engines.dsh ? { engines: { dsh: row.engines.dsh } } : {}),
        })),
      };
    }),
  };
}

// ---------- 按租户×角色过滤的 npm 仓库入口 ----------
function notFound(res) { send(res, 404, { error: 'not found' }); return true; }

async function gate(req, res, tenantId, role, rest) {
  const auth = req.headers.authorization?.replace(/^Bearer /, '');
  if (!ROLES.includes(role) || !safeEqual(auth, registryToken(env.REGISTRY_KEY, tenantId, role))) {
    log({ kind: 'registry', tenantId, role, path: rest, result: 'UNAUTHORIZED' });
    send(res, 401, { error: 'unauthorized' });
    return true;
  }
  const path = decodeURIComponent(rest);
  const tarball = path.match(/^\/(@[a-z0-9-]+\/[a-z0-9-]+)\/-\/[a-z0-9-]+-(\d+\.\d+\.\d+[^/]*)\.tgz$/);
  const name = tarball?.[1] ?? path.match(/^\/(@[a-z0-9-]+\/[a-z0-9-]+)$/)?.[1];
  if (req.method !== 'GET' || !name || !managed(name)) { log({ kind: 'registry', tenantId, role, path, result: 'NOT_MANAGED' }); return notFound(res); }
  const allowed = (await allowedVersions(tenantId, role)).get(name);
  if (tarball) {
    if (!allowed?.has(tarball[2])) { log({ kind: 'registry', tenantId, role, path, result: 'VERSION_NOT_ALLOWED' }); return notFound(res); }
    log({ kind: 'registry', tenantId, role, path, result: 'tarball' });
    const upstream = request({ host: registry.hostname, port: registry.port, path: path.replace(/^\/(@[a-z0-9-]+)\//, '/$1/') }, answer => {
      res.writeHead(answer.statusCode, { 'Content-Type': answer.headers['content-type'] ?? 'application/octet-stream' });
      answer.pipe(res);
    });
    upstream.on('error', () => notFound(res));
    upstream.end();
    return true;
  }
  const doc = allowed?.size ? await packument(name) : null;
  if (!doc) { log({ kind: 'registry', tenantId, role, path, result: 'NOT_ENABLED_FOR_ROLE' }); return notFound(res); }
  const base = `${publicUrl}/registry/${tenantId}/${role}`;
  const versions = Object.fromEntries(Object.entries(doc.versions).filter(([version]) => allowed.has(version)).map(([version, manifest]) => [version, {
    ...manifest, dist: { ...manifest.dist, tarball: manifest.dist.tarball.replace(/^https?:\/\/[^/]+/, base) },
  }]));
  const latest = Object.keys(versions).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  log({ kind: 'registry', tenantId, role, path, result: `packument ${Object.keys(versions).join(',')}` });
  send(res, 200, {
    ...doc, versions, 'dist-tags': { latest },
    time: Object.fromEntries(Object.entries(doc.time ?? {}).filter(([key]) => !/^\d/.test(key) || allowed.has(key))),
  });
  return true;
}

const admin = req => demand(safeEqual(req.headers['x-platform-key'], env.PLATFORM_KEY), 403, 'PLATFORM_DENIED', '平台密钥错误');
const view = pkg => ({ ...pkg, versions: pkg.versions.map(({ manifest, ...row }) => row) });

const server = await serve('plugins', async (req, url) => {
  const path = url.pathname;
  const indexMatch = path.match(/^\/index\/([a-z0-9-]+)\/([a-z-]+)\.json$/);
  if (indexMatch && req.method === 'GET') {
    demand(ROLES.includes(indexMatch[2]), 404, 'NOT_FOUND', '角色不存在');
    return [200, await marketIndex(indexMatch[1], indexMatch[2])];
  }

  admin(req);
  // 提交插件包：PUT 一份 .tgz（base64）。preview=true 时只解析并扫描、不入库，供开发者页确认后正式提交。
  if (path === '/api/submissions' && req.method === 'POST') {
    const body = await readJson(req, 16 * 1024 * 1024); // base64 约为包体的 4/3，10MB 包 ≈ 13.4MB
    const { dir, tgz, manifest, slot } = unpackSubmission(body.tarball);
    try {
      demand(typeof manifest.name === 'string' && PACKAGE_NAME.test(manifest.name) && managed(manifest.name),
        400, 'INVALID_NAME', `包名无效：必须在平台作用域内（${SCOPES.join('、')}），格式如 @wanwu/example`);
      demand(typeof manifest.version === 'string' && PACKAGE_VERSION.test(manifest.version),
        400, 'INVALID_VERSION', '版本号无效：需要 SemVer（如 1.0.0）');
      const scanResult = scan(manifest);
      const sourceRequired = requiresSourceReview(manifest);
      const sourceResult = validateSourceSubmission(body.source, { required: false });
      // 预览只解析并扫描，不涉及是否重复（重复校验只在正式提交时做）。
      if (body.preview) {
        rmSync(dir, { recursive: true, force: true });
        return [200, { preview: true, name: manifest.name, version: manifest.version, manifest, scan: scanResult,
          slot, sourceRequired, source: sourceResult.ok ? sourceResult.source : null,
          sourceError: sourceResult.ok ? null : { code: sourceResult.code, errors: sourceResult.errors } }];
      }
      demand(!slot?.blocked, 409, 'CLIENT_SLOTS_BLOCKED',
        `客户端槽位检查未通过：${(slot?.findings ?? []).filter(item => item.severity === 'high').map(item => item.detail).join('；')}`);
      const source = validateSourceSubmission(body.source, { required: false });
      demand(source.ok, 400, source.code ?? 'SOURCE_INVALID', (source.errors ?? []).map(item => item.message).join('；'));
      const key = `${manifest.name}@${manifest.version}`;
      // 同一 name@version 已提交过（任意状态）→ 409，避免重复审核队列。
      demand(![...submissions.values()].some(row => row.name === manifest.name && row.version === manifest.version),
        409, 'DUPLICATE_SUBMISSION', `${key} 已提交，重复提交需升级版本号`);
      // 已在私有仓库存在的版本也不能重复提交。
      let exists = false;
      try { exists = Boolean((await packument(manifest.name))?.versions?.[manifest.version]); } catch { /* 仓库不可达时不阻塞提交 */ }
      demand(!exists, 409, 'VERSION_EXISTS', `${key} 已存在于私有仓库，不能重复提交`);
      const id = randomUUID();
      const record = { id, name: manifest.name, version: manifest.version, manifest, scan: scanResult, slot,
        source: source.source ?? null, evidence: null,
        state: 'pending', submittedBy: String(body.submittedBy ?? '未知'), at: new Date().toISOString(), tarballPath: tgz };
      submissions.set(id, record);
      saveSubmissions();
      log({ kind: 'submission', id, name: manifest.name, version: manifest.version, submittedBy: record.submittedBy });
      return [201, submissionView(record)];
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }
  // 我的提交 / 审核队列：?submitter= 只看某人的提交（开发者页），不传则全部（平台审核页）。
  if (path === '/api/submissions' && req.method === 'GET') {
    const submitter = url.searchParams.get('submitter');
    const rows = [...submissions.values()]
      .filter(row => !submitter || row.submittedBy === submitter)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .map(submissionView);
    return [200, { submissions: rows }];
  }
  // 记录源码审查证据：只收元数据（source/checks/note），reviewer/at 由平台按会话补。
  const submissionEvidence = path.match(/^\/api\/submissions\/([0-9A-Za-z-]+)\/evidence$/);
  if (submissionEvidence && req.method === 'GET') {
    const row = submissions.get(submissionEvidence[1]);
    demand(row, 404, 'SUBMISSION_NOT_FOUND', '提交不存在');
    return [200, submissionView(row)];
  }
  if (submissionEvidence && req.method === 'POST') {
    const row = submissions.get(submissionEvidence[1]);
    demand(row, 404, 'SUBMISSION_NOT_FOUND', '提交不存在');
    const body = await readJson(req);
    const previous = { ...(row.evidence ?? {}), source: row.evidence?.source ?? row.source ?? null };
    const input = {
      ...(body.source !== undefined ? { source: body.source } : {}),
      ...(body.checks !== undefined ? { checks: body.checks } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      reviewer: String(body.by ?? body.reviewer ?? '未知'),
      at: new Date().toISOString(),
    };
    row.evidence = mergeReviewEvidence(previous, input);
    row.source = row.evidence.source ?? row.source;
    saveSubmissions();
    log({ kind: 'submission-evidence', id: row.id, name: row.name, version: row.version, complete: reviewEvidenceSummary(row.evidence).complete });
    return [200, submissionView(row)];
  }
  // 审核一条提交：驳回直接改状态；通过先记 approved 并提示"需发布到私有仓库后才进入分发目录"。
  const submissionReview = path.match(/^\/api\/submissions\/([0-9A-Za-z-]+)\/review$/);
  if (submissionReview && req.method === 'POST') {
    const row = submissions.get(submissionReview[1]);
    demand(row, 404, 'SUBMISSION_NOT_FOUND', '提交不存在');
    const body = await readJson(req);
    const { decision, note, by } = body;
    demand(['approved', 'rejected'].includes(decision), 400, 'INVALID_DECISION', '审核结论无效');
    if (body.source !== undefined || body.checks !== undefined) {
      const previous = { ...(row.evidence ?? {}), source: row.evidence?.source ?? row.source ?? null };
      row.evidence = mergeReviewEvidence(previous, {
        ...(body.source !== undefined ? { source: body.source } : {}),
        ...(body.checks !== undefined ? { checks: body.checks } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
        reviewer: String(by ?? '未知'), at: new Date().toISOString(),
      });
      row.source = row.evidence.source ?? row.source;
    }
    demand(decision !== 'approved' || !row.scan.blocked, 409, 'SCAN_BLOCKED',
      `依赖扫描未通过，不能批准：${(row.scan.findings || []).filter(item => ['critical', 'high'].includes(item.severity)).map(item => item.detail).join('；')}`);
    demand(decision !== 'approved' || !row.slot?.blocked, 409, 'CLIENT_SLOTS_BLOCKED',
      `客户端槽位检查未通过，不能批准：${(row.slot?.findings ?? []).filter(item => item.severity === 'high').map(item => item.detail).join('；')}`);
    demand(decision !== 'approved' || !requiresSourceReview(row.manifest) || reviewEvidenceSummary(row.evidence).complete,
      409, 'REVIEW_EVIDENCE_INCOMPLETE', '第三方分发批准前必须补齐源码与 7 项审查证据');
    row.state = decision;
    row.review = { state: decision, by, at: new Date().toISOString(), ...(note ? { note } : {}),
      ...(row.source ? { source: row.source } : {}), ...(row.evidence ? { evidence: row.evidence } : {}) };
    saveSubmissions();
    log({ kind: 'submission-review', id: row.id, name: row.name, version: row.version, decision, by });
    return [200, { id: row.id, name: row.name, version: row.version, state: row.state, review: row.review,
      ...(decision === 'approved' ? { note: '已通过；需发布到私有仓库后才会进入分发目录（stub 模式仅记录）' } : {}) }];
  }
  if (path === '/api/catalog' && req.method === 'GET') return [200, (await catalog()).map(view)];
  if (path === '/api/review' && req.method === 'POST') {
    const body = await readJson(req);
    const { name, version, decision, by, note } = body;
    demand(['approved', 'rejected', 'pending'].includes(decision), 400, 'INVALID_DECISION', '审核结论无效');
    const target = (await catalog()).find(row => row.name === name)?.versions.find(row => row.version === version);
    demand(target, 404, 'VERSION_NOT_FOUND', '版本不存在');
    const submission = [...submissions.values()].find(row => row.name === name && row.version === version);
    let source = submission?.source ?? null;
    let evidence = submission?.evidence ?? null;
    if (body.source !== undefined || body.checks !== undefined) {
      evidence = mergeReviewEvidence({ ...(evidence ?? {}), source: evidence?.source ?? source }, {
        ...(body.source !== undefined ? { source: body.source } : {}),
        ...(body.checks !== undefined ? { checks: body.checks } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
        reviewer: String(by ?? '未知'), at: new Date().toISOString(),
      });
      source = evidence.source ?? source;
    }
    const compatibility = compatibilityOf(target.manifest);
    demand(decision !== 'approved' || !target.scan.blocked, 409, 'SCAN_BLOCKED',
      `依赖扫描未通过，不能批准：${target.scan.findings.filter(row => ['critical', 'high'].includes(row.severity)).map(row => row.detail).join('；')}`);
    demand(decision !== 'approved' || !submission?.slot?.blocked, 409, 'CLIENT_SLOTS_BLOCKED',
      `客户端槽位检查未通过，不能批准：${(submission?.slot?.findings ?? []).filter(item => item.severity === 'high').map(item => item.detail).join('；')}`);
    demand(decision !== 'approved' || !compatibility.length, 409, 'COMPATIBILITY_BLOCKED',
      `版本兼容检查未通过：${compatibility.map(item => item.message).join('；')}`);
    demand(decision !== 'approved' || !requiresSourceReview(target.manifest) || reviewEvidenceSummary(evidence).complete,
      409, 'REVIEW_EVIDENCE_INCOMPLETE', '第三方分发批准前必须补齐源码与 7 项审查证据');
    reviews.set(`${name}@${version}`, { state: decision, by, at: new Date().toISOString(), ...(note ? { note } : {}),
      ...(source ? { source } : {}), ...(evidence ? { evidence } : {}),
      ...(compatibility.length ? { compatibility } : {}) });
    catalogCache.at = 0;
    log({ kind: 'review', name, version, decision, by });
    return [200, { name, version, review: reviews.get(`${name}@${version}`) }];
  }
  const tenantMatch = path.match(/^\/api\/tenants\/([a-z0-9-]+)\/plugins$/);
  if (tenantMatch) {
    const tenantId = tenantMatch[1];
    if (req.method === 'PUT') {
      // { plugins: { 包名: [角色...] 或 { roles, version } }, versionPolicies?: { 包名: policy } }
      // 旧数组保持 latest-approved；角色为空数组表示不启用。
      const body = await readJson(req);
      const { plugins, versionPolicies = {}, by } = body;
      demand(plugins && typeof plugins === 'object' && !Array.isArray(plugins), 400, 'INVALID_PLUGINS', '启用设置无效：plugins 必须是对象');
      const packages = await catalog();
      const wanted = {};
      for (const [name, value] of Object.entries(plugins)) {
        const entry = normalizeTenantEntry(value, { allowedRoles: ROLES });
        if (versionPolicies[name] !== undefined) entry.version = normalizePolicy(versionPolicies[name]);
        if (entry.roles.length) wanted[name] = entry;
      }
      for (const [name, policy] of Object.entries(versionPolicies)) {
        if (wanted[name]) wanted[name].version = normalizePolicy(policy);
      }
      for (const name of Object.keys(wanted)) {
        const pkg = packages.find(row => row.name === name);
        demand(pkg && approved(pkg).length, 400, 'NOT_APPROVED', `${name} 没有已批准的版本`);
        demand(pkg.kind !== 'platform', 400, 'PLATFORM_PLUGIN', `${name} 是平台控制面插件，不能对租户启用`);
        const rows = approved(pkg);
        const selected = filterAllowedVersions(rows, wanted[name].version, rows.at(-1)?.version)
          .filter(row => !compatibilityOf(row.manifest).length);
        demand(selected.length, 409, 'VERSION_POLICY_NO_MATCH', `${name} 在版本策略内没有兼容的已批准版本`);
      }
      const resolved = await withDependencies(wanted);
      // 自动补齐的依赖也必须至少有一个策略内且兼容的已批准版本。
      for (const [name, entry] of resolved) {
        const pkg = packages.find(row => row.name === name);
        const rows = pkg ? approved(pkg) : [];
        const selected = filterAllowedVersions(rows, entry.version, rows.at(-1)?.version)
          .filter(row => !compatibilityOf(row.manifest).length);
        demand(selected.length, 409, 'VERSION_POLICY_NO_MATCH', `${name} 在版本策略内没有兼容的已批准版本`);
      }
      tenantPlugins.set(tenantId, resolved);
      const added = [...resolved].filter(([name, entry]) => {
        const before = wanted[name]?.roles ?? [];
        return entry.roles.some(role => !before.includes(role));
      }).map(([name]) => name);
      log({ kind: 'tenant-enable', tenantId, enabled: Object.fromEntries(resolved), by });
      return [200, {
        plugins: Object.fromEntries([...resolved].map(([name, entry]) => [name, entry.roles])),
        versionPolicies: Object.fromEntries([...resolved].map(([name, entry]) => [name, entry.version])),
        addedDependencies: added,
      }];
    }
    const role = url.searchParams.get('role');
    const entries = [...(tenantPlugins.get(tenantId) ?? [])];
    return [200, {
      plugins: Object.fromEntries(entries.map(([name, entry]) => [name, entry.roles ?? entry])),
      versionPolicies: Object.fromEntries(entries.map(([name, entry]) => [name, entry.version]).filter(([, policy]) => policy)),
      ...(role ? { allowed: [...(await allowedVersions(tenantId, role)).keys()] } : {}),
    }];
  }
  if (path === '/api/audit' && req.method === 'GET') return [200, audit.slice(-200).reverse()];
  if (path === '/api/settings' && req.method === 'GET') {
    return [200, { registryUrl, publicUrl, scopes: SCOPES, advisories: Object.keys(advisories).length }];
  }
  if (path === '/api/settings' && req.method === 'POST') {
    // 运行期切换私有仓库地址（热更新，不重启进程）；新地址立即用于目录读取与导出。
    const body = await readJson(req);
    let next;
    try { next = new URL(String(body.registryUrl ?? '')); } catch { demand(false, 400, 'INVALID_REGISTRY', '仓库地址无效'); }
    demand(['http:', 'https:'].includes(next.protocol), 400, 'INVALID_REGISTRY', '仓库地址必须是 http(s)');
    registryUrl = next.origin + next.pathname.replace(/\/$/, '');
    catalogCache.at = 0;
    log({ kind: 'settings', registryUrl });
    return [200, { registryUrl, publicUrl, scopes: SCOPES, advisories: Object.keys(advisories).length }];
  }
  // 交付包导出：只允许已批准版本；从根包依赖出发自动补齐受管作用域内的依赖（闭包），
  // 带 tenant 时根包与自动补齐的依赖都必须已批准且在该租户已启用（任一角色）。
  // 清单含 sha512、依赖边、autoAdded/requestedBy 与安装顺序（指南第 9 节）。
  if (path === '/api/export' && req.method === 'GET') {
    const specs = (url.searchParams.get('packages') ?? '').split(',').map(row => row.trim()).filter(Boolean).map(spec => {
      const index = spec.lastIndexOf('@');
      return { name: spec.slice(0, index), version: spec.slice(index + 1) };
    });
    demand(specs.length && specs.every(spec => spec.name && spec.version), 400, 'INVALID_PACKAGES', '按 名称@版本 选择插件');
    // tenant 只由网关按会话注入（不信任浏览器直接传）；平台管理员不带 tenant。
    const tenant = (url.searchParams.get('tenant') ?? '').trim() || null;
    const packages = await catalog();
    // 目录视图只保留依赖名（用于市场索引），闭包需要每个版本的依赖范围，取内部 manifest。
    const closureCatalog = packages.map(pkg => ({
      name: pkg.name,
      versions: pkg.versions.map(row => ({
        version: row.version,
        review: row.review,
        dependencies: Object.fromEntries(Object.entries(row.manifest?.dependencies ?? {}).filter(([name]) => managed(name))),
      })),
    }));
    const enabled = name => Boolean(tenantPlugins.get(tenant)?.get(name)?.roles?.length);
    const allowed = tenant ? (name) => enabled(name) : undefined;
    for (const spec of specs) {
      const target = packages.find(row => row.name === spec.name);
      const version = target?.versions.find(row => row.version === spec.version);
      demand(version, 404, 'VERSION_NOT_FOUND', `${spec.name}@${spec.version} 不存在`);
      demand(version.review.state === 'approved', 409, 'NOT_APPROVED', `${spec.name}@${spec.version} 未批准，不能导出`);
      demand(!tenant || enabled(spec.name), 409, 'DEPENDENCY_NOT_ALLOWED',
        `${spec.name}@${spec.version} 未在本租户（${tenant}）启用，租户管理员不能导出`);
    }
    let manifest;
    try {
      manifest = await exportPackages({ packages: specs, catalog: closureCatalog, ...(allowed ? { allowed } : {}), scopes: SCOPES,
        fetchJson: async name => (await call(`${registryUrl}/${name.replace('/', '%2f')}`)).body,
        fetchBinary: async url => Buffer.from(await (await fetch(url)).arrayBuffer()) });
    } catch (error) {
      // 失败原因（含依赖路径）原样给前端；审计记录根包、租户与失败码，便于追查。
      log({ kind: 'export', result: 'FAILED', tenant: tenant ?? '(platform)', packages: specs.map(spec => `${spec.name}@${spec.version}`),
        code: error.code ?? 'EXPORT_FAILED', message: error.message });
      throw error;
    }
    const autoAdded = manifest.packages.filter(row => row.autoAdded)
      .map(row => ({ name: row.name, version: row.version, requestedBy: row.requestedBy }));
    log({ kind: 'export', result: 'ok', tenant: tenant ?? '(platform)', packages: specs.map(spec => `${spec.name}@${spec.version}`),
      autoAdded, order: manifest.order });
    return [200, manifest];
  }
  // 交付包导入：只做校验（摘要、必需依赖、安装顺序）；不传目标目录，旧清单缺 dependencies 仍可过。
  // 校验失败按错误码（DEPENDENCY_MISSING / DEPENDENCY_VERSION_CONFLICT / ORDER_INVALID 等）与 message 原样给前端。
  if (path === '/api/import' && req.method === 'POST') {
    const { manifest } = await readJson(req, 64 * 1024 * 1024);
    let verified;
    try { verified = verifyManifest(manifest); }
    catch (error) { demand(false, error.status ?? 400, error.code ?? 'INVALID_MANIFEST', error.message); }
    log({ kind: 'import', packages: verified.map(row => `${row.name}@${row.version}`) });
    return [200, { accepted: verified, note: '导入只完成校验；目标环境需发布到仓库、重新扫描并人工审核后才可分发' }];
  }
  demand(false, 404, 'NOT_FOUND', '接口不存在');
}, {
  port: Number(env.PLUGINS_PORT || 7400), host: env.BIND_HOST || '0.0.0.0',
  raw: (req, res, url) => {
    const match = url.pathname.match(/^\/registry\/([a-z0-9-]+)\/([a-z-]+)(\/.*)$/);
    return match ? gate(req, res, match[1], match[2], req.url.slice(`/registry/${match[1]}/${match[2]}`.length)) : false;
  },
});

announce('PLUGINS_READY', { port: server.address().port, scopes: SCOPES });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
