import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { call } from '../enterprise/http.js';
import { v14Executor } from '../superagent/executor.js';
import { fixedTicket } from '../superagent/ticket-fixture.js';
import { modelFixture } from '../superagent/model-fixture.mjs';
import { employeeService } from '../gateway/employees.js';
import { keys, start, startStack, stop, tempHome } from './support.mjs';

const probe = fileURLToPath(new URL('./fixtures/superagent-probe/', import.meta.url));
let stack, model, env, token;
const adapters = [];
const api = (path, body, auth = token) => call(`${stack.gatewayUrl}${path}`, {
  headers: { authorization: `Bearer ${auth}` }, ...(body === undefined ? {} : { method: 'POST', body }),
});
const login = async (userId = 'li', orgId = 'factory-1') => (await api('/login', { userId, orgId }, '')).body.token;
const admin = (user, body) => call(`${stack.enterpriseUrl}/admin/users/${user}`, { method: 'POST', headers: { 'x-admin-key': keys.admin }, body });
const tasks = async () => (await api('/api/employees/state')).body.tasks;
const disk = task => join(stack.labHome, `li.task-${task.id.slice(0, 8)}`, 'personal-assistant.json');
async function until(check) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('固定 Ticket 未在预期时间进入目标状态');
}
function adapter(auth = () => token) {
  const events = [];
  const engine = Object.fromEntries(['assignmentStarted', 'inputsDelivered', 'inputsRead', 'turnEnded', 'deliveryFailed', 'report']
    .map(name => [name, (...args) => events.push({ name, args })]));
  const executor = v14Executor({ request: (path, body) => api(path, body, auth()), engine });
  adapters.push(executor);
  return { executor, events };
}
async function execute(ticket, current = adapter()) {
  current.executor.start(ticket, ticket.assignments.at(-1));
  await current.executor.drain();
  const binding = current.executor.bindings()[0];
  return { ...current, task: binding.taskId ? (await api(`/api/employees/tasks/${binding.taskId}`)).body : undefined };
}

before(async () => {
  model = await modelFixture({ slowMs: 3500 });
  env = { MODEL_GATEWAY_URL: model.url, PLUGINS_URL: 'http://127.0.0.1:1', MODEL_AUTH_KEY: 'test', MODEL_ADMIN_KEY: 'test',
    REGISTRY_KEY: 'test', PLATFORM_KEY: 'test', PUBLIC_URL: 'http://127.0.0.1' };
  stack = await startStack({ flavor: 'web', extraBundles: { 'superagent-probe': probe }, gatewayEnv: env });
  token = await login();
});
after(async () => { adapters.forEach(executor => executor.close()); await stack?.close(); await model?.close(); });

test('固定 Ticket → V14 → 真实 DSH 企业读取 → 回调与交付；委托凭证无法升级为写入', async () => {
  const ticket = fixedTicket('ticket-read', 'SA-LIST');
  ticket.mandate.actor = { source: 'github', id: 'b-admin' };
  const { executor, events, task } = await execute(ticket);
  assert.equal(task.status, '已完成', JSON.stringify(executor.errors));
  assert.equal(task.userId, 'li'); assert.equal(task.orgId, 'factory-1');
  assert.match(task.result, /r-private/); assert.doesNotMatch(task.result, /b-secret/);
  assert.equal(events.filter(row => row.name === 'assignmentStarted').length, 1);
  assert.equal(events.find(row => row.name === 'report').args[1].state, 'ready');
  assert.ok(events.find(row => row.name === 'inputsRead').args[1].includes(ticket.inputs[0].id));
  const state = JSON.parse(readFileSync(disk(task)));
  assert.equal(state.conversations[0].kind, 'superagent-task');
  const artifact = await api(`/api/employees/tasks/${task.id}/artifacts/${task.artifacts[0].id}`);
  assert.equal(artifact.body.content, task.result);
  const proof = JSON.parse(readFileSync(join(stack.labHome, `li.task-${task.id.slice(0, 8)}`, 'superagent-probe.json')));
  assert.deepEqual(proof.claims.dlg, { task: task.id, scope: 'read' });
  assert.equal(proof.claims.scp, undefined, '即便直接索要完整凭证，委托字段也必须保留');
  assert.equal(proof.writeStatus, 403); assert.equal(proof.writeResult.code, 'DELEGATION_READ_ONLY');
  await until(async () => (await call(`${stack.enterpriseUrl}/v1/whoami`, { headers: { authorization: `Bearer ${proof.token}` } })).body.code === 'HOST_REVOKED');
  assert.equal((await call(`${stack.gatewayUrl}/internal/credential`, { method: 'POST', headers: {
    'x-wanwu-host-id': proof.hostId, 'x-wanwu-host-secret': proof.hostSecret,
  } })).status, 401);
  const audit = (await call(`${stack.enterpriseUrl}/admin/audit`, { headers: { 'x-admin-key': keys.admin } })).body;
  assert.ok(audit.some(row => row.action === 'list' && row.delegation?.task === task.id && row.delegation.scope === 'read' && row.userId === 'li'));
  await execute(ticket, { executor, events });
  assert.equal((await tasks()).filter(row => row.superagent?.ticketId === ticket.id).length, 1, '重复 start 不创建第二份任务');
});

