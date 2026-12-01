// P 切片：平台管理员控制面。平台管理只看管理面（租户、插件审核与分发、平台用量与审计），
// 不自动获得客户租户业务数据；普通成员、租户管理员都进不来。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startStack } from './support.mjs';

let stack;
const login = async (userId, orgId) => {
  const response = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId, orgId }) });
  return response.headers.get('set-cookie').split(';')[0];
};
const call = async (path, body, cookie, method) => {
  const response = await fetch(`${stack.gatewayUrl}${path}`, { method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};

before(async () => { stack = await startStack(); });
after(async () => { await stack.close(); });

test('租户列表与新建租户，仅平台管理员可用', async () => {
  const platform = await login('p-admin', 'platform-ops');
  const tenants = await call('/api/platform/tenants', undefined, platform);
  assert.equal(tenants.status, 200);
  const ids = tenants.body.map(row => row.id);
  assert.ok(ids.includes('tenant-a') && ids.includes('tenant-b'));
  const tenantA = tenants.body.find(row => row.id === 'tenant-a');
  assert.equal(tenantA.users, 5);
  assert.ok(tenantA.orgs >= 4);

  const created = await call('/api/platform/tenants', { name: '验收新租户' }, platform);
  assert.equal(created.status, 200);
  assert.equal(created.body.name, '验收新租户');
  const after = await call('/api/platform/tenants', undefined, platform);
  assert.ok(after.body.some(row => row.id === created.body.id && row.users === 0));

  assert.equal((await call('/api/platform/tenants', { name: '' }, platform)).status, 400);
  // 租户管理员与普通成员都不能进平台管理。
  assert.equal((await call('/api/platform/tenants', undefined, await login('a-admin', 'group'))).status, 403);
  assert.equal((await call('/api/platform/tenants', undefined, await login('li', 'factory-1'))).status, 403);
});

test('平台审计跨租户、可用租户过滤；平台用量在未启用模型网关时明确不可用', async () => {
  const platform = await login('p-admin', 'platform-ops');
  const admin = await login('a-admin', 'group');
  // 制造一条组织审计记录。
  assert.equal((await call('/api/org/capabilities/cap-workbench-tender', { enabled: false }, admin)).status, 200);
  await call('/api/org/capabilities/cap-workbench-tender', { enabled: true }, admin);

  const audit = await call('/api/platform/audit?limit=100', undefined, platform);
  assert.equal(audit.status, 200);
  assert.ok(audit.body.rows.some(row => row.tenantId === 'tenant-a' && row.userId === 'a-admin'));
  const filtered = await call('/api/platform/audit?tenantId=tenant-b', undefined, platform);
  assert.ok(filtered.body.rows.every(row => row.tenantId === 'tenant-b'));

  const usage = await call('/api/platform/usage', undefined, platform);
  assert.equal(usage.status, 200);
  assert.equal(usage.body.available, false);

  assert.equal((await call('/api/platform/usage', undefined, await login('a-admin', 'group'))).status, 403);
});

test('插件审核与租户分发：平台未配置时明确 503', async () => {
  const platform = await login('p-admin', 'platform-ops');
  assert.equal((await call('/api/platform/plugins', undefined, platform)).status, 503);
  assert.equal((await call('/api/platform/plugins/review', { name: '@wanwu/kb', version: '1.0.0', decision: 'approved' }, platform)).status, 503);
});

test('租户状态：停用后登录被拒、已登录会话失效，平台可再启用', async () => {
  const platform = await login('p-admin', 'platform-ops');
  const li = await login('li', 'factory-1');
  assert.equal((await call('/api/me', undefined, li)).status, 200);

  const disabled = await call('/api/platform/tenants/tenant-b/status', { status: 'disabled' }, platform);
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.status, 'disabled');
  const blocked = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: 'b-admin', orgId: 'plant-b' }) });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'TENANT_DISABLED');
  assert.equal((await call('/api/platform/tenants/tenant-b/status', { status: 'bad' }, platform)).status, 400);

  // 停用后再点登录同样被拒；恢复后可以登录。
  assert.equal((await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: 'b-admin', orgId: 'plant-b' }) })).status, 403);
  assert.equal((await call('/api/platform/tenants/tenant-b/status', { status: 'active' }, platform)).body.status, 'active');
  const back = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: 'b-admin', orgId: 'plant-b' }) });
  assert.equal(back.status, 200);
});

