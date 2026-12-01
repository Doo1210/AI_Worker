// node --experimental-transform-types superagent/contract-check.mjs <上游源码目录>
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { call } from '../enterprise/http.js';
import { startStack } from '../test/support.mjs';
import { fixedTicket } from './ticket-fixture.js';
import { v14Executor } from './executor.js';
import { modelFixture } from './model-fixture.mjs';

assert.ok(process.argv[2], '请传入已核对版本的 Super Agent 源码目录');
const { Engine, MemoryRepositories } = await import(pathToFileURL(resolve(process.argv[2], 'src/core/index.ts')));
const model = await modelFixture();
const stack = await startStack({ flavor: 'web', gatewayEnv: { MODEL_GATEWAY_URL: model.url, PLUGINS_URL: 'http://127.0.0.1:1',
  MODEL_AUTH_KEY: 'test', MODEL_ADMIN_KEY: 'test', REGISTRY_KEY: 'test', PLATFORM_KEY: 'test', PUBLIC_URL: 'http://127.0.0.1' } });
const token = (await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId: 'li', orgId: 'factory-1' } })).body.token;
const repo = new MemoryRepositories();
const callbacks = ['assignmentStarted', 'inputsDelivered', 'inputsRead', 'turnEnded', 'deliveryFailed', 'report'];
let engine;
const executor = v14Executor({ request: (path, body) => call(`${stack.gatewayUrl}${path}`, {
  headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { method: 'POST', body }),
}), engine: Object.fromEntries(callbacks.map(name => [name, (...args) => engine[name](...args)])) });
engine = new Engine({ repo, executor, policy: () => ({ version: 'fixture-v1', paused: false, revalidate: () => true, admitsInferred: () => false }),
  scope: { scope: () => ({ listened: true, observed: false }) }, assessor: { request: () => assert.fail('不得触发评估') },
  outbox: { send: () => assert.fail('不得发送外部消息'), status: () => undefined, withdraw: () => {} } });
try {
  const ticket = fixedTicket('contract-ticket', 'SA-WAIT');
  repo.tickets.save(ticket);
  executor.start(ticket, ticket.assignments[0]); await executor.drain();
  let current = repo.tickets.get(ticket.id);
  assert.equal(current.assignments[0].report.state, 'waiting');
  assert.deepEqual(current.undelivered, []);
  assert.ok(current.attention.question);
  const input = { id: 'contract-followup', kind: 'text', text: 'SA-LIST', at: new Date().toISOString() };
  current.inputs.push(input); current.undelivered.push(input.id); repo.tickets.save(current);
  executor.deliver(current, current.assignments[0]); await executor.drain();
  current = repo.tickets.get(ticket.id);
  assert.equal(current.ended.outcome, 'completed');
  assert.equal(current.assignments[0].state, 'ended');
  assert.equal(current.assignments[0].report.state, 'ready');
  assert.deepEqual(executor.errors, []);
  console.log(JSON.stringify({ contract: 'upstream Engine → V14 → real DSH', outcome: current.ended.outcome, bindings: executor.bindings() }));
} finally {
  executor.close(); await stack.close(); await model.close();
}
