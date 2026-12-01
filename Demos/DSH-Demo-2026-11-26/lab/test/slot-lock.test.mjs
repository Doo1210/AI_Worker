// 页面槽位链路：L1 构建清单、L2 静态扫描与 L3 运行时锁调研结论。
// 覆盖：清单缺失、槽位不一致、多注册、动态拼接、resource-board 样例、L3 结论。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLIENT_MANIFEST_FILENAME,
  checkSlotArtifacts,
  normalizeClientManifest,
  readClientManifest,
  scanClientSlots,
} from '../devkit/lib/client-manifest.js';
import { checkSlotDeclarations, checkSlotLock, checkSlotSource, L3_RUNTIME_LOCK } from '../platform/slot-check.js';

const lab = fileURLToPath(new URL('../', import.meta.url));

const manifestWith = (pages = [], mounts = []) => ({
  name: '@wanwu/slot-fixture',
  version: '0.1.0',
  exports: { '.': './lib/index.js', './client': './lib/client.js' },
  dsh: { client: { platform: 'web' } },
  wanwu: { capabilities: { pages, mounts } },
});

test('L1 清单缺失：声明了页面但没有 wanwu.client.json，阻断并给出范围', () => {
  const manifest = manifestWith([{ id: 'board', slot: 'main', title: { zh: '看板' } }]);
  const result = checkSlotDeclarations(manifest, null);
  assert.equal(result.blocked, true);
  const finding = result.findings.find(row => row.rule === 'client-manifest-missing');
  assert.ok(finding);
  assert.equal(finding.severity, 'high');
  assert.equal(finding.scope, 'declaration');
  assert.equal(finding.path, CLIENT_MANIFEST_FILENAME);
});

test('L1 槽位不一致：声明 main、清单注册 navigation，阻断并带声明范围', () => {
  const manifest = manifestWith([{ id: 'board', slot: 'main', title: { zh: '看板' } }]);
  const result = checkSlotDeclarations(manifest, { schemaVersion: 1, slots: [{ name: 'navigation', id: 'board' }], routes: [] });
  assert.equal(result.blocked, true);
  const finding = result.findings.find(row => row.rule === 'slot-mismatch');
  assert.ok(finding, JSON.stringify(result.findings));
  assert.equal(finding.severity, 'high');
  assert.equal(finding.scope, 'pages');
  assert.equal(finding.index, 0);
  assert.equal(finding.path, 'wanwu.capabilities.pages[0]');
  assert.deepEqual(finding.range, { source: 'wanwu.capabilities.pages[0]' });
});

test('L1 多出：客户端清单注册了能力声明之外的槽位，阻断', () => {
  const manifest = manifestWith([{ id: 'board', slot: 'main', title: { zh: '看板' } }]);
  const result = checkSlotDeclarations(manifest, {
    schemaVersion: 1,
    slots: [
      { name: 'main', id: 'board' },
      { name: 'sidebar.panellist', id: 'extra' },
    ],
    routes: [],
  });
  assert.equal(result.blocked, true);
  const finding = result.findings.find(row => row.rule === 'slot-undeclared');
  assert.ok(finding, JSON.stringify(result.findings));
  assert.equal(finding.severity, 'high');
  assert.equal(finding.scope, 'client');
  assert.match(finding.path, /^wanwu\.client\.json\.slots\[\d+\]$/);
});

test('L1 mounts：企业平台挂载入口与客户端清单槽位不一致也阻断', () => {
  const manifest = manifestWith([], [{ id: 'notice-center', slot: 'toolbar', surface: 'portal', title: { zh: '通知中心' } }]);
  const result = checkSlotDeclarations(manifest, { schemaVersion: 1, slots: [{ name: 'navigation', id: 'notice-center' }], routes: [] });
  assert.equal(result.blocked, true);
  const finding = result.findings.find(row => row.rule === 'slot-mismatch' && row.scope === 'mounts');
  assert.ok(finding, JSON.stringify(result.findings));
  assert.equal(finding.path, 'wanwu.capabilities.mounts[0]');
  assert.equal(finding.severity, 'high');
});

test('L2 多注册：客户端产物字面量注册清单外槽位，high 阻断并带行号范围', () => {
  const manifest = manifestWith([{ id: 'board', slot: 'main', title: { zh: '看板' } }]);
  const client = { schemaVersion: 1, slots: [{ name: 'main', id: 'board' }], routes: [] };
  const source = [
    'window.__ModuleLoader__.load({ id: "@wanwu/slot-fixture", factory: require => ({',
    "  inject: ['slots'],",
    '  apply(ctx) {',
    "    ctx.slots.register({ name: 'main', key: 'board' }, () => null);",
    "    ctx.slots.register({ name: 'navigation', key: 'board' }, () => null);",
    '  }',
    '}) });',
  ].join('\n');
  const result = checkSlotSource(manifest, client, source, { file: 'lib/client.js' });
  assert.equal(result.blocked, true);
  const finding = result.findings.find(row => row.rule === 'client-slot-undeclared');
  assert.ok(finding, JSON.stringify(result.findings));
  assert.equal(finding.severity, 'high');
  assert.equal(finding.path, 'lib/client.js:5');
  assert.deepEqual(finding.range.start, { line: 5, column: 9 });
  assert.ok(finding.range.end.line >= finding.range.start.line);
});

