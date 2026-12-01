import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { call } from '../enterprise/http.js';
import { checkPackage } from '../devkit/lib/scan.js';
import { keys, startStack } from './support.mjs';

const plugin = fileURLToPath(new URL('../plugins/resource-board/', import.meta.url));
const endpoint = '/dsh/api/wanwu/resource-board';
let stack;
const members = {};
before(async () => {
  stack = await startStack({ flavor: 'web', extraBundles: { '@wanwu/resource-board': plugin } });
});
after(async () => { await stack?.close(); });

async function enter(user, org) {
  const login = await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId: user, orgId: org } });
  assert.equal(login.status, 200);
  const member = { token: login.body.token, cookie: `wanwu_session=${login.body.token}` };
  const entry = await fetch(`${stack.gatewayUrl}/agent`, { headers: { cookie: member.cookie }, redirect: 'manual' });
  assert.equal(entry.status, 303);
  assert.match(entry.headers.get('location'), /^\/dsh\/\?token=/);
  const handoff = await fetch(`${stack.gatewayUrl}${entry.headers.get('location')}`, { headers: { cookie: member.cookie }, redirect: 'manual' });
  assert.equal(handoff.status, 303, await handoff.text());
  member.dshCookie = handoff.headers.get('set-cookie').split(';')[0];
  member.cookie += `; ${member.dshCookie}`;
  members[user] = member;
  return member;
}
const request = (user, path = endpoint, options = {}) => fetch(`${stack.gatewayUrl}${path}`, {
  redirect: 'manual', ...options, headers: { cookie: members[user]?.cookie ?? '', ...options.headers },
});
const api = (user, path, body) => call(`${stack.gatewayUrl}${path}`, {
  headers: { authorization: `Bearer ${members[user].token}` }, ...(body === undefined ? {} : { method: 'POST', body }),
});

test('标准页面插件检查通过；网关与 DSH 双层登录；模块地址保留 /dsh/ 前缀', async () => {
  const checked = checkPackage(plugin);
  assert.equal(checked.blocked, false, JSON.stringify(checked.findings));
  const anonymous = await request('anonymous', endpoint);
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.get('location'), '/workbench/');
  await enter('li', 'factory-1');
  const unauthenticated = await request('li', endpoint, { headers: { cookie: `wanwu_session=${members.li.token}` } });
  assert.equal(unauthenticated.status, 401);
  const page = await request('li', '/dsh/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /@wanwu\/resource-board/);
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(match => new URL(match[1].replaceAll('&amp;', '&'), `${stack.gatewayUrl}/dsh/`));
  assert.ok(scripts.some(url => url.pathname.startsWith('/dsh/plugins/')));
  for (const url of scripts) assert.equal((await request('li', url.pathname + url.search)).status, 200, url.pathname);
  assert.equal((await request('li')).status, 200);
});

