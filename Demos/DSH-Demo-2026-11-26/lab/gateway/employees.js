import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demand, Fault } from '../enterprise/policy.js';

// 兜底目录：企业服务不可达时仍能演示；正常情况下由网关从企业服务同步（见 gateway.js 的目录刷新）。
const fallbackCatalog = [
  { id: 'employee-office', name: '综合事务专员', role: '办公协作', description: '整理资料、起草文档、汇总清单并交付文件。', color: '#537ac6' },
  { id: 'employee-service', name: '售后服务专员', role: '售后服务', description: '梳理工单、查询可见的设备与知识资料，形成处理建议。', color: '#287f74' },
  { id: 'employee-design', name: '设计交付专员', role: '设计交付', description: '核对交付资料，整理版本差异和待确认事项。', color: '#8d6ab2' },
].map(row => ({ ...row, tenantId: 'tenant-a', orgId: 'group', status: 'published', ownerId: 'a-admin',
  allowedUserIds: ['a-admin', 'sun', 'li', 'wang'], resourceIds: [], trainingNotes: [], activeVersion: '1.0.0', availableVersions: ['1.0.0'],
  instructions: `${row.description}严格遵守交办范围，只依据实际资料交付；企业数据只读，不能声称已经修改企业业务数据。` }));
fallbackCatalog.push({ ...fallbackCatalog[0], id: 'employee-office-b', tenantId: 'tenant-b', orgId: 'plant-b', ownerId: 'b-admin', allowedUserIds: ['b-admin'] });

