// 能力声明迁移守卫：capabilities 是工具与页面的唯一来源；旧 readOnlyTools 只作为历史包回退。
//   1. Schema 已含 tools[].scopes，只读工具从 capabilities.tools 派生（合成清单）；
//   2. 9 个包已移除旧字段，派生只读清单与文档预期一致，且每个工具都显式声明 scopes；
//   3. 历史包（只有 readOnlyTools）仍按旧字段派生，过渡期并存时以 capabilities 为准；
//   4. 页面插件的 capabilities.pages 与客户端实际 slots.register / inject 一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOnlyToolsOf, scanManifest } from '../devkit/lib/scan.js';

const lab = fileURLToPath(new URL('../', import.meta.url));
const manifestOf = (...parts) => JSON.parse(readFileSync(join(lab, ...parts, 'package.json'), 'utf8'));
const packages = ['kb', 'workflow', 'assistant', 'des-expert', 'cost', 'mcp', 'skill', 'idsrc-ldap', 'idsrc-oidc'];
const schema = JSON.parse(readFileSync(join(lab, '..', 'docs', 'schemas', 'wanwu-capabilities.v1.schema.json'), 'utf8'));
// 派生只读清单的预期值，与 docs/插件能力声明.md「9 个现有包怎么填」逐项对应。
const expectedReadTools = {
  kb: ['wanwu_knowledge_list', 'wanwu_knowledge_search'],
  workflow: ['wanwu_workflow_list', 'wanwu_workflow_input'],
  assistant: ['wanwu_assistant_list'],
  'des-expert': ['wanwu_expert_list', 'wanwu_project_list', 'wanwu_project_tasks'],
  cost: ['wanwu_cost_projects', 'wanwu_cost_entries'],
  mcp: ['wanwu_mcp_servers'],
  skill: ['wanwu_skill_list', 'wanwu_skill_read'],
  'idsrc-ldap': [],
  'idsrc-oidc': [],
};

test('Schema 已声明 tools[].scopes，且只读工具从 capabilities.tools 派生', () => {
  assert.ok(schema.properties.tools.items.properties.scopes, 'Schema 缺少 tools[].scopes');
  assert.equal(schema.properties.tools.items.properties.scopes.minItems, 1);
  assert.equal(schema.properties.tools.items.properties.scopes.uniqueItems, true);
  const declared = { wanwu: { capabilities: { tools: [
    { name: 'a_read', access: 'read', scopes: ['shared'] },
    { name: 'a_write', access: 'write', scopes: ['shared'] },
    { name: 'b_read', access: 'read', scopes: ['capability:cap-workbench-cost'] },
  ] } } };
  assert.deepEqual(readOnlyToolsOf(declared), ['a_read', 'b_read']);
});

test('9 个包已移除旧 readOnlyTools，只读清单由 capabilities.tools 派生', () => {
  const allowed = new Set(Object.keys(schema.properties));
  for (const name of packages) {
    const manifest = manifestOf('wanwu-plugins', 'packages', name);
    const caps = manifest.wanwu?.capabilities;
    assert.ok(caps, `${name} 缺少 capabilities`);
    assert.equal('readOnlyTools' in manifest.wanwu, false, `${name} 仍在声明已废弃的 wanwu.readOnlyTools`);
    for (const key of Object.keys(caps)) assert.ok(allowed.has(key), `${name} capabilities.${key} 不是 Schema 字段`);
    for (const [index, tool] of (caps.tools ?? []).entries()) {
      assert.ok(['read', 'write'].includes(tool?.access), `${name}:capabilities.tools[${index}] access 无效`);
      assert.ok(tool?.title?.zh, `${name}:${tool?.name} 缺少中文标题`);
      assert.ok(Array.isArray(tool?.scopes) && tool.scopes.length, `${name}:${tool?.name} 缺少 scopes`);
      assert.ok(tool.scopes.every(scope => scope === 'shared' || /^capability:\S+$/.test(scope)), `${name}:${tool?.name} scopes 无效`);
    }
    const names = (caps.tools ?? []).map(tool => tool.name);
    assert.equal(new Set(names).size, names.length, `${name} 工具名重复`);
    assert.deepEqual(readOnlyToolsOf(manifest), expectedReadTools[name], `${name} 派生只读清单与预期不一致`);
    const blocking = scanManifest(manifest).findings.filter(row => ['critical', 'high'].includes(row.severity));
    assert.deepEqual(blocking, [], `${name} 的平台检查有阻断项`);
  }
});

