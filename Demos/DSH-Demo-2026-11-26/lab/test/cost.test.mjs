// S3 造价工作台业务域服务：项目、楼栋、五类台账与附件。
// 网关只做会话与凭证转发；业务域每次经企业服务实时确认主体，按组织与角色判定，委托与子 Agent 凭证只读。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { issue } from '../enterprise/credential.js';
import { keys, start, stop, tempHome } from './support.mjs';

let enterprise;
let cost;
let gateway;
let costUrl;
let gatewayUrl;
const credential = (claims = {}) => issue(keys.signing, { sub: 'li', tid: 'tenant-a', oid: 'factory-1', aud: 'wanwu-enterprise', hid: 'test-host', ...claims });

before(async () => {
  enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin });
  const enterpriseUrl = `http://127.0.0.1:${(await enterprise.ready).port}`;
  cost = start('domain/cost.js', 'COST_READY', {
    ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl, COST_DATA: `/tmp/cost-${process.pid}` });
  costUrl = `http://127.0.0.1:${(await cost.ready).port}`;
  gateway = start('gateway/gateway.js', 'GATEWAY_READY', {
    GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl, ENTERPRISE_ADMIN_KEY: keys.admin,
    LAB_HOME: tempHome('wanwu-cost-lab-'), HOST_FLAVOR: 'slim', COST_URL: costUrl });
  gatewayUrl = `http://127.0.0.1:${(await gateway.ready).port}`;
});
after(async () => { await stop(gateway.child); await stop(cost.child); await stop(enterprise.child); });

