// S1 组织治理（企业服务 /v1/org/*）：能力目录、授权、发布权、连接、变更记录与共享空间。
// 判定复用 V1 策略，这里验证可见性来自服务端、管理权按组织边界收窄、空间不跨组织。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { issue } from '../enterprise/credential.js';
import { keys, start, stop } from './support.mjs';

let enterprise;
let base;

const credential = (sub, oid, claims = {}) => issue(keys.signing, { sub, tid: oid === 'plant-b' ? 'tenant-b' : 'tenant-a', oid, aud: 'wanwu-enterprise', hid: 'test-host', ...claims });
const call = async (token, path, body, method) => {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

before(async () => {
  enterprise = start('enterprise/service.js', 'ENTERPRISE_READY',
    { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin });
  base = `http://127.0.0.1:${(await enterprise.ready).port}`;
});
after(async () => { await stop(enterprise.child); });

test('能力目录按当前组织与范围判定，不跨租户', async () => {
  const li = await call(credential('li', 'factory-1'), '/v1/org/capabilities');
  assert.equal(li.status, 200);
  const ids = li.body.map(row => row.id);
  assert.ok(ids.includes('cap-workbench-design'), '本组织能力可见');
  assert.ok(ids.includes('cap-model-deepseek'), 'tenant 范围能力可见');
  assert.ok(ids.includes('cap-workbench-cost'), 'org-tree 能力对下级可见');
  assert.ok(!ids.includes('cap-tool-sheet'), '其他组织（一号产线）能力不可见');
  assert.ok(!ids.some(id => id.startsWith('cap-b-')), '其他租户能力不可见');

  const zhao = await call(credential('zhao', 'factory-2'), '/v1/org/capabilities');
  assert.ok(!zhao.body.map(row => row.id).includes('cap-workbench-design'), '跨组织编辑角色不连带可见');

  const tenantAdmin = await call(credential('a-admin', 'group'), '/v1/org/capabilities');
  assert.ok(tenantAdmin.body.length > li.body.length, '租户管理员可读本租户全部能力');
});

test('停用用户在下一次调用即被拒', async () => {
  const before = await call(credential('wang', 'line-1'), '/v1/org/capabilities');
  assert.equal(before.status, 200);
  await fetch(`${base}/admin/users/wang`, { method: 'POST', headers: { 'x-admin-key': keys.admin, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'disabled' }) });
  const after = await call(credential('wang', 'line-1'), '/v1/org/capabilities');
  assert.equal(after.status, 401);
  assert.equal(after.body.code, 'ACTOR_INACTIVE');
  await fetch(`${base}/admin/users/wang`, { method: 'POST', headers: { 'x-admin-key': keys.admin, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'active' }) });
});

test('管理权按组织边界收窄：组织管理员可改本组织，编辑者与跨组织都拒绝', async () => {
  const sun = credential('sun', 'factory-1');
  assert.equal((await call(sun, '/v1/org/capabilities/cap-workbench-cost', { enabled: false })).status, 200);
  // 集团文档助理由 a-admin 维护、属于集团组织：编辑者只能读，不能改。
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/capabilities/cap-model-deepseek', { enabled: false })).body.code, 'MANAGE_DENIED');
  // 一号产线的能力对 factory-1 的组织管理员不可见（org 范围），按 404 处理，避免探测。
  const cross = await call(sun, '/v1/org/capabilities/cap-tool-sheet', { enabled: false });
  assert.equal(cross.status, 404);
});

test('版本发布只给发布权成员，且只能是已登记版本', async () => {
  const sun = credential('sun', 'factory-1');
  assert.equal((await call(sun, '/v1/org/capabilities/cap-workbench-design', { version: '9.9.9' })).body.code, 'UNKNOWN_VERSION');
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/capabilities/cap-workbench-design', { version: '1.1.0' })).body.code, 'PUBLISH_DENIED');
  const published = await call(sun, '/v1/org/capabilities/cap-workbench-design', { version: '1.1.0' });
  assert.equal(published.status, 200);
  assert.equal(published.body.version, '1.1.0');
});

