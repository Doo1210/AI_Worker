// S4 自主任务：规则、定时/记录触发、运行记录与人工复核。
// 这里直接构造服务实例，用假的 startTask 记录交办调用，验证触发与状态机；
// 结束前有一条网关链路用例，验证规则管理与记录事件推送。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createAutomationService } from '../gateway/automation.js';
import { keys, startStack } from './support.mjs';

const session = (extra = {}) => ({ userId: 'li', tenantId: 'tenant-a', orgId: 'factory-1', role: 'editor', ...extra });
let service;
let calls;
before(() => {
  calls = [];
  service = createAutomationService({
    home: mkdtempSync(join(tmpdir(), 'wanwu-automation-')),
    startTask: async (actor, employeeId, draft) => { calls.push({ actor, employeeId, draft }); return { id: `task-${calls.length}` }; },
    intervalMs: 60_000,
  });
});
after(() => service.close());

const rule = async (body = {}) => (await service.route(session(), '/api/org/automations/rules', 'POST',
  { name: '造价日报', employeeId: 'employee-service', request: '汇总今天的造价记录并给出异常提示', kind: 'schedule', intervalSeconds: 60, ...body }))[1];

test('定时规则到点触发，执行身份是负责人，运行记录等人工复核', async () => {
  const created = await rule();
  assert.equal(created.intervalSeconds, 60);
  await service.tick(Date.parse(created.createdAt) + 1000);
  assert.equal(calls.length, 0, '未到间隔不触发');
  await service.tick(Date.parse(created.createdAt) + 61_000);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].actor, { userId: 'li', tenantId: 'tenant-a', orgId: 'factory-1' });
  assert.equal(calls[0].draft.request.includes('造价记录'), true);
  const runs = (await service.route(session(), '/api/org/automations/runs', 'GET', {}))[1];
  assert.equal(runs[0].status, 'submitted');
  assert.equal(runs[0].triggeredBy, 'schedule');
});

test('手动触发、记录事件匹配关键词，复核只允许一次', async () => {
  await rule({ name: '记录触发规则', kind: 'record', keyword: '造价' });
  const other = await rule({ name: '别的规则', kind: 'record', keyword: '设备' });
  const before = calls.length;
  assert.equal(service.handleEvent({ tenantId: 'tenant-a', orgId: 'factory-1', text: '造价记录更新：滨河项目 · 一层墙面粉刷' }), 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls.length, before + 1);
  assert.equal(service.handleEvent({ tenantId: 'tenant-a', orgId: 'factory-2', text: '造价记录更新：别的组织' }), 0, '跨组织不触发');
  assert.equal(service.handleEvent({ tenantId: 'tenant-b', orgId: 'plant-b', text: '造价记录' }), 0, '跨租户不触发');

  const manual = (await service.route(session(), `/api/org/automations/rules/${other.id}/run`, 'POST', {}))[1];
  assert.equal(manual.triggeredBy, 'manual');
  const reviewed = (await service.route(session(), `/api/org/automations/runs/${manual.id}/review`, 'POST', { decision: 'accept', note: '已核对' }))[1];
  assert.equal(reviewed.status, 'accepted');
  assert.equal(reviewed.review, '已核对');
  await assert.rejects(() => service.route(session(), `/api/org/automations/runs/${manual.id}/review`, 'POST', { decision: 'accept' }),
    error => error.status === 409 && error.code === 'RUN_NOT_REVIEWABLE');
});

test('规则按租户与负责人隔离，参数有校验，停用后不再触发', async () => {
  const created = await rule({ name: '隔离规则' });
  const otherTenant = (await service.route(session({ userId: 'b-admin', tenantId: 'tenant-b', orgId: 'plant-b' }), '/api/org/automations', 'GET', {}))[1];
  assert.deepEqual(otherTenant.rules, [], '其他租户看不到规则');

  await assert.rejects(() => service.route(session(), '/api/org/automations/rules', 'POST', { name: '', employeeId: 'employee-service', request: 'x' }),
    error => error.status === 400);
  await assert.rejects(() => service.route(session(), '/api/org/automations/rules', 'POST', { name: 'x', employeeId: 'employee-service', request: 'x', kind: 'schedule', intervalSeconds: 5 }),
    error => error.status === 400);

  const disabled = (await service.route(session(), `/api/org/automations/rules/${created.id}`, 'POST', { enabled: false }))[1];
  assert.equal(disabled.enabled, false);
  const before = calls.length;
  await service.tick(Date.now() + 10 * 60_000);
  assert.equal(calls.filter(call => call.draft.title === '隔离规则').length, 0, '停用后不触发');
});

test('交办失败时运行记录标为失败，不阻断后续规则', async () => {
  const failing = createAutomationService({
    home: mkdtempSync(join(tmpdir(), 'wanwu-automation-fail-')),
    startTask: async () => { throw new Error('员工不存在或未授权使用'); },
    intervalMs: 60_000,
  });
  try {
    await failing.route(session(), '/api/org/automations/rules', 'POST', { name: '失败规则', employeeId: 'employee-gone', request: '做点什么', kind: 'record' });
    failing.handleEvent({ tenantId: 'tenant-a', orgId: 'factory-1', text: '记录更新' });
    await new Promise(resolve => setTimeout(resolve, 20));
    const runs = (await failing.route(session(), '/api/org/automations/runs', 'GET', {}))[1];
    assert.equal(runs[0].status, 'failed');
    assert.match(runs[0].error, /员工不存在/);
  } finally { failing.close(); }
});

test('网关链路：规则管理、记录事件推送，交办成功后可复核', async () => {
  const stack = await startStack();
  try {
    const login = await fetch(`${stack.gatewayUrl}/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'li', orgId: 'factory-1' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const created = await fetch(`${stack.gatewayUrl}/api/org/automations/rules`, { method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '网关规则', employeeId: 'employee-service', request: '汇总记录', kind: 'record', keyword: '造价' }) });
    assert.equal(created.status, 200);
    const rules = await (await fetch(`${stack.gatewayUrl}/api/org/automations`, { headers: { cookie } })).json();
    assert.equal(rules.rules.length, 1);

    const pushed = await fetch(`${stack.gatewayUrl}/internal/domain-event`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-key': keys.admin },
      body: JSON.stringify({ tenantId: 'tenant-a', orgId: 'factory-1', text: '造价记录更新：某项目' }) });
    assert.deepEqual(await pushed.json(), { matched: 1 });

    // 交办会拉起委托 Host（202 视为成功）；等到 taskId 回填后再复核。
    let runs = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 250));
      runs = (await (await fetch(`${stack.gatewayUrl}/api/org/automations/runs`, { headers: { cookie } })).json());
      if (runs[0]?.taskId) break;
    }
    assert.equal(runs.length, 1);
    assert.equal(runs[0].triggeredBy, 'record');
    assert.equal(runs[0].status, 'submitted');
    assert.ok(runs[0].taskId, '交办成功应回填任务 ID');

    const reviewed = await fetch(`${stack.gatewayUrl}/api/org/automations/runs/${runs[0].id}/review`, { method: 'POST',
      headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'accept', note: '已核对' }) });
    assert.equal(reviewed.status, 200);
    assert.equal((await reviewed.json()).status, 'accepted');

    // 收尾：取消该任务，避免留下运行中的任务 Host。
    await fetch(`${stack.gatewayUrl}/api/employees/tasks/${runs[0].taskId}/cancel`, { method: 'POST',
      headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
  } finally { await stack.close(); }
});
