// V11 续：包装现有服务。插件经平台适配层代用户调用万悟 /v1 与 DES（lab 中为模拟上游）。
//   1. 插件仓库原型（wanwu-plugins/）：全部插件通过本地检查与自带用例（业务平台模式、身份源契约）；
//   2. 适配层边界（直接调用企业服务，不经插件）：只转发登记过的接口；写入类接口拒绝只读凭证与只读委托；
//      不接受伪造凭证；上游只认平台的服务凭据，Host 侧直连上游被拒；敏感字段被隐去；每次转发都有审计。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockPlatform } from '../devkit/lib/dev-host.js';
import { issue } from '../enterprise/credential.js';

const lab = fileURLToPath(new URL('../', import.meta.url));
const evidence = {};
let platform;
before(async () => { platform = await startMockPlatform(); });
after(async () => {
  await platform?.stop();
  mkdirSync(join(lab, 'artifacts'), { recursive: true });
  writeFileSync(join(lab, 'artifacts', 'plugins.json'), JSON.stringify(evidence, null, 2));
});

const credential = (claims = {}) => issue(platform.signingKey, { sub: 'li', tid: 'tenant-a', oid: 'factory-1', aud: 'wanwu-enterprise', hid: 'test', ...claims });
async function upstream(path, { method = 'GET', body, claims, token } = {}) {
  const res = await fetch(`${platform.enterpriseUrl}/v1/upstream${path}`, {
    method, headers: { Authorization: `Bearer ${token ?? credential(claims)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

test('插件仓库：全部插件检查通过、业务与身份源用例通过', () => {
  // 仓库依赖开发套件（link:../devkit）；未在 wanwu-plugins/ 执行过 pnpm install 时补上同样的链接
  const link = join(lab, 'wanwu-plugins', 'node_modules', '@wanwu', 'plugin-devkit');
  if (!existsSync(link)) { mkdirSync(dirname(link), { recursive: true }); symlinkSync(join(lab, 'devkit'), link, 'dir'); }
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const run = spawnSync(process.execPath, ['scripts/each.mjs', 'check', 'test'], { cwd: join(lab, 'wanwu-plugins'), env, encoding: 'utf8' });
  evidence.repository = run.stdout.trim().split('\n');
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /\d+ 个插件，全部通过/);
});

test('适配层只转发登记过的接口', async () => {
  const listed = await upstream('/wanwu/v1/knowledge/select', { method: 'POST', body: {} });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.data.knowledgeList.map(kb => kb.knowledgeId).sort(), ['kb-manual', 'kb-qa']);
  const unlisted = await upstream('/wanwu/v1/knowledge', { method: 'POST', body: { name: 'x' } });
  assert.equal(unlisted.status, 404);
  assert.equal(unlisted.body.code, 'UPSTREAM_ROUTE_NOT_ALLOWED');
  assert.equal((await upstream('/other/v1/x')).body.code, 'UPSTREAM_ROUTE_NOT_ALLOWED');
});

test('写入类接口：只读凭证（子 Agent）与只读委托被拒，读接口不受影响', async () => {
  const run = { method: 'POST', body: { workflow_id: 'wf-spare', input: { partCode: 'P-1' } } };
  assert.equal((await upstream('/wanwu/v1/workflow/run', run)).body.data.nodeStatus, 2);
  const sub = await upstream('/wanwu/v1/workflow/run', { ...run, claims: { scp: 'read' } });
  assert.deepEqual([sub.status, sub.body.code], [403, 'AGENT_READ_ONLY']);
  const task = await upstream('/des/des/v1/experts/ex-molding/conversations', { method: 'POST', body: { question: 'x' }, claims: { dlg: { task: 't-1', scope: 'read' } } });
  assert.deepEqual([task.status, task.body.code], [403, 'DELEGATION_READ_ONLY']);
  const read = await upstream('/des/des/v1/experts', { claims: { scp: 'read' } });
  assert.deepEqual(read.body.data.list.map(row => row.id), ['ex-molding']);
});

test('凭证与上游凭据：伪造凭证被拒；不带服务凭据直连上游被拒', async () => {
  const forged = issue('not-the-key', { sub: 'a-admin', tid: 'tenant-a', oid: 'group', aud: 'wanwu-enterprise', hid: 'x' });
  assert.equal((await upstream('/wanwu/v1/knowledge/select', { method: 'POST', body: {}, token: forged })).status, 401);
  // 用户 Host 内的插件即使知道上游地址，也没有服务凭据；自带身份头无效
  const direct = await fetch(`${platform.upstreamUrl}/v1/knowledge/select`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': 'a-admin', 'x-org-id': 'group', 'x-tenant-id': 'tenant-a' }, body: '{}',
  });
  assert.equal(direct.status, 401);
});

test('隐去敏感字段、审计与上游收到的身份', async () => {
  const hit = await upstream('/wanwu/v1/knowledge/hit', { method: 'POST', body: { knowledgeList: [{ id: 'kb-manual' }], question: '空压机点检' } });
  assert.ok(hit.body.data.searchList.length > 0);
  assert.doesNotMatch(JSON.stringify(hit.body), /download_link/);
  const audit = (await platform.audit()).filter(row => row.action?.startsWith('upstream:'));
  const calls = await platform.upstreamCalls();
  evidence.audit = audit;
  evidence.upstreamCalls = calls;
  assert.ok(audit.some(row => row.resourceId === 'POST /v1/knowledge' && row.result === 'ROUTE_NOT_ALLOWED'));
  assert.ok(audit.some(row => row.resourceId === 'POST /v1/workflow/run' && row.result === 'AGENT_READ_ONLY'));
  assert.ok(audit.some(row => row.action === 'upstream:des' && row.result === 'DELEGATION_READ_ONLY'));
  // 被拒的调用没有到达上游
  assert.equal(calls.filter(row => row.path === '/v1/workflow/run').length, 1);
  assert.ok(calls.every(row => row.user === 'li' && row.org === 'factory-1' && row.tenant === 'tenant-a'));
});