test('同组织、跨组织和跨租户不能读取或操作他人任务；Ticket 不能指定执行身份', async () => {
  const task = (await tasks())[0];
  for (const auth of [await login('sun'), await login('a-admin', 'group'), await login('b-admin', 'plant-b')]) {
    for (const [path, body] of [[`/api/employees/tasks/${task.id}`], [`/api/employees/tasks/${task.id}/cancel`, {}],
      [`/api/employees/tasks/${task.id}/retry`, {}], [`/api/employees/tasks/${task.id}/artifacts/${task.artifacts[0].id}`]]) {
      assert.equal((await api(path, body, auth)).status, 404);
    }
  }
  // 合成登录目录中李工只有一个组织；直接核验任务服务对同一用户不同组织的持久记录边界。
  const home = tempHome('wanwu-ticket-org-');
  copyFileSync(join(`${stack.labHome}-employee-work`, 'employees.json'), join(home, 'employees.json'));
  const service = employeeService({ home });
  await assert.rejects(service.route({ userId: 'li', tenantId: 'tenant-a', orgId: 'factory-2' }, `/api/employees/tasks/${task.id}`, {}), { status: 404 });
  const unauthorized = await login('zhao', 'factory-1');
  const denied = await execute(fixedTicket('ticket-unauthorized', 'SA-LIST'), adapter(() => unauthorized));
  assert.equal(denied.executor.errors[0].code, 'EMPLOYEE_NOT_FOUND');
  assert.equal(denied.task, undefined);
  const hidden = await execute(fixedTicket('ticket-hidden', 'SA-READ:b-secret'));
  assert.equal(hidden.task.status, '已完成');
  assert.match(hidden.task.result, /资源不存在/);
  assert.doesNotMatch(hidden.task.result, /星海工艺参数正文/);
});

test('待补充 → deliver → 同一会话交付；重复输入不再执行，重建适配器保留映射', async () => {
  const ticket = fixedTicket('ticket-wait', 'SA-WAIT');
  const first = await execute(ticket);
  assert.equal(first.task.status, '待补充');
  assert.equal(first.events.find(row => row.name === 'report').args[1].state, 'waiting');
  const conversation = JSON.parse(readFileSync(disk(first.task))).conversations[0].id;
  const input = { id: 'supplement-1', kind: 'text', text: 'SA-READ:r-org', at: new Date().toISOString() };
  ticket.inputs.push(input); ticket.undelivered = [input.id];
  const second = adapter();
  second.executor.deliver(ticket, ticket.assignments[0]);
  second.executor.deliver(ticket, ticket.assignments[0]);
  await second.executor.drain();
  const task = (await api(`/api/employees/tasks/${first.task.id}`)).body;
  assert.equal(task.status, '已完成'); assert.match(task.result, /巡检规程/);
  assert.equal(JSON.parse(readFileSync(disk(task))).conversations[0].id, conversation);
  assert.deepEqual(task.superagent.readInputIds, [ticket.inputs[0].id, input.id]);
  assert.equal(second.events.filter(row => row.name === 'report' && row.args[1].state === 'ready').length, 1);
  const requestCount = model.requests.length;
  assert.equal((await api(`/api/employees/tasks/${task.id}/supplement`, { inputIds: [input.id], text: input.text })).status, 200);
  assert.equal(model.requests.length, requestCount);
});

