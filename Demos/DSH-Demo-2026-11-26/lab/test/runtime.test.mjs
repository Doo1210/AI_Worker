// V2 运行时隔离：网关＋每用户真实 DSH 0.2 Host＋企业服务，全部为独立进程。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { issue } from '../enterprise/credential.js';
import { call } from '../enterprise/http.js';
import { keys, startStack, stop } from './support.mjs';

const flavor = process.env.HOST_FLAVOR || 'slim';
let stack;
const tokens = {};
const measurements = [];

before(async () => { stack = await startStack({ flavor }); });
after(async () => {
  await stack?.close();
  const dir = fileURLToPath(new URL('../artifacts/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}runtime-${flavor}.json`, JSON.stringify({ flavor, at: new Date().toISOString(), measurements }, null, 2));
});

const api = (user, path, body) => call(`${stack.gatewayUrl}${path}`,
  { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${tokens[user]}` }, body });
const tool = async (user, name, args = {}) => (await api(user, '/api/invoke', { name, args })).body.result;
const ids = rows => rows.map(row => row.id).sort();
const value = result => result.value;

async function login(user, orgId) {
  const { status, body } = await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId: user, orgId } });
  assert.equal(status, 200);
  tokens[user] = body.token;
}

test('每个用户一个独立 DSH Host，经 DSH 工具管线取得各自可见资源', async () => {
  await login('li', 'factory-1');
  await login('wang', 'line-1');
  await login('b-admin', 'plant-b');
  const [li, wang, b] = await Promise.all([
    tool('li', 'wanwu_list_resources'), tool('wang', 'wanwu_list_resources'), tool('b-admin', 'wanwu_list_resources'),
  ]);
  assert.deepEqual(ids(value(li)), ['r-granted', 'r-org', 'r-private', 'r-root-public', 'r-tenant', 'r-tree']);
  assert.deepEqual(ids(value(wang)), ['r-root-public', 'r-tenant', 'r-tree']);
  assert.deepEqual(ids(value(b)), ['b-secret']);

  const hostInfo = await Promise.all(['li', 'wang', 'b-admin'].map(async user => ({ user, ...(await api(user, '/api/host')).body })));
  assert.equal(new Set(hostInfo.map(row => row.pid)).size, 3, '三个用户三个进程');
  for (const row of hostInfo) {
    assert.ok(row.tools.includes('wanwu_list_resources'));
    measurements.push({ user: row.user, pid: row.pid, bootMs: row.bootMs, rssMB: Math.round(row.rss / 1048576) });
  }
});

test('跨租户与越权访问在企业服务被拒，结果作为普通工具错误返回', async () => {
  const cross = await tool('b-admin', 'wanwu_read_resource', { id: 'r-tenant' });
  assert.equal(cross.isError, true);
  assert.match(cross.error.message, /资源不存在/);
  const write = await tool('wang', 'wanwu_write_resource', { id: 'r-tree', content: 'x' });
  assert.equal(write.isError, true);
  assert.match(write.error.message, /无权执行 write/);
  const ok = await tool('li', 'wanwu_write_resource', { id: 'r-org', content: '新规程' });
  assert.notEqual(ok.isError, true);
});

test('企业服务拒绝缺失、伪造、错受众、过期与已回收 Host 的凭证', async () => {
  const whoami = token => call(`${stack.enterpriseUrl}/v1/whoami`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const claims = { sub: 'li', tid: 'tenant-a', oid: 'factory-1', aud: 'wanwu-enterprise', hid: 'h-test' };
  assert.equal((await whoami()).body.code, 'CREDENTIAL_MALFORMED');
  assert.equal((await whoami(issue('wrong-key', claims))).body.code, 'CREDENTIAL_SIGNATURE');
  assert.equal((await whoami(issue(keys.signing, { ...claims, aud: 'other' }))).body.code, 'CREDENTIAL_AUDIENCE');
  assert.equal((await whoami(issue(keys.signing, { ...claims, ttlSeconds: -1 }))).body.code, 'CREDENTIAL_EXPIRED');
  const valid = issue(keys.signing, claims);
  assert.equal((await whoami(valid)).status, 200);
  await call(`${stack.enterpriseUrl}/admin/revoke-host`, { method: 'POST', headers: { 'x-admin-key': keys.admin }, body: { hostId: 'h-test' } });
  assert.equal((await whoami(valid)).body.code, 'HOST_REVOKED');
  // 网关凭证口：未知 Host 或错误 secret
  const credential = headers => call(`${stack.gatewayUrl}/internal/credential`, { method: 'POST', headers });
  assert.equal((await credential({ 'x-wanwu-host-id': 'nope', 'x-wanwu-host-secret': 'x' })).status, 401);
  const liHost = (await api('li', '/api/host')).body.hostId;
  assert.equal((await credential({ 'x-wanwu-host-id': liHost, 'x-wanwu-host-secret': 'guess' })).status, 401);
});

test('一个用户的 Host 崩溃不影响其他用户；下次请求重新拉起', async () => {
  const before = (await api('li', '/api/host')).body.pid;
  const crashed = await call(`${stack.gatewayUrl}/admin/crash-host`, { method: 'POST', headers: { 'x-admin-key': keys.admin }, body: { userId: 'li' } });
  assert.equal(crashed.status, 200);
  assert.equal(value(await tool('wang', 'wanwu_list_resources')).length, 3, '王工不受影响');
  const restarted = await api('li', '/api/host');
  assert.notEqual(restarted.body.pid, before);
  measurements.push({ user: 'li', event: 'restart-after-crash', bootMs: restarted.body.bootMs });
  assert.equal(value(await tool('li', 'wanwu_list_resources')).length, 6);
});

test('企业服务停止时 Host 存活、调用返回不可用；恢复后自动可用', async () => {
  await stop(stack.enterprise.child);
  const down = await tool('wang', 'wanwu_list_resources');
  assert.equal(down.isError, true);
  assert.equal((await api('wang', '/api/host')).status, 200, 'Host 仍存活');
  await stack.restartEnterprise();
  assert.equal(value(await tool('wang', 'wanwu_list_resources')).length, 3);
});

test('停用用户在下一次调用即生效，不等凭证过期', async () => {
  assert.equal(value(await tool('wang', 'wanwu_list_resources')).length, 3); // 先让 Host 缓存凭证
  await call(`${stack.enterpriseUrl}/admin/users/wang`, { method: 'POST', headers: { 'x-admin-key': keys.admin }, body: { status: 'disabled' } });
  const denied = await tool('wang', 'wanwu_list_resources');
  assert.equal(denied.isError, true);
  assert.match(denied.error.message, /已停用/);
});

test('切换组织会回收旧 Host，新 Host 按新组织上下文授权', async () => {
  await login('zhao', 'factory-2');
  assert.deepEqual(ids(value(await tool('zhao', 'wanwu_list_resources'))), ['r-granted', 'r-root-public', 'r-tenant']);
  const oldPid = (await api('zhao', '/api/host')).body.pid;
  assert.equal((await api('zhao', '/api/switch-org', { orgId: 'factory-1' })).status, 200);
  assert.deepEqual(ids(value(await tool('zhao', 'wanwu_list_resources'))), ['r-granted', 'r-org', 'r-root-public', 'r-tenant', 'r-tree']);
  assert.notEqual((await api('zhao', '/api/host')).body.pid, oldPid);
  assert.equal((await api('zhao', '/api/switch-org', { orgId: 'line-1' })).body.code, 'NOT_A_MEMBER');
});
