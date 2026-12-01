// 插件工具作用域：纯函数 + 两条集成路径（平台市场索引、Host 按实际安装解析）。
// 重点验证：scopes 解析（含历史包 shared 兼容）、会话允许清单、无 capability 只给 shared、
// 多个 capability 匹配，以及「别的能力（如周报）的工具不会出现在造价会话」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  allowedToolNames, capabilityVariants, matchesCapability, normalizeScopes, normalizeToolScopeMap,
  resolveInstalledToolScopes, toolScopeDenialReason, toolScopesOf,
} from '../bundle/src/tool-scope.js';
import { call } from '../enterprise/http.js';
import { start, startStack, stop, tempHome } from './support.mjs';

const tools = (...rows) => ({ wanwu: { capabilities: { tools: rows } } });

test('scopes 解析：shared/多 capability 保留，缺省与非法值按 shared 兼容，空名跳过', () => {
  assert.deepEqual(normalizeScopes(['shared']), ['shared']);
  assert.deepEqual(normalizeScopes(['capability:cap-workbench-cost', 'shared', 'capability:cap-workbench-cost']),
    ['capability:cap-workbench-cost', 'shared']);
  assert.deepEqual(normalizeScopes(undefined), ['shared']);
  assert.deepEqual(normalizeScopes([]), ['shared']);
  assert.deepEqual(normalizeScopes(['bad', 'capability:', 42]), ['shared']);

  const scopes = toolScopesOf(tools(
    { name: 'wanwu_knowledge_search', access: 'read', scopes: ['shared'] },
    { name: 'wanwu_cost_add_entry', access: 'write', scopes: ['capability:cap-workbench-cost'] },
    { name: 'wanwu_project_tasks', access: 'read', scopes: ['capability:cap-workbench-cost', 'capability:cap-workbench-project'] },
    { name: 'wanwu_legacy_tool', access: 'read' },
    { name: '', access: 'read', scopes: ['shared'] },
  ));
  assert.deepEqual(scopes, {
    wanwu_knowledge_search: ['shared'],
    wanwu_cost_add_entry: ['capability:cap-workbench-cost'],
    wanwu_project_tasks: ['capability:cap-workbench-cost', 'capability:cap-workbench-project'],
    wanwu_legacy_tool: ['shared'],
  });
});

test('历史包：没有 capabilities.tools 时退回 readOnlyTools 按 shared；有 capabilities.tools 时不再读旧字段', () => {
  assert.deepEqual(toolScopesOf({ wanwu: { readOnlyTools: ['old_read', 'old_read_2'] } }),
    { old_read: ['shared'], old_read_2: ['shared'] });
  assert.deepEqual(toolScopesOf({}), {});
  assert.deepEqual(toolScopesOf({ wanwu: { readOnlyTools: ['old_read'], capabilities: { tools: [] } } }), {});
});

test('快照规范化：丢弃错误形状，版本与工具按对象归一化', () => {
  assert.deepEqual(normalizeToolScopeMap(null), {});
  assert.deepEqual(normalizeToolScopeMap([]), {});
  assert.deepEqual(normalizeToolScopeMap({
    '@wanwu/cost': {
      '0.1.0': { wanwu_cost_projects: ['capability:cap-workbench-cost'], bad: ['nonsense'] },
      broken: null,
    },
    'plain': ['not-an-object'],
  }), {
    '@wanwu/cost': { '0.1.0': { wanwu_cost_projects: ['capability:cap-workbench-cost'], bad: ['shared'] } },
  });
});

test('允许清单：无 capability 只给 shared + 内置工具', () => {
  const pluginToolScopes = new Map([
    ['wanwu_knowledge_search', ['shared']],
    ['wanwu_cost_projects', ['capability:cap-workbench-cost']],
    ['qingkong_shift_report', ['capability:cap-workbench-report']],
  ]);
  assert.deepEqual(allowedToolNames({ builtin: ['read', 'bash'], pluginToolScopes }),
    ['bash', 'read', 'wanwu_knowledge_search']);
  assert.deepEqual(allowedToolNames({ builtin: ['read'], pluginToolScopes, capabilityId: 'cap-workbench-unknown' }),
    ['read', 'wanwu_knowledge_search']);
});