test('使用授权写入后立即影响可见性，非管理员不能授权', async () => {
  const sun = credential('sun', 'factory-1');
  const zhao = credential('zhao', 'factory-2');
  const before = (await call(zhao, '/v1/org/capabilities')).body.map(row => row.id);
  assert.ok(!before.includes('cap-workbench-design'));
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/capabilities/cap-workbench-design/grants', { memberIds: ['zhao'] })).status, 403);
  assert.equal((await call(sun, '/v1/org/capabilities/cap-workbench-design/grants', { memberIds: ['zhao'] })).status, 200);
  const after = (await call(zhao, '/v1/org/capabilities')).body.map(row => row.id);
  assert.ok(after.includes('cap-workbench-design'), '显式授权授予读取');
});

test('连接由租户管理员维护，只做地址校验并影响能力就绪状态', async () => {
  const admin = credential('a-admin', 'group');
  assert.equal((await call(admin, '/v1/org/connections', { name: '新系统', type: '业务系统', endpoint: 'not-a-url' })).body.code, 'INVALID_ENDPOINT');
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/connections', { name: 'x', endpoint: 'https://x.example' })).status, 403);
  const created = await call(admin, '/v1/org/connections', { name: '工单系统', type: '业务系统', endpoint: 'https://ticket.example' });
  assert.equal(created.status, 200);
  assert.equal(created.body.status, '待检测');
  const checked = await call(admin, `/v1/org/connections/${created.body.id}/check`, {});
  assert.equal(checked.body.status, '正常');
});

test('变更记录是审计投影，只对管理员开放', async () => {
  const admin = credential('a-admin', 'group');
  const rows = await call(admin, '/v1/org/changes');
  assert.equal(rows.status, 200);
  assert.ok(rows.body.some(row => row.action === 'update-grants'));
  const filtered = await call(admin, '/v1/org/changes?objectId=cap-workbench-design');
  assert.ok(filtered.body.length > 0 && filtered.body.every(row => row.objectId === 'cap-workbench-design'));
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/changes')).status, 403);
});

test('成员列表按组织范围返回，普通成员无权查看', async () => {
  const admin = credential('a-admin', 'group');
  const rows = await call(admin, '/v1/org/members');
  assert.equal(rows.status, 200);
  assert.ok(rows.body.some(row => row.userId === 'li'));
  assert.ok(!rows.body.some(row => row.userId === 'b-admin'), '不带其他租户成员');
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/members')).status, 403);
  const orgAdmin = await call(credential('sun', 'factory-1'), '/v1/org/members');
  assert.ok(orgAdmin.body.some(row => row.userId === 'wang'), '组织管理员可看到下级组织成员');
});

test('共享空间限本组织，成员角色决定能否写入', async () => {
  const li = credential('li', 'factory-1');
  const spaces = await call(li, '/v1/org/spaces');
  assert.equal(spaces.status, 200);
  assert.ok(spaces.body.some(row => row.id === 'space-factory-1'));

  // 只读成员不能写；跨组织成员不能加入。
  assert.equal((await call(credential('zhao', 'factory-1'), '/v1/org/spaces/space-factory-1/files', { file: { name: 'a.pdf' } })).status, 403);
  assert.equal((await call(li, '/v1/org/spaces/space-factory-1/members', { userId: 'wang', role: 'member' })).body.code, 'MEMBER_OUT_OF_ORG');
  assert.equal((await call(li, '/v1/org/spaces/space-factory-1/members', { userId: 'sun', role: 'member' })).status, 200);

  // 非成员看不到；其他组织、其他租户按 404 处理。
  assert.equal((await call(credential('zhao', 'factory-2'), '/v1/org/spaces/space-factory-1')).status, 404);
  assert.equal((await call(credential('b-admin', 'plant-b'), '/v1/org/spaces/space-factory-1')).status, 404);
  const created = await call(li, '/v1/org/spaces', { name: '一号工厂评审空间' });
  assert.equal(created.status, 200);
  assert.equal(created.body.orgId, 'factory-1');
  assert.equal((await call(li, '/v1/org/spaces', { name: '一号工厂评审空间' })).body.code, 'NAME_TAKEN');
});

