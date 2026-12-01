// S2 数字员工配置与版本：草稿→发布→生效版本；配置权、发布权与启停按组织边界收窄。
// 网关的员工目录改为从企业服务同步，因此这里的用例同时验证「目录不再写死在网关」。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { issue } from '../enterprise/credential.js';
import { keys, start, startStack, stop } from './support.mjs';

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

test('员工目录按租户与授权返回，管理员可要全量', async () => {
  const li = await call(credential('li', 'factory-1'), '/v1/org/employees');
  assert.equal(li.status, 200);
  assert.equal(li.body.length, 3);
  assert.ok(li.body.every(row => row.status === 'published' && row.allowedUserIds.includes('li')));
  assert.ok(li.body.every(row => row.versions.length >= 1 && row.activeVersion === '1.0.0'));

  const tenantB = await call(credential('b-admin', 'plant-b'), '/v1/org/employees');
  assert.deepEqual(tenantB.body.map(row => row.id), ['employee-office-b']);

  const admin = await call(credential('a-admin', 'group'), '/v1/org/employees?all=1');
  assert.equal(admin.body.length, 3);
  // 普通成员带 all=1 也不会放大范围。
  const liAll = await call(credential('li', 'factory-1'), '/v1/org/employees?all=1');
  assert.equal(liAll.body.length, 3);
});

test('草稿由管理员创建，负责人可配置，其他成员不能改', async () => {
  const admin = credential('a-admin', 'group');
  const created = await call(admin, '/v1/org/employees', { name: '巡检助手', orgId: 'group', role: '设备巡检', description: '按巡检计划汇总异常' });
  assert.equal(created.status, 200);
  assert.equal(created.body.status, 'draft');
  assert.equal(created.body.activeVersion, null);

  // 新建的草稿只有创建者（负责人）默认可见；其他人看不到。
  const liView = await call(credential('li', 'factory-1'), '/v1/org/employees?all=1');
  assert.ok(!liView.body.some(row => row.id === created.body.id), '草稿不进普通成员目录');

  const updated = await call(admin, `/v1/org/employees/${created.body.id}`, { instructions: '先核对设备台账，再汇总异常与建议。' });
  assert.equal(updated.status, 200);
  assert.match(updated.body.instructions, /设备台账/);
  assert.equal((await call(credential('li', 'factory-1'), `/v1/org/employees/${created.body.id}`, { name: '改个名' })).status, 403);
});

test('发布版本只给发布权，版本不可重复，发布后才进目录', async () => {
  const admin = credential('a-admin', 'group');
  const created = await call(admin, '/v1/org/employees', { name: '版本测试员工', orgId: 'group' });
  const id = created.body.id;
  assert.equal((await call(admin, `/v1/org/employees/${id}/status`, { status: 'published' })).body.code, 'NO_VERSION', '没有版本不能启用');
  assert.equal((await call(admin, `/v1/org/employees/${id}/versions`, { version: 'v1' })).body.code, 'INVALID_VERSION');
  const published = await call(admin, `/v1/org/employees/${id}/versions`, { version: '1.0.0' });
  assert.equal(published.status, 200);
  assert.equal(published.body.activeVersion, '1.0.0');
  assert.equal(published.body.status, 'published');
  assert.equal(published.body.versions[0].config.name, '版本测试员工');
  assert.equal((await call(admin, `/v1/org/employees/${id}/versions`, { version: '1.0.0' })).body.code, 'VERSION_TAKEN');

  // 发布权只给 publisherIds：孙工是集团组织管理员也不在此员工的发布权里。
  const sun = await call(credential('sun', 'factory-1'), `/v1/org/employees/${id}/versions`, { version: '1.1.0' });
  assert.equal(sun.status, 403);
  assert.equal(sun.body.code, 'PUBLISH_DENIED');
});

test('停用后不再出现在普通成员目录，重新启用恢复', async () => {
  const admin = credential('a-admin', 'group');
  const id = 'employee-design';
  assert.equal((await call(admin, `/v1/org/employees/${id}/status`, { status: 'disabled' })).status, 200);
  const li = await call(credential('li', 'factory-1'), '/v1/org/employees');
  assert.ok(!li.body.some(row => row.id === id));
  assert.equal((await call(admin, `/v1/org/employees/${id}/status`, { status: 'published' })).status, 200);
  const back = await call(credential('li', 'factory-1'), '/v1/org/employees');
  assert.ok(back.body.some(row => row.id === id));
});

test('网关的员工目录来自企业服务，新增员工可在网关侧看到', async () => {
  const stack = await startStack();
  try {
    const login = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'li', orgId: 'factory-1' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const state = await (await fetch(`${stack.gatewayUrl}/api/employees/state`, { headers: { cookie } })).json();
    assert.equal(state.employees.length, 3, '网关目录来自企业服务');

    // 企业服务侧新增并发布一个员工，网关下一次刷新后应能看到（管理员视角用授权用户 li）。
    const admin = await fetch(`${stack.enterpriseUrl}/admin/users`, { headers: { 'x-admin-key': keys.admin } });
    assert.equal(admin.status, 200);
    const created = await fetch(`${stack.enterpriseUrl}/v1/org/employees`, { method: 'POST',
      headers: { authorization: `Bearer ${issue(keys.signing, { sub: 'a-admin', tid: 'tenant-a', oid: 'group', aud: 'wanwu-enterprise', hid: 't' })}`,
        'content-type': 'application/json' },
      body: JSON.stringify({ name: '网关同步员工', orgId: 'group', allowed: true }) });
    assert.equal(created.status, 200);
    const id = (await created.json()).id;
    const published = await fetch(`${stack.enterpriseUrl}/v1/org/employees/${id}/versions`, { method: 'POST',
      headers: { authorization: `Bearer ${issue(keys.signing, { sub: 'a-admin', tid: 'tenant-a', oid: 'group', aud: 'wanwu-enterprise', hid: 't' })}`,
        'content-type': 'application/json' }, body: JSON.stringify({ version: '1.0.0' }) });
    assert.equal(published.status, 200);
    // 新员工的 allowedUserIds 默认只有创建者；这里直接验证目录条数来自企业服务而不是写死的三行。
    await fetch(`${stack.enterpriseUrl}/v1/org/employees/${id}`, { method: 'POST',
      headers: { authorization: `Bearer ${issue(keys.signing, { sub: 'a-admin', tid: 'tenant-a', oid: 'group', aud: 'wanwu-enterprise', hid: 't' })}`,
        'content-type': 'application/json' }, body: JSON.stringify({ allowedUserIds: ['a-admin', 'sun', 'li', 'wang'] }) });
    let seen = false;
    for (let attempt = 0; attempt < 12 && !seen; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 300));
      const next = await (await fetch(`${stack.gatewayUrl}/api/employees/state`, { headers: { cookie } })).json();
      seen = next.employees.some(row => row.id === id);
    }
    assert.ok(seen, '网关的员工目录应从企业服务同步');
  } finally { await stack.close(); }
});
