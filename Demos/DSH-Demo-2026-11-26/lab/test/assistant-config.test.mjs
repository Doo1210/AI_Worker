// S1 收尾：组织助理的配置、版本发布与可见性。普通成员只看到已发布且被授权的助理，
// 配置权与发布权分开，版号重复或格式错误被拒绝。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { issue } from '../enterprise/credential.js';
import { keys, start, stop } from './support.mjs';

let enterprise;
let base;
const credential = (sub, oid) => issue(keys.signing, { sub, tid: oid === 'plant-b' ? 'tenant-b' : 'tenant-a', oid, aud: 'wanwu-enterprise', hid: 'test-host' });
const call = async (token, path, body) => {
  const response = await fetch(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};

before(async () => {
  enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin });
  base = `http://127.0.0.1:${(await enterprise.ready).port}`;
});
after(async () => { await stop(enterprise.child); });

test('目录按授权与租户返回，管理员可看全量', async () => {
  const li = await call(credential('li', 'factory-1'), '/v1/org/assistants');
  assert.equal(li.status, 200);
  assert.deepEqual(li.body.map(row => row.id).sort(), ['assistant-org-documents', 'assistant-org-review']);
  const zhao = await call(credential('zhao', 'factory-2'), '/v1/org/assistants');
  assert.ok(!zhao.body.some(row => row.id === 'assistant-org-review'), '未授权的组织助理不可见');
  const other = await call(credential('b-admin', 'plant-b'), '/v1/org/assistants');
  assert.deepEqual(other.body, [], '其他租户为空');
  const admin = await call(credential('a-admin', 'group'), '/v1/org/assistants?all=1');
  assert.equal(admin.body.length, 2);
});

test('新建草稿、配置与发布，权限分开', async () => {
  const admin = credential('a-admin', 'group');
  const created = await call(admin, '/v1/org/assistants', { name: '会议纪要助理', orgId: 'group', description: '整理会议纪要' });
  assert.equal(created.status, 200);
  assert.equal(created.body.status, 'draft');
  const id = created.body.id;

  assert.equal((await call(credential('li', 'factory-1'), `/v1/org/assistants/${id}`, { name: '改名' })).status, 403);
  const updated = await call(admin, `/v1/org/assistants/${id}`, { instructions: '按议题、结论、待办整理。', allowedUserIds: ['a-admin', 'sun', 'li'] });
  assert.equal(updated.status, 200);
  assert.match(updated.body.instructions, /待办/);

  assert.equal((await call(admin, `/v1/org/assistants/${id}/status`, { status: 'published' })).body.code, 'NO_VERSION');
  assert.equal((await call(admin, `/v1/org/assistants/${id}/versions`, { version: 'v1' })).body.code, 'INVALID_VERSION');
  const published = await call(admin, `/v1/org/assistants/${id}/versions`, { version: '1.0.0' });
  assert.equal(published.status, 200);
  assert.equal(published.body.activeVersion, '1.0.0');
  assert.equal((await call(admin, `/v1/org/assistants/${id}/versions`, { version: '1.0.0' })).body.code, 'VERSION_TAKEN');

  // 发布后对授权成员可见。
  const li = await call(credential('li', 'factory-1'), '/v1/org/assistants');
  assert.ok(li.body.some(row => row.id === id));
});

test('发布权只给 publisherIds，停用后不再可见', async () => {
  const admin = credential('a-admin', 'group');
  const created = await call(admin, '/v1/org/assistants', { name: '发布权测试', orgId: 'group' });
  const id = created.body.id;
  await call(admin, `/v1/org/assistants/${id}/versions`, { version: '1.0.0' });
  await call(admin, `/v1/org/assistants/${id}`, { allowedUserIds: ['a-admin', 'li'] });
  // 孙工是集团组织管理员，但不在该助理的发布权里（org group 也不在他的组织范围内）。
  assert.equal((await call(credential('sun', 'factory-1'), `/v1/org/assistants/${id}/versions`, { version: '1.1.0' })).status, 403);
  assert.equal((await call(admin, `/v1/org/assistants/${id}/versions`, { version: '1.1.0' })).status, 200);

  await call(admin, `/v1/org/assistants/${id}/status`, { status: 'disabled' });
  const li = await call(credential('li', 'factory-1'), '/v1/org/assistants');
  assert.ok(!li.body.some(row => row.id === id), '停用后不再可见');
});
