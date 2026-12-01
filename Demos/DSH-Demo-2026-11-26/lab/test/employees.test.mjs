import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { call } from '../enterprise/http.js';
import { keys, start, startStack, stop, tempHome } from './support.mjs';

let stack, model, token, thread, task, source, env, plugin;
const requests = [];
const api = (path, body, auth = token) => call(stack.gatewayUrl + path, { headers: { authorization: `Bearer ${auth}` }, ...(body === undefined ? {} : { method: 'POST', body }) });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(id, statuses, detail = '') {
  for (let i = 0; i < 120; i++) {
    const result = await api(`/api/employees/tasks/${id}`);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    if (statuses.includes(result.body.status) && result.body.detail.includes(detail)) return result.body;
    assert.notEqual(result.body.status, '执行失败', JSON.stringify(result.body));
    await wait(100);
  }
  throw new Error('任务状态未就绪');
}
const login = async (userId = 'li', orgId = 'factory-1') => (await api('/login', { userId, orgId }, '')).body.token;
async function assign(request) {
  const result = await api(`/api/employees/threads/${thread.id}/tasks`, { title: request.slice(0, 30), request });
  assert.equal(result.status, 202, JSON.stringify(result.body));
  return result.body;
}

before(async () => {
  model = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests.push(body);
    const content = body.messages.at(-1)?.content ?? [];
    const prompt = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const history = JSON.stringify(body.messages);
    const toolResults = Array.isArray(content) && content.some(part => part.type === 'tool_result');
    let block = { type: 'text', text: '这是实际 DSH 模型协议回复。' };
    if (prompt.includes('FAIL-EMPTY') && !prompt.includes('重试')) block.text = '';
    else if (prompt.includes('TARGET-7832')) block = { type: 'tool_use', name: 'write', input: { file_path: 'employee-delivery.md', content: 'SOURCE-1926 / TARGET-7832' } };
    else if (prompt.includes('引用的个人工作文件')) block = { type: 'tool_use', name: 'read', input: { file_path: prompt.match(/输入资料\.txt: (.+)/)[1] } };
    else if (toolResults && history.includes('SOURCE-1926') && !history.includes('employee_request_input')) block = { type: 'tool_use', name: 'employee_request_input', input: { question: '请补充交付对象。' } };
    else if (prompt.includes('APPROVAL-TEST')) block = { type: 'tool_use', name: 'employee_test_approval', input: {} };
    else if (toolResults) block = { type: 'text', text: history.includes('employee-delivery.md') ? '实际交付：SOURCE-1926 / TARGET-7832，已生成 employee-delivery.md。' : `工具结果：${JSON.stringify(content)}` };
    if (prompt.includes('CANCEL-SLOW')) await wait(3000);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message: { id: 'msg-employee', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    event('content_block_start', { index: 0, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, id: `call-${requests.length}`, input: {} } });
    event('content_block_delta', { index: 0, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
    event('message_stop', {}); res.end();
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  plugin = tempHome('wanwu-employee-approval-');
  const toolsModule = pathToFileURL(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-tools')).href;
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'employee-approval-test', type: 'module', exports: './index.js', dsh: { bundle: { patch: 'cordis.patch.yml' } } }));
  writeFileSync(join(plugin, 'cordis.patch.yml'), '- insert:\n    - name: employee-approval-test\n');
  writeFileSync(join(plugin, 'index.js'), `import { defineTool } from ${JSON.stringify(toolsModule)};
    export const name = 'employee-approval-test'; export const inject = ['tools'];
    export function apply(ctx) { ctx.effect(() => ctx.tools.register(defineTool({ name: 'employee_test_approval', description: '审批测试', parameters: {},
      output: { schema: { type: 'json' }, render: (_, value) => [{type:'text',text:JSON.stringify(value)}] },
      execute: async (_, execution) => ({ outcome: await ctx.get('approval').request({ agent: ctx.get('agents').get(execution.agent.id), toolName: 'employee_test_approval', reason: '确认本次操作', signal: execution.signal }) }),
    }))); }`);
  env = { MODEL_GATEWAY_URL: `http://127.0.0.1:${model.address().port}`, PLUGINS_URL: 'http://127.0.0.1:1',
    MODEL_AUTH_KEY: 'test', MODEL_ADMIN_KEY: 'test', REGISTRY_KEY: 'test', PLATFORM_KEY: 'test', PUBLIC_URL: 'http://127.0.0.1' };
  stack = await startStack({ flavor: 'web', extraBundles: { 'employee-approval-test': plugin }, gatewayEnv: env });
  token = await login();
});
after(async () => { await stack?.close(); await new Promise(resolve => model.close(resolve)); });

