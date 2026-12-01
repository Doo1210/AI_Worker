// S5 MCP 凭据随 Host 下发：连接由租户管理员维护，凭据只出现在交给本人 Host 的 /v1/mcp/servers 响应里，
// 治理接口（列表/保存/启停）一律脱敏；停用后不再下发，其他租户拿不到。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { issue } from '../enterprise/credential.js';
import { keys, start, stop } from './support.mjs';

let enterprise;
let base;
const credential = (sub, oid, claims = {}) => issue(keys.signing, { sub, tid: oid === 'plant-b' ? 'tenant-b' : 'tenant-a', oid,
  aud: 'wanwu-enterprise', hid: 'test-host', ...claims });
const call = async (token, path, body) => {
  const response = await fetch(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const secret = 'mcp-token-1';

before(async () => {
  enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin });
  base = `http://127.0.0.1:${(await enterprise.ready).port}`;
});
after(async () => { await stop(enterprise.child); });

test('连接凭据只写给租户管理员，治理接口一律脱敏', async () => {
  const admin = credential('a-admin', 'group');
  assert.equal((await call(credential('li', 'factory-1'), '/v1/org/connections/conn-mcp', { credential: secret })).status, 403);
  const saved = await call(admin, '/v1/org/connections/conn-mcp', { credential: secret });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.hasCredential, true);
  assert.equal('credential' in saved.body, false, '保存响应不回显凭据');

  const list = await call(admin, '/v1/org/connections');
  const mcp = list.body.find(row => row.id === 'conn-mcp');
  assert.equal(mcp.hasCredential, true);
  assert.equal('credential' in mcp, false, '列表不返回凭据');
  assert.equal((await call(admin, '/v1/org/connections/conn-mcp/check', {})).body.hasCredential, true);
});

test('凭据随 Host 下发：只返回本租户已启用的 MCP 连接', async () => {
  const li = credential('li', 'factory-1');
  // 连接默认不启用；启用后才随 Host 下发。
  assert.deepEqual((await call(li, '/v1/mcp/servers')).body, []);
  await call(credential('a-admin', 'group'), '/v1/org/connections/conn-mcp/enabled', { enabled: true });
  const servers = await call(li, '/v1/mcp/servers');
  assert.equal(servers.status, 200);
  assert.equal(servers.body.length, 1);
  assert.equal(servers.body[0].id, 'conn-mcp');
  assert.equal(servers.body[0].credential, secret);

  // 其他租户拿不到本租户的 MCP 凭据；模型与业务系统连接不在下发范围。
  const other = await call(credential('b-admin', 'plant-b'), '/v1/mcp/servers');
  assert.deepEqual(other.body, []);

  const admin = credential('a-admin', 'group');
  await call(admin, '/v1/org/connections/conn-mcp/enabled', { enabled: false });
  assert.deepEqual((await call(li, '/v1/mcp/servers')).body, [], '停用后不再下发');
  await call(admin, '/v1/org/connections/conn-mcp/enabled', { enabled: true });
  assert.equal((await call(li, '/v1/mcp/servers')).body.length, 1);
});

test('下发记审计，委托凭证同样受限', async () => {
  const delegated = credential('li', 'factory-1', { dlg: { task: 't-1', scope: 'read' } });
  assert.equal((await call(delegated, '/v1/mcp/servers')).status, 200);
  const audit = await (await fetch(`${base}/admin/audit`, { headers: { 'x-admin-key': keys.admin } })).json();
  assert.ok(audit.some(row => row.action === 'mcp:servers' && row.userId === 'li'));
});

test('Host 配置生成：每个 MCP 连接一条 dsh-mcp-client 配置，凭据只引用环境变量', async () => {
  const { mcpProfilePatch, prepareHome } = await import('../gateway/host.js');
  const { mkdtempSync, existsSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  assert.equal(mcpProfilePatch([]), '');
  const patch = mcpProfilePatch([
    { id: 'conn-mcp', serverName: 'mcp_conn_mcp', endpoint: 'https://mcp.example' },
    { id: 'conn-files', serverName: 'mcp_conn_files', endpoint: 'https://files.example' },
  ]);
  assert.match(patch, /- id: conn-mcp/);
  assert.match(patch, /name: '@deepseek-ai\/dsh-mcp-client'/);
  assert.match(patch, /serverName: "mcp_conn_mcp"/);
  assert.match(patch, /url: "https:\/\/mcp\.example"/);
  assert.match(patch, /WANWU_MCP_TOKEN_0/);
  assert.match(patch, /WANWU_MCP_TOKEN_1/);
  assert.doesNotMatch(patch, /Bearer [A-Za-z0-9]/);

  const home = mkdtempSync(join(tmpdir(), 'wanwu-mcp-home-'));
  prepareHome(home, { mcpServers: [{ id: 'conn-mcp', serverName: 'mcp_conn_mcp', endpoint: 'https://mcp.example' }] });
  const file = join(home, 'profiles', 'wanwu-user', 'cordis.patch.yml');
  assert.equal(existsSync(file), true);
  assert.match(readFileSync(file, 'utf8'), /dsh-mcp-client/);

  const plain = mkdtempSync(join(tmpdir(), 'wanwu-mcp-plain-'));
  prepareHome(plain, {});
  assert.equal(existsSync(join(plain, 'profiles', 'wanwu-user', 'cordis.patch.yml')), false, '没有 MCP 连接时不生成补丁');
});
