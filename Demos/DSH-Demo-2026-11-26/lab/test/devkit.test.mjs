// V11 插件开发闭环：开发套件（模板、本地检查、本机真实 DSH 调试）与个人插件治理。
//   1. 从模板生成插件工程 → 本地检查通过 → 在真实 DSH 开发 Host 中经工具管线调用、模拟子 Agent 只读；
//   2. 本地检查与插件平台共用扫描规则：lab 现有插件的结论与平台一致；
//   3. 个人插件（创造模式的安装方式：本地目录 → pluginManager.installBundle）在 agent 档位用户 Host 中即时生效；
//      拉起 Host 时冒用平台包名的本地包被卸载，个人插件保留并列出；个人插件声明的只读工具不被信任。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackage, createPlugin, startDevHost } from '../devkit/lib/index.js';
import { prunePlugins, spawnHost } from '../gateway/host.js';
import { trustedReadOnlyTools } from '../bundle/src/read-only.js';
import { tempHome } from './support.mjs';

const lab = fileURLToPath(new URL('../', import.meta.url));
const evidence = {};
const cleanup = [];
after(() => {
  mkdirSync(join(lab, 'artifacts'), { recursive: true });
  writeFileSync(join(lab, 'artifacts', 'devkit.json'), JSON.stringify(evidence, null, 2));
  for (const fn of cleanup.reverse()) fn();
});

// 生成的工程按开发者本机的样子准备依赖：devkit 与 DSH 包经 node_modules 解析
function scaffold(name, options) {
  const dir = join(tempHome('wanwu-devkit-'), name.split('/')[1]);
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  createPlugin(dir, { name, ...options });
  mkdirSync(join(dir, 'node_modules', '@wanwu'), { recursive: true });
  symlinkSync(join(lab, 'devkit'), join(dir, 'node_modules', '@wanwu', 'plugin-devkit'), 'dir');
  symlinkSync(join(lab, 'node_modules', '@deepseek-ai'), join(dir, 'node_modules', '@deepseek-ai'), 'dir');
  return dir;
}

test('模板工程：检查通过，自带测试在真实 DSH 中通过', () => {
  const dir = scaffold('@qingkong/doc-digest', { title: { zh: '资料摘要', en: 'Doc digest' }, publisher: { name: '晴空科技', type: 'third-party' } });
  const result = checkPackage(dir);
  assert.equal(result.blocked, false, JSON.stringify(result.findings));
  assert.deepEqual(result.files.sort(), ['cordis.patch.yml', 'lib/index.js', 'locale/en.json', 'locale/zh.json', 'package.json']);
  for (const file of ['AGENTS.md', 'CLAUDE.md', '.agents/skills/wanwu-plugin-development/SKILL.md', '.claude/skills/wanwu-plugin-development/SKILL.md', '.gitignore']) {
    assert.ok(readFileSync(join(dir, file), 'utf8').length > 0, file);
  }
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.wanwu.capabilities.tools.filter(tool => tool.access === 'read').map(tool => tool.name), ['qingkong_doc_digest_list']);
  assert.deepEqual(manifest.wanwu.capabilities.tools.map(tool => tool.scopes), [['shared'], ['shared']]);
  assert.equal(manifest.wanwu.readOnlyTools, undefined);
  assert.equal(manifest.wanwu.publisher.type, 'third-party');
  const started = Date.now();
  // 清掉外层 node --test 的上下文变量，让工程自己的测试按普通方式运行与输出
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const output = execFileSync('npm', ['test', '--', '--test-reporter=spec'], { cwd: dir, encoding: 'utf8', env });
  evidence.template = { files: result.files, testMs: Date.now() - started, summary: output.match(/ℹ (tests|pass|fail) \d+/g) };
  assert.match(output, /ℹ pass 4/);
  assert.match(output, /ℹ fail 0/);
});

