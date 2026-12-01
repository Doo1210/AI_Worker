// 平台模式：真实凭证 → 企业服务确认主体 → 适配层代用户调用（模拟）万悟 /v1，万悟按用户与组织判定可见性。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startDevHost } from '@wanwu/plugin-devkit';

let host;
before(async () => { host = await startDevHost({ dir: new URL('..', import.meta.url).pathname }); });
after(() => host?.stop());
const ids = rows => rows.map(row => row.id).sort();
const call = async (name, args, options) => (await host.invoke(name, args, options)).result;

test('目录按用户与当前组织：李工（一号工厂）、赵工（二号工厂 / 一号工厂）、星海管理员', async () => {
  assert.deepEqual(ids((await call('wanwu_knowledge_list', {})).value), ['kb-manual', 'kb-qa']);
  assert.deepEqual(ids((await call('wanwu_knowledge_list', {}, { as: { user: 'zhao', org: 'factory-2' } })).value), ['kb-f2', 'kb-qa']);
  assert.deepEqual(ids((await call('wanwu_knowledge_list', {}, { as: { user: 'zhao', org: 'factory-1' } })).value), ['kb-manual', 'kb-qa']);
  assert.deepEqual(ids((await call('wanwu_knowledge_list', {}, { as: { user: 'b-admin', org: 'plant-b' } })).value), ['kb-b']);
});

test('检索：返回引用与来源，下载链接被适配层隐去', async () => {
  const result = await call('wanwu_knowledge_search', { knowledgeId: 'kb-manual', question: '注塑机温度报警', topK: 2 });
  assert.equal(result.isError, false);
  assert.equal(result.value.results[0].citation, '[1]');
  assert.equal(result.value.results[0].fileName, '注塑机操作规程.pdf');
  assert.doesNotMatch(JSON.stringify(result.value), /download_link|sign=secret/);
  const qa = await call('wanwu_knowledge_search', { knowledgeId: 'kb-qa', question: '温度过高' });
  assert.equal(qa.value.results[0].qaPairId, 'qa-1');
});

test('不可见的库不能检索；子 Agent 可以检索（只读）', async () => {
  const denied = await call('wanwu_knowledge_search', { knowledgeId: 'kb-manual', question: '开机' }, { as: { user: 'zhao', org: 'factory-2' } });
  assert.equal(denied.isError, true);
  const sub = await call('wanwu_knowledge_search', { knowledgeId: 'kb-manual', question: '开机' }, { asSubagent: true });
  assert.equal(sub.isError, false);
});

test('用户停用后下一次调用即失败；上游收到的身份来自平台凭证', async () => {
  await host.platform.updateUser('li', { status: 'disabled' });
  try {
    assert.equal((await call('wanwu_knowledge_list', {})).isError, true);
  } finally {
    await host.platform.updateUser('li', { status: 'active' });
  }
  const upstream = await host.platform.upstreamCalls();
  assert.ok(upstream.some(row => row.user === 'zhao' && row.org === 'factory-2' && row.path === '/v1/knowledge/select'));
  const audit = await host.platform.audit();
  assert.ok(audit.some(row => row.action === 'upstream:wanwu' && row.resourceId === 'POST /v1/knowledge/hit' && row.scope === 'read'));
});