test('接口拒绝跨来源与写入；身份参数不能扩大权限；资源详情由企业服务授权', async () => {
  assert.equal((await request('li', endpoint, { headers: { origin: 'https://untrusted.example' } })).status, 403);
  const write = await request('li', endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.ok([404, 405].includes(write.status));
  const result = await (await request('li', `${endpoint}?userId=b-admin&tenantId=tenant-b&orgId=plant-b`)).json();
  assert.equal(result.member.userId, 'li');
  assert.equal(result.member.orgId, 'factory-1');
  assert.ok(result.resources.some(row => row.id === 'r-private'));
  assert.ok(result.resources.every(row => row.id !== 'b-secret'));
  assert.equal((await request('li', `${endpoint}?id=b-secret`)).status, 404);
  const detail = await (await request('li', `${endpoint}?id=r-org`)).json();
  assert.match(detail.resource.content, /巡检规程/);
});

test('两账号与两租户隔离；另一账号的 DSH Cookie 不能用于当前 Host', async () => {
  await enter('wang', 'line-1');
  await enter('b-admin', 'plant-b');
  const wang = await (await request('wang')).json();
  const other = await (await request('b-admin')).json();
  assert.deepEqual(wang.resources.map(row => row.id).sort(), ['r-root-public', 'r-tenant', 'r-tree']);
  assert.deepEqual(other.resources.map(row => row.id), ['b-secret']);
  const confused = await request('li', endpoint, { headers: { cookie: `wanwu_session=${members.li.token}; ${members['b-admin'].dshCookie}` } });
  assert.equal(confused.status, 401);
});

test('WebSocket 经 /dsh/ 转发，同样要求会话、本人 DSH Cookie 和同源', async () => {
  const upgrade = (cookie, origin = stack.gatewayUrl) => new Promise((resolve, reject) => {
    const url = new URL(stack.gatewayUrl);
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(`GET /dsh/api/remote.mux HTTP/1.1\r\nHost: ${url.host}\r\nOrigin: ${origin}\r\nCookie: ${cookie}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    });
    let response = '';
    socket.on('error', reject);
    socket.setTimeout(5000, () => socket.destroy(new Error('WebSocket 握手超时')));
    socket.on('data', chunk => {
      response += chunk;
      if (response.includes('\r\n')) { socket.destroy(); resolve(Number(response.split(' ')[1])); }
    });
  });
  assert.equal(await upgrade(members.li.cookie), 101);
  assert.equal(await upgrade(''), 401);
  assert.equal(await upgrade(`wanwu_session=${members.li.token}`), 401);
  assert.equal(await upgrade(members.li.cookie, 'https://untrusted.example'), 403);
  assert.equal(await upgrade(`wanwu_session=${members.li.token}; ${members['b-admin'].dshCookie}`), 401);
});

test('切组织与重启后旧地址按新上下文读取；停用账号即时拒绝', async () => {
  await enter('zhao', 'factory-2');
  const old = await (await request('zhao')).json();
  assert.equal(old.member.orgId, 'factory-2');
  assert.ok(!old.resources.some(row => row.id === 'r-org'));
  assert.equal((await api('zhao', '/api/switch-org', { orgId: 'factory-1' })).status, 200);
  const changed = await (await request('zhao')).json();
  assert.equal(changed.member.orgId, 'factory-1');
  assert.ok(changed.resources.some(row => row.id === 'r-org'));
  assert.equal((await api('zhao', '/api/my/restart', {})).status, 200);
  const restarted = await (await request('zhao')).json();
  assert.equal(restarted.member.orgId, 'factory-1');
  await call(`${stack.enterpriseUrl}/admin/users/zhao`, { method: 'POST', headers: { 'x-admin-key': keys.admin }, body: { status: 'disabled' } });
  const disabled = await request('zhao');
  assert.equal(disabled.status, 401);
  assert.equal((await disabled.json()).code, 'ACTOR_INACTIVE');
});

test('插件停用后旧页面接口失效；重新启用恢复；登出后旧地址不再访问', async () => {
  const profile = join(stack.labHome, 'li', 'profiles', 'wanwu-user', 'package.json');
  const manifest = JSON.parse(readFileSync(profile, 'utf8'));
  // web 档位使用固定组合，通过 profile 补丁停用 Host 条目。
  const patch = join(stack.labHome, 'li', 'profiles', 'wanwu-user', 'cordis.patch.yml');
  writeFileSync(patch, '- id: wanwu-resource-board\n  disabled: true\n');
  // 固定组合通过重启加载变更；市场安装的启停另由 pluginManager 管理。
  assert.equal((await api('li', '/api/my/restart', {})).status, 200);
  assert.equal((await request('li')).status, 404);
  writeFileSync(patch, '[]\n');
  assert.equal((await api('li', '/api/my/restart', {})).status, 200);
  assert.equal((await request('li')).status, 200);
  assert.ok(manifest.dsh.profile.bundles.includes('@wanwu/resource-board'));
  await api('li', '/api/logout', {});
  assert.equal((await request('li')).status, 303);
});
