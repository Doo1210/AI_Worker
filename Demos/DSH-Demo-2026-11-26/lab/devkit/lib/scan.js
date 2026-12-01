// 插件包检查规则：插件平台的依赖扫描与开发者本地的 `wanwu-plugin check` 共用这一份。
//   scanManifest：只看包清单（依赖、脚本、对等依赖、DSH 声明），平台对每个发布版本自动执行；
//                 severity 为 critical / high 时平台不能批准，medium / low 提示审核人。不做源码审查。
//   checkPackage：开发者本地额外检查包目录（补丁、入口、多语言、发布文件、客户端槽位清单与
//                 槽位字面量），不参与平台审核结论；平台审核用 lab/platform/slot-check.js 复算。
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLIENT_MANIFEST_FILENAME, checkSlotArtifacts } from './client-manifest.js';

export const DEFAULT_SCOPES = ['@wanwu/', '@qingkong/'];
// DSH 安装自带、可声明为可选对等依赖的包
const DSH_PROVIDED = /^@deepseek-ai\//;
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'prepare'];
const BLOCKING = ['critical', 'high'];

// 只读工具的唯一派生入口：有新声明时以 capabilities.tools 为准，历史包回退旧字段。
export function readOnlyToolsOf(manifest) {
  const tools = manifest?.wanwu?.capabilities?.tools;
  if (Array.isArray(tools)) return tools.filter(tool => tool?.access === 'read' && typeof tool?.name === 'string').map(tool => tool.name);
  return manifest?.wanwu?.readOnlyTools ?? [];
}

function capabilityFindings(manifest) {
  const w = manifest.wanwu ?? {};
  const caps = w.capabilities;
  const findings = [];
  const add = (severity, rule, detail) => findings.push({ severity, rule, detail });
  if (caps !== undefined) {
    if (!caps || typeof caps !== 'object' || Array.isArray(caps)) add('high', 'capabilities-shape', 'wanwu.capabilities 必须是对象');
    else {
      if (caps.tools !== undefined && !Array.isArray(caps.tools)) add('high', 'capabilities-tools', 'wanwu.capabilities.tools 必须是数组');
      for (const [index, tool] of (Array.isArray(caps.tools) ? caps.tools : []).entries()) {
        if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string' || !tool.name.trim()) add('high', 'capabilities-tool-name', `capabilities.tools[${index}] 缺少 name`);
        if (!['read', 'write'].includes(tool?.access)) add('high', 'capabilities-tool-access', `capabilities.tools[${index}] 的 access 必须是 read 或 write`);
        if (!Array.isArray(tool?.scopes) || tool.scopes.length === 0) add('low', 'tool-scopes', `工具 ${tool?.name ?? index} 未声明 scopes；历史包按 shared 兼容，新包应显式声明`);
        else if (tool.scopes.some(scope => typeof scope !== 'string' || !/^(shared|capability:\S+)$/.test(scope))) add('medium', 'tool-scopes', `工具 ${tool.name} 的 scopes 取值无效`);
      }
    }
  }
  if (!Array.isArray(w.readOnlyTools) && !Array.isArray(caps?.tools)) add('low', 'read-only-tools', '未声明 wanwu.capabilities.tools 或 wanwu.readOnlyTools：子 Agent 将不能调用本插件的任何工具');
  if (Array.isArray(caps?.tools) && Array.isArray(w.readOnlyTools)) {
    const derived = [...readOnlyToolsOf(manifest)].sort();
    const legacy = [...w.readOnlyTools].sort();
    if (JSON.stringify(derived) !== JSON.stringify(legacy)) add('high', 'readonly-mismatch', 'capabilities.tools 的 read 项与 wanwu.readOnlyTools 不一致；过渡期必须精确相等');
  }
  return findings;
}

export function scanManifest(manifest, { scopes = DEFAULT_SCOPES, advisories = {} } = {}) {
  const managed = name => scopes.some(scope => name.startsWith(scope));
  const findings = [];
  const add = (severity, rule, detail) => findings.push({ severity, rule, detail });
  if (!managed(manifest.name ?? '')) add('high', 'scope', `包名 ${manifest.name} 不在平台作用域内（${scopes.join('、')}）`);
  if (!manifest.dsh?.bundle?.patch) add('high', 'not-a-bundle', '不是 DSH 插件包（缺少 dsh.bundle.patch）');
  if (!manifest.engines?.dsh) add('low', 'no-engines', '未声明 engines.dsh 兼容范围');
  for (const hook of INSTALL_HOOKS) {
    if (manifest.scripts?.[hook]) add('high', 'install-script', `安装脚本 ${hook}: ${manifest.scripts[hook]}`);
  }
  const deps = { ...manifest.optionalDependencies, ...manifest.dependencies };
  for (const [name, range] of Object.entries(deps)) {
    const pinned = String(range).replace(/^[\^~=]/, '');
    const advisory = advisories[name]?.[pinned] ?? advisories[name]?.['*'];
    if (advisory) add('critical', 'known-bad-dependency', `${name}@${range}：${advisory}`);
    else if (!managed(name)) add('high', 'external-dependency', `${name}@${range}：平台仓库不提供该外部依赖，需先纳入平台镜像并扫描`);
    else if (/^(file|link|git|https?):/.test(String(range))) add('high', 'non-registry-dependency', `${name}@${range}：依赖必须来自平台仓库`);
  }
  for (const name of manifest.bundleDependencies ?? manifest.bundledDependencies ?? []) add('high', 'bundled-dependency', `打包内嵌依赖 ${name}，无法逐个扫描`);
  for (const name of Object.keys(manifest.peerDependencies ?? {})) {
    const optional = manifest.peerDependenciesMeta?.[name]?.optional === true;
    if (DSH_PROVIDED.test(name) && !optional) {
      add('high', 'dsh-peer-required', `${name} 由 DSH 宿主提供，必须在 peerDependenciesMeta 中明确标记 optional: true`);
    } else if (!DSH_PROVIDED.test(name) && !managed(name) && !optional) {
      add('medium', 'peer-dependency', `非可选的外部对等依赖 ${name}`);
    }
  }
  findings.push(...capabilityFindings(manifest));
  return { blocked: findings.some(row => BLOCKING.includes(row.severity)), findings };
}