test('允许清单：当前 capability 匹配（含 cap- 前缀归一），其他能力工具不可见', () => {
  const pluginToolScopes = new Map([
    ['wanwu_knowledge_search', ['shared']],
    ['wanwu_cost_projects', ['capability:cap-workbench-cost']],
    ['qingkong_shift_report', ['capability:cap-workbench-report']],
    ['wanwu_project_tasks', ['capability:cap-workbench-cost', 'capability:cap-workbench-project']],
  ]);
  // 前端工作台路由 id 是短形式 workbench-cost，插件声明是 cap-workbench-cost。
  assert.deepEqual(allowedToolNames({ builtin: ['read'], pluginToolScopes, capabilityId: 'workbench-cost' }),
    ['read', 'wanwu_cost_projects', 'wanwu_knowledge_search', 'wanwu_project_tasks']);
  // 周报工具不应出现在造价会话。
  assert.equal(allowedToolNames({ builtin: [], pluginToolScopes, capabilityId: 'cap-workbench-cost' })
    .includes('qingkong_shift_report'), false);
  // 多 capability：项目工作台也能看到同一工具。
  assert.ok(allowedToolNames({ builtin: [], pluginToolScopes, capabilityId: 'workbench-project' }).includes('wanwu_project_tasks'));
  assert.ok(allowedToolNames({ builtin: [], pluginToolScopes, capabilityId: 'cap-workbench-report' }).includes('qingkong_shift_report'));
  assert.deepEqual(capabilityVariants('cap-workbench-cost'), ['cap-workbench-cost', 'workbench-cost']);
  assert.equal(matchesCapability(['capability:cap-workbench-cost'], 'workbench-cost'), true);
  assert.equal(matchesCapability(['capability:cap-workbench-report'], 'workbench-cost'), false);
});

test('执行期拒绝原因：说明工具、作用域与当前能力', () => {
  const reason = toolScopeDenialReason({ name: 'qingkong_shift_report',
    scopes: ['capability:cap-workbench-report'], capabilityId: 'workbench-cost' });
  assert.match(reason, /qingkong_shift_report/);
  assert.match(reason, /cap-workbench-report/);
  assert.match(reason, /workbench-cost/);
  assert.match(toolScopeDenialReason({ name: 'x', scopes: ['capability:cap-a'], capabilityId: undefined }), /只允许 shared/);
  assert.equal(toolScopeDenialReason({ name: 'x', scopes: ['shared'], capabilityId: undefined }), undefined);
  assert.equal(toolScopeDenialReason({ name: 'x', scopes: ['capability:cap-a'], capabilityId: 'cap-a' }), undefined);
});