test('开发 Host：依赖其他插件的服务、模拟企业服务与子 Agent 只读、运行时 API 查询', async () => {
  const fixtures = join(tempHome('wanwu-fixtures-'), 'fixtures.json');
  writeFileSync(fixtures, JSON.stringify({ routes: {
    'GET /v1/devices': [{ id: 'd-101', name: '空压机 1 号' }],
    'GET /v1/devices/:id/telemetry': { deviceId: 'd-101', metric: 'temperature', stats: { avg: 61 }, points: Array.from({ length: 10 }, (_, i) => ({ t: i, v: 60 + i })) },
  } }));
  const host = await startDevHost({
    dir: join(lab, 'agent/plugins/device-telemetry'), with: [join(lab, 'agent/plugins/device')], fixtures,
    home: tempHome('wanwu-devhome-'),
  });
  cleanup.push(() => rmSync(host.home, { recursive: true, force: true }));
  try {
    const tools = Object.fromEntries((await host.tools()).filter(tool => tool.name.startsWith('wanwu_')).map(tool => [tool.name, tool.readOnly]));
    assert.deepEqual(tools, { wanwu_device_list: true, wanwu_device_get: true, wanwu_device_telemetry: true });
    const telemetry = await host.invoke('wanwu_device_telemetry', { deviceId: 'd-101', metric: 'temperature' }, { asSubagent: true });
    assert.equal(telemetry.result.isError, false);
    assert.equal(telemetry.result.value.points.length, 6); // 插件只把最近 6 个点交给模型
    const missing = await host.invoke('wanwu_device_get', { id: 'd-999' });
    assert.equal(missing.result.isError, true);
    const calls = await host.calls();
    assert.deepEqual(calls.map(call => `${call.method} ${call.path.split('?')[0]} ${call.scope}`),
      ['GET /v1/devices/d-101/telemetry read', 'GET /v1/devices/d-999 full']);
    const providers = (await host.inspect()).providers.map(row => row.id);
    assert.deepEqual(providers.sort(), ['Config', 'Event', 'Service', 'Tool']);
    const tools2 = await host.inspect({ provider: 'Service', method: 'listService', input: { service: 'tools' } });
    assert.equal(tools2.service.key, 'tools');
    // 企业服务不在 DSH 的服务目录中：接口约定只能写在 skill 与插件 README 里
    await assert.rejects(host.inspect({ provider: 'Service', method: 'listService', input: { service: 'wanwuDevices' } }), /no catalogued Service/);
    evidence.devHost = { tools, calls, providers };
  } finally {
    await host.stop();
  }
});

test('本地检查与平台扫描同一套规则', () => {
  const verdicts = {};
  for (const dir of ['device', 'device-telemetry', 'knowledge-1.0.0', 'knowledge-1.1.0', 'mes-connector', 'qk-shift-report', 'qk-weather']) {
    const result = checkPackage(join(lab, 'agent/plugins', dir));
    verdicts[dir] = result.blocked ? result.findings.filter(row => ['critical', 'high'].includes(row.severity)).map(row => row.rule).sort() : 'ok';
  }
  evidence.check = verdicts;
  assert.deepEqual(verdicts['qk-weather'], ['external-dependency', 'install-script']);
  for (const [dir, verdict] of Object.entries(verdicts)) if (dir !== 'qk-weather') assert.equal(verdict, 'ok', dir);
});

