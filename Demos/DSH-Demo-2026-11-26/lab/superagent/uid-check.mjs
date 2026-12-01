// 在专用 Linux 容器中运行；使用真实租户调度器，所有上游均为容器 loopback 上的固定替身。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { call } from '../enterprise/http.js';
import { keys, start, stop, tempHome } from '../test/support.mjs';
import { fixedTicket } from './ticket-fixture.js';
import { v14Executor } from './executor.js';
import { modelFixture } from './model-fixture.mjs';

assert.equal(process.platform, 'linux'); assert.equal(process.getuid(), 0);
const home = tempHome('wanwu-ticket-uid-');
chmodSync(home, 0o711);
const model = await modelFixture({ slowMs: 2000 });
const enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin });
const enterpriseUrl = `http://127.0.0.1:${(await enterprise.ready).port}`;
const scheduler = start('tenant/scheduler.js', 'SCHEDULER_READY', { TENANT_ID: 'tenant-a', SCHEDULER_KEY: keys.admin,
  HOST_FLAVOR: 'web', HOMES_ROOT: join(home, 'homes'), EXTRA_BUNDLES: JSON.stringify({ 'superagent-probe': '/app/test/fixtures/superagent-probe' }) });
const schedulerUrl = `http://127.0.0.1:${(await scheduler.ready).port}`;
const gateway = start('gateway/gateway.js', 'GATEWAY_READY', { GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl,
  ENTERPRISE_ADMIN_KEY: keys.admin, LAB_HOME: join(home, 'gateway'), HOST_FLAVOR: 'web', SCHEDULER_KEY: keys.admin,
  TENANT_SCHEDULERS: JSON.stringify({ 'tenant-a': schedulerUrl }), MODEL_GATEWAY_URL: model.url, PLUGINS_URL: 'http://127.0.0.1:1',
  MODEL_AUTH_KEY: 'test', MODEL_ADMIN_KEY: 'test', REGISTRY_KEY: 'test', PLATFORM_KEY: 'test' });
const url = `http://127.0.0.1:${(await gateway.ready).port}`;
const token = (await call(`${url}/login`, { method: 'POST', body: { userId: 'li', orgId: 'factory-1' } })).body.token;
const request = (path, body) => call(`${url}${path}`, { headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { method: 'POST', body }) });
const reports = [];
const executor = v14Executor({ request, engine: { assignmentStarted() {}, inputsDelivered() {}, inputsRead() {}, turnEnded() {},
  deliveryFailed: (...args) => assert.fail(JSON.stringify(args)), report: (_, report) => reports.push(report) } });
try {
  const online = (await request('/api/host')).body;
  assert.ok(online.uid > 0, JSON.stringify(online));
  const ticket = fixedTicket('uid-ticket', 'SA-SLOW SA-LIST');
  executor.start(ticket, ticket.assignments[0]); await executor.drain();
  assert.equal(reports.at(-1).state, 'ready', JSON.stringify(executor.errors));
  const task = (await request(`/api/employees/tasks/${executor.bindings()[0].taskId}`)).body;
  const taskHome = join(home, 'homes', `li.task-${task.id.slice(0, 8)}`);
  const proof = JSON.parse(readFileSync(join(taskHome, 'superagent-probe.json')));
  assert.notEqual(proof.uid, online.uid); assert.ok(proof.uid > 0);
  const probeRead = target => execFileSync(process.execPath, ['-e',
    "try { require('node:fs').readFileSync(process.argv[1]); process.stdout.write('READABLE'); } catch (error) { process.stdout.write(error.code); }", target],
  { uid: proof.uid, gid: statSync(taskHome).gid, encoding: 'utf8' });
  assert.equal(probeRead(join(home, 'homes', 'li', 'profiles', 'wanwu-user', 'package.json')), 'EACCES');
  assert.equal(probeRead(`/proc/${online.pid}/environ`), 'EACCES');
  assert.equal(proof.writeResult.code, 'DELEGATION_READ_ONLY');
  assert.equal((await call(`${enterpriseUrl}/v1/whoami`, { headers: { authorization: `Bearer ${proof.token}` } })).body.code, 'HOST_REVOKED');
  console.log(JSON.stringify({ onlineUid: online.uid, taskUid: proof.uid, taskId: task.id, outcome: task.status,
    onlineHome: 'EACCES', onlineEnvironment: 'EACCES', enterpriseWrite: proof.writeResult.code }));
} finally {
  executor.close(); await stop(gateway.child); await stop(scheduler.child); await stop(enterprise.child); await model.close();
}
