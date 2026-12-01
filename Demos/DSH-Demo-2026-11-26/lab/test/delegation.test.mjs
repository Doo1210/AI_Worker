// V9 离线任务委托：用户离线后由平台到点拉起专用 Host，以委托凭证代用户执行。
// 本机拉起（local provider），与 V2 同一套进程。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call } from '../enterprise/http.js';
import { keys, startStack } from './support.mjs';

let stack;
const tokens = {};

before(async () => { stack = await startStack({ gatewayEnv: { TASK_MAX_SECONDS: '30' } }); });
after(async () => { await stack?.close(); });

const api = (user, method, path, body) => call(`${stack.gatewayUrl}${path}`,
  { method, headers: { Authorization: `Bearer ${tokens[user]}` }, body });
const admin = (path, body) => call(`${stack.enterpriseUrl}${path}`,
  { method: body ? 'POST' : 'GET', headers: { 'x-admin-key': keys.admin }, body });
async function login(user, orgId) {
  const { status, body } = await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId: user, orgId } });
  assert.equal(status, 200);
  tokens[user] = body.token;
}
async function createTask(user, task) {
  const { status, body } = await api(user, 'POST', '/api/tasks', task);
  assert.equal(status, 201, JSON.stringify(body));
  return body.taskId;
}
async function settle(user, taskId) {
  for (let i = 0; i < 120; i++) {
    const { body } = await api(user, 'GET', `/api/tasks/${taskId}`);
    if (!['scheduled', 'running'].includes(body.status) && body.hostRetired !== null) return body;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`任务 ${taskId} 未结束`);
}

test('用户登出后，任务按创建时的用户与组织由专用 Host 执行，结束即回收', async () => {
  await login('li', 'factory-1');
  await api('li', 'POST', '/api/invoke', { name: 'wanwu_list_resources', args: {} });
  const online = (await api('li', 'GET', '/api/host')).body.hostId;
  const taskId = await createTask('li', {
    delaySeconds: 1, steps: [{ name: 'wanwu_list_resources' }, { name: 'wanwu_read_resource', args: { id: 'r-private' } }],
  });
  await api('li', 'POST', '/api/logout');
  await login('li', 'factory-1');
  const task = await settle('li', taskId);
  assert.equal(task.status, 'succeeded', JSON.stringify(task));
  assert.equal(task.results[0].value.length, 6);
  assert.equal(task.results[1].value.content, '李工私有笔记正文');
  assert.notEqual(task.hostId, online, '任务使用专用 Host');
  assert.equal(task.hostRetired, 'task-succeeded');
  // 企业审计能区分"本人在线操作"与"任务代执行"
  const audit = (await admin('/admin/audit')).body.filter(row => row.hostId === task.hostId);
  assert.equal(audit.length, 2);
  assert.ok(audit.every(row => row.userId === 'li' && row.delegation?.task === taskId && row.delegation.scope === 'read'));
});

test('委托默认只读：写入被企业服务拒绝；同一用户在线时可写', async () => {
  const taskId = await createTask('li', { steps: [{ name: 'wanwu_write_resource', args: { id: 'r-private', content: '任务改写' } }] });
  const task = await settle('li', taskId);
  assert.equal(task.status, 'failed');
  assert.match(task.results[0].error, /只读/);
  const audit = (await admin('/admin/audit')).body.find(row => row.hostId === task.hostId);
  assert.equal(audit.result, 'DELEGATION_READ_ONLY');
  const online = (await api('li', 'POST', '/api/invoke', { name: 'wanwu_write_resource', args: { id: 'r-private', content: '本人改写' } })).body.result;
  assert.notEqual(online.isError, true);
});

test('显式声明写入范围的任务可写，但不超过用户本人权限（范围口径待定）', async () => {
  const taskId = await createTask('li', { scope: 'write', steps: [
    { name: 'wanwu_write_resource', args: { id: 'r-private', content: '任务改写' } },
    { name: 'wanwu_write_resource', args: { id: 'r-root-public', content: '越权改写' } },
  ] });
  const task = await settle('li', taskId);
  assert.equal(task.results[0].value.id, 'r-private');
  assert.match(task.results[1].error, /无权执行 write/);
});

test('任务执行前用户被停用：每次调用实时校验，任务失败', async () => {
  const taskId = await createTask('li', { delaySeconds: 1, steps: [{ name: 'wanwu_list_resources' }] });
  await admin('/admin/users/li', { status: 'disabled' });
  try {
    const task = await settle('li', taskId);
    assert.equal(task.status, 'failed');
    assert.match(task.results[0].error, /已停用/);
  } finally {
    await admin('/admin/users/li', { status: 'active' });
  }
});

test('任务固定创建时的组织上下文：创建后切组织不影响该任务', async () => {
  await login('zhao', 'factory-1');
  const taskId = await createTask('zhao', { delaySeconds: 1, steps: [{ name: 'wanwu_list_resources' }] });
  await api('zhao', 'POST', '/api/switch-org', { orgId: 'factory-2' });
  const task = await settle('zhao', taskId);
  assert.equal(task.orgId, 'factory-1');
  assert.deepEqual(task.results[0].value.map(row => row.id).sort(), ['r-granted', 'r-org', 'r-root-public', 'r-tenant', 'r-tree']);
});

test('超过最长运行时间：强制回收 Host，委托凭证随之作废', async () => {
  // 0.2 s 不够拉起 Host，任务必然超时
  const taskId = await createTask('li', { maxSeconds: 0.2, steps: [{ name: 'wanwu_list_resources' }] });
  const task = await settle('li', taskId);
  assert.equal(task.status, 'timeout');
  assert.equal(task.results.length, 0);
});

test('任务归属：其他用户看不到、取消不了；本人取消后不再执行', async () => {
  const taskId = await createTask('li', { delaySeconds: 30, steps: [{ name: 'wanwu_list_resources' }] });
  assert.equal((await api('zhao', 'GET', `/api/tasks/${taskId}`)).status, 404);
  assert.equal((await api('zhao', 'DELETE', `/api/tasks/${taskId}`)).status, 404);
  const cancelled = (await api('li', 'DELETE', `/api/tasks/${taskId}`)).body;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.hostId, undefined, '从未拉起 Host');
  assert.equal((await api('li', 'POST', '/api/tasks', { steps: [] })).status, 400);
  assert.equal((await api('li', 'POST', '/api/tasks', { scope: 'admin', steps: [{ name: 'x' }] })).status, 400);
});
