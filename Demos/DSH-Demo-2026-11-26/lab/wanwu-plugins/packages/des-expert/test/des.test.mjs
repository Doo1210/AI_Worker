import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startDevHost } from '@wanwu/plugin-devkit';

let host;
before(async () => { host = await startDevHost({ dir: new URL('..', import.meta.url).pathname }); });
after(() => host?.stop());
const call = async (name, args, options) => (await host.invoke(name, args, options)).result;
const ids = result => result.value.map(row => row.id);

test('专家与项目按组织可见：一号工厂、一号产线、二号工厂、租户管理员', async () => {
  assert.deepEqual(ids(await call('wanwu_expert_list', {})), ['ex-molding']);
  assert.deepEqual(ids(await call('wanwu_expert_list', {}, { as: { user: 'zhao', org: 'factory-2' } })), ['ex-cnc']);
  // 项目归属一号产线（org-tree）：产线成员可见，上级工厂的成员看不到
  assert.deepEqual(ids(await call('wanwu_project_list', {})), []);
  assert.deepEqual(ids(await call('wanwu_project_list', {}, { as: { user: 'wang', org: 'line-1' } })), ['pj-energy']);
  // 租户管理员可读本租户全部内容
  assert.deepEqual(ids(await call('wanwu_project_list', {}, { as: { user: 'a-admin', org: 'group' } })), ['pj-energy']);
});

test('项目任务与专家提问', async () => {
  const tasks = await call('wanwu_project_tasks', { projectId: 'pj-energy' }, { as: { user: 'wang', org: 'line-1' } });
  assert.deepEqual(tasks.value.map(task => task.id), ['t-1', 't-2']);
  assert.equal((await call('wanwu_project_tasks', { projectId: 'pj-energy' })).isError, true);
  const answer = await call('wanwu_expert_ask', { expertId: 'ex-molding', question: '注塑件缩痕如何处理' });
  assert.equal(answer.isError, false);
  assert.match(answer.value.answer, /注塑工艺专家/);
  assert.equal((await call('wanwu_expert_ask', { expertId: 'ex-cnc', question: 'x' })).isError, true);
});

test('子 Agent 可查专家与项目，不能提问', async () => {
  assert.equal((await call('wanwu_expert_list', {}, { asSubagent: true })).isError, false);
  assert.equal((await host.invoke('wanwu_expert_ask', { expertId: 'ex-molding', question: 'x' }, { asSubagent: true })).guard, true);
});