test('执行工具限定为企业读取和补充；模型请求命令或外部访问不能执行', async () => {
  for (const marker of ['SA-FORBIDDEN', 'SA-OUTBOUND']) {
    const result = await execute(fixedTicket(`ticket-${marker.toLowerCase()}`, marker));
    assert.equal(result.task.status, '已完成', JSON.stringify(result.executor.errors));
    assert.ok(result.task.toolCalls.every(row => row.status !== 'completed'), JSON.stringify(result.task.toolCalls));
    assert.doesNotMatch(result.task.result, /"stdout":"SHOULD_NOT_EXECUTE/);
  }
  assert.ok(model.requests.length > 0);
  const allowed = ['employee_list_resources', 'employee_read_resource', 'employee_request_input'];
  assert.ok(model.requests.some(request => request.tools?.length === 3));
  for (const request of model.requests) assert.ok((request.tools ?? []).every(tool => allowed.includes(tool.name)));
});

test('stop 取消运行中任务；迟到的模型回复不覆盖取消，也不会回调 ready', async () => {
  const ticket = fixedTicket('ticket-stop', 'SA-SLOW');
  const current = adapter();
  current.executor.start(ticket, ticket.assignments[0]);
  const task = await until(async () => (await tasks()).find(row => row.superagent?.ticketId === ticket.id && row.turnAccepted));
  current.executor.stop(ticket, ticket.assignments[0], '固定 Ticket 人工取消');
  await current.executor.drain();
  assert.equal((await api(`/api/employees/tasks/${task.id}`)).body.status, '已取消');
  assert.ok(!current.events.some(row => row.name === 'report' && row.args[1].state === 'ready'));
  assert.deepEqual((await api(`/api/employees/tasks/${task.id}`)).body.artifacts, []);
});

test('失败不会自动重试；显式新 Assignment 对应新任务，V14 重试也保留只读类型', async () => {
  const ticket = fixedTicket('ticket-failed', 'SA-FAIL');
  const first = await execute(ticket);
  assert.equal(first.task.status, '执行失败');
  assert.equal(first.events.find(row => row.name === 'report').args[1].state, 'failed');
  assert.equal((await api(`/api/employees/tasks/${first.task.id}/retry`, { scope: 'write', kind: 'employee-task' })).status, 200);
  await until(async () => (await api(`/api/employees/tasks/${first.task.id}`)).body.status === '已完成');
  assert.equal(JSON.parse(readFileSync(disk(first.task))).conversations[0].kind, 'superagent-task');
  ticket.assignments.push({ id: 'ticket-failed-assignment-2', state: 'pending', createdAt: new Date().toISOString() });
  ticket.inputs = [{ id: 'retry-input', kind: 'text', text: 'SA-LIST', at: new Date().toISOString() }]; ticket.undelivered = ['retry-input'];
  const second = await execute(ticket);
  assert.equal(second.task.status, '已完成');
  assert.notEqual(second.task.id, first.task.id);
  assert.notEqual(disk(second.task), disk(first.task));
});

test('停用和调岗即时拒绝任务/交付物/补充，不等旧会话或企业凭证过期', async () => {
  const ticket = fixedTicket('ticket-revoke', 'SA-WAIT');
  const first = await execute(ticket);
  await admin('li', { status: 'disabled' });
  assert.equal((await api(`/api/employees/tasks/${first.task.id}`)).status, 401);
  ticket.inputs.push({ id: 'revoked-input', kind: 'text', text: 'SA-LIST', at: new Date().toISOString() }); ticket.undelivered = ['revoked-input'];
  first.executor.deliver(ticket, ticket.assignments[0]); await first.executor.drain();
  assert.equal(first.executor.errors.at(-1).code, 'ACTOR_INACTIVE');
  assert.ok(first.events.some(row => row.name === 'deliveryFailed'));
  await admin('li', { status: 'active', memberships: [{ orgId: 'factory-2', role: 'editor' }] });
  assert.equal((await api(`/api/employees/tasks/${first.task.id}`)).body.code, 'NOT_A_MEMBER');
  await admin('li', { memberships: [{ orgId: 'factory-1', role: 'editor' }] });
  assert.equal((await api(`/api/employees/tasks/${first.task.id}`)).body.status, '待补充');
  await api(`/api/employees/tasks/${first.task.id}/cancel`, {});
});

test('网关重启后任务与绑定保留，运行中任务回报 blocked，不擅自恢复执行', async () => {
  const ticket = fixedTicket('ticket-restart', 'SA-SLOW');
  const first = adapter(); first.executor.start(ticket, ticket.assignments[0]);
  const task = await until(async () => (await tasks()).find(row => row.superagent?.ticketId === ticket.id && row.turnAccepted));
  first.executor.close(); await first.executor.drain();
  await stop(stack.gateway.child);
  stack.gateway = start('gateway/gateway.js', 'GATEWAY_READY', { GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: stack.enterpriseUrl,
    ENTERPRISE_ADMIN_KEY: keys.admin, LAB_HOME: stack.labHome, HOST_FLAVOR: 'web', EXTRA_BUNDLES: JSON.stringify({ 'superagent-probe': probe }), ...env });
  stack.gatewayUrl = `http://127.0.0.1:${(await stack.gateway.ready).port}`; token = await login();
  const second = await execute(ticket);
  assert.equal(second.task.id, task.id); assert.equal(second.task.status, '已中断');
  assert.equal(second.events.find(row => row.name === 'report').args[1].state, 'blocked');
  assert.equal((await tasks()).filter(row => row.superagent?.ticketId === ticket.id).length, 1);
  assert.ok((await tasks()).some(row => row.status === '已完成' && row.artifacts.length));
});

test('不接纳外部回复通道、自主授权或未适配的 Source 输入', async () => {
  const before = (await tasks()).length;
  for (const mutate of [ticket => ticket.channels.push({ source: 'github', thread: 'external', address: {} }),
    ticket => ticket.mandate.strength = 'inferred', ticket => ticket.inputs[0] = { ...ticket.inputs[0], kind: 'trigger', triggerId: 'trigger-x' }]) {
    const ticket = fixedTicket(`unsupported-${adapters.length}`, 'SA-LIST'); mutate(ticket);
    const result = await execute(ticket);
    assert.ok(['TICKET_UNSUPPORTED', 'INPUT_UNSUPPORTED'].includes(result.executor.errors[0].code));
  }
  assert.equal((await tasks()).length, before);
});

test('单轮超时回报 failed 并回收委托 Host，不交付迟到结果', async t => {
  const limited = await startStack({ flavor: 'web', gatewayEnv: { ...env, TASK_MAX_SECONDS: '2' } });
  t.after(() => limited.close());
  const auth = (await call(`${limited.gatewayUrl}/login`, { method: 'POST', body: { userId: 'li', orgId: 'factory-1' } })).body.token;
  const request = (path, body) => call(`${limited.gatewayUrl}${path}`, { headers: { authorization: `Bearer ${auth}` },
    ...(body === undefined ? {} : { method: 'POST', body }) });
  const reports = [];
  const executor = v14Executor({ request, engine: { assignmentStarted() {}, inputsDelivered() {}, inputsRead() {}, turnEnded() {},
    deliveryFailed() {}, report: (_, report) => reports.push(report) } });
  const ticket = fixedTicket('ticket-timeout', 'SA-SLOW');
  executor.start(ticket, ticket.assignments[0]); await executor.drain();
  assert.equal(reports.at(-1).state, 'failed');
  assert.match(reports.at(-1).summary, /运行上限/);
  const task = (await request(`/api/employees/tasks/${executor.bindings()[0].taskId}`)).body;
  assert.deepEqual(task.artifacts, []); assert.equal(task.result, undefined);
  executor.close();
});
