// 在本机真实 DSH 中加载本插件（企业服务为 dev/fixtures.json 中的模拟数据），经 DSH 工具管线调用工具。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startDevHost } from '@wanwu/plugin-devkit';

let host;
before(async () => { host = await startDevHost({ dir: new URL('..', import.meta.url).pathname }); });
after(() => host?.stop());

test('工具已注册，只读声明正确', async () => {
  const tools = Object.fromEntries((await host.tools()).map(tool => [tool.name, tool.readOnly]));
  assert.equal(tools['{{prefix}}_list'], true);
  assert.equal(tools['{{prefix}}_update'], false);
});

test('列出资源', async () => {
  const { result } = await host.invoke('{{prefix}}_list');
  assert.equal(result.isError, false);
  assert.equal(result.value.total, 2);
});

test('更新资源：成功与不存在', async () => {
  assert.deepEqual((await host.invoke('{{prefix}}_update', { id: 'r-1', content: '新正文' })).result.value, { ok: true });
  assert.equal((await host.invoke('{{prefix}}_update', { id: 'r-404', content: 'x' })).result.isError, true);
  const writes = (await host.calls()).filter(call => call.method === 'POST');
  assert.equal(writes[0].body.content, '新正文');
});

test('子 Agent：只读工具可用，写入工具被拒', async () => {
  assert.equal((await host.invoke('{{prefix}}_list', {}, { asSubagent: true })).result.isError, false);
  assert.equal((await host.invoke('{{prefix}}_update', { id: 'r-1', content: 'x' }, { asSubagent: true })).guard, true);
});
