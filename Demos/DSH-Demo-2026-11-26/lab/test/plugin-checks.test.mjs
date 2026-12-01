import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackage, scanManifest } from '../devkit/lib/scan.js';
import { createPlugin } from '../devkit/lib/index.js';
import { BUILTIN_READ_ONLY, BUNDLE_READ_ONLY, trustedReadOnlyTools } from '../bundle/src/read-only.js';
import { start, stop, tempHome } from './support.mjs';

const cli = fileURLToPath(new URL('../devkit/bin/wanwu-plugin.mjs', import.meta.url));
function fixture(t) {
  const dir = tempHome('wanwu-plugin-check-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  createPlugin(dir, { name: '@wanwu/check-fixture' });
  return { dir, manifest: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) };
}

test('入口按 Node import 条件解析，不执行插件代码', async t => {
  for (const [label, exports] of Object.entries({
    '根字符串': './lib/index.js',
    '根条件': { types: './lib/index.d.ts', default: './lib/index.js' },
    '条件对象': { '.': { types: './lib/index.d.ts', require: './missing.cjs', import: './lib/index.js' } },
    '嵌套条件': { '.': { node: { import: './lib/index.js', default: './missing.js' } } },
    '条件按声明顺序': { '.': { default: './lib/index.js', import: './missing.js' } },
    '数组回退': { '.': [null, './lib/index.js'] },
  })) {
    await t.test(label, t => {
      const { dir, manifest } = fixture(t);
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...manifest, main: './missing.js', exports }));
      const marker = join(dir, 'executed');
      writeFileSync(join(dir, 'lib/index.js'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed');`);
      const result = checkPackage(dir);
      assert.equal(result.blocked, false, JSON.stringify(result.findings));
      assert.equal(existsSync(marker), false);
    });
  }
});

test('缺失、封闭和无效的导出均阻止通过，不回退到 main', async t => {
  for (const exports of [{ '.': './missing.js' }, { '.': null }, { './other': './lib/index.js' }, { '.': '../outside.js' }]) {
    await t.test(JSON.stringify(exports), t => {
      const { dir, manifest } = fixture(t);
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...manifest, exports }));
      const result = checkPackage(dir);
      assert.equal(result.blocked, true);
      assert.ok(result.findings.some(row => row.severity === 'high' && row.rule.startsWith('entry-')));
    });
  }
});

test('无 exports 仍检查 main，并识别条件入口的语法错误', t => {
  const { dir, manifest } = fixture(t);
  delete manifest.exports;
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  assert.equal(checkPackage(dir).blocked, false);
  manifest.exports = { '.': { default: './lib/index.js' } };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'lib/index.js'), 'export const = ;');
  assert.ok(checkPackage(dir).findings.some(row => row.rule === 'syntax' && row.severity === 'high'));
});

