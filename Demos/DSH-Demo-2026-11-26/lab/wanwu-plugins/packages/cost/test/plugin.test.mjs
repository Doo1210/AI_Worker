// 单元测试：用替身 ctx 验证工具注册与请求形状（不拉起 DSH）。
// 与真实 DSH 的装配由 devkit 平台模式覆盖；造价业务域需要独立进程，暂未纳入 devkit 的默认拓扑。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { apply, name } from '../lib/index.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function setup(service) {
  const tools = new Map();
  const ctx = { effect: fn => fn(), tools: { register: tool => { tools.set(tool.name, tool); return () => {}; } },
    wanwuEnterprise: { cost: service } };
  apply(ctx, {});
  return tools;
}

test('注册三个工具，只读声明只含读取类', () => {
  const tools = setup(async () => []);
  assert.deepEqual([...tools.keys()].sort(), ['wanwu_cost_add_entry', 'wanwu_cost_entries', 'wanwu_cost_projects']);
  assert.deepEqual(manifest.wanwu.capabilities.tools.filter(tool => tool.access === 'read').map(tool => tool.name), ['wanwu_cost_projects', 'wanwu_cost_entries']);
  assert.equal(name, 'wanwu-cost');
  assert.ok(manifest.dsh.bundle.patch);
});

test('项目列表过滤附件正文并给出版本信息', async () => {
  const calls = [];
  const tools = setup(async (path, options) => {
    calls.push({ path, options });
    return [{ id: 'cost-1', name: '滨河科创中心', stage: '施工实施', contractAmount: 1000, buildings: [], entries: [],
      attachments: [{ id: 'f1', name: '结算书.pdf' }] }];
  });
  const result = await tools.get('wanwu_cost_projects').execute({});
  assert.equal(calls[0].path, '/projects');
  assert.equal(result.total, 1);
  assert.equal(result.projects[0].attachmentCount, 1);
  assert.equal('attachments' in result.projects[0], false);
});

test('读取台账与登记台账使用正确的路径与方法', async () => {
  const calls = [];
  const tools = setup(async (path, options) => {
    calls.push({ path, options });
    if (options?.method === 'POST') return { entry: { id: 'entry-1' }, project: { id: 'cost-1' } };
    return { id: 'cost-1', name: '项目', stage: '施工实施', contractAmount: 0, buildings: [{ id: 'b1' }], entries: [{ id: 'e1' }] };
  });
  const read = await tools.get('wanwu_cost_entries').execute({ projectId: 'cost-1' });
  assert.equal(calls[0].path, '/projects/cost-1');
  assert.equal(read.buildings.length, 1);

  await tools.get('wanwu_cost_add_entry').execute({ projectId: 'cost-1', kind: 'measure', title: '一层墙面粉刷', quantity: 10, unit: 'm2', unitPrice: 35 });
  assert.equal(calls[1].path, '/projects/cost-1/entries');
  assert.equal(calls[1].options.method, 'POST');
  assert.equal(calls[1].options.body.title, '一层墙面粉刷');
});

test('业务域拒绝时把错误抛给工具管线', async () => {
  const tools = setup(async () => { const error = new Error('没有写权限'); error.code = 'WORKBENCH_READ_ONLY'; throw error; });
  await assert.rejects(() => tools.get('wanwu_cost_add_entry').execute({ projectId: 'cost-1', kind: 'measure', title: 'x' }), /没有写权限/);
});