test('租户成员目录、平台配置与状态审计', async () => {
  const platform = await login('p-admin', 'platform-ops');
  const members = await call('/api/platform/tenants/tenant-a/members', undefined, platform);
  assert.equal(members.status, 200);
  assert.equal(members.body.tenantId, 'tenant-a');
  assert.equal(members.body.members.length, 5);
  const li = members.body.members.find(row => row.id === 'li');
  assert.equal(li.name, '李工');
  assert.ok(Array.isArray(li.memberships));
  assert.equal((await call('/api/platform/tenants/tenant-a/members', undefined, await login('li', 'factory-1'))).status, 403);

  const settings = await call('/api/platform/settings', undefined, platform);
  assert.equal(settings.status, 200);
  assert.equal(settings.body.gateway.hostFlavor, 'slim');
  assert.equal(settings.body.model, null);
  assert.equal(settings.body.plugins, null);

  const audit = await call('/api/platform/audit?limit=50', undefined, platform);
  assert.ok(audit.body.rows.some(row => row.action === 'tenant-status'), '状态变更要进平台审计');
});

test('停用租户后已登录会话立即失效', async () => {
  const platform = await login('p-admin', 'platform-ops');
  const li = await login('li', 'factory-1');
  assert.equal((await call('/api/me', undefined, li)).status, 200);
  assert.equal((await call('/api/platform/tenants/tenant-a/status', { status: 'disabled' }, platform)).status, 200);
  const me = await call('/api/me', undefined, li);
  assert.equal(me.status, 401);
  assert.equal(me.body.code, 'TENANT_DISABLED');
  assert.equal((await call('/api/platform/tenants/tenant-a/status', { status: 'active' }, platform)).status, 200);
  assert.equal((await call('/api/me', undefined, li)).status, 200);
});

test('租户配额：成员上限生效、Token 配额可改，续期推进到期日', async () => {
  const platform = await login('p-admin', 'platform-ops');
  const admin = await login('a-admin', 'group');
  // tenant-a 现有 5 人：把成员配额设成 5，新增成员应被拒。
  assert.equal((await call('/api/platform/tenants/tenant-a/quota', { members: 5, tokensPerMonth: 1000000 }, platform)).status, 200);
  const blocked = await call('/api/org/members', { name: '超配额成员', orgId: 'group' }, admin);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'TENANT_QUOTA_EXCEEDED');
  assert.equal((await call('/api/platform/tenants/tenant-a/quota', { members: 6, tokensPerMonth: 1000000 }, platform)).status, 200);
  assert.equal((await call('/api/org/members', { name: '配额内成员', orgId: 'group' }, admin)).status, 200);

  assert.equal((await call('/api/platform/tenants/tenant-a/quota', { members: 0, tokensPerMonth: -1 }, platform)).status, 400);
  const tenants = await call('/api/platform/tenants', undefined, platform);
  const tenantA = tenants.body.find(row => row.id === 'tenant-a');
  assert.equal(tenantA.quota.members, 6);
  assert.equal(tenantA.renewalAt, '2027-11-17');

  const renewed = await call('/api/platform/tenants/tenant-a/renew', { months: 12 }, platform);
  assert.equal(renewed.status, 200);
  assert.equal(renewed.body.renewalAt, '2028-11-17');
  assert.equal((await call('/api/platform/tenants/tenant-a/renew', { months: 0 }, platform)).status, 400);
});

test('运行指标与健康检查：未启用模型网关/插件平台时如实报告', async () => {
  const platform = await login('p-admin', 'platform-ops');
  const metrics = await call('/api/platform/metrics', undefined, platform);
  assert.equal(metrics.status, 200);
  assert.ok(metrics.body.tenants.total >= 2);
  assert.ok(Number.isFinite(metrics.body.memoryBytes) && metrics.body.memoryBytes > 0);
  assert.ok(Number.isFinite(metrics.body.uptimeSeconds));

  const health = await call('/api/platform/health', undefined, platform);
  assert.equal(health.status, 200);
  const byName = Object.fromEntries(health.body.checks.map(row => [row.name, row.ok]));
  assert.equal(byName.enterprise, true);
  assert.equal(byName.gateway, true);
  assert.equal(byName.model, false);
  assert.equal(byName.plugins, false);
  assert.equal(health.body.ok, false);

  // 运行期改地址：未启用对应进程时明确 409，不假装成功。
  assert.equal((await call('/api/platform/settings', { modelUpstream: 'https://api.example.com' }, platform)).status, 409);
  assert.equal((await call('/api/platform/settings', { registryUrl: 'http://127.0.0.1:4873' }, platform)).status, 409);
  const settings = await call('/api/platform/settings', undefined, platform);
  assert.equal(settings.body.billing.pricePer1kTokens, 0.002);
  assert.equal((await call('/api/platform/metrics', undefined, await login('li', 'factory-1'))).status, 403);
});