test('npm pack 失败使 check 和 pack 退出失败，不继续实际打包', t => {
  const { dir } = fixture(t);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const calls = join(dir, 'npm-calls.jsonl');
  writeFileSync(join(bin, 'npm'), `#!${process.execPath}\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nconsole.error('fixture: cannot pack');\nprocess.exit(1);\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const checked = spawnSync(process.execPath, [cli, 'check', dir, '--json'], { env, encoding: 'utf8' });
  assert.equal(checked.status, 1);
  const result = JSON.parse(checked.stdout);
  assert.equal(result.blocked, true);
  assert.ok(result.findings.some(row => row.rule === 'pack' && row.severity === 'high'));
  assert.deepEqual(result.files, []);
  const packed = spawnSync(process.execPath, [cli, 'pack', dir], { env, encoding: 'utf8' });
  assert.equal(packed.status, 1);
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse),
    Array.from({ length: 2 }, () => ['pack', '--dry-run', '--json', '--ignore-scripts']));
});

test('DSH 对等依赖必须明确 optional: true；普通外部 peer 保持中危', t => {
  const { manifest } = fixture(t);
  manifest.peerDependencies = { '@deepseek-ai/dsh-tools': '*' };
  for (const optional of [undefined, false, 'true']) {
    manifest.peerDependenciesMeta = optional === undefined ? {} : { '@deepseek-ai/dsh-tools': { optional } };
    const result = scanManifest(manifest);
    assert.equal(result.blocked, true);
    assert.ok(result.findings.some(row => row.rule === 'dsh-peer-required' && row.severity === 'high'));
  }
  manifest.peerDependenciesMeta = { '@deepseek-ai/dsh-tools': { optional: true } };
  assert.equal(scanManifest(manifest).blocked, false);
  manifest.peerDependencies.external = '*';
  assert.equal(scanManifest(manifest).blocked, false);
  assert.ok(scanManifest(manifest).findings.some(row => row.rule === 'peer-dependency' && row.severity === 'medium'));
});

test('子 Agent 只采信平台批准且与实际安装版本一致的工具声明', t => {
  const home = tempHome('wanwu-plugin-trust-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profile = join(home, 'profiles', 'wanwu-user');
  const dependencies = {};
  const approved = {};
  for (const [pkg, spec, installedName, version, allowedVersion] of [
    ['@wanwu/good', '1.0.0', '@wanwu/good', '1.0.0', '1.0.0'],
    ['private-plugin', '1.0.0', 'private-plugin', '1.0.0', null],
    ['@wanwu/unapproved', '1.0.0', '@wanwu/unapproved', '1.0.0', null],
    ['@wanwu/wrong-version', '2.0.0', '@wanwu/wrong-version', '2.0.0', '1.0.0'],
    ['@wanwu/local', 'link:/tmp/local', '@wanwu/local', '1.0.0', '1.0.0'],
    ['@wanwu/range', '^1.0.0', '@wanwu/range', '1.0.0', '1.0.0'],
    ['@wanwu/mismatch', '1.0.0', '@wanwu/mismatch', '2.0.0', '2.0.0'],
    ['@wanwu/renamed', '1.0.0', 'private-plugin', '1.0.0', '1.0.0'],
  ]) {
    dependencies[pkg] = spec;
    const dir = join(profile, 'node_modules', pkg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: installedName, version, wanwu: { readOnlyTools: [`${pkg}_read`, `${pkg}_write`] } }));
    if (allowedVersion) approved[pkg] = { [allowedVersion]: [`${pkg}_read`] };
  }
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies }));
  assert.deepEqual([...trustedReadOnlyTools(home)], [...BUILTIN_READ_ONLY, ...BUNDLE_READ_ONLY]);
  assert.deepEqual([...trustedReadOnlyTools(home, approved)], [...BUILTIN_READ_ONLY, ...BUNDLE_READ_ONLY, '@wanwu/good_read']);
  // 其他 profile 不能借已批准包的名字给当前 Host 扩大清单。
  const other = join(home, 'profiles', 'unused');
  mkdirSync(join(other, 'node_modules', '@wanwu/other'), { recursive: true });
  writeFileSync(join(other, 'package.json'), JSON.stringify({ dependencies: { '@wanwu/other': '1.0.0' } }));
  writeFileSync(join(other, 'node_modules', '@wanwu/other/package.json'), JSON.stringify({ name: '@wanwu/other', version: '1.0.0', wanwu: { readOnlyTools: ['other_read'] } }));
  approved['@wanwu/other'] = { '1.0.0': ['other_read'] };
  assert.equal(trustedReadOnlyTools(home, approved).has('other_read'), false);
});

test('真实插件平台按租户、角色和审核版本生成只读清单，阻止非可选 DSH peer 审核', async t => {
  const { manifest } = fixture(t);
  const versions = Object.fromEntries(['1.0.0', '2.0.0', '3.0.0'].map(version => [version, {
    ...manifest, version,
    wanwu: {
      ...manifest.wanwu,
      capabilities: {
        ...manifest.wanwu.capabilities,
        tools: [{ name: `read_v${version[0]}`, access: 'read', title: { zh: '只读' }, scopes: ['shared'] }],
      },
    },
    ...(version === '3.0.0' ? { peerDependencies: { '@deepseek-ai/dsh-tools': '*' }, peerDependenciesMeta: {} } : {}),
  }]));
  const registry = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.startsWith('/-/v1/search')
      ? { objects: [{ package: { name: manifest.name } }] } : { name: manifest.name, versions }));
  });
  await new Promise(resolve => registry.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => registry.close(resolve)));
  const platform = start('platform/plugins.js', 'PLUGINS_READY', {
    REGISTRY_URL: `http://127.0.0.1:${registry.address().port}`, PUBLIC_URL: 'http://plugins.test',
    PLATFORM_KEY: 'test-platform', REGISTRY_KEY: 'test-registry', PLUGINS_PORT: '0', BIND_HOST: '127.0.0.1',
  });
  t.after(() => stop(platform.child));
  const { port } = await platform.ready;
  const api = (path, method = 'GET', body) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'x-platform-key': 'test-platform', 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const policy = async (tenant = 'tenant-a', role = 'editor') => (await (await api(`/index/${tenant}/${role}.json`)).json()).metadata.wanwuReadOnlyPlugins;
  assert.deepEqual(await policy(), {});
  assert.equal((await api('/api/review', 'POST', { name: manifest.name, version: '1.0.0', decision: 'approved' })).status, 200);
  assert.deepEqual(await policy(), {});
  assert.equal((await api('/api/tenants/tenant-a/plugins', 'PUT', { plugins: { [manifest.name]: ['editor'] } })).status, 200);
  assert.deepEqual(await policy(), { [manifest.name]: { '1.0.0': ['read_v1'] } });
  assert.deepEqual(await policy('tenant-a', 'viewer'), {});
  assert.deepEqual(await policy('tenant-b'), {});
  const denied = await api('/api/review', 'POST', { name: manifest.name, version: '3.0.0', decision: 'approved' });
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).code, 'SCAN_BLOCKED');
  assert.equal((await api('/api/review', 'POST', { name: manifest.name, version: '1.0.0', decision: 'rejected' })).status, 200);
  assert.deepEqual(await policy(), {});
});
