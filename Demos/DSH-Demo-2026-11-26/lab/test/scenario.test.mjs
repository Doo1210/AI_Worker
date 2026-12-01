// B 切片：个人自动化与场景任务。规则按用户私有，运行记录对管理员可见；
// 场景任务按租户/组织可见，状态机由所有者或管理员推进。
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { keys, startStack } from './support.mjs';

let stack;
let cookie;
const call = async (path, body, auth = cookie) => {
  const response = await fetch(`${stack.gatewayUrl}${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...(auth ? { cookie: auth } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const login = async (userId, orgId) => {
  const response = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId, orgId }) });
  return response.headers.get('set-cookie').split(';')[0];
};

before(async () => {
  stack = await startStack();
  cookie = await login('li', 'factory-1');
});
after(async () => { await stack.close(); });

test('个人自动化：规则私有、手动运行留触发记录、记录事件按关键词匹配', async () => {
  const created = await call('/api/automations/rules', { name: '造价日报提醒', kind: 'record', keyword: '造价', prompt: '汇总今天的造价变更' });
  assert.equal(created.status, 200);
  assert.equal(created.body.userId, 'li');
  const id = created.body.id;

  const manual = await call(`/api/automations/rules/${id}/run`, {});
  assert.equal(manual.status, 200);
  assert.equal(manual.body.status, 'submitted');
  assert.equal(manual.body.triggeredBy, 'manual');

  const pushed = await fetch(`${stack.gatewayUrl}/internal/domain-event`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-key': keys.admin },
    body: JSON.stringify({ tenantId: 'tenant-a', orgId: 'factory-1', text: '造价记录更新：某项目' }) });
  assert.equal((await pushed.json()).matched, 1);

  const state = await call('/api/automations');
  assert.equal(state.body.rules.length, 1);
  assert.equal(state.body.runs.length, 2);
  // 其他用户看不到别人的规则；租户管理员能看到运行记录（只读）。
  const zhao = await login('zhao', 'factory-1');
  const zhaoView = await call('/api/automations', undefined, zhao);
  assert.deepEqual(zhaoView.body.rules, []);
  const admin = await login('a-admin', 'group');
  const adminView = await call('/api/automations', undefined, admin);
  assert.equal(adminView.body.runs.length, 2);
  assert.deepEqual(adminView.body.rules, []);
});

test('个人自动化参数校验与删除', async () => {
  assert.equal((await call('/api/automations/rules', { name: '', prompt: 'x' })).status, 400);
  assert.equal((await call('/api/automations/rules', { name: 'x', prompt: 'x', kind: 'schedule', intervalSeconds: 5 })).body.code, 'INVALID_INTERVAL');
  const created = await call('/api/automations/rules', { name: '临时规则', prompt: '整理资料' });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const removed = await fetch(`${stack.gatewayUrl}/api/automations/rules/${created.body.id}`, { method: 'DELETE', headers: { cookie } });
  assert.equal(removed.status, 200);
  const rules = (await call('/api/automations')).body.rules;
  assert.ok(!rules.some(rule => rule.id === created.body.id));
});

test('场景任务：创建、列表、状态推进与跨组织隔离', async () => {
  const created = await call('/api/scenario-tasks', { workbenchId: 'workbench-design', title: 'ET-052 图纸发布', trigger: '图纸版本发布' });
  assert.equal(created.status, 200);
  assert.equal(created.body.status, 'pending');
  const id = created.body.id;

  const listed = await call('/api/scenario-tasks?workbenchId=workbench-design');
  assert.ok(listed.body.some(task => task.id === id));

  const moved = await call(`/api/scenario-tasks/${id}`, { status: 'review', result: '等待业务确认' });
  assert.equal(moved.body.status, 'review');
  assert.equal(moved.body.result, '等待业务确认');
  assert.equal((await call(`/api/scenario-tasks/${id}`, { status: 'unknown' })).body.code, 'INVALID_STATUS');

  const zhao = await login('zhao', 'factory-2');
  assert.equal((await call(`/api/scenario-tasks/${id}`, { status: 'done' }, zhao)).status, 404);
  const admin = await login('a-admin', 'group');
  assert.ok((await call('/api/scenario-tasks', undefined, admin)).body.some(task => task.id === id), '租户管理员可见本租户任务');
  assert.equal((await call('/api/scenario-tasks', undefined, zhao)).body.length, 0);
});

test('审计查询与用量端点（G 切片）', async () => {
  const admin = await login('a-admin', 'group');
  // 先制造一条审计：租户管理员启停能力。
  assert.equal((await call('/api/org/capabilities/cap-workbench-tender', { enabled: false }, admin)).status, 200);
  const audit = await call('/api/org/audit?limit=50', undefined, admin);
  assert.equal(audit.status, 200);
  assert.ok(audit.body.rows.some(row => row.userId === 'a-admin' && String(row.resourceId).includes('/v1/org/capabilities/cap-workbench-tender')), JSON.stringify(audit.body.rows.slice(0, 3)));
  assert.ok(audit.body.rows.every(row => row.tenantId === 'tenant-a'));
  const filtered = await call('/api/org/audit?action=org&limit=10', undefined, admin);
  assert.ok(filtered.body.rows.length >= 1);
  assert.ok(filtered.body.rows.every(row => String(row.action).includes('org')));
  assert.equal((await call('/api/org/audit', undefined, cookie)).status, 403, '成员不能看审计');
  const usage = await call('/api/org/usage', undefined, admin);
  assert.equal(usage.status, 200);
  assert.equal(usage.body.available, false, '未启用模型网关时明确不可用');
  assert.equal((await call('/api/org/usage', undefined, cookie)).status, 403);
  // 恢复启停状态，避免影响其它用例。
  await call('/api/org/capabilities/cap-workbench-tender', { enabled: true }, admin);
});
