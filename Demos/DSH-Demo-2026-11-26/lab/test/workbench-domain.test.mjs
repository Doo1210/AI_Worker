// A 切片：通用工作台业务域。记录与附件按租户/组织可见，写权限按角色与凭证范围收窄。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { issue } from '../enterprise/credential.js';
import { keys, start, stop, tempHome } from './support.mjs';

let enterprise;
let domain;
let gateway;
let base;
let gatewayUrl;
const credential = (claims = {}) => issue(keys.signing, { sub: 'li', tid: 'tenant-a', oid: 'factory-1', aud: 'wanwu-enterprise', hid: 'test-host', ...claims });
const call = async (token, path, body, method) => {
  const response = await fetch(`${base}${path}`, { method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};

before(async () => {
  enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin });
  const enterpriseUrl = `http://127.0.0.1:${(await enterprise.ready).port}`;
  domain = start('domain/workbench.js', 'WORKBENCH_READY', { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl,
    WORKBENCH_DATA: `${tempHome('wanwu-workbench-')}/data` });
  const port = (await domain.ready).port;
  base = `http://127.0.0.1:${port}`;
  gateway = start('gateway/gateway.js', 'GATEWAY_READY', { GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl,
    ENTERPRISE_ADMIN_KEY: keys.admin, LAB_HOME: tempHome('wanwu-wb-lab-'), HOST_FLAVOR: 'slim', WORKBENCH_URL: base });
  gatewayUrl = `http://127.0.0.1:${(await gateway.ready).port}`;
});
after(async () => { await stop(gateway.child); await stop(domain.child); await stop(enterprise.child); });

test('记录按工作台与集合存放，可增查改删', async () => {
  const created = await call(credential(), '/v1/workbench/records', { workbenchId: 'workbench-project', collection: 'tasks', data: { title: '主体结构验收', done: false } });
  assert.equal(created.status, 200);
  assert.equal(created.body.collection, 'tasks');
  const id = created.body.id;

  const other = await call(credential(), '/v1/workbench/records', { workbenchId: 'workbench-tender', collection: 'opportunities', data: { title: '某医院改扩建' } });
  assert.equal(other.status, 200);

  const tasks = await call(credential(), '/v1/workbench/records?workbenchId=workbench-project&collection=tasks');
  assert.deepEqual(tasks.body.map(row => row.id), [id]);
  const all = await call(credential(), '/v1/workbench/records?workbenchId=workbench-project');
  assert.equal(all.body.length, 1);

  const updated = await call(credential(), '/v1/workbench/records', { id, workbenchId: 'workbench-project', collection: 'tasks', data: { title: '主体结构验收', done: true } });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.done, true);
  assert.equal((await call(credential(), `/v1/workbench/records/${id}`, undefined, 'DELETE')).status, 200);
  assert.equal((await call(credential(), '/v1/workbench/records?workbenchId=workbench-project')).body.length, 0);
});

test('跨组织不可见，租户管理员可读，写权限按角色与凭证范围收窄', async () => {
  const created = await call(credential(), '/v1/workbench/records', { workbenchId: 'workbench-design', collection: 'documents', data: { name: '首页稿' } });
  const id = created.body.id;
  assert.equal((await call(credential({ oid: 'factory-2', sub: 'zhao' }), '/v1/workbench/records?workbenchId=workbench-design')).body.length, 0);
  assert.equal((await call(credential({ oid: 'group', sub: 'a-admin' }), '/v1/workbench/records?workbenchId=workbench-design')).body.length, 1);
  // 查看者不能写；只读委托凭证与子 Agent 凭证也不能写。
  assert.equal((await call(credential({ oid: 'factory-1', sub: 'zhao' }), '/v1/workbench/records', { workbenchId: 'workbench-design', collection: 'documents', data: { name: 'x' } })).status, 403);
  assert.equal((await call(credential({ dlg: { task: 't-1', scope: 'read' } }), '/v1/workbench/records', { workbenchId: 'workbench-design', collection: 'documents', data: { name: 'x' } })).body.code, 'WORKBENCH_READ_ONLY');
  assert.equal((await call(credential({ scp: 'read' }), '/v1/workbench/records', { workbenchId: 'workbench-design', collection: 'documents', data: { name: 'x' } })).status, 403);
  assert.equal((await call(credential({ oid: 'factory-2', sub: 'zhao' }), `/v1/workbench/records/${id}`, undefined, 'DELETE')).status, 404);
});

test('参数与体积校验，附件可上传下载', async () => {
  assert.equal((await call(credential(), '/v1/workbench/records', { workbenchId: 'Bad ID', collection: 'tasks', data: {} })).body.code, 'INVALID_WORKBENCH');
  assert.equal((await call(credential(), '/v1/workbench/records', { workbenchId: 'workbench-project', collection: 'tasks', data: [] })).body.code, 'INVALID_DATA');
  assert.equal((await call(credential(), '/v1/workbench/records', { workbenchId: 'workbench-project', collection: 'tasks', data: { text: 'x'.repeat(70 * 1024) } })).body.code, 'RECORD_TOO_LARGE');

  const uploaded = await call(credential(), '/v1/workbench/files', { workbenchId: 'workbench-et', name: '图纸.dxf', data: 'dxf-bytes' });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.body.hasData, true);
  const list = await call(credential(), '/v1/workbench/files?workbenchId=workbench-et');
  assert.equal(list.body.length, 1);
  assert.equal('data' in list.body[0], false);
  const content = await call(credential(), `/v1/workbench/files/${uploaded.body.id}`);
  assert.equal(content.body.data, 'dxf-bytes');
  assert.equal((await call(credential({ oid: 'factory-2', sub: 'zhao' }), `/v1/workbench/files/${uploaded.body.id}`)).status, 404);
});

test('网关 /api/workbench/* 用会话访问，未登录拒绝', async () => {
  const login = await fetch(`${gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: 'li', orgId: 'factory-1' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const created = await fetch(`${gatewayUrl}/api/workbench/records`, { method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ workbenchId: 'workbench-project', collection: 'ideas', data: { text: '把验收清单整理成模板' } }) });
  assert.equal(created.status, 200);
  const list = await (await fetch(`${gatewayUrl}/api/workbench/records?workbenchId=workbench-project&collection=ideas`, { headers: { cookie } })).json();
  assert.equal(list.length, 1);
  assert.equal((await fetch(`${gatewayUrl}/api/workbench/records?workbenchId=workbench-project`)).status, 401);
});
