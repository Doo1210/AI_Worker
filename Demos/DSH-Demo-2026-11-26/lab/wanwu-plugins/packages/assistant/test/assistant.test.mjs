import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startDevHost } from '@wanwu/plugin-devkit';

let host;
before(async () => { host = await startDevHost({ dir: new URL('..', import.meta.url).pathname }); });
after(() => host?.stop());
const call = async (name, args, options) => (await host.invoke(name, args, options)).result;

test('目录按租户与组织', async () => {
  assert.deepEqual((await call('wanwu_assistant_list', {})).value.map(row => row.id), ['as-device']);
  assert.deepEqual((await call('wanwu_assistant_list', {}, { as: { user: 'b-admin', org: 'plant-b' } })).value.map(row => row.id), ['as-b']);
});

test('提问：收齐流式回答，带回对话 ID；不可见的智能体报错', async () => {
  const chat = await call('wanwu_assistant_chat', { assistantId: 'as-device', prompt: '注塑机温度报警怎么处理' });
  assert.equal(chat.isError, false);
  assert.equal(chat.value.finished, true);
  assert.match(chat.value.answer, /注塑机操作规程/);
  assert.match(chat.value.conversationId, /^conv-/);
  assert.equal((await call('wanwu_assistant_chat', { assistantId: 'as-b', prompt: 'x' })).isError, true);
});

test('子 Agent 不能提问', async () => {
  assert.equal((await host.invoke('wanwu_assistant_chat', { assistantId: 'as-device', prompt: 'x' }, { asSubagent: true })).guard, true);
});
