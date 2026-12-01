import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startDevHost } from '@wanwu/plugin-devkit';

let host;
before(async () => { host = await startDevHost({ dir: new URL('..', import.meta.url).pathname }); });
after(() => host?.stop());
const call = async (name, args, options) => (await host.invoke(name, args, options)).result;

test('目录与输入定义：一号工厂可见维修工单，二号工厂不可见', async () => {
  assert.deepEqual((await call('wanwu_workflow_list', {})).value.map(row => row.id).sort(), ['wf-repair', 'wf-spare']);
  assert.deepEqual((await call('wanwu_workflow_list', {}, { as: { user: 'zhao', org: 'factory-2' } })).value.map(row => row.id), ['wf-spare']);
  const input = await call('wanwu_workflow_input', { workflowId: 'wf-repair' });
  assert.deepEqual(input.value.fields.map(field => `${field.name}:${field.required}`), ['deviceId:true', 'fault:true', 'urgent:false']);
});

test('运行：按开始节点定义校验，返回 End 节点输出', async () => {
  const run = await call('wanwu_workflow_run', { workflowId: 'wf-repair', input: { deviceId: 'd-101', fault: '温度报警' } });
  assert.equal(run.isError, false);
  assert.equal(run.value.status, 'succeeded');
  assert.equal(run.value.output.workOrderId, 'WO-d-101-001');
  assert.equal((await call('wanwu_workflow_run', { workflowId: 'wf-repair', input: { deviceId: 'd-101' } })).isError, true);
  assert.equal((await call('wanwu_workflow_run', { workflowId: 'wf-repair', input: { deviceId: 'd-201', fault: 'x' } }, { as: { user: 'zhao', org: 'factory-2' } })).isError, true);
});

test('子 Agent：可读目录，不能运行', async () => {
  assert.equal((await call('wanwu_workflow_list', {}, { asSubagent: true })).isError, false);
  assert.equal((await host.invoke('wanwu_workflow_run', { workflowId: 'wf-spare', input: { partCode: 'P-1' } }, { asSubagent: true })).guard, true);
});