// 本地检查：在 scanManifest 之外再看包目录本身。返回同样形状的结果。
export function checkPackage(dir, options = {}) {
  const manifestPath = join(dir, 'package.json');
  if (!existsSync(manifestPath)) return { blocked: true, findings: [{ severity: 'high', rule: 'no-manifest', detail: `${dir} 下没有 package.json` }] };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const { findings } = scanManifest(manifest, options);
  const add = (severity, rule, detail) => findings.push({ severity, rule, detail });

  const patch = manifest.dsh?.bundle?.patch;
  if (patch) {
    const text = existsSync(join(dir, patch)) ? readFileSync(join(dir, patch), 'utf8') : null;
    if (text === null) add('high', 'patch-missing', `补丁文件 ${patch} 不存在`);
    else if (!text.includes(`name: '${manifest.name}'`) && !text.includes(`name: "${manifest.name}"`) && !text.includes(`name: ${manifest.name}\n`)) {
      add('medium', 'patch-name', `补丁中没有挂载本包（name: '${manifest.name}'）`);
    }
  }
  let entry = manifest.main ? resolve(dir, manifest.main) : undefined;
  if (manifest.exports != null) {
    // 由 Node 解析包的自引用，遵循 import/node/default、嵌套条件与声明顺序；只解析，不加载插件。
    const result = spawnSync(process.execPath, ['--experimental-import-meta-resolve', '--input-type=module', '--eval',
      "import { fileURLToPath } from 'node:url'; process.stdout.write(fileURLToPath(import.meta.resolve(process.argv[1], process.argv[2])));",
      manifest.name ?? '', pathToFileURL(resolve(dir, 'package.json')).href], { encoding: 'utf8' });
    entry = result.status === 0 ? result.stdout : undefined;
    if (!entry) add('high', 'entry-resolve', `无法解析 exports 入口：${String(result.stderr || result.error).trim().slice(0, 300)}`);
  }
  if (!entry || !existsSync(entry)) add('high', 'entry-missing', `入口 ${entry ?? '(未解析或未声明)'} 不存在`);
  else {
    try { execFileSync(process.execPath, ['--check', entry], { stdio: 'pipe' }); }
    catch (error) { add('high', 'syntax', `入口语法错误：${String(error.stderr).trim().split('\n').slice(0, 3).join(' ')}`); }
  }
  const w = manifest.wanwu ?? {};
  for (const field of ['title', 'description', 'category', 'publisher']) {
    if (!w[field]) add('medium', 'wanwu-meta', `缺少 wanwu.${field}（审核页与市场展示需要）`);
  }
  if (w.publisher && !['platform', 'third-party'].includes(w.publisher.type)) add('low', 'publisher-type', 'wanwu.publisher.type 应为 platform 或 third-party');
  for (const lang of ['zh', 'en']) {
    const file = join(dir, 'locale', `${lang}.json`);
    if (!existsSync(file)) add('low', 'locale', `缺少 locale/${lang}.json（插件管理页显示标题与描述）`);
  }

  // L1 构建清单 + L2 客户端产物静态扫描：清单必须存在且与声明一致；字面量槽位与清单/声明比对。
  const client = checkSlotArtifacts(dir, manifest);
  findings.push(...client.findings);

  // 发布内容：与 npm publish 实际打包的文件一致
  try {
    const [packed] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }));
    const files = packed.files.map(file => file.path);
    const suspicious = files.filter(path => /(^|\/)(\.env|\.npmrc|node_modules\/|test\/|.*\.map$|.*\.pem$|.*\.key$)/.test(path));
    if (suspicious.length) add('high', 'packed-files', `发布内容含不应发布的文件：${suspicious.join('、')}`);
    if (client.present && !files.includes(CLIENT_MANIFEST_FILENAME)) add('medium', 'client-manifest-unpacked', `${CLIENT_MANIFEST_FILENAME} 不在 npm 发布文件的 files 列表里，平台发布扫描将读不到构建清单`);
    return { blocked: findings.some(row => BLOCKING.includes(row.severity)), findings, files, manifest };
  } catch (error) {
    add('high', 'pack', `npm pack --dry-run 失败：${String(error.stderr ?? error.message).trim().slice(0, 200)}`);
    return { blocked: findings.some(row => BLOCKING.includes(row.severity)), findings, files: [], manifest };
  }
}