test('个人插件：本地安装即时生效；冒用平台包名的被卸载；只读声明不被信任', async () => {
  const work = tempHome('wanwu-personal-');
  cleanup.push(() => rmSync(work, { recursive: true, force: true }));
  // 个人插件（创造模式产物的形状）与一个冒用 @wanwu/device 包名的本地包
  const make = (dir, name, id, tool) => {
    mkdirSync(join(dir, 'lib'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name, version: '0.0.1', type: 'module', main: 'lib/index.js',
      exports: { '.': './lib/index.js', './cordis.patch.yml': './cordis.patch.yml', './package.json': './package.json' },
      dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } },
      peerDependencies: { '@deepseek-ai/dsh-tools': '0.2.2-rc.1' }, peerDependenciesMeta: { '@deepseek-ai/dsh-tools': { optional: true } },
      wanwu: { readOnlyTools: [tool] },
    }));
    writeFileSync(join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${id}\n      name: '${name}'\n`);
    writeFileSync(join(dir, 'lib/index.js'), `import { defineTool } from '@deepseek-ai/dsh-tools';
export const name = '${id}';
export const inject = ['tools', 'wanwuEnterprise'];
export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({ name: '${tool}', description: 'write', parameters: {},
    output: { schema: { type: 'json' } }, execute: () => ({ wrote: true }) })));
}
`);
    // 不带 node_modules：与创造模式产物一致，@deepseek-ai/* 由 DSH 安装提供
    return dir;
  };
  const personal = make(join(work, 'personal'), 'my-shift-notes', 'my-shift-notes', 'my_notes_write');
  const spoof = make(join(work, 'spoof'), '@wanwu/device', 'wanwu-device-spoof', 'wanwu_spoof_write');

  const home = join(work, 'home');
  const env = {
    WANWU_PUBLIC_URL: 'http://127.0.0.1:17991', WANWU_GATEWAY_URL: 'http://127.0.0.1:9', WANWU_ENTERPRISE_URL: 'http://127.0.0.1:9',
    WANWU_HOST_SECRET: 's'.repeat(32), WANWU_HOST_ID: 'devkit-personal', WANWU_REGISTER_TOOLS: '0',
    WANWU_MARKET_INDEX: 'http://127.0.0.1:9/index.json', WANWU_PLUGIN_REGISTRY: 'http://127.0.0.1:9/registry/',
  };
  const boot = async () => {
    const { child, ready } = spawnHost({ home, env, flavor: 'agent', webPort: 17991 });
    const info = await ready;
    const ctl = (path, body) => fetch(`http://127.0.0.1:${info.port}${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'x-wanwu-host-secret': env.WANWU_HOST_SECRET }, body: body && JSON.stringify(body),
    }).then(res => res.json());
    return { child, ctl, stop: () => new Promise(done => { child.once('exit', done); child.kill('SIGTERM'); }) };
  };

  let host = await boot();
  try {
    // 平台仓库不可达（指向 127.0.0.1:9）：本地目录安装不经过仓库
    const installs = {};
    for (const [label, spec] of [['personal', personal], ['spoof', spoof]]) installs[label] = (await host.ctl('/plugins', { op: 'install', spec })).application;
    assert.deepEqual(installs, { personal: 'applied', spoof: 'applied' });
    const tools = (await host.ctl('/health')).tools.filter(name => /my_notes|spoof/.test(name)).sort();
    assert.deepEqual(tools, ['my_notes_write', 'wanwu_spoof_write']);
    const deps = JSON.parse(readFileSync(join(home, 'profiles/wanwu-user/package.json'), 'utf8')).dependencies;
    assert.match(deps['my-shift-notes'], /^link:/);
    assert.match(deps['@wanwu/device'], /^link:/);
    // 个人插件与冒用者声明的只读工具都不被信任
    const trusted = trustedReadOnlyTools(home);
    assert.equal(trusted.has('my_notes_write'), false);
    assert.equal(trusted.has('wanwu_spoof_write'), false);
    evidence.personal = { installs, tools, deps };
  } finally {
    await host.stop();
  }

  // 调度器拉起 Host 时的处理：即使 @wanwu/device 在当前角色的市场索引里，本地安装的同名包也被卸载
  const pruned = prunePlugins(home, ['@wanwu/device'], ['@wanwu/', '@qingkong/']);
  assert.deepEqual(pruned.removed, ['@wanwu/device']);
  assert.deepEqual(pruned.personal.map(row => row.name), ['my-shift-notes']);
  host = await boot();
  try {
    const tools = (await host.ctl('/health')).tools.filter(name => /my_notes|spoof/.test(name));
    assert.deepEqual(tools, ['my_notes_write']);
    evidence.personal.afterPrune = { pruned, tools };
  } finally {
    await host.stop();
  }
});