test('员工使用授权、租户边界、登录和方法校验均由后端执行', async () => {
  assert.equal((await api('/api/employees/state', undefined, '')).status, 401);
  assert.equal((await api('/api/employees/state', {})).status, 405);
  assert.equal((await api('/api/employees/state')).body.employees.length, 3);
  const other = await login('zhao', 'factory-1');
  assert.deepEqual((await api('/api/employees/state', undefined, other)).body.employees, []);
  assert.equal((await api('/api/employees/threads', { employeeId: 'employee-office' }, other)).status, 404);
  const otherTenant = await login('b-admin', 'plant-b');
  assert.deepEqual((await api('/api/employees/state', undefined, otherTenant)).body.employees.map(row => row.id), ['employee-office-b']);
  assert.equal((await api('/api/employees/threads', { employeeId: 'employee-office' }, otherTenant)).status, 404);
  thread = (await api('/api/employees/threads', { employeeId: 'employee-office' })).body;
});

test('员工咨询使用实际 DSH 会话，不进入个人会话列表', async () => {
  assert.equal((await api(`/api/employees/threads/${thread.id}/messages`, { text: '你可以协助什么？' })).status, 202);
  for (let i = 0; i < 100; i++) {
    const row = (await api('/api/employees/state')).body.threads.find(row => row.id === thread.id);
    if (!row.pending) { assert.match(row.messages.at(-1).text, /实际 DSH/); assert.equal(row.error, undefined); break; }
    await wait(100);
    assert.ok(i < 99, '咨询未完成');
  }
  assert.deepEqual((await api('/api/personal/state')).body.conversations, []);
  const consultation = requests.filter(request => JSON.stringify(request.system).includes('这里是咨询沟通'));
  assert.ok(consultation.some(request => request.tools?.some(tool => tool.name === 'read')), '咨询主会话应有只读工具');
  assert.ok(consultation.every(request => !request.tools?.some(tool => ['write', 'bash', 'employee_test_approval'].includes(tool.name))), '咨询只能使用可信只读工具');
});

test('引用文件交办 → 独立工作区实际读取 → 登出后继续执行 → 待补充', async () => {
  source = (await api('/api/personal/files', { name: '输入资料.txt', type: 'text', content: 'SOURCE-1926' })).body;
  const result = await api(`/api/employees/threads/${thread.id}/tasks`, { title: '流程验收', request: '读取材料后询问交付对象，再交付文件。', references: [source.id] });
  assert.equal(result.status, 202, JSON.stringify(result.body)); task = result.body;
  assert.equal((await api('/api/logout', {})).status, 200);
  token = await login();
  task = await until(task.id, ['待补充']);
  assert.match(task.detail, /交付对象/);
  assert.ok(task.toolCalls.some(row => row.name === 'read' && row.status === 'completed'));
  assert.ok(task.toolCalls.some(row => row.name === 'employee_request_input'));
  assert.equal(task.progress, 0);
  const disk = JSON.parse(readFileSync(join(stack.labHome, `li.task-${task.id.slice(0, 8)}`, 'personal-assistant.json')));
  assert.equal(disk.files.length, 1);
  assert.match(readFileSync(disk.files[0].path, 'utf8'), /SOURCE-1926/);
  assert.ok(disk.files[0].path.includes(`li.task-${task.id.slice(0, 8)}`));
});

test('补充后恢复同一原生会话，实际写入产物、下载及保存个人空间', async () => {
  const diskPath = join(stack.labHome, `li.task-${task.id.slice(0, 8)}`, 'personal-assistant.json');
  const before = JSON.parse(readFileSync(diskPath));
  const result = await api(`/api/employees/tasks/${task.id}/supplement`, { text: '交付对象 TARGET-7832，请生成交付文件。' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  task = await until(task.id, ['已完成']);
  assert.match(task.result, /SOURCE-1926 \/ TARGET-7832/);
  assert.equal(JSON.parse(readFileSync(diskPath)).conversations[0].id, before.conversations[0].id);
  const file = task.artifacts.find(row => row.name === 'employee-delivery.md');
  assert.ok(file, JSON.stringify(task));
  const download = await api(`/api/employees/tasks/${task.id}/artifacts/${file.id}`);
  assert.equal(download.body.content, 'SOURCE-1926 / TARGET-7832');
  const saved = await api(`/api/employees/tasks/${task.id}/artifacts/${file.id}/save`, {});
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await api(`/api/employees/tasks/${task.id}/artifacts/${file.id}/save`, {})).body.fileId, saved.body.fileId);
  assert.equal((await api('/api/personal/state')).body.files.find(row => row.id === saved.body.fileId).content, download.body.content);
});