test('集成：按 profile 实际安装的包名/版本解析作用域（周报工具不出现在造价会话）', t => {
  const home = tempHome('wanwu-tool-scope-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profile = join(home, 'profiles', 'wanwu-user');
  const install = (pkg, manifest, spec = manifest.version) => {
    const dir = join(profile, 'node_modules', pkg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    return spec;
  };
  const cost = { name: '@wanwu/cost', version: '0.1.0', ...tools(
    { name: 'wanwu_cost_projects', access: 'read', scopes: ['capability:cap-workbench-cost'] },
    { name: 'wanwu_cost_knowledge', access: 'read', scopes: ['shared'] },
  ) };
  const report = { name: '@qingkong/report', version: '2.0.0', ...tools(
    { name: 'qingkong_shift_report', access: 'read', scopes: ['capability:cap-workbench-report'] },
  ) };
  const personal = { name: 'personal-notes', version: '1.0.0', ...tools(
    { name: 'my_notes_write', access: 'write', scopes: ['shared'] },
  ) };
  const dependencies = {
    '@wanwu/cost': install('@wanwu/cost', cost),
    '@qingkong/report': install('@qingkong/report', report),
    'personal-notes': install('personal-notes', personal, 'link:/tmp/personal-notes'),
    // 平台快照里没有的已安装包：个人插件按自身声明；平台作用域包默认隐藏其工具。
    '@wanwu/local-platform': install('@wanwu/local-platform', { name: '@wanwu/local-platform', version: '1.0.0', ...tools(
      { name: 'wanwu_unapproved', access: 'read', scopes: ['shared'] },
    ) }, 'link:/tmp/local-platform'),
    // 实际安装版本与声明不一致：整包不采信。
    '@wanwu/wrong-version': install('@wanwu/wrong-version', { name: '@wanwu/wrong-version', version: '2.0.0', ...tools(
      { name: 'wanwu_wrong_version_tool', access: 'read', scopes: ['shared'] },
    ) }, '1.0.0'),
  };
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'wanwu-user-profile', dependencies }));
  const snapshot = {
    '@wanwu/cost': { '0.1.0': toolScopesOf(cost) },
    '@qingkong/report': { '2.0.0': toolScopesOf(report) },
    '@wanwu/wrong-version': { '1.0.0': { wanwu_wrong_version_tool: ['shared'] } },
  };
  const resolved = resolveInstalledToolScopes(home, snapshot);
  assert.deepEqual([...resolved.keys()].sort(),
    ['my_notes_write', 'qingkong_shift_report', 'wanwu_cost_knowledge', 'wanwu_cost_projects', 'wanwu_unapproved']);
  assert.deepEqual(resolved.get('qingkong_shift_report'), ['capability:cap-workbench-report']);
  assert.equal(resolved.get('wanwu_unapproved'), null, '未批准的平台包工具默认隐藏');
  assert.equal(resolved.has('wanwu_wrong_version_tool'), false);

  const costSession = allowedToolNames({ builtin: ['read'], pluginToolScopes: resolved, capabilityId: 'workbench-cost' });
  assert.ok(costSession.includes('wanwu_cost_projects'));
  assert.ok(costSession.includes('wanwu_cost_knowledge'));
  assert.ok(costSession.includes('my_notes_write'));
  assert.equal(costSession.includes('qingkong_shift_report'), false, '周报工具不应出现在造价会话');
  assert.equal(costSession.includes('wanwu_unapproved'), false);

  const plainSession = allowedToolNames({ builtin: ['read'], pluginToolScopes: resolved });
  assert.deepEqual(plainSession, ['my_notes_write', 'read', 'wanwu_cost_knowledge']);
});

test('集成：平台市场索引 metadata.wanwuToolScopes 只下发已批准且对角色启用的版本', async t => {
  const manifest = {
    name: '@wanwu/tool-scope-fixture', version: '1.0.0', type: 'module',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    engines: { dsh: '>=0.2.2-rc.1 <0.3.0' },
    ...tools(
      { name: 'wanwu_fixture_shared', access: 'read', title: { zh: '共享工具' }, scopes: ['shared'] },
      { name: 'wanwu_fixture_cost', access: 'write', title: { zh: '造价工具' }, scopes: ['capability:cap-workbench-cost'] },
      { name: 'wanwu_fixture_legacy', access: 'read', title: { zh: '历史工具' } },
    ),
  };
  const registry = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.startsWith('/-/v1/search')
      ? { objects: [{ package: { name: manifest.name } }] }
      : { name: manifest.name, versions: { '1.0.0': manifest }, time: { '1.0.0': '2026-11-23T00:00:00.000Z' } }));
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
  const scopes = async (tenant = 'tenant-a', role = 'editor') =>
    (await (await api(`/index/${tenant}/${role}.json`)).json()).metadata.wanwuToolScopes;

  assert.deepEqual(await scopes(), {});
  assert.equal((await api('/api/review', 'POST', { name: manifest.name, version: '1.0.0', decision: 'approved' })).status, 200);
  assert.deepEqual(await scopes(), {}, '仅批准、尚未对角色启用时不下发');
  assert.equal((await api('/api/tenants/tenant-a/plugins', 'PUT', { plugins: { [manifest.name]: ['editor'] } })).status, 200);
  assert.deepEqual(await scopes(), {
    [manifest.name]: {
      '1.0.0': {
        wanwu_fixture_shared: ['shared'],
        wanwu_fixture_cost: ['capability:cap-workbench-cost'],
        wanwu_fixture_legacy: ['shared'],
      },
    },
  });
  assert.deepEqual(await scopes('tenant-a', 'viewer'), {});
  assert.deepEqual(await scopes('tenant-b'), {});
});