export function employeeService({ home, launch, provider, retire, toHost, maxSeconds = 300, catalog = () => fallbackCatalog }) {
  mkdirSync(home, { recursive: true });
  const manifest = join(home, 'employees.json');
  const state = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : { threads: [], tasks: [] };
  const running = new Map();
  const now = () => new Date().toISOString();
  const save = () => {
    writeFileSync(`${manifest}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${manifest}.tmp`, manifest);
  };
  const text = (value, max = 16000) => {
    demand(typeof value === 'string' && value.trim() && value.length <= max, 400, 'INVALID_TEXT', '请输入有效内容，且不要超过长度限制');
    return value.trim();
  };
  const visible = session => (catalog() ?? fallbackCatalog).filter(row => row.tenantId === session.tenantId && row.allowedUserIds.includes(session.userId));
  const employee = (session, id) => {
    const row = visible(session).find(row => row.id === id);
    demand(row, 404, 'EMPLOYEE_NOT_FOUND', '员工不存在或未授权使用');
    return row;
  };
  const owns = (session, row) => row.userId === session.userId && row.tenantId === session.tenantId && row.orgId === session.orgId
    && visible(session).some(item => item.id === row.employeeId);
  const find = (session, rows, id) => {
    const row = rows.find(row => row.id === id && owns(session, row));
    demand(row, 404, 'NOT_FOUND', '记录不存在或无权查看');
    return row;
  };
  function note(task, message, role = 'assistant', id = randomUUID()) {
    const thread = state.threads.find(row => row.id === task.threadId);
    if (thread.messages.some(row => row.id === id)) return;
    thread.messages.push({ id, role, text: message, createdAt: now(), taskId: task.id });
    thread.updatedAt = now(); task.updatedAt = now();
  }
  function change(task, status, detail) {
    if (task.status !== status || task.detail !== detail) note(task, detail);
    Object.assign(task, { status, detail, progress: status === '已完成' ? 100 : 0, updatedAt: now() });
    save();
  }
  const pause = () => new Promise(resolve => setTimeout(resolve, 500));
  const taskView = ({ conversationId, configuration, inputFiles, ...task }) => task;
  const threadView = ({ conversationId, ...thread }) => thread;
  for (const task of state.tasks) if (['进行中', '待审批'].includes(task.status)) change(task, '已中断', '执行服务已重启，请检查进展后重试。');
  for (const thread of state.threads) thread.pending = false;
  save();

  async function request(record, path, body) {
    const result = await provider.request(record, path, body);
    if (result.status >= 400) throw new Fault(result.status, result.body.code, result.body.message || '执行 Host 请求失败');
    return result.body;
  }
  function start(task, session, continuation = '') {
    const execution = { stopped: false };
    running.set(task.id, execution);
    task.turnAccepted = false;
    change(task, '进行中', '正在准备独立工作空间。');
    const deadline = Date.now() + maxSeconds * 1000;
    execution.promise = (async () => {
      const record = launch(session, { homeName: `${task.userId}.task-${task.id.slice(0, 8)}`,
        delegation: { taskId: task.id, scope: 'read', deadline } });
      execution.record = record;
      await record.ready;
      if (execution.stopped) return;
      if (!task.conversationId) {
        const conversation = await request(record, '/personal/conversations', { kind: task.superagent ? 'superagent-task' : 'employee-task', employeeId: task.employeeId,
          name: task.configuration.name, instructions: task.configuration.instructions, title: task.title });
        task.conversationId = conversation.id;
        task.referenceIds = [];
        save();
      }
      for (const file of task.inputFiles.slice(task.referenceIds.length)) {
        const uploaded = await request(record, '/personal/files', file);
        task.referenceIds.push(uploaded.id); save();
      }
      const prompt = `交办任务：${task.title}\n具体要求：${task.request}\n期望交付：${task.deliverable || '给出可核对的实际处理结果和交付文件。'}${continuation ? `\n本次追加要求：${continuation}` : ''}`;
      await request(record, `/personal/conversations/${task.conversationId}/messages`, { text: prompt, references: task.referenceIds });
      if (execution.stopped) return;
      task.turnAccepted = true;
      if (task.superagent) task.superagent.acceptedInputIds = [...task.superagent.inputIds];
      change(task, '进行中', '任务已受理，正在执行。');
      while (!execution.stopped) {
        const snapshot = await request(record, `/personal/conversations/${task.conversationId}`);
        if (execution.stopped) return;
        task.toolCalls = snapshot.toolCalls;
        task.approvals = snapshot.approvals;
        for (const call of task.toolCalls) note(task, `${call.status === 'completed' ? '已执行' : call.status === 'failed' ? '调用失败' : '正在执行'}：${call.name}`, 'assistant', `${call.id}-${call.status}`);
        if (snapshot.status === 'failed') throw new Error(snapshot.error || '模型执行失败');
        if (snapshot.status === 'interrupted') throw new Error('执行 Host 中断，请检查进展后重试');
        if (snapshot.status !== 'running') {
          task.approvals = [];
          if (task.superagent) task.superagent.readInputIds = [...task.superagent.acceptedInputIds];
          if (snapshot.inputQuestion) {
            change(task, '待补充', snapshot.inputQuestion);
            return;
          }
          const reply = snapshot.messages.slice(snapshot.messages.findLastIndex(row => row.role === 'user') + 1)
            .filter(row => row.role === 'assistant').at(-1);
          demand(reply?.text, 502, 'NO_RESULT', '执行结束但未产生交付结果');
          const files = (await request(record, '/personal/state')).files.filter(file => file.source === 'assistant');
          if (execution.stopped) return;
          files.unshift({ name: `${task.title.replace(/[\\/]/g, '_')}.md`, type: 'text', content: reply.text, size: Buffer.byteLength(reply.text) });
          const directory = join(home, task.id);
          mkdirSync(directory, { recursive: true });
          task.artifacts = files.map(file => {
            const id = randomUUID();
            writeFileSync(join(directory, `${id}.json`), JSON.stringify(file), { mode: 0o600 });
            return { id, name: file.name, type: file.type, size: file.size };
          });
          task.result = reply.text;
          change(task, '已完成', `已交付结果和 ${task.artifacts.length} 个文件。`);
          return;
        }
        const approval = snapshot.approvals[0];
        change(task, approval ? '待审批' : '进行中', approval ? `${approval.toolName}：${approval.reason}`
          : snapshot.inputQuestion ? '正在整理需要补充的信息。' : `正在执行，已完成 ${task.toolCalls.filter(row => row.status === 'completed').length} 次工具调用。`);
        await pause();
      }
    })().catch(error => {
      task.approvals = [];
      if (!execution.stopped) change(task, '执行失败', error.message);
    }).finally(async () => {
      clearTimeout(execution.timer);
      if (execution.record) {
        await retire(execution.record, `employee-${task.status}`);
        await execution.record.kill('SIGTERM');
      }
      if (running.get(task.id) === execution) running.delete(task.id);
    });
    execution.timer = setTimeout(() => {
      execution.stopped = true;
      task.approvals = [];
      change(task, '执行失败', `超过单轮 ${maxSeconds} 秒运行上限，已停止；可检查进展后重试。`);
      if (execution.record) retire(execution.record, 'employee-timeout').then(() => execution.record.kill('SIGKILL'));
    }, maxSeconds * 1000);
  }
  async function chat(thread, session, content, { consult = false } = {}) {
    const config = employee(session, thread.employeeId);
    if (!thread.conversationId) {
      const conversation = await toHost(session, '/personal/conversations', { kind: 'employee-contact', employeeId: config.id,
        name: config.name, instructions: `${config.instructions}\n这里是咨询沟通。仅点击“交办任务”后才启动后台任务，不要声称已受理后台工作。`, title: config.name });
      demand(conversation.status === 200, conversation.status, conversation.body.code, conversation.body.message);
      thread.conversationId = conversation.body.id;
    }
    const status = state.tasks.filter(row => row.threadId === thread.id).map(task => `${task.title}：${task.status}，${task.detail}`).join('\n');
    // 只读咨询（@ 提及触发的提问）不附带任务状态，也不产生员工任务。
    const sent = await toHost(session, `/personal/conversations/${thread.conversationId}/messages`,
      consult ? { text: content } : { text: `${content}\n\n当前任务的真实状态：\n${status || '暂无任务'}` });
    demand(sent.status === 200, sent.status, sent.body.code, sent.body.message);
    let snapshot = sent.body;
    while (snapshot.status === 'running') {
      thread.approvals = snapshot.approvals;
      thread.questions = snapshot.questions ?? [];
      save();
      await pause();
      const result = await toHost(session, `/personal/conversations/${thread.conversationId}`);
      demand(result.status === 200, result.status, result.body.code, result.body.message);
      snapshot = result.body;
    }
    thread.questions = [];
    demand(snapshot.status === 'idle', 502, 'CHAT_FAILED', snapshot.error || '咨询中断，请重试');
    for (const message of snapshot.messages.filter(row => row.role === 'assistant')) {
      if (!thread.messages.some(row => row.id === message.id)) thread.messages.push(message);
    }
  }
  // 只读咨询：个人助理（经 Host 工具）向员工提问，复用员工线程和 Host 会话，但不建任务、不写业务数据。
  async function ask(session, { employeeId, question } = {}) {
    const config = employee(session, employeeId);
    const asked = typeof question === 'string' ? question.trim() : '';
    demand(asked && asked.length <= 2000, 400, 'INVALID_QUESTION', '问题不能为空且不超过 2000 字');
    let thread = state.threads.find(row => owns(session, row) && row.employeeId === config.id);
    if (!thread) {
      thread = { id: randomUUID(), userId: session.userId, tenantId: session.tenantId, orgId: session.orgId, employeeId: config.id,
        updatedAt: now(), messages: [{ id: randomUUID(), role: 'assistant', text: `你好，我是${config.name}。可以向我咨询，或交办具体任务。`, createdAt: now() }] };
      state.threads.push(thread);
    }
    demand(!thread.pending, 409, 'THREAD_BUSY', '员工正在回复，请稍后再问');
    delete thread.error;
    thread.messages.push({ id: randomUUID(), role: 'user', text: asked, createdAt: now() });
    thread.pending = true; save();
    try {
      await chat(thread, structuredClone(session), asked, { consult: true });
    } finally {
      thread.pending = false; thread.approvals = []; thread.updatedAt = now(); save();
    }
    const answer = thread.messages.filter(row => row.role === 'assistant').at(-1);
    demand(answer?.text, 502, 'NO_ANSWER', '员工没有给出回答');
    return { employeeId: config.id, employeeName: config.name, answer: answer.text };
  }
  return {
    ask,
    async route(session, path, body) {
      if (path === '/api/employees/state') return [200, { employees: visible(session),
        threads: state.threads.filter(row => owns(session, row)).map(threadView), tasks: state.tasks.filter(row => owns(session, row)).map(taskView) }];
      if (path === '/api/employees/threads') {
        const config = employee(session, body.employeeId);
        let thread = state.threads.find(row => owns(session, row) && row.employeeId === config.id);
        if (!thread) {
          thread = { id: randomUUID(), userId: session.userId, tenantId: session.tenantId, orgId: session.orgId, employeeId: config.id,
            updatedAt: now(), messages: [{ id: randomUUID(), role: 'assistant', text: `你好，我是${config.name}。可以向我咨询，或交办具体任务。`, createdAt: now() }] };
          state.threads.push(thread); save();
        }
        return [200, threadView(thread)];
      }
      const threadMatch = path.match(/^\/api\/employees\/threads\/([\w-]+)\/(messages|tasks|approval|question)$/);
      if (threadMatch) {
        const thread = find(session, state.threads, threadMatch[1]);
        if (threadMatch[2] === 'question') {
          demand(thread.conversationId, 409, 'THREAD_IDLE', '这个沟通还没有开始的对话');
          const result = await toHost(session, `/personal/conversations/${thread.conversationId}/question`, body);
          return [result.status, result.body];
        }
        if (threadMatch[2] === 'approval') {
          demand(thread.pending && thread.approvals?.some(row => row.id === body.id) && typeof body.allow === 'boolean', 409, 'APPROVAL_ENDED', '审批已结束或不存在');
          const result = await toHost(session, `/personal/conversations/${thread.conversationId}/approval`, body);
          return [result.status, result.body];
        }
        if (threadMatch[2] === 'messages') {
          demand(!thread.pending, 409, 'THREAD_BUSY', '员工正在回复');
          const content = text(body.text);
          thread.messages.push({ id: randomUUID(), role: 'user', text: content, createdAt: now() });
          thread.pending = true; delete thread.error; save();
          void chat(thread, structuredClone(session), content).catch(error => { thread.error = error.message; })
            .finally(() => { thread.pending = false; thread.approvals = []; thread.updatedAt = now(); save(); });
          return [202, threadView(thread)];
        }
        const title = text(body.title, 60), content = text(body.request, 12000), deliverable = body.deliverable ? text(body.deliverable, 200) : '';
        const references = body.references ?? [];
        demand(Array.isArray(references) && references.length <= 20 && references.every(id => typeof id === 'string'), 400, 'INVALID_REFERENCES', '引用文件无效');
        let superagent;
        if (body.superagent !== undefined) {
          const value = body.superagent;
          const id = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);
          demand(value && id(value.ticketId) && id(value.assignmentId) && Array.isArray(value.inputIds)
            && value.inputIds.length <= 20 && value.inputIds.every(id) && new Set(value.inputIds).size === value.inputIds.length,
          400, 'INVALID_TICKET', 'Ticket、Assignment 或输入编号无效');
          demand(references.length === 0, 400, 'TICKET_REFERENCES', '固定 Ticket 实验只接收文本输入');
          const existing = state.tasks.find(row => owns(session, row) && row.superagent?.ticketId === value.ticketId && row.superagent.assignmentId === value.assignmentId);
          if (existing) {
            demand(existing.title === title && existing.request === content && existing.employeeId === thread.employeeId,
              409, 'TICKET_CONFLICT', '同一 Assignment 已绑定其他交办内容');
            return [200, taskView(existing)];
          }
          superagent = { ticketId: value.ticketId, assignmentId: value.assignmentId, inputIds: [...value.inputIds], acceptedInputIds: [], readInputIds: [] };
        }
        let inputFiles = [];
        if (references.length) {
          const files = await toHost(session, '/personal/state');
          demand(files.status === 200, files.status, files.body.code, files.body.message);
          inputFiles = references.map(id => {
            const file = files.body.files.find(row => row.id === id);
            demand(file, 404, 'FILE_NOT_FOUND', '引用文件不存在或无权使用');
            return { name: file.name, type: file.type, content: file.content ?? '', dataUrl: file.dataUrl };
          });
        }
        const task = { id: randomUUID(), userId: session.userId, tenantId: session.tenantId, orgId: session.orgId, employeeId: thread.employeeId,
          threadId: thread.id, title, request: content, deliverable, inputFiles, configuration: structuredClone(employee(session, thread.employeeId)),
          createdAt: now(), updatedAt: now(), status: '进行中', progress: 0, detail: '', toolCalls: [], approvals: [], artifacts: [],
          ...(superagent ? { superagent } : {}) };
        state.tasks.push(task); note(task, content, 'user');
        start(task, structuredClone(session));
        return [202, taskView(task)];
      }
      const match = path.match(/^\/api\/employees\/tasks\/([\w-]+)(?:\/(supplement|cancel|retry|approval|artifacts)(?:\/([\w-]+)(?:\/(save))?)?)?$/);
      demand(match, 404, 'NOT_FOUND', '接口不存在');
      const task = find(session, state.tasks, match[1]);
      if (!match[2]) return [200, taskView(task)];
      if (match[2] === 'artifacts') {
        const artifact = task.artifacts.find(row => row.id === match[3]);
        demand(artifact, 404, 'NOT_FOUND', '交付文件不存在');
        const file = JSON.parse(readFileSync(join(home, task.id, `${artifact.id}.json`), 'utf8'));
        if (match[4]) {
          if (!artifact.savedFileId) {
            const saved = await toHost(session, '/personal/files', { name: file.name, type: file.type, content: file.content ?? '', dataUrl: file.dataUrl });
            demand(saved.status === 200, saved.status, saved.body.code, saved.body.message);
            artifact.savedFileId = saved.body.id; save();
          }
          return [200, { fileId: artifact.savedFileId }];
        }
        return [200, file];
      }
      if (match[2] === 'approval') {
        const execution = running.get(task.id);
        demand(execution?.record && task.approvals.some(row => row.id === body.id) && typeof body.allow === 'boolean', 409, 'APPROVAL_ENDED', '审批已结束或不存在');
        return [200, await request(execution.record, `/personal/conversations/${task.conversationId}/approval`, body)];
      }
      if (match[2] === 'cancel') {
        demand(['进行中', '待审批', '待补充'].includes(task.status), 409, 'TASK_ENDED', '任务已结束');
        const execution = running.get(task.id);
        if (execution) execution.stopped = true;
        task.approvals = []; change(task, '已取消', '交办人已取消任务。');
        if (execution?.record) { await retire(execution.record, 'employee-cancelled'); await execution.record.kill('SIGTERM'); }
      } else {
        const inputIds = body.inputIds;
        if (task.superagent && match[2] === 'supplement') {
          demand(Array.isArray(inputIds) && inputIds.length > 0 && inputIds.length <= 20
            && inputIds.every(id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)) && new Set(inputIds).size === inputIds.length,
          400, 'INVALID_INPUT_IDS', '补充 Ticket 需要唯一输入编号');
          if (inputIds.every(id => task.superagent.inputIds.includes(id))) return [200, taskView(task)];
          demand(inputIds.every(id => !task.superagent.inputIds.includes(id)), 409, 'INPUT_CONFLICT', '补充输入与已接收输入重叠');
        }
        demand(match[2] === 'supplement' ? task.status === '待补充' : ['执行失败', '已中断', '已取消'].includes(task.status), 409, 'TASK_BUSY', '当前状态无法继续执行');
        const content = match[2] === 'supplement' ? text(body.text, 12000) : '请结合原交办要求和已有执行记录重试，核对已做的工作后继续。';
        if (running.has(task.id)) await running.get(task.id).promise;
        // 清理旧 Host 的等待期间，另一个请求可能已接收同一补充；再次检查实际任务状态。
        if (task.superagent && match[2] === 'supplement') {
          if (inputIds.every(id => task.superagent.inputIds.includes(id))) return [200, taskView(task)];
          demand(task.status === '待补充', 409, 'TASK_BUSY', '当前状态无法继续执行');
          task.superagent.inputIds.push(...inputIds);
        }
        note(task, content, 'user');
        start(task, structuredClone(session), content);
      }
      return [200, taskView(task)];
    },
    async shutdown() {
      for (const [id, execution] of running) {
        execution.stopped = true;
        change(state.tasks.find(row => row.id === id), '已中断', '执行服务正在重启，请检查进展后重试。');
        if (execution.record) { await retire(execution.record, 'employee-shutdown'); await execution.record.kill('SIGTERM'); }
      }
    },
  };
}
