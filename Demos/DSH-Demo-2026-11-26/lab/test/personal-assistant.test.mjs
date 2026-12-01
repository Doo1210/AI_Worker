import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { call } from '../enterprise/http.js';
import { startStack, tempHome } from './support.mjs';

let stack, model, token, conversation, artifact, file;
const requests = [];
const api = (path, body, auth = token) => call(stack.gatewayUrl + path,
  { headers: { authorization: `Bearer ${auth}` }, ...(body === undefined ? {} : { method: 'POST', body }) });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function settled(id) {
  for (let count = 0; count < 100; count++) {
    const result = await api(`/api/personal/conversations/${id}`);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    if (result.body.status !== 'running') return result.body;
    await wait(100);
  }
  throw new Error('DSH 对话未结束');
}

before(async () => {
  // 只替换模型协议上游；会话、工具调用、文件读取及持久化均使用真实 DSH。
  model = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const content = body.messages.at(-1)?.content ?? [];
    const prompt = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const history = JSON.stringify(body.messages);
    const toolResults = Array.isArray(content) && content.some(part => part.type === 'tool_result');
    const needsRead = prompt.includes('请读取引用文件');
    const needsApproval = prompt.includes('审批验收');
    const wantsQuestion = prompt.includes('向我确认');
    const wantsEmployeeAsk = prompt.includes('让售后员工回答');
    const wantsMissingAsk = prompt.includes('咨询不存在的员工');
    const answeredQuestion = history.includes('预发布');
    const filePath = prompt.match(/验收资料\.txt: (.+)/)?.[1];
    const block = needsRead ? { type: 'tool_use', id: 'call-personal-read', name: 'read', input: { file_path: filePath } }
      : needsApproval ? { type: 'tool_use', id: 'call-personal-approval', name: 'personal_approval', input: {} }
      : wantsQuestion && !answeredQuestion ? { type: 'tool_use', id: 'call-personal-question', name: 'ask_user_question',
        input: { questions: [{ id: 'scope', question: '这次发布到哪个环境？', header: '环境',
          options: [{ label: '预发布' }, { label: '生产' }], multi_select: false }] } }
      // @ 提及后的员工咨询：先发起只读咨询工具，再把工具结果整理成最终回复。
      : wantsEmployeeAsk && !toolResults ? { type: 'tool_use', id: 'call-employee-ask', name: 'wanwu_employee_ask',
        input: { employeeId: 'employee-service', question: '设备点检要点' } }
      : wantsMissingAsk && !toolResults ? { type: 'tool_use', id: 'call-employee-ask-missing', name: 'wanwu_employee_ask',
        input: { employeeId: 'employee-missing', question: '设备点检要点' } }
      : toolResults && (history.includes('让售后员工回答') || history.includes('咨询不存在的员工'))
        ? { type: 'text', text: history.includes('员工不存在或未授权使用')
          ? '咨询失败：该员工不存在或未授权。'
          : `综合员工回答：${JSON.stringify(content)}` }
      : { type: 'text', text: answeredQuestion ? '已记录你的选择：预发布' : `DSH 验收回复：${JSON.stringify(content)}` };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message: { id: 'msg-test', type: 'message', role: 'assistant', model: body.model,
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    event('content_block_start', { index: 0, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
    event('content_block_delta', { index: 0, delta: block.type === 'text'
      ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
    event('message_stop', {}); res.end();
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const plugin = tempHome('wanwu-personal-approval-');
  const toolsModule = pathToFileURL(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-tools')).href;
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'personal-approval-test', type: 'module', exports: './index.js', dsh: { bundle: { patch: 'cordis.patch.yml' } } }));
  writeFileSync(join(plugin, 'cordis.patch.yml'), '- insert:\n    - name: personal-approval-test\n');
  writeFileSync(join(plugin, 'index.js'), `import { defineTool } from ${JSON.stringify(toolsModule)};
    export const name = 'personal-approval-test'; export const inject = ['tools'];
    export function apply(ctx) { ctx.effect(() => ctx.tools.register(defineTool({
      name: 'personal_approval', description: '请求本次操作审批', parameters: {},
      output: { schema: { type: 'json' }, render: (_, value) => [{type:'text', text:JSON.stringify(value)}] },
      execute: async (_, execution) => ({ outcome: await ctx.get('approval').request({
        agent: ctx.get('agents').get(execution.agent.id), toolName: 'personal_approval', reason: '审批验收', signal: execution.signal }) }),
    }))); }`);
  stack = await startStack({ flavor: 'web', extraBundles: { 'personal-approval-test': plugin }, gatewayEnv: {
    MODEL_GATEWAY_URL: `http://127.0.0.1:${model.address().port}`, PLUGINS_URL: 'http://127.0.0.1:1',
    MODEL_AUTH_KEY: 'test', MODEL_ADMIN_KEY: 'test', REGISTRY_KEY: 'test', PLATFORM_KEY: 'test', PUBLIC_URL: 'http://127.0.0.1',
  } });
  token = (await api('/login', { userId: 'li', orgId: 'factory-1' }, '')).body.token;
});
after(async () => { await stack?.close(); await new Promise(resolve => model.close(resolve)); });

test('个人入口校验登录，真实 DSH 会话服务已就绪', async () => {
  assert.equal((await api('/api/personal/state', undefined, '')).status, 401);
  const result = await api('/api/personal/state');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.conversations, []);
  assert.ok(result.body.resources.some(row => row.id === 'read'));
});

test('配置助理 → 引用真实文件 → DSH 工具读取 → 保存产物', async () => {
  const folder = await api('/api/personal/folders', { name: '验收资料' });
  assert.equal(folder.status, 200);
  const upload = await api('/api/personal/files', { name: '验收资料.txt', content: '个人文件验证号：PERSIST-7291', type: 'text', folderId: folder.body.id });
  assert.equal(upload.status, 200, JSON.stringify(upload.body)); file = upload.body;
  const assistant = await api('/api/personal/assistants', { name: '验收助理', instructions: '配置标记：PERSONA-3928', resourceIds: ['read'] });
  assert.equal(assistant.status, 200);
  const created = await api('/api/personal/conversations', { assistantId: assistant.body.id, title: '个人助理验收' });
  assert.equal(created.status, 200, JSON.stringify(created.body)); conversation = created.body;
  const sent = await api(`/api/personal/conversations/${conversation.id}/messages`, { text: '请读取引用文件，记住验证号。', references: [file.id] });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const result = await settled(conversation.id);
  assert.equal(result.status, 'idle', JSON.stringify(result));
  assert.match(result.messages.at(-1).text, /PERSIST-7291/);
  assert.ok(result.toolCalls.some(tool => tool.name === 'read' && tool.status === 'completed'));
  assert.ok(requests.some(request => JSON.stringify(request.system).includes('PERSONA-3928')));
  assert.ok(requests.some(request => request.tools?.some(tool => tool.name === 'read')));
  assert.ok(requests.every(request => !request.tools?.some(tool => tool.name === 'write')));
  const saved = await api(`/api/personal/conversations/${conversation.id}/artifact`, { messageId: result.messages.at(-1).id });
  assert.equal(saved.status, 200); artifact = saved.body;
  assert.match(artifact.content, /PERSIST-7291/);
  const disk = JSON.parse(readFileSync(join(stack.labHome, 'li', 'personal-assistant.json'), 'utf8'));
  assert.equal(readFileSync(disk.files.find(row => row.id === artifact.id).path, 'utf8'), artifact.content);
});

test('Host 重启后保留配置、原生上下文和产物，产物可以再次引用', async () => {
  assert.equal((await api('/api/my/restart', {})).status, 200);
  const state = await api('/api/personal/state');
  assert.equal(state.status, 200);
  assert.ok(state.body.assistants.some(row => row.name === '验收助理'));
  assert.equal(state.body.files.find(row => row.id === artifact.id).content, artifact.content);
  const sent = await api(`/api/personal/conversations/${conversation.id}/messages`, { text: '继续上一轮，引用已保存的产物。', references: [artifact.id] });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const result = await settled(conversation.id);
  assert.equal(result.status, 'idle', JSON.stringify(result));
  assert.equal(result.messages.filter(row => row.role === 'user').length, 2);
  assert.match(JSON.stringify(requests.at(-1).messages), /请读取引用文件/);
  assert.match(JSON.stringify(requests.at(-1).messages), /PERSIST-7291/);
});

test('DSH 在工作目录直接生成的文件进入工作空间，可预览并再次引用', async () => {
  writeFileSync(join(stack.labHome, 'li', 'work', '模型直接生成.md'), '原生产物 NATIVE-4812');
  writeFileSync(join(stack.labHome, 'li', 'work', '图像.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z3ZsAAAAASUVORK5CYII=', 'base64'));
  const manifest = JSON.parse(readFileSync(join(stack.labHome, 'li', 'personal-assistant.json'), 'utf8'));
  writeFileSync(manifest.files.find(row => row.id === file.id).path, '磁盘内容更新 CURRENT-2837');
  const state = await api('/api/personal/state');
  assert.equal(state.body.files.find(row => row.id === file.id).content, '磁盘内容更新 CURRENT-2837');
  assert.match(state.body.files.find(row => row.name === '图像.png').dataUrl, /^data:image\/png;base64,/);
  const generated = state.body.files.find(row => row.name === '模型直接生成.md');
  assert.equal(generated.content, '原生产物 NATIVE-4812');
  assert.equal(generated.source, 'assistant');
  const sent = await api(`/api/personal/conversations/${conversation.id}/messages`, { text: '引用原生产物。', references: [generated.id] });
  assert.equal(sent.status, 200);
  assert.equal((await settled(conversation.id)).status, 'idle');
  assert.match(JSON.stringify(requests.at(-1).messages), /模型直接生成.md/);
});

test('账号隔离和输入边界：其他用户无法读会话、引用文件或处理审批', async () => {
  const other = (await api('/login', { userId: 'wang', orgId: 'line-1' }, '')).body.token;
  const otherState = await api('/api/personal/state', undefined, other);
  assert.deepEqual(otherState.body.files, []);
  assert.equal((await api(`/api/personal/conversations/${conversation.id}`, undefined, other)).status, 404);
  const fresh = (await api('/api/personal/conversations', { assistantId: 'default' }, other)).body;
  assert.equal((await api(`/api/personal/conversations/${fresh.id}/messages`, { text: '读取文件', references: [file.id] }, other)).status, 404);
  assert.equal((await api(`/api/personal/conversations/${fresh.id}/approval`, { id: 'unknown', allow: true }, other)).status, 404);
  assert.equal((await api('/api/personal/files', { name: '../secret.txt', type: 'text', content: 'x' })).status, 400);
  assert.equal((await api('/api/personal/assistants', { name: '非法工具', resourceIds: ['not-installed'] })).status, 400);
});

test('工具审批经真实 DSH 管线：允许、拒绝及取消，均不自动放行', async () => {
  for (const decision of [true, false, 'cancel']) {
    const created = (await api('/api/personal/conversations', { assistantId: 'default', title: '审批验证' })).body;
    assert.equal((await api(`/api/personal/conversations/${created.id}/messages`, { text: '发起审批验收' })).status, 200);
    let approval;
    for (let count = 0; count < 60 && !approval; count++) {
      const result = await api(`/api/personal/conversations/${created.id}`);
      approval = result.body.approvals?.[0];
      if (!approval) await wait(100);
    }
    assert.ok(approval, '必须等待用户审批，不能跳过');
    if (decision === 'cancel') await api(`/api/personal/conversations/${created.id}/cancel`, {});
    else assert.equal((await api(`/api/personal/conversations/${created.id}/approval`, { id: approval.id, allow: decision })).status, 200);
    const result = await settled(created.id);
    assert.deepEqual(result.approvals, []);
    if (decision !== 'cancel') assert.match(result.messages.at(-1).text, decision ? /allowed-once/ : /rejected/);
  }
});

test('组织助理的配置快照随会话生效（D 切片）', async () => {
  const created = await api('/api/personal/conversations', {
    assistant: { id: 'assistant-org-documents', name: '集团文档助理', instructions: '只回答集团制度问题，并且必须标注依据文件名。' },
    title: '组织助理验收',
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.assistant.name, '集团文档助理');
  const conversationId = created.body.id;

  const sent = await api(`/api/personal/conversations/${conversationId}/messages`, { text: '集团差旅制度怎么规定？' });
  assert.equal(sent.status, 200);
  const result = await settled(conversationId);
  assert.equal(result.assistant.name, '集团文档助理');
  // 模型请求里应带上组织助理的指令，而不是默认助理的空指令。
  const last = requests.filter(request => JSON.stringify(request.messages).includes('集团差旅制度'))
    .at(-1);
  assert.ok(last, '模型应收到这次提问');
  assert.match(JSON.stringify(last), /只回答集团制度问题/);
  // 快照持久化：重新读取会话仍是同一份配置。
  const again = await api(`/api/personal/conversations/${conversationId}`);
  assert.equal(again.body.assistant.instructions, '只回答集团制度问题，并且必须标注依据文件名。');
});


test('模型向人提问：问题出现在会话快照，回答后工具继续（问答卡片桥）', async () => {
  const created = (await api('/api/personal/conversations', { assistantId: 'default', title: '问答验收' })).body;
  assert.equal((await api(`/api/personal/conversations/${created.id}/messages`, { text: '请向我确认环境后再继续' })).status, 200);
  let pending;
  for (let count = 0; count < 80 && !pending; count++) {
    const result = await api(`/api/personal/conversations/${created.id}`);
    pending = result.body.questions?.[0];
    if (!pending) await wait(100);
  }
  assert.ok(pending, '提问必须出现在会话快照里，不能一直挂起');
  assert.equal(pending.questions[0].id, 'scope');
  assert.match(pending.questions[0].question, /环境/);
  assert.deepEqual(pending.questions[0].options.map(option => option.label), ['预发布', '生产']);

  const answered = await api(`/api/personal/conversations/${created.id}/question`, {
    id: pending.id, answers: [{ id: 'scope', selected: ['预发布'] }] });
  assert.equal(answered.status, 200);
  const final = await settled(created.id);
  assert.deepEqual(final.questions ?? [], []);
  assert.match(final.messages.at(-1).text, /预发布/);
});

test('@ 提及 AI 员工：模型向员工提问并引用回答，员工线程只读咨询', async () => {
  const created = (await api('/api/personal/conversations', { assistantId: 'default', title: '员工咨询验收' })).body;
  const sent = await api(`/api/personal/conversations/${created.id}/messages`, {
    text: '让售后员工回答：设备点检要点是什么？',
    mentions: [{ id: 'employee-service', name: '售后服务专员' }],
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const result = await settled(created.id);
  assert.equal(result.status, 'idle', JSON.stringify(result));
  // 用户消息保留被提及员工，消息流可据 mentions 渲染 chip。
  const user = result.messages.find(row => row.role === 'user');
  assert.deepEqual(user.mentions, [{ id: 'employee-service', name: '售后服务专员' }]);
  const call = result.toolCalls.find(row => row.name === 'wanwu_employee_ask');
  assert.equal(call?.status, 'completed', JSON.stringify(result.toolCalls));
  // 最终回复引用了员工回答（含员工姓名与问题）。
  assert.match(result.messages.at(-1).text, /售后服务专员/);
  assert.match(result.messages.at(-1).text, /设备点检要点/);
  // 模型侧：被点名员工与两个只读工具进入本轮系统提示。
  const personalRequest = requests.filter(request => JSON.stringify(request.messages).includes('让售后员工回答')).at(-1);
  assert.match(JSON.stringify(personalRequest.system), /售后服务专员/);
  assert.ok(personalRequest.tools.some(tool => tool.name === 'wanwu_employee_ask'));
  assert.ok(personalRequest.tools.some(tool => tool.name === 'wanwu_employee_list'));
  // 员工线程走同一模型替身（employee-contact 会话的系统提示），收到的是问题本身。
  assert.ok(requests.some(request => JSON.stringify(request.system).includes('这里是咨询沟通')
    && JSON.stringify(request.messages).includes('设备点检要点')));
  // 只读咨询不产生员工任务。
  assert.deepEqual((await api('/api/employees/state')).body.tasks, []);
});

test('向不存在的员工提问：工具报错可见，宿主与后续对话不受影响', async () => {
  const created = (await api('/api/personal/conversations', { assistantId: 'default', title: '员工咨询失败验收' })).body;
  assert.equal((await api(`/api/personal/conversations/${created.id}/messages`, {
    text: '咨询不存在的员工', mentions: [{ id: 'employee-missing', name: '不存在的员工' }],
  })).status, 200);
  const result = await settled(created.id);
  assert.equal(result.status, 'idle', JSON.stringify(result));
  const call = result.toolCalls.find(row => row.name === 'wanwu_employee_ask');
  assert.equal(call?.status, 'failed', JSON.stringify(result.toolCalls));
  assert.match(result.messages.at(-1).text, /员工不存在/);
  // 宿主未崩：同一会话还能继续下一轮。
  assert.equal((await api(`/api/personal/conversations/${created.id}/messages`, { text: '继续' })).status, 200);
  assert.equal((await settled(created.id)).status, 'idle');
  // mentions 边界：最多 5 位，元素必须是 id/name 字符串。
  const extra = (await api('/api/personal/conversations', { assistantId: 'default' })).body;
  const tooMany = Array.from({ length: 6 }, (_, index) => ({ id: `employee-${index}`, name: `员工${index}` }));
  assert.equal((await api(`/api/personal/conversations/${extra.id}/messages`, { text: '越界提及', mentions: tooMany })).status, 400);
  assert.equal((await api(`/api/personal/conversations/${extra.id}/messages`, { text: '非法提及', mentions: [{ id: '', name: 1 }] })).status, 400);
});