test('历史包回退：只有 readOnlyTools 的旧包沿用旧字段，并存时以 capabilities 为准', () => {
  assert.deepEqual(readOnlyToolsOf({ wanwu: { readOnlyTools: ['old_read'] } }), ['old_read']);
  assert.deepEqual(readOnlyToolsOf({}), []);
  // 过渡期并存：派生只看 capabilities.tools；二者不一致由 devkit 扫描单独报 high，这里不再要求相等。
  const both = { wanwu: {
    capabilities: { tools: [{ name: 'new_read', access: 'read', scopes: ['shared'] }] },
    readOnlyTools: ['new_read', 'stale_read'],
  } };
  assert.deepEqual(readOnlyToolsOf(both), ['new_read']);
  // 声明了 capabilities 但没有工具（身份源连接器）：贡献空集，不回退旧字段。
  assert.deepEqual(readOnlyToolsOf({ wanwu: { capabilities: { services: { injects: ['identity'] } } } }), []);
});

test('成本工作台工具归属到工作台能力，通用工具显式 shared', () => {
  const cost = manifestOf('wanwu-plugins', 'packages', 'cost');
  for (const tool of cost.wanwu.capabilities.tools) {
    assert.deepEqual(tool.scopes, ['capability:cap-workbench-cost'], `${tool.name} 应归属造价工作台`);
  }
  const kb = manifestOf('wanwu-plugins', 'packages', 'kb');
  for (const tool of kb.wanwu.capabilities.tools) assert.deepEqual(tool.scopes, ['shared']);
});

test('页面插件：capabilities.pages 与客户端实际注册的槽位一致', () => {
  const pagePlugins = {
    'resource-board': { id: 'wanwu-resource-board', slots: ['main', 'sidebar.panellist'] },
    'superagent-activity': { id: 'wanwu-superagent-activity', slots: ['main', 'sidebar.panellist'] },
  };
  for (const [dir, expected] of Object.entries(pagePlugins)) {
    const manifest = manifestOf('plugins', dir);
    const caps = manifest.wanwu?.capabilities;
    assert.ok(caps, `${dir} 缺少 capabilities`);
    assert.equal('readOnlyTools' in manifest.wanwu, false, `${dir} 仍在声明已废弃的 wanwu.readOnlyTools`);
    const client = readFileSync(join(lab, 'plugins', dir, 'lib', 'client.js'), 'utf8');
    // 从客户端源码读实际槽位（slots.register / slots.inject 的字面量），不按声明反推。
    const registered = new Set([...client.matchAll(/slots\.(?:register|inject)\(\s*(?:\{\s*name:\s*)?'([^']+)'/g)].map(match => match[1]));
    assert.deepEqual([...registered].sort(), [...expected.slots].sort(), `${dir} 客户端实际注册的槽位与预期不一致`);
    assert.deepEqual(caps.pages.map(page => page.slot).sort(), [...registered].sort(), `${dir} capabilities.pages 与客户端实际注册不一致`);
    for (const page of caps.pages) {
      assert.equal(page.id, expected.id, `${dir} 页面 id 与客户端面板 key 不一致`);
      assert.ok(page.title?.zh, `${dir} 页面缺少中文标题`);
      assert.ok(client.includes(`'${page.id}'`), `${dir} 客户端未使用声明的页面 id ${page.id}`);
    }
    // 服务依赖取服务端入口声明的 inject；客户端模块依赖仍看 dsh.client.inject。
    const entry = readFileSync(join(lab, 'plugins', dir, 'lib', 'index.js'), 'utf8');
    const injects = [.../export const inject = \[([^\]]*)\]/.exec(entry)[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
    assert.deepEqual(caps.services?.injects, injects, `${dir} capabilities.services.injects 与入口 inject 不一致`);
    assert.deepEqual(manifest.dsh?.client?.inject, ['@deepseek-ai/dsh-client-ui-layout', '@deepseek-ai/dsh-client-ui-sidebar']);
  }
});