test('空间内可挂助理与文件，引用去重', async () => {
  const li = credential('li', 'factory-1');
  const first = await call(li, '/v1/org/spaces/space-factory-1/assistants', { assistantId: 'cap-assistant-docs' });
  assert.equal(first.status, 200);
  const second = await call(li, '/v1/org/spaces/space-factory-1/assistants', { assistantId: 'cap-assistant-docs' });
  assert.equal(second.body.assistantIds.filter(id => id === 'cap-assistant-docs').length, 1, '同一助理不重复挂载');
  const folder = await call(li, '/v1/org/spaces/space-factory-1/folders', { folder: { name: '评审材料' } });
  assert.equal(folder.status, 200);
  assert.equal((await call(li, '/v1/org/spaces/space-factory-1/folders', { folder: { name: '评审材料' } })).body.code, 'NAME_TAKEN');
  const folderId = folder.body.folders[0].id;
  const file = await call(li, '/v1/org/spaces/space-factory-1/files', { file: { name: 'a.pdf', type: 'pdf', content: 'x', folderId } });
  assert.equal(file.status, 200);
  assert.equal(file.body.files.length, 1);
  assert.equal(file.body.files[0].folderId, folderId);
  assert.equal((await call(li, '/v1/org/spaces/space-factory-1/files', {})).body.code, 'INVALID_NAME');
});

test('部门树取自目录，管理员可新增成员并立即生效', async () => {
  const admin = credential('a-admin', 'group');
  const departments = await call(admin, '/v1/org/departments');
  assert.equal(departments.status, 200);
  assert.ok(departments.body.some(row => row.id === 'factory-1' && row.parentId === 'group'));

  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/members', { name: '新同事', orgId: 'factory-1' })).status, 403);
  const created = await call(admin, '/v1/org/members', { name: '新同事', orgId: 'factory-1', role: 'editor' });
  assert.equal(created.status, 200);
  assert.equal(created.body.memberships[0].role, 'editor');
  assert.equal((await call(admin, '/v1/org/members', { name: '新同事', orgId: 'factory-1' })).body.code, 'NAME_TAKEN');
  const listed = await call(admin, '/v1/org/members');
  assert.ok(listed.body.some(row => row.userId === created.body.userId));
});

test('修改与调岗按组织边界收窄，停用后该成员凭证立即失效', async () => {
  const sun = credential('sun', 'factory-1');
  const admin = credential('a-admin', 'group');
  const created = await call(admin, '/v1/org/members', { name: '调动测试', orgId: 'factory-1', role: 'viewer' });
  const userId = created.body.userId;

  // 组织管理员可以改本组织成员；不能把他调到管理范围外的组织。
  const moved = await call(sun, `/v1/org/members/${userId}/transfer`, { orgId: 'factory-1', role: 'editor' });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.memberships[0].role, 'editor');
  assert.equal((await call(sun, `/v1/org/members/${userId}/transfer`, { orgId: 'plant-b' })).body.code, 'UNKNOWN_ORG');

  assert.equal((await call(sun, `/v1/org/members/${userId}`, { status: 'disabled' })).status, 200);
  const token = issue(keys.signing, { sub: userId, tid: 'tenant-a', oid: 'factory-1', aud: 'wanwu-enterprise', hid: 'test-host' });
  assert.equal((await call(token, '/v1/org/capabilities')).status, 401);
});

test('连接启停只给租户管理员，停用后引用它的能力不就绪', async () => {
  const admin = credential('a-admin', 'group');
  const disabled = await call(admin, '/v1/org/connections/conn-mes/enabled', { enabled: false });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.status, '已停用');
  const capability = (await call(admin, '/v1/org/capabilities')).body.find(row => row.connectionId === 'conn-mes');
  assert.equal(capability.ready, false);
  assert.equal((await call(credential('sun', 'factory-1'), '/v1/org/connections/conn-mes/enabled', { enabled: true })).status, 403);
  assert.equal((await call(admin, '/v1/org/connections/conn-mes/enabled', { enabled: true })).body.status, '待检测');
});

test('组织资源可新建草稿并发布版本', async () => {
  const admin = credential('a-admin', 'group');
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/capabilities', { name: 'x', type: '知识', orgId: 'group' })).status, 403);
  assert.equal((await call(admin, '/v1/org/capabilities', { name: 'x', type: '不存在的类型', orgId: 'group' })).body.code, 'INVALID_TYPE');
  const created = await call(admin, '/v1/org/capabilities', { name: '验收知识库', type: '知识', description: '验收用', orgId: 'group' });
  assert.equal(created.status, 200);
  assert.equal(created.body.enabled, false);
  assert.deepEqual(created.body.availableVersions, []);
  const id = created.body.id;

  assert.equal((await call(admin, `/v1/org/capabilities/${id}/versions`, { version: 'v1' })).body.code, 'INVALID_VERSION');
  const published = await call(admin, `/v1/org/capabilities/${id}/versions`, { version: '1.0.0' });
  assert.equal(published.status, 200);
  assert.equal(published.body.version, '1.0.0');
  assert.deepEqual(published.body.availableVersions, ['1.0.0']);
  assert.equal((await call(admin, `/v1/org/capabilities/${id}/versions`, { version: '1.0.0' })).body.code, 'VERSION_TAKEN');
  // 发布后仍处于停用状态，需要显式启用。
  const enabled = await call(admin, `/v1/org/capabilities/${id}`, { enabled: true });
  assert.equal(enabled.body.enabled, true);
});