const direct = async (token, path, body) => {
  const response = await fetch(`${costUrl}${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};

test('造价服务按组织与角色判定，跨组织不可见', async () => {
  const created = await direct(credential(), '/v1/cost/projects', { name: '滨河科创中心' });
  assert.equal(created.status, 200);
  assert.equal(created.body.orgId, 'factory-1');
  const id = created.body.id;

  const own = await direct(credential(), '/v1/cost/projects');
  assert.ok(own.body.some(row => row.id === id));
  const otherOrg = await direct(credential({ oid: 'factory-2', sub: 'zhao' }), '/v1/cost/projects');
  assert.ok(!otherOrg.body.some(row => row.id === id), '其他组织不可见');
  const tenantAdmin = await direct(credential({ oid: 'group', sub: 'a-admin' }), '/v1/cost/projects');
  assert.ok(tenantAdmin.body.some(row => row.id === id), '租户管理员可读本租户');
  assert.equal((await direct(credential({ oid: 'factory-2', sub: 'zhao' }), `/v1/cost/projects/${id}`)).status, 404);
});

test('台账与附件写入按角色收窄，只读凭证拒绝写', async () => {
  const created = await direct(credential(), '/v1/cost/projects', { name: '台账测试工程' });
  const id = created.body.id;
  const entry = await direct(credential(), `/v1/cost/projects/${id}/entries`,
    { kind: 'measure', title: '一层墙面粉刷', quantity: 120, unit: 'm2', unitPrice: 35 });
  assert.equal(entry.status, 200);
  assert.equal(entry.body.entry.kind, 'measure');
  assert.equal(entry.body.project.entries.length, 1);

  // 查看者不能写；子 Agent 的只读凭证与只读委托都不能写。
  assert.equal((await direct(credential({ sub: 'zhao', oid: 'factory-1' }), `/v1/cost/projects/${id}/entries`,
    { kind: 'measure', title: 'x', quantity: 1, unitPrice: 1 })).status, 403);
  assert.equal((await direct(credential({ scp: 'read' }), `/v1/cost/projects/${id}/entries`,
    { kind: 'measure', title: 'x', quantity: 1, unitPrice: 1 })).body.code, 'WORKBENCH_READ_ONLY');
  assert.equal((await direct(credential({ dlg: { task: 't-1', scope: 'read' } }), `/v1/cost/projects/${id}/entries`,
    { kind: 'measure', title: 'x', quantity: 1, unitPrice: 1 })).status, 403);

  // 附件单份 ≤1 MB
  const attachment = await direct(credential(), `/v1/cost/projects/${id}/attachments`, { name: '结算书.pdf', size: 3, data: 'abc' });
  assert.equal(attachment.status, 200);
  assert.equal(attachment.body.project.attachments.length, 1);
  assert.equal((await direct(credential(), `/v1/cost/projects/${id}/attachments`,
    { name: '大文件.pdf', data: 'x'.repeat(1024 * 1024 + 1) })).body.code, 'FILE_TOO_LARGE');
});

test('网关 /api/cost/* 用会话访问，未登录拒绝，跨账号隔离', async () => {
  const login = await fetch(`${gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: 'li', orgId: 'factory-1' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const created = await fetch(`${gatewayUrl}/api/cost/projects`, { method: 'POST',
    headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: '网关造价项目' }) });
  assert.equal(created.status, 200);
  const id = (await created.json()).id;

  const list = await (await fetch(`${gatewayUrl}/api/cost/projects`, { headers: { cookie } })).json();
  assert.ok(list.some(row => row.id === id));

  const zhaoLogin = await fetch(`${gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: 'zhao', orgId: 'factory-2' }) });
  const zhaoCookie = zhaoLogin.headers.get('set-cookie').split(';')[0];
  const zhaoList = await (await fetch(`${gatewayUrl}/api/cost/projects`, { headers: { cookie: zhaoCookie } })).json();
  assert.ok(!zhaoList.some(row => row.id === id), '其他组织的账号看不到该项目');

  assert.equal((await fetch(`${gatewayUrl}/api/cost/projects`)).status, 401);
});

test('已有楼栋与台账可修改，附件可下载', async () => {
  const created = await direct(credential(), '/v1/cost/projects', { name: '修改接口工程' });
  const id = created.body.id;
  const withBuilding = await direct(credential(), `/v1/cost/projects/${id}`, { building: { name: '研发楼', floors: 8, area: 1200 } });
  const buildingId = withBuilding.body.buildings[0].id;
  const updatedBuilding = await direct(credential(), `/v1/cost/projects/${id}/buildings/${buildingId}`, { name: '研发楼 A 座', floors: 9 });
  assert.equal(updatedBuilding.body.buildings[0].name, '研发楼 A 座');
  assert.equal(updatedBuilding.body.buildings[0].floors, 9);
  assert.equal((await direct(credential(), `/v1/cost/projects/${id}/buildings/${buildingId}`, { floors: 999 })).body.code, 'INVALID_FLOORS');

  const entry = (await direct(credential(), `/v1/cost/projects/${id}/entries`,
    { kind: 'change', title: '设计变更', quantity: 1, unit: '项', unitPrice: 5000 })).body.entry;
  const updatedEntry = await direct(credential(), `/v1/cost/projects/${id}/entries/${entry.id}`, { quantity: 2, unitPrice: 4800 });
  assert.equal(updatedEntry.body.entries[0].quantity, 2);
  assert.equal(updatedEntry.body.entries[0].unitPrice, 4800);
  assert.equal((await direct(credential({ sub: 'zhao', oid: 'factory-1' }), `/v1/cost/projects/${id}/entries/${entry.id}`, { quantity: 3 })).status, 403);

  const attachment = (await direct(credential(), `/v1/cost/projects/${id}/attachments`, { name: '结算书.pdf', data: 'pdf-bytes' })).body.attachment;
  const downloaded = await direct(credential(), `/v1/cost/projects/${id}/attachments/${attachment.id}`);
  assert.equal(downloaded.body.data, 'pdf-bytes');
  assert.equal((await direct(credential({ oid: 'factory-2', sub: 'zhao' }), `/v1/cost/projects/${id}/attachments/${attachment.id}`)).status, 404);
});