test('集成：真实 Host 会话按 capabilityId 裁剪插件工具（周报工具不出现在造价会话）', async t => {
  const requests = [];
  const model = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message: { id: 'msg-scope', type: 'message', role: 'assistant', model: 'stub',
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
    event('message_stop', {});
    res.end();
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => model.close(resolve)));

  const plugin = tempHome('wanwu-tool-scope-host-');
  t.after(() => rmSync(plugin, { recursive: true, force: true }));
  const toolsModule = pathToFileURL(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-tools')).href;
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({
    name: 'tool-scope-fixture', version: '1.0.0', type: 'module', exports: './index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    peerDependencies: { '@deepseek-ai/dsh-tools': '0.2.2-rc.1' }, peerDependenciesMeta: { '@deepseek-ai/dsh-tools': { optional: true } },
    ...tools(
      { name: 'fixture_shared_tool', access: 'read', scopes: ['shared'] },
      { name: 'fixture_cost_tool', access: 'read', scopes: ['capability:cap-workbench-cost'] },
      { name: 'fixture_report_tool', access: 'read', scopes: ['capability:cap-workbench-report'] },
    ),
  }));
  writeFileSync(join(plugin, 'cordis.patch.yml'), "- insert:\n    - id: tool-scope-fixture\n      name: 'tool-scope-fixture'\n");
  writeFileSync(join(plugin, 'index.js'), `import { defineTool } from ${JSON.stringify(toolsModule)};
export const name = 'tool-scope-fixture'; export const inject = ['tools'];
export function apply(ctx) {
  for (const name of ['fixture_shared_tool', 'fixture_cost_tool', 'fixture_report_tool']) {
    ctx.effect(() => ctx.tools.register(defineTool({
      name, description: name, parameters: {},
      output: { schema: { type: 'json' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: () => ({ tool: name }),
    })));
  }
}
`);

  const stack = await startStack({
    flavor: 'web', extraBundles: { 'tool-scope-fixture': plugin },
    gatewayEnv: {
      MODEL_GATEWAY_URL: `http://127.0.0.1:${model.address().port}`, PLUGINS_URL: 'http://127.0.0.1:1',
      MODEL_AUTH_KEY: 'test', MODEL_ADMIN_KEY: 'test', REGISTRY_KEY: 'test', PLATFORM_KEY: 'test', PUBLIC_URL: 'http://127.0.0.1',
    },
  });
  t.after(() => stack.close());
  const login = await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId: 'li', orgId: 'factory-1' } });
  const token = login.body.token;
  const api = (path, body) => call(stack.gatewayUrl + path, {
    headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { method: 'POST', body }),
  });
  const converse = async (capabilityId, title) => {
    const created = await api('/api/personal/conversations', { assistantId: 'default', title, ...(capabilityId ? { capabilityId } : {}) });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.capabilityId, capabilityId);
    const before = requests.length;
    assert.equal((await api(`/api/personal/conversations/${created.body.id}/messages`, { text: '你好' })).status, 200);
    for (let count = 0; count < 100; count++) {
      const current = await api(`/api/personal/conversations/${created.body.id}`);
      if (current.body.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const request = requests.slice(before).find(row => Array.isArray(row.tools));
    assert.ok(request, '模型请求应携带可用工具清单');
    return request.tools.map(tool => tool.name);
  };

  const costTools = await converse('cap-workbench-cost', '造价会话');
  assert.ok(costTools.includes('fixture_cost_tool'), `造价工具应可见：${costTools.join(',')}`);
  assert.ok(costTools.includes('fixture_shared_tool'), 'shared 工具应可见');
  assert.ok(costTools.includes('read'), 'DSH 内置读类工具应保留');
  assert.equal(costTools.includes('fixture_report_tool'), false, '周报工具不应出现在造价会话');

  const plainTools = await converse(undefined, '普通会话');
  assert.ok(plainTools.includes('fixture_shared_tool'), '无能力会话仍可见 shared 工具');
  assert.ok(plainTools.includes('read'));
  assert.equal(plainTools.includes('fixture_cost_tool'), false, '无能力会话不应看到造价工具');
  assert.equal(plainTools.includes('fixture_report_tool'), false);

  // 执行期兜底：控制口直接调用（没有会话能力上下文）时，scoped 工具由 guard 拒绝并给出原因。
  const denied = await call(`${stack.gatewayUrl}/api/invoke`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: { name: 'fixture_report_tool', args: {} },
  });
  assert.equal(denied.body.result.isError, true);
  assert.match(JSON.stringify(denied.body.result.content), /不在当前会话的能力范围/);
});
