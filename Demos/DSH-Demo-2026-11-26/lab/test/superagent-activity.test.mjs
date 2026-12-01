import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { call } from '../enterprise/http.js';
import { issue } from '../enterprise/credential.js';
import { checkPackage } from '../devkit/lib/scan.js';
import { keys, start, startStack, stop } from './support.mjs';

const plugin = fileURLToPath(new URL('../plugins/superagent-activity/', import.meta.url));
const endpoint = '/dsh/api/wanwu/superagent-activity';
const members = {};
let stack;
before(async () => {
  stack = await startStack({ flavor: 'web', extraBundles: { '@wanwu/superagent-activity': plugin }, enterpriseEnv: { SUPERAGENT_FIXTURE: '1' } });
});
after(async () => { await stack?.close(); });

async function enter(userId, orgId) {
  const login = await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId, orgId } });
  assert.equal(login.status, 200);
  const member = { token: login.body.token, cookie: `wanwu_session=${login.body.token}` };
  const entry = await fetch(`${stack.gatewayUrl}/agent`, { headers: { cookie: member.cookie }, redirect: 'manual' });
  assert.equal(entry.status, 303);
  const handoff = await fetch(`${stack.gatewayUrl}${entry.headers.get('location')}`, { headers: { cookie: member.cookie }, redirect: 'manual' });
  assert.equal(handoff.status, 303);
  member.dshCookie = handoff.headers.get('set-cookie').split(';')[0];
  member.cookie += `; ${member.dshCookie}`;
  members[userId] = member;
}
const request = (user, suffix = '', options = {}) => fetch(`${stack.gatewayUrl}${endpoint}${suffix}`, {
  redirect: 'manual', ...options, headers: { cookie: members[user]?.cookie ?? '', ...options.headers },
});
const gateway = (user, path, body) => call(`${stack.gatewayUrl}${path}`, {
  method: 'POST', headers: { authorization: `Bearer ${members[user].token}` }, body,
});
const credential = (sub, oid, tid = 'tenant-a') => ({ authorization: `Bearer ${issue(keys.signing, { sub, tid, oid, hid: 'activity-test', aud: 'wanwu-enterprise', ttlSeconds: 3600 })}` });
const admin = (user, body) => call(`${stack.enterpriseUrl}/admin/users/${user}`, { method: 'POST', headers: { 'x-admin-key': keys.admin }, body });

test('页面包通过准入检查并由真实 DSH 加载；工作台与 DSH 双层认证、同源校验生效', async () => {
  const checked = checkPackage(plugin);
  assert.equal(checked.blocked, false, JSON.stringify(checked.findings));
  assert.equal((await request('anonymous')).status, 303);
  await enter('li', 'factory-1');
  assert.equal((await request('li', '', { headers: { cookie: `wanwu_session=${members.li.token}` } })).status, 401);
  assert.equal((await request('li', '', { headers: { origin: 'https://untrusted.example' } })).status, 403);
  const html = await (await fetch(`${stack.gatewayUrl}/dsh/`, { headers: { cookie: members.li.cookie } })).text();
  assert.match(html, /@wanwu\/superagent-activity/);
  const result = await request('li');
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal((await result.json()).mode, 'fixture');
});

test('来源、活动和统计一起按成员、组织、租户隔离；宽事件范围不能越过私有来源', async () => {
  const cases = [
    ['li', 'factory-1', ['ev-announcement', 'ev-comment', 'ev-issue', 'ev-pr', 'ev-private-summary'], ['sa-factory-1', 'sa-private', 'sa-tenant']],
    ['wang', 'line-1', ['ev-announcement', 'ev-issue'], ['sa-factory-1', 'sa-tenant']],
    ['zhao', 'factory-2', ['ev-announcement', 'ev-ci'], ['sa-factory-2', 'sa-tenant']],
    ['b-admin', 'plant-b', ['ev-b-issue'], ['sa-tenant-b']],
    ['a-admin', 'group', ['ev-announcement', 'ev-ci', 'ev-comment', 'ev-issue', 'ev-pr', 'ev-private-summary'], ['sa-factory-1', 'sa-factory-2', 'sa-private', 'sa-tenant']],
  ];
  for (const [user, org, events, sources] of cases) {
    if (!members[user]) await enter(user, org);
    const data = await (await request(user)).json();
    assert.deepEqual(data.events.map(row => row.id).sort(), events, user);
    assert.deepEqual(data.sources.map(row => row.id).sort(), sources, user);
    assert.deepEqual(data.summary, { events: events.length, sources: sources.length });
  }
  assert.equal((await request('wang', '?id=ev-private-summary')).status, 404);
  assert.equal((await request('wang', '?id=ev-pr')).status, 404);
  assert.equal((await request('li', '', { headers: { cookie: `wanwu_session=${members.li.token}; ${members['b-admin'].dshCookie}` } })).status, 401);
  const platform = await call(`${stack.enterpriseUrl}/v1/superagent/activity`, { headers: credential('p-admin', 'platform-ops', 'platform') });
  assert.equal(platform.status, 200);
  assert.deepEqual(platform.body.summary, { events: 0, sources: 0 });
});