test('同组织其他使用者也无法读取任务、操作任务或获取交付物；文件只能引用本人资料', async () => {
  const other = await login('sun', 'factory-1');
  const base = `/api/employees/tasks/${task.id}`;
  for (const [path, body] of [[base], [`${base}/cancel`, {}], [`${base}/approval`, { id: 'x', allow: true }], [`${base}/artifacts/${task.artifacts[0].id}`], [`${base}/artifacts/${task.artifacts[0].id}/save`, {}]]) {
    assert.equal((await api(path, body, other)).status, 404);
  }
  const otherThread = (await api('/api/employees/threads', { employeeId: 'employee-office' }, other)).body;
  assert.equal((await api(`/api/employees/threads/${otherThread.id}/tasks`, { title: '越权引用', request: '读取他人资料', references: [source.id] }, other)).status, 404);
  assert.equal((await api(`${base}/cancel`)).status, 405);
});

test('真实工具审批允许或拒绝；取消执行后不会被后台结果覆盖', async () => {
  for (const allow of [true, false]) {
    const pending = await assign('APPROVAL-TEST');
    const approval = (await until(pending.id, ['待审批'])).approvals[0];
    assert.equal((await api(`/api/employees/tasks/${pending.id}/approval`, { id: approval.id, allow })).status, 200);
    const complete = await until(pending.id, ['已完成']);
    assert.match(complete.result, allow ? /allowed-once/ : /rejected/);
    assert.deepEqual(complete.approvals, []);
  }
  const slow = await assign('CANCEL-SLOW');
  await wait(700);
  assert.equal((await api(`/api/employees/tasks/${slow.id}/cancel`, {})).body.status, '已取消');
  await wait(800);
  assert.equal((await api(`/api/employees/tasks/${slow.id}`)).body.status, '已取消');
});

test('执行没有实际结果时明确失败，主动重试后才可交付', async () => {
  const pending = await api(`/api/employees/threads/${thread.id}/tasks`, { title: '空结果验证', request: '先读取材料，再询问交付对象。', references: [source.id] });
  const empty = await until(pending.body.id, ['待补充']);
  await api(`/api/employees/tasks/${empty.id}/supplement`, { text: 'FAIL-EMPTY' });
  const failed = await until(empty.id, ['执行失败']);
  assert.match(failed.detail, /未产生交付结果/);
  assert.equal(failed.result, undefined);
  assert.deepEqual(failed.artifacts, []);
  assert.equal((await api(`/api/employees/tasks/${empty.id}/retry`, {})).status, 200);
  assert.equal((await until(empty.id, ['已完成'])).status, '已完成');
});

test('网关重启保留已交付结果，执行中任务明确中断且仅在主动重试后恢复', async () => {
  const slow = await assign('CANCEL-SLOW');
  await until(slow.id, ['进行中'], '正在执行');
  await stop(stack.gateway.child);
  // 复现产品侧已受理、但原生日志尚未持久化就中断的消息，不依赖进程退出时机。
  const path = join(stack.labHome, `li.task-${slow.id.slice(0, 8)}`, 'personal-assistant.json');
  const disk = JSON.parse(readFileSync(path));
  disk.conversations[0].messages.push({ id: 'accepted-before-crash', role: 'user', text: '中断前已受理的消息', createdAt: new Date().toISOString() });
  writeFileSync(path, JSON.stringify(disk));
  stack.gateway = start('gateway/gateway.js', 'GATEWAY_READY', { GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: stack.enterpriseUrl,
    ENTERPRISE_ADMIN_KEY: keys.admin, LAB_HOME: stack.labHome, HOST_FLAVOR: 'web', EXTRA_BUNDLES: JSON.stringify({ 'employee-approval-test': plugin }), ...env });
  stack.gatewayUrl = `http://127.0.0.1:${(await stack.gateway.ready).port}`;
  token = await login();
  assert.equal((await api(`/api/employees/tasks/${task.id}`)).body.status, '已完成');
  assert.equal((await api(`/api/employees/tasks/${slow.id}`)).body.status, '已中断');
  assert.equal((await api(`/api/employees/tasks/${slow.id}/retry`, {})).status, 200);
  assert.equal((await until(slow.id, ['已完成'])).status, '已完成');
  assert.ok(requests.some(request => JSON.stringify(request.messages).includes('本次追加要求') && JSON.stringify(request.messages).includes('CANCEL-SLOW')), '重试必须携带原交办要求');
});
