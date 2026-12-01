import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { demand, Fault } from '../../enterprise/policy.js';
import { trustedReadOnlyTools } from './read-only.js';
import { allowedToolNames, normalizeToolScopeMap, resolveInstalledToolScopes, toolScopeDenialReason } from './tool-scope.js';

// 产品数据随本人的 DSH_HOME 保存；模型历史仍由 DSH 原生 Session 持久化。
export function personalAssistant(ctx, home = process.env.DSH_HOME, readOnlyPlugins = {}, toolScopes = {}) {
  const manifest = join(home, 'personal-assistant.json');
  const workspace = join(home, 'work');
  mkdirSync(workspace, { recursive: true });
  const state = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8'))
    : { assistants: [], conversations: [], files: [], workspaceFolders: [] };
  const pending = new Map();
  // 平台下发的工具作用域快照（{ 包名: { 版本: { 工具名: scopes[] } } }）。只信任快照里已批准的版本，
  // 再与本 profile 实际安装的包名/版本匹配；快照缺失时平台作用域包的工具默认隐藏，个人插件按自身声明。
  const toolScopeSnapshot = normalizeToolScopeMap(toolScopes);
  let toolScopeCache = { at: 0, value: new Map() };
  const installedToolScopes = () => {
    if (Date.now() - toolScopeCache.at < 3000) return toolScopeCache.value;
    toolScopeCache = { at: Date.now(), value: resolveInstalledToolScopes(home, toolScopeSnapshot) };
    return toolScopeCache.value;
  };
  // 工具作用域拒绝审计：内存保留最近 200 条，供 /health 只读查看（Host 回收即清空）。
  const toolScopeAudit = [];
  const capabilityOf = sessionId => {
    const sessions = ctx.get('sessions');
    let id = sessionId;
    const seen = new Set();
    while (id && !seen.has(id)) {
      seen.add(id);
      const row = state.conversations.find(item => item.id === id);
      if (row) return { row, capabilityId: row.capabilityId };
      // 子 Agent 继承父会话的能力上下文：沿 parentSession 向上找，最多 8 层。
      id = sessions?.get(id)?.header?.parentSession;
    }
    return undefined;
  };
  // 执行期兜底：restrict 覆盖不到的路径（子 Agent、工具后加载、非 standard 预设的 Agent）也按同一快照拒绝越界工具。
  // 拒绝原因直接返回给模型；同时写 Host 日志并保留在内存审计里，便于排查「工具为什么不见了」。
  ctx.effect(() => ctx.tools.guard(exec => {
    const scopes = installedToolScopes().get(exec?.name);
    if (scopes === undefined) return undefined;
    const context = capabilityOf(exec?.agent?.id);
    const reason = toolScopeDenialReason({ name: exec.name, scopes, capabilityId: context?.capabilityId });
    if (!reason) return undefined;
    const entry = { at: new Date().toISOString(), sessionId: exec.agent?.id ?? null, tool: exec.name,
      capabilityId: context?.capabilityId ?? null, scopes: scopes === null ? null : [...scopes], reason };
    toolScopeAudit.push(entry);
    if (toolScopeAudit.length > 200) toolScopeAudit.shift();
    try { ctx.logger.warn(`[wanwu] 工具作用域拒绝：${reason}`); } catch { /* 日志不可用不影响拒绝 */ }
    return reason;
  }), '插件工具作用域守卫');
  // 模型向人提问（ask_user_question）：DSH 客户端里由问答卡片回答，这里把问题挂到会话快照，
  // 由工作台前端回答。桥接的是 DSH 官方的 user-questions/request 瀑布。
  const pendingQuestions = new Map();
  // 本轮消息 @ 提及的员工：系统提示段落的文本提供者在每次模型组装时读取，轮次结束即清除。
  const turnMentions = new Map();
  const employeePrompt = mentions => !mentions?.length ? '' : [
    '本轮用户 @ 提及了以下 AI 员工：',
    ...mentions.map(mention => `- ${mention.name}（${mention.id}）`),
    '你可以调用 wanwu_employee_list 查看当前可咨询的员工，调用 wanwu_employee_ask（参数 employeeId、question）向他们提问并取回回答。',
    '这是只读咨询：不要创建交办任务或写业务数据；引用员工回答时注明来自哪位员工。',
  ].join('\n');
  const employeeJson = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
  const configured = new WeakSet();
  const save = () => {
    writeFileSync(`${manifest}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${manifest}.tmp`, manifest);
  };
  const text = (value, max = 16000) => {
    demand(typeof value === 'string' && value.length <= max, 400, 'INVALID_TEXT', '文本无效或过长');
    return value.trim();
  };
  const find = (rows, id) => {
    const row = rows.find(item => item.id === id);
    demand(row, 404, 'NOT_FOUND', '对象不存在');
    return row;
  };
  const resources = async () => {
    const lease = await ctx.get('agentPresets').acquireScope('standard');
    const tools = ctx.tools.schemas(lease.key);
    await lease[Symbol.asyncDispose]();
    return tools.map(tool => ({ id: tool.name, name: tool.name, description: tool.description,
      type: '工具', scope: 'personal', status: '可用' }));
  };
  const fileView = ({ path, ...file }) => {
    const stat = statSync(path);
    return { ...file, size: stat.size, updatedAt: stat.mtime.toISOString(), ...(file.dataUrl
      ? { dataUrl: `${file.dataUrl.split(',')[0]},${readFileSync(path).toString('base64')}` }
      : { content: readFileSync(path, 'utf8') }) };
  };
  function refreshWorkspace(directory = workspace, parentId) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        let folder = state.workspaceFolders.find(row => row.path === path);
        if (!folder) {
          folder = { id: randomUUID(), name: entry.name, path, ...(parentId ? { parentId } : {}), updatedAt: new Date().toISOString() };
          state.workspaceFolders.push(folder);
        }
        refreshWorkspace(path, folder.id);
      } else if (entry.isFile() && !state.files.some(row => row.path === path)) {
        const stat = statSync(path);
        // shortcut: 首期文件预览和引用限 1 MB，接入对象存储后支持大文件。
        if (stat.size > 1024 * 1024) continue;
        const readable = /\.(md|txt|json|csv|tsv|log|ya?ml|html|svg|js|ts|py|xml|dxf)$/i.test(entry.name);
        const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' }[entry.name.split('.').at(-1).toLowerCase()] ?? 'application/octet-stream';
        state.files.push({ id: randomUUID(), path, name: entry.name, size: stat.size,
          type: readable ? 'text' : /\.pdf$/i.test(entry.name) ? 'pdf' : /\.(png|jpe?g|gif|webp)$/i.test(entry.name) ? 'image' : 'document',
          content: '', ...(parentId ? { folderId: parentId } : {}), source: 'assistant', updatedAt: stat.mtime.toISOString(),
          ...(readable ? {} : { dataUrl: `data:${mime};base64,${readFileSync(path).toString('base64')}` }) });
      }
    }
    if (directory === workspace) state.files = state.files.filter(row => existsSync(row.path) && statSync(row.path).size <= 1024 * 1024);
  }
  function snapshot(record) {
    const agent = ctx.get('agents')?.get(record.id);
    if (!agent) return { ...record, status: record.status === 'running' ? 'interrupted' : record.status };
    const events = agent.session.snapshotEvents();
    const replies = events.filter(event => event.type === 'assistant/message').map(event => {
      const content = event.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      return { id: `reply-${record.id}-${event.seq}`, role: 'assistant', text: content,
        createdAt: record.updatedAt, artifactName: `${record.title.slice(0, 60)}.md` };
    }).filter(message => message.text);
    // 用户消息保留产品引用；模型事件中的工作区指令不进入产品对话。
    const userMessages = record.messages.filter(message => message.role === 'user');
    const messages = [];
    const turns = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user');
    for (const message of userMessages) {
      messages.push(message);
      // 中断时已受理的产品消息可能尚未进入原生日志，按 rpcId 对齐，不能按条数配对。
      const turn = turns.find(event => event.data.source.rpcId === message.id);
      if (!turn) continue;
      const next = turns.find(event => event.seq > turn.seq)?.seq ?? Infinity;
      messages.push(...replies.filter(reply => {
        const seq = Number(reply.id.split('-').at(-1));
        return seq > turn.seq && seq < next;
      }));
    }
    return { ...record, messages, status: record.status === 'running' && agent.status !== 'idle' ? 'running' : record.status,
      toolCalls: events.filter(event => event.type === 'tool/call').map(event => ({ id: event.data.callId,
        name: event.data.name, arguments: event.data.arguments,
        status: events.some(result => result.type === 'tool/result' && result.data.message.toolCallId === event.data.callId && result.data.message.isError) ? 'failed'
          : events.some(result => result.type === 'tool/result' && result.data.message.toolCallId === event.data.callId) ? 'completed' : 'running' })),
      approvals: [...pending.values()].filter(item => item.sessionId === record.id).map(({ resolve, ...item }) => item),
      questions: [...pendingQuestions.values()].filter(item => item.sessionId === record.id).map(({ resolve, sessionId, ...item }) => item) };
  }
  ctx.on('user-questions/request', (request, next) => {
    const sessionId = request.agent?.session?.id;
    if (!sessionId || !state.conversations.some(row => row.id === sessionId)) return next();
    const id = randomUUID();
    return new Promise(resolve => {
      const finish = answers => { pendingQuestions.delete(id); resolve({ answers }); };
      pendingQuestions.set(id, { id, sessionId, callId: request.wait?.callId ?? null,
        questions: request.questions, resolve: finish });
      request.signal?.addEventListener('abort', () => finish(request.questions.map(question => ({ id: question.id, selected: [] }))), { once: true });
    });
  });
  ctx.on('approval/request', (request, next) => {
    if (!state.conversations.some(row => row.id === request.agent.session.id)) return next();
    const id = randomUUID();
    return new Promise(resolve => {
      const finish = outcome => { pending.delete(id); resolve(outcome); };
      pending.set(id, { id, sessionId: request.agent.session.id, toolName: request.toolName,
        reason: request.reason ?? '此操作需要你的确认', resolve: finish });
      request.signal?.addEventListener('abort', () => finish('cancelled'), { once: true });
    });
  });
  ctx.on('agent/error', ({ agent, error }) => {
    const row = state.conversations.find(record => record.id === agent.session.id);
    if (row) { row.error = error.message; row.status = 'failed'; save(); }
  });
  const handler = async (path, body = {}) => {
    const controller = ctx.get('sessionController');
    demand(controller, 503, 'NO_SESSION_API', '请使用带 Web 会话服务的 DSH Host');
    if (path === '/personal/state') {
      refreshWorkspace(); save();
      return { ...state, conversations: state.conversations.filter(row => !row.kind).map(snapshot), files: state.files.map(fileView), resources: await resources() };
    }
    if (path === '/personal/assistants') {
      const name = text(body.name, 100), description = text(body.description ?? '', 1000), instructions = text(body.instructions ?? '');
      demand(name, 400, 'INVALID_ASSISTANT', '请输入助理名称');
      const available = new Set((await resources()).map(row => row.id));
      demand(Array.isArray(body.resourceIds) && body.resourceIds.every(id => available.has(id)), 400, 'RESOURCE_UNAVAILABLE', '包含不可用的工具');
      demand(!body.allowedUserIds?.length, 400, 'SHARING_NOT_CONNECTED', '本次接入仅支持个人助理，成员共享尚未接入');
      const row = body.id ? find(state.assistants, body.id) : { id: randomUUID() };
      Object.assign(row, { name, description, instructions, resourceIds: [...new Set(body.resourceIds)], scope: 'personal', allowedUserIds: [] });
      if (!body.id) state.assistants.push(row);
      save(); return row;
    }
    if (path === '/personal/conversations') {
      const kind = body.kind;
      demand(kind === undefined || ['employee-contact', 'employee-task', 'superagent-task'].includes(kind), 400, 'INVALID_KIND', '会话类型无效');
      // 组织助理不在个人助理目录里：前端把治理侧的配置快照随会话传进来（D 切片），
      // Host 只存储快照并用于系统提示，不回头查询企业服务。
      const snapshot = body.assistant && typeof body.assistant === 'object'
        ? { id: text(body.assistant.id, 100), name: text(body.assistant.name, 100),
          instructions: text(body.assistant.instructions ?? '', 4000), resourceIds: [] }
        : undefined;
      const assistant = kind ? { id: text(body.employeeId, 100), name: text(body.name, 100), instructions: text(body.instructions), resourceIds: [] }
        : snapshot
        ?? (body.assistantId === 'default'
          ? { id: 'default', name: '默认助理', instructions: '', resourceIds: [] } : find(state.assistants, body.assistantId));
      const title = text(body.title ?? '新建会话', 100) || '新建会话';
      // 会话能力上下文（工作台/助理/员工的目录 id）。不传表示普通会话，运行时只给 shared 工具。
      const capabilityId = body.capabilityId === undefined ? undefined : (text(body.capabilityId, 200) || undefined);
      const { sessionId } = await controller.create({ cwd: workspace, agentPreset: 'standard' });
      const now = new Date().toISOString();
      const row = { id: sessionId, kind, assistantId: assistant.id, assistant: structuredClone(assistant), title,
        ...(capabilityId ? { capabilityId } : {}),
        createdAt: now, updatedAt: now, messages: [], status: 'idle', toolCalls: [], approvals: [] };
      state.conversations.push(row); save(); return row;
    }
    if (path === '/personal/folders') {
      const name = text(body.name, 100);
      demand(name && !/[\\/]/.test(name) && !['.', '..'].includes(name), 400, 'INVALID_NAME', '文件夹名称无效');
      const parent = body.parentId ? find(state.workspaceFolders, body.parentId) : undefined;
      demand(!state.workspaceFolders.some(row => row.parentId === body.parentId && row.name === name), 409, 'NAME_EXISTS', '已有同名文件夹');
      const row = { id: randomUUID(), name, ...(body.parentId ? { parentId: body.parentId } : {}), updatedAt: new Date().toISOString() };
      row.path = join(parent?.path ?? workspace, `${row.id}-${name}`);
      mkdirSync(row.path);
      state.workspaceFolders.push(row); save(); return row;
    }
    if (path === '/personal/files') {
      const name = text(body.name, 150);
      demand(name && basename(name) === name && !name.includes('\\'), 400, 'INVALID_NAME', '文件名称无效');
      demand(['text', 'document', 'sheet', 'pdf', 'image'].includes(body.type), 400, 'INVALID_FILE', '文件类型无效');
      demand(typeof body.content === 'string' && Buffer.byteLength(body.content) <= 1024 * 1024, 413, 'FILE_LIMIT', '单个文件不能超过 1 MB');
      const folder = body.folderId ? find(state.workspaceFolders, body.folderId) : undefined;
      demand(body.dataUrl === undefined || (typeof body.dataUrl === 'string' && /^data:[\w.+/-]+;base64,[A-Za-z0-9+/=]*$/.test(body.dataUrl)), 400, 'INVALID_FILE', '二进制文件编码无效');
      const bytes = body.dataUrl ? Buffer.from(body.dataUrl.split(',')[1], 'base64') : Buffer.from(body.content);
      demand(bytes.length <= 1024 * 1024, 413, 'FILE_LIMIT', '单个文件不能超过 1 MB');
      const id = randomUUID(), path = join(folder?.path ?? workspace, `${id}-${name}`);
      writeFileSync(path, bytes, { mode: 0o600 });
      const row = { id, name, path, type: body.type, size: bytes.length, content: '', dataUrl: body.dataUrl,
        ...(body.folderId ? { folderId: body.folderId } : {}), source: 'upload', updatedAt: new Date().toISOString() };
      state.files.push(row); save(); return fileView(row);
    }
    const match = path.match(/^\/personal\/conversations\/([^/]+)(?:\/(messages|artifact|cancel|approval|question))?$/);
    demand(match, 404, 'NOT_FOUND', '接口不存在');
    const row = find(state.conversations, match[1]);
    if (!match[2]) return snapshot(row);
    if (match[2] === 'question') {
      const record = find(state.conversations, match[1]);
      const pendingQuestion = pendingQuestions.get(String(body.id ?? ''));
      demand(pendingQuestion?.sessionId === record.id, 404, 'QUESTION_NOT_FOUND', '问题已回答或不存在');
      demand(Array.isArray(body.answers), 400, 'INVALID_ANSWER', '答案格式无效');
      const ids = new Set(pendingQuestion.questions.map(question => question.id));
      const answers = body.answers.map(answer => {
        demand(ids.has(answer?.id), 400, 'INVALID_ANSWER', '答案与问题不匹配');
        demand(Array.isArray(answer.selected) && answer.selected.every(value => typeof value === 'string'),
          400, 'INVALID_ANSWER', '选项格式无效');
        return { id: answer.id, selected: [...new Set(answer.selected)],
          ...(typeof answer.custom === 'string' && answer.custom.trim() ? { custom: answer.custom.trim().slice(0, 2000) } : {}) };
      });
      pendingQuestion.resolve(answers);
      return { ok: true };
    }
    if (match[2] === 'approval') {
      const approval = pending.get(body.id);
      demand(approval?.sessionId === row.id && typeof body.allow === 'boolean', 404, 'APPROVAL_NOT_FOUND', '审批已结束或不存在');
      approval.resolve(body.allow ? 'allowed-once' : 'rejected'); return { ok: true };
    }
    if (match[2] === 'artifact') {
      const message = find(snapshot(row).messages, body.messageId);
      demand(message.role === 'assistant', 400, 'INVALID_ARTIFACT', '只能保存助理回复');
      const id = `artifact-${message.id}`;
      const existing = state.files.find(file => file.id === id);
      if (existing) return fileView(existing);
      const path = join(workspace, `${id}.md`);
      writeFileSync(path, message.text, { mode: 0o600 });
      const file = { id, path, name: message.artifactName, type: 'text', size: Buffer.byteLength(message.text),
        source: 'assistant', updatedAt: new Date().toISOString(), content: '' };
      state.files.push(file); save(); return fileView(file);
    }
    const resolved = await controller.resolveAgent(row.id);
    if (resolved.error) throw resolved.error;
    const agent = resolved.agent;
    if (match[2] === 'cancel') {
      await controller.cancel({ sessionId: row.id }); return { ok: true };
    }
    demand(row.status !== 'running' || agent.status === 'idle', 409, 'SESSION_BUSY', '助理仍在处理上一条消息');
    const content = text(body.text), references = body.references ?? [];
    demand(content && Array.isArray(references) && references.length <= 20, 400, 'INVALID_MESSAGE', '消息或引用无效');
    const files = references.map(id => find(state.files, id));
    if (!configured.has(agent)) {
      agent.ctx.systemPrompt.section({ name: 'wanwu-personal-assistant', order: 100, interpolate: false,
        text: `你是${row.assistant.name}，在当前成员授权的工作空间中协助完成工作。\n${row.assistant.instructions}\n回答使用中文，区分实际工具结果与推测，不能编造已执行的操作。${row.kind === 'employee-task' ? '\n执行交办任务；缺少必需信息时调用 employee_request_input 并结束本轮，等待交办人补充。完成时在最后一条回复给出实际交付结果，并将交付文件写入当前工作目录。' : ''}` });
      // 个人助理对话：@ 提及的 AI 员工可被点名，模型只读咨询他们（不创建交办任务）。
      if (!row.kind) {
        agent.ctx.systemPrompt.section({ name: 'wanwu-mentioned-employees', order: 101, interpolate: false,
          text: () => employeePrompt(turnMentions.get(row.id)) });
        agent.ctx.tools.register(defineTool({
          name: 'wanwu_employee_list',
          description: '列出当前用户可咨询的 AI 员工（只读），用于了解有哪些员工可以回答专业问题。',
          parameters: {},
          output: employeeJson,
          execute: async () => {
            const enterprise = ctx.get('wanwuEnterprise');
            demand(enterprise, 503, 'ENTERPRISE_UNAVAILABLE', '企业服务未连接');
            const rows = await enterprise.employees();
            return (Array.isArray(rows) ? rows : [])
              .filter(row => row.status === 'published')
              .map(row => ({ id: row.id, name: row.name, title: row.role, description: row.description }));
          },
        }));
        agent.ctx.tools.register(defineTool({
          name: 'wanwu_employee_ask',
          description: '向一位可咨询的 AI 员工提问并取回回答（只读咨询，不创建任务、不写业务数据）。员工姓名和 id 可先用 wanwu_employee_list 查询。',
          parameters: {
            employeeId: { type: 'string', required: true, description: '员工的 id，例如 employee-service' },
            question: { type: 'string', required: true, description: '要向员工提出的问题，不超过 2000 字' },
          },
          output: employeeJson,
          execute: async ({ employeeId, question }) => {
            const gateway = process.env.WANWU_GATEWAY_URL, hostId = process.env.WANWU_HOST_ID, secret = process.env.WANWU_HOST_SECRET;
            demand(gateway && hostId && secret, 503, 'EMPLOYEE_ASK_NOT_CONFIGURED', '员工咨询通道未配置');
            demand(typeof employeeId === 'string' && employeeId.trim() && employeeId.length <= 100,
              400, 'INVALID_EMPLOYEE', '员工 id 无效');
            const asked = text(question, 2000);
            const res = await fetch(`${gateway}/internal/employee-ask`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-wanwu-host-id': hostId, 'x-wanwu-host-secret': secret },
              body: JSON.stringify({ employeeId: employeeId.trim(), question: asked }),
            });
            let body = {};
            try { body = await res.json(); } catch {}
            if (!res.ok) throw new Fault(res.status, body.code ?? 'EMPLOYEE_ASK_FAILED', body.message || '员工咨询失败');
            return body;
          },
        }));
      }
      if (['employee-task', 'superagent-task'].includes(row.kind)) {
        agent.ctx.tools.register(defineTool({ name: 'employee_request_input', description: '缺少必需信息时向交办人提问，进入待补充状态。调用后结束本轮。',
          parameters: { question: { type: 'string', required: true, description: '需要交办人补充的具体信息' } },
          output: { schema: { type: 'json' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
          execute: ({ question }) => { row.inputQuestion = text(question, 2000); save(); return { status: 'waiting-for-input', question: row.inputQuestion }; },
        }));
        agent.ctx.tools.guard(() => row.inputQuestion ? '请结束本轮，等待交办人补充必需信息。' : undefined);
      }
      if (row.kind === 'superagent-task') {
        agent.ctx.systemPrompt.section({ name: 'superagent-read-only', order: 101, interpolate: false, text: '这是企业只读委托任务。只能读取获授权企业资源；缺少信息时调用 employee_request_input 并结束本轮。最后回复实际结果，由平台保存交付文件。不执行命令、写业务数据或对外发送消息。' });
        for (const tool of [
          { name: 'employee_list_resources', description: '列出交办人当前组织可读的企业资源', parameters: {}, execute: () => ctx.get('wanwuEnterprise').list() },
          { name: 'employee_read_resource', description: '读取交办人获授权的企业资源正文', parameters: { id: { type: 'string', required: true } }, execute: ({ id }) => ctx.get('wanwuEnterprise').read(id) },
        ]) agent.ctx.tools.register(defineTool({ ...tool, output: { schema: { type: 'json' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] } }));
        // restrict 只过滤继承的全局工具；上述三个当前会话工具继续可见。
        agent.ctx.tools.restrict({ allow: [] });
        agent.ctx.tools.guard(exec => ['employee_list_resources', 'employee_read_resource', 'employee_request_input'].includes(exec.name)
          ? undefined : '固定 Ticket 只能读取企业资源或请求补充，不能执行命令、写入或外部通信。');
      }
      if (row.kind === 'employee-contact') {
        const readOnly = trustedReadOnlyTools(home, readOnlyPlugins);
        agent.ctx.tools.restrict({ allow: (await resources()).filter(tool => readOnly.has(tool.id)).map(tool => tool.id) });
      }
      if (row.assistant.resourceIds.length) agent.ctx.tools.restrict({ allow: row.assistant.resourceIds });
      // 按会话能力裁剪插件工具：DSH 内置读类/通用工具（standard 预设可见工具去掉插件声明项）
      // + scopes 含 shared 的插件工具 + 当前 capability 匹配的工具。restrict 是叠加的交集：
      // 这里的 allow 不会覆盖上面助理 resourceIds、员工只读、superagent 空白名单等既有裁剪。
      const presetTools = new Set((await resources()).map(tool => tool.id));
      const pluginToolScopes = installedToolScopes();
      const builtinTools = [...presetTools].filter(name => !pluginToolScopes.has(name) && name !== 'run_code');
      const allow = allowedToolNames({ builtin: builtinTools, pluginToolScopes, capabilityId: row.capabilityId })
        .filter(name => presetTools.has(name) && name !== 'run_code');
      // 预设工具目录读不到时不加掩码（否则 allow 为空会把会话全部工具隐藏）；scoped 工具仍由执行期守卫兜底。
      if (presetTools.size) agent.ctx.tools.restrict({ allow });
      configured.add(agent);
    }
    const mentions = body.mentions === undefined ? [] : body.mentions;
    demand(Array.isArray(mentions) && mentions.length <= 5 && mentions.every(item =>
      item && typeof item === 'object'
      && typeof item.id === 'string' && item.id.trim() && item.id.length <= 100
      && typeof item.name === 'string' && item.name.trim() && item.name.length <= 100),
    400, 'INVALID_MENTIONS', '@ 提及的员工无效，最多 5 位，id 和姓名不超过 100 字');
    const named = mentions.map(({ id, name }) => ({ id: id.trim(), name: name.trim() }));
    const message = { id: randomUUID(), role: 'user', text: content, references,
      ...(named.length ? { mentions: named } : {}), createdAt: new Date().toISOString() };
    const fileContext = files.length ? '\n\n本次引用的个人工作文件（使用 read 等工具读取实际内容）：\n' + files.map(file => `${file.name}: ${file.path}`).join('\n') : '';
    turnMentions.set(row.id, named);
    try {
      await controller.prompt({ sessionId: row.id, requestId: message.id, mode: 'queue',
        content: [{ type: 'text', text: content + fileContext }] }, AbortSignal.timeout(30000));
    } catch (error) {
      turnMentions.delete(row.id);
      throw error;
    }
    row.messages.push(message); row.updatedAt = message.createdAt; row.status = 'running'; delete row.error; delete row.inputQuestion; save();
    agent.whenIdle().then(async () => {
      turnMentions.delete(row.id);
      await ctx.get('sessions').flush(agent.session);
      refreshWorkspace();
      const view = snapshot(row);
      Object.assign(row, view, { status: row.error ? 'failed' : 'idle', approvals: [], updatedAt: new Date().toISOString() }); save();
    }).catch(error => { turnMentions.delete(row.id); row.status = 'failed'; row.error = error.message; save(); });
    return snapshot(row);
  };
  // 只读审计出口：Host 控制口 /health 汇总最近拒绝记录（不含凭证与消息正文）。
  handler.toolScopeAudit = () => toolScopeAudit.map(entry => ({ ...entry }));
  return handler;
}