test('L2 动态拼接：只产生审核提示，不阻断；证明需要 L3 Runtime 才能拦住', () => {
  const manifest = manifestWith([{ id: 'board', slot: 'main', title: { zh: '看板' } }]);
  const client = { schemaVersion: 1, slots: [{ name: 'main', id: 'board' }], routes: [] };
  const source = [
    "const suffix = 'igation';",
    "const slot = 'nav' + suffix;",
    "ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: 'board' }, () => null));",
  ].join('\n');
  const result = checkSlotSource(manifest, client, source, { file: 'lib/client.js' });
  assert.equal(result.blocked, false, JSON.stringify(result.findings));
  assert.ok(result.findings.some(row => row.rule === 'client-slot-dynamic' && row.severity === 'medium'));
  assert.ok(result.findings.some(row => row.rule === 'client-inject-dynamic' && row.severity === 'low'));
  assert.ok(result.findings.every(row => !['critical', 'high'].includes(row.severity)));
});

test('resource-board 样例：wanwu.client.json 与客户端产物、页面声明一致', () => {
  const dir = join(lab, 'plugins', 'resource-board');
  const read = readClientManifest(dir);
  assert.equal(read.present, true);
  assert.deepEqual(read.manifest, {
    schemaVersion: 1,
    slots: [
      { name: 'main', id: 'wanwu-resource-board' },
      { name: 'sidebar.panellist', id: 'wanwu-resource-board' },
    ],
    routes: [],
  });
  const manifest = manifestWith([
    { id: 'wanwu-resource-board', slot: 'main', title: { zh: '企业资源看板' } },
    { id: 'wanwu-resource-board', slot: 'sidebar.panellist', title: { zh: '企业资源看板' } },
  ]);
  const source = readFileSync(join(dir, 'lib', 'client.js'), 'utf8');
  const result = checkSlotLock({ manifest, clientManifest: read.manifest, clientSources: [{ file: 'lib/client.js', text: source }] });
  assert.equal(result.blocked, false, JSON.stringify(result.findings));
  const artifacts = checkSlotArtifacts(dir, manifest);
  assert.equal(artifacts.blocked, false, JSON.stringify(artifacts.findings));
  assert.equal(artifacts.present, true);
});

test('normalizeClientManifest：结构错误给出明确错误码', () => {
  assert.throws(() => normalizeClientManifest({ slots: 'main' }), error => error.code === 'client-manifest-slots');
  assert.throws(() => normalizeClientManifest({ slots: [{ name: 'main' }] }), error => error.code === 'client-manifest-slot-id');
  assert.deepEqual(normalizeClientManifest({ slots: [{ name: ' main ', id: ' board ' }], routes: ['/board'] }), {
    schemaVersion: 1,
    slots: [{ name: 'main', id: 'board' }],
    routes: ['/board'],
  });
});

test('L2 扫描器只抓 slots.register / slots.inject 调用点', () => {
  const scan = scanClientSlots("ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', id: 'board' }, () => null));", { file: 'client.js' });
  assert.equal(scan.injections.length, 1);
  assert.equal(scan.registrations.length, 1);
  assert.equal(scan.registrations[0].slot, 'main');
  assert.deepEqual(scan.registrations[0].ids, ['board']);
  assert.equal(scan.registrations[0].slotDynamic, false);
});

test('L3 结论：DSH 客户端 slot API 没有允许清单扩展点，未实现运行时锁', () => {
  assert.equal(L3_RUNTIME_LOCK.implemented, false);
  assert.equal(L3_RUNTIME_LOCK.status, 'blocked');
  assert.ok(L3_RUNTIME_LOCK.blockers.length >= 2);
  assert.ok(L3_RUNTIME_LOCK.requiredDshChanges.length >= 3);
  assert.ok(L3_RUNTIME_LOCK.residualRisks.length >= 2);

  // 用 lab 里实际安装的 renderer 复核调研结论：register 只有 (options, component)，没有 allowedSlots 等参数。
  const pnpm = join(lab, 'node_modules', '.pnpm');
  assert.ok(existsSync(pnpm), '缺少 lab/node_modules/.pnpm');
  const dir = readdirSync(pnpm).find(name => name.startsWith('@deepseek-ai+dsh-client-ui-renderer@'));
  assert.ok(dir, '缺少 @deepseek-ai/dsh-client-ui-renderer 依赖');
  const source = readFileSync(join(pnpm, dir, 'node_modules', '@deepseek-ai', 'dsh-client-ui-renderer', 'lib', 'client.js'), 'utf8');
  assert.match(source, /SlotRegistry\.prototype\.register = function register\(rawOptions, component\)/);
  assert.doesNotMatch(source, /allowedSlots|allowed_slots|slotAllowlist/);
  assert.match(L3_RUNTIME_LOCK.inspected.join('\n'), /0\.2\.2-rc\.5/);
});