test('浏览器身份参数不改变主体；详情不可枚举；只返回展示字段，不透出来源配置与事件原文元数据', async () => {
  const data = await (await request('li', '?userId=b-admin&tenantId=tenant-b&orgId=plant-b&source=sa-tenant-b', {
    headers: { 'x-user-id': 'b-admin', 'x-tenant-id': 'tenant-b', 'x-org-id': 'plant-b' },
  })).json();
  assert.deepEqual(data.member, { userId: 'li', tenantId: 'tenant-a', orgId: 'factory-1' });
  assert.equal(data.summary.events, 5);
  const hidden = await request('li', '?id=ev-b-issue');
  const missing = await request('li', '?id=does-not-exist');
  assert.equal(hidden.status, 404);
  assert.equal(missing.status, 404);
  assert.deepEqual(await hidden.json(), await missing.json());
  for (const user of ['li', 'a-admin', 'b-admin']) {
    const list = await (await request(user)).json();
    assert.deepEqual(Object.keys(list).sort(), ['events', 'member', 'mode', 'sources', 'summary']);
    for (const source of list.sources) {
      assert.deepEqual(Object.keys(source).sort(), ['health', 'id', 'title']);
      assert.deepEqual(Object.keys(source.health).sort(), ['at', 'detail', 'state']);
    }
    for (const row of list.events) {
      assert.deepEqual(Object.keys(row).sort(), ['actor', 'at', 'human', 'id', 'kind', 'sourceId', 'title']);
      const detail = await (await request(user, `?id=${row.id}`)).json();
      assert.deepEqual(Object.keys(detail.event).sort(), ['actor', 'at', 'human', 'id', 'kind', 'sourceId', 'text', 'title']);
      assert.doesNotMatch(JSON.stringify(detail), /fixture-.*-secret|private\.example|sample-thread/);
    }
    assert.doesNotMatch(JSON.stringify(list), /fixture-.*-secret|private\.example/);
  }
  const literal = await (await request('li', '?id=ev-comment')).json();
  assert.match(literal.event.text, /<img src=x/);
});

test('页面和企业服务均拒绝写入；完整管理员凭证也不能处理事件、修改设置或启动执行器', async () => {
  const headers = credential('a-admin', 'group');
  const before = await call(`${stack.enterpriseUrl}/v1/superagent/activity`, { headers });
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.ok([404, 405].includes((await request('a-admin', '', { method, body: '{}' })).status));
    for (const path of ['activity', 'activity/ev-issue', 'settings', 'triggers', 'executor/start', 'resume', 'reply']) {
      const result = await call(`${stack.enterpriseUrl}/v1/superagent/${path}`, { method, headers, body: { mode: 'auto', text: 'do not send' } });
      assert.equal(result.status, 405, `${method} ${path}`);
      assert.equal(result.body.code, 'ACTIVITY_READ_ONLY');
    }
  }
  assert.equal((await call(`${stack.enterpriseUrl}/v1/superagent/resume`, { headers })).status, 404);
  assert.equal((await call(`${stack.enterpriseUrl}/v1/superagent/activity`)).status, 401);
  assert.deepEqual((await call(`${stack.enterpriseUrl}/v1/superagent/activity`, { headers })).body, before.body);
  const audit = await call(`${stack.enterpriseUrl}/admin/audit`, { headers: { 'x-admin-key': keys.admin } });
  assert.ok(audit.body.some(row => row.action === 'superagent:write' && row.result === 'ACTIVITY_READ_ONLY'));
});

test('切组织和重启后旧地址读新上下文；撤销成员关系时未过期凭证也立即失效', async () => {
  assert.equal((await gateway('zhao', '/api/switch-org', { orgId: 'factory-1' })).status, 200);
  const changed = await (await request('zhao')).json();
  assert.equal(changed.member.orgId, 'factory-1');
  assert.deepEqual(changed.events.map(row => row.id).sort(), ['ev-announcement', 'ev-issue', 'ev-pr']);
  assert.equal((await request('zhao', '?id=ev-ci')).status, 404);
  assert.equal((await gateway('zhao', '/api/my/restart', {})).status, 200);
  assert.deepEqual((await (await request('zhao')).json()).events, changed.events);
  const headers = credential('zhao', 'factory-1');
  await admin('zhao', { memberships: [{ orgId: 'factory-2', role: 'editor' }] });
  for (const path of ['/v1/superagent/activity', '/v1/superagent/activity/ev-pr']) {
    const result = await call(`${stack.enterpriseUrl}${path}`, { headers });
    assert.equal(result.status, 403);
    assert.equal(result.body.code, 'NOT_A_MEMBER');
  }
  assert.equal((await request('zhao')).status, 403);
});

test('停用账号即拒绝列表和详情；退出工作台后旧页面不能继续请求', async () => {
  await admin('li', { status: 'disabled' });
  for (const suffix of ['', '?id=ev-comment']) {
    const response = await request('li', suffix);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'ACTOR_INACTIVE');
  }
  assert.equal((await gateway('wang', '/api/logout', {})).status, 200);
  const loggedOut = await request('wang');
  assert.equal(loggedOut.status, 303);
  assert.equal(loggedOut.headers.get('location'), '/workbench/');
});

test('普通企业服务默认不启用固定样本', async t => {
  const enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin });
  t.after(() => stop(enterprise.child));
  const { port } = await enterprise.ready;
  const result = await call(`http://127.0.0.1:${port}/v1/superagent/activity`, { headers: credential('li', 'factory-1') });
  assert.equal(result.status, 503);
  assert.equal(result.body.code, 'SUPERAGENT_NOT_CONFIGURED');
});