test('组织助理能力派生自组织助理目录，写入走助理接口', async () => {
  const admin = credential('a-admin', 'group');
  const rows = (await call(admin, '/v1/org/capabilities')).body;
  const assistant = rows.find(row => row.id === 'assistant-org-documents');
  assert.ok(assistant, '组织助理能力来自组织助理目录');
  assert.equal(assistant.type, '组织助理');
  assert.equal(assistant.version, '1.0.0');
  assert.deepEqual(assistant.availableVersions, ['1.0.0']);
  assert.deepEqual(assistant.grants.map(grant => grant.userId).sort(), ['a-admin', 'li', 'sun', 'wang']);
  assert.equal((await call(admin, '/v1/org/capabilities/assistant-org-documents', { version: '9.9.9' })).body.code, 'ASSISTANT_CONFIG_API');
  assert.equal((await call(admin, '/v1/org/capabilities/assistant-org-documents/grants', { memberIds: ['li'] })).body.code, 'ASSISTANT_CONFIG_API');
});

test('AI 员工能力派生自员工目录，版本与授权一致，写入走员工接口', async () => {
  const admin = credential('a-admin', 'group');
  const rows = (await call(admin, '/v1/org/capabilities')).body;
  const employee = rows.find(row => row.id === 'employee-service');
  assert.ok(employee, '员工能力来自员工目录');
  assert.equal(employee.type, 'AI 员工');
  assert.equal(employee.version, '1.0.0');
  assert.deepEqual(employee.availableVersions, ['1.0.0']);
  assert.deepEqual(employee.grants.map(grant => grant.userId).sort(), ['a-admin', 'li', 'sun', 'wang']);
  assert.equal(employee.enabled, true);

  // 能力接口不再承载员工配置与授权，避免与员工目录产生分叉。
  assert.equal((await call(admin, '/v1/org/capabilities/employee-service', { version: '2.0.0' })).body.code, 'EMPLOYEE_CONFIG_API');
  assert.equal((await call(admin, '/v1/org/capabilities/employee-service/grants', { memberIds: ['li'] })).body.code, 'EMPLOYEE_CONFIG_API');
});

test('网关 /api/org/* 用会话访问，未登录拒绝，管理页写入仍由企业服务判定', async () => {
  const { startStack } = await import('./support.mjs');
  const stack = await startStack();
  try {
    const login = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'li', orgId: 'factory-1' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const list = await fetch(`${stack.gatewayUrl}/api/org/capabilities`, { headers: { cookie } });
    assert.equal(list.status, 200);
    const ids = (await list.json()).map(row => row.id);
    assert.ok(ids.includes('cap-workbench-design'));

    assert.equal((await fetch(`${stack.gatewayUrl}/api/org/members`, { headers: { cookie } })).status, 403);
    assert.equal((await fetch(`${stack.gatewayUrl}/api/org/capabilities`)).status, 401);

    const update = await fetch(`${stack.gatewayUrl}/api/org/capabilities/cap-model-deepseek`, { method: 'POST',
      headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
    assert.equal(update.status, 403, '编辑者不能改集团能力');

    // 管理端新增成员后，网关账号目录下一次刷新即可见并可登录（目录以企业服务为准）。
    const adminLogin = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'a-admin', orgId: 'group' }) });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    const created = await fetch(`${stack.gatewayUrl}/api/org/members`, { method: 'POST',
      headers: { cookie: adminCookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: '网关同步成员', orgId: 'group', role: 'viewer' }) });
    assert.equal(created.status, 200);
    const memberId = (await created.json()).userId;
    let seen = false;
    for (let attempt = 0; attempt < 12 && !seen; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 300));
      const options = await (await fetch(`${stack.gatewayUrl}/login-options`)).json();
      seen = options.some(user => user.id === memberId);
    }
    assert.ok(seen, '网关的账号目录应来自企业服务');
    const memberLogin = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: memberId, orgId: 'group' }) });
    assert.equal(memberLogin.status, 200, '新增成员可登录');
  } finally { await stack.close(); }
});
