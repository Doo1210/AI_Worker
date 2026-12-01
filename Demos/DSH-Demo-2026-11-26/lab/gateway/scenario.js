// 个人自动化与场景任务（B 切片）。
// 个人自动化：用户自己的规则（定时/记录变更），运行记录只表示"已触发、待处理"；
//   执行由网关按 agent 档位拉起一次 headless Agent（未配置模型网关时只记触发，不假装执行）。
// 场景任务：工作台交接过来的任务（如 ET 图纸发布、招投标复核），带状态机，供运行监管页查看。
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demand } from '../enterprise/policy.js';

const STATUSES = ['pending', 'running', 'review', 'done', 'failed'];
const now = () => new Date().toISOString();

export function createScenarioService({ home, startPromptTask }) {
  mkdirSync(home, { recursive: true });
  const manifest = join(home, 'scenario.json');
  const state = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : { rules: [], runs: [], tasks: [] };
  const save = () => {
    writeFileSync(`${manifest}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${manifest}.tmp`, manifest);
  };

  const canManageScenario = (session, task) => task.tenantId === session.tenantId
    && (task.ownerId === session.userId || session.tenantAdmin || session.role === 'org-admin');
  const visibleRules = session => state.rules.filter(rule => rule.userId === session.userId);
  const visibleRuns = session => state.runs.filter(run => run.userId === session.userId
    || (run.tenantId === session.tenantId && (session.tenantAdmin || session.role === 'org-admin')));

  function saveRule(session, body, id) {
    const rule = id ? state.rules.find(row => row.id === id && row.userId === session.userId) : null;
    demand(!id || rule, 404, 'RULE_NOT_FOUND', '规则不存在');
    const name = String(body.name ?? rule?.name ?? '').trim();
    demand(name && name.length <= 40, 400, 'INVALID_NAME', '规则名称不能为空且不超过 40 字');
    const kind = body.kind ?? rule?.kind ?? 'schedule';
    demand(['schedule', 'record'].includes(kind), 400, 'INVALID_KIND', '触发方式只能是 schedule 或 record');
    if (kind === 'schedule') {
      const seconds = Number(body.intervalSeconds ?? rule?.intervalSeconds ?? 60);
      demand(Number.isInteger(seconds) && seconds >= 10 && seconds <= 86400, 400, 'INVALID_INTERVAL', '定时间隔为 10 秒到 24 小时');
    }
    const prompt = String(body.prompt ?? rule?.prompt ?? '').trim();
    demand(prompt && prompt.length <= 2000, 400, 'INVALID_PROMPT', '任务要求不能为空且不超过 2000 字');
    const next = rule ?? { id: `parule-${state.rules.length + 1}`, userId: session.userId, tenantId: session.tenantId,
      orgId: session.orgId, createdAt: now(), lastRunAt: null, enabled: true };
    Object.assign(next, { name, kind, prompt,
      ...(kind === 'schedule' ? { intervalSeconds: Number(body.intervalSeconds ?? rule?.intervalSeconds ?? 60) } : {}),
      ...(kind === 'record' ? { keyword: String(body.keyword ?? rule?.keyword ?? '').slice(0, 40) } : {}),
      ...(body.enabled === undefined ? {} : { enabled: Boolean(body.enabled) }) });
    if (!rule) state.rules.push(next);
    save();
    return next;
  }

  function enqueueRun(rule, triggeredBy, detail) {
    const run = { id: `parun-${state.runs.length + 1}`, ruleId: rule.id, ruleName: rule.name, userId: rule.userId,
      tenantId: rule.tenantId, orgId: rule.orgId, status: 'submitted', triggeredBy, detail, taskId: null,
      result: null, createdAt: now() };
    state.runs.unshift(run);
    if (state.runs.length > 200) state.runs.pop();
    rule.lastRunAt = run.createdAt;
    save();
    if (startPromptTask) {
      Promise.resolve(startPromptTask({ userId: rule.userId, tenantId: rule.tenantId, orgId: rule.orgId }, rule.prompt))
        .then(taskId => { run.taskId = taskId ?? null; save(); })
        .catch(error => { run.status = 'failed'; run.result = error instanceof Error ? error.message : String(error); save(); });
    }
    return run;
  }

  function tick(at = Date.now()) {
    for (const rule of state.rules.filter(row => row.enabled && row.kind === 'schedule')) {
      const last = Date.parse(rule.lastRunAt ?? rule.createdAt);
      if (at - last >= (rule.intervalSeconds || 60) * 1000) enqueueRun(rule, 'schedule', `定时触发（每 ${rule.intervalSeconds} 秒）`);
    }
  }

  function handleRecordEvent({ tenantId, orgId, text = '' }) {
    const matched = state.rules.filter(rule => rule.enabled && rule.kind === 'record'
      && rule.tenantId === tenantId && rule.orgId === orgId && (!rule.keyword || String(text).includes(rule.keyword)));
    matched.forEach(rule => enqueueRun(rule, 'record', String(text).slice(0, 200)));
    return matched.length;
  }

  function createScenarioTask(session, body) {
    const title = String(body.title ?? '').trim();
    demand(title && title.length <= 80, 400, 'INVALID_TITLE', '任务名称不能为空且不超过 80 字');
    demand(typeof body.workbenchId === 'string' && /^[a-z0-9-]{1,40}$/.test(body.workbenchId), 400, 'INVALID_WORKBENCH', '工作台 ID 无效');
    const task = { id: `scn-${state.tasks.length + 1}`, tenantId: session.tenantId, orgId: session.orgId,
      ownerId: session.userId, workbenchId: body.workbenchId, title, trigger: String(body.trigger ?? 'manual').slice(0, 40),
      status: 'pending', detail: String(body.detail ?? '').slice(0, 500), payload: body.payload ?? null,
      result: null, createdAt: now(), updatedAt: now() };
    state.tasks.unshift(task);
    if (state.tasks.length > 200) state.tasks.pop();
    save();
    return task;
  }

  function updateScenarioTask(session, id, body) {
    const task = state.tasks.find(row => row.id === id);
    demand(task && canManageScenario(session, task), 404, 'TASK_NOT_FOUND', '任务不存在或不可见');
    if (body.status !== undefined) {
      demand(STATUSES.includes(body.status), 400, 'INVALID_STATUS', '状态无效');
      task.status = body.status;
    }
    if (body.result !== undefined) task.result = String(body.result).slice(0, 2000);
    if (body.detail !== undefined) task.detail = String(body.detail).slice(0, 500);
    task.updatedAt = now();
    save();
    return task;
  }

  const timer = setInterval(() => { try { tick(); } catch {} }, 5000);
  timer.unref?.();

  async function route(session, path, method, body = {}, url) {
    if (path === '/api/automations' && method === 'GET') {
      return [200, { rules: visibleRules(session), runs: visibleRuns(session) }];
    }
    if (path === '/api/automations/rules' && method === 'POST') return [200, saveRule(session, body)];
    const ruleMatch = path.match(/^\/api\/automations\/rules\/([^/]+)$/);
    if (ruleMatch && method === 'POST') return [200, saveRule(session, body, ruleMatch[1])];
    if (ruleMatch && method === 'DELETE') {
      const rule = state.rules.find(row => row.id === ruleMatch[1] && row.userId === session.userId);
      demand(rule, 404, 'RULE_NOT_FOUND', '规则不存在');
      state.rules = state.rules.filter(row => row.id !== rule.id);
      save();
      return [200, { ok: true }];
    }
    const runMatch = path.match(/^\/api\/automations\/rules\/([^/]+)\/run$/);
    if (runMatch && method === 'POST') {
      const rule = state.rules.find(row => row.id === runMatch[1] && row.userId === session.userId);
      demand(rule, 404, 'RULE_NOT_FOUND', '规则不存在');
      return [200, enqueueRun(rule, 'manual', '手动触发')];
    }
    if (path === '/api/automations/runs' && method === 'GET') return [200, visibleRuns(session)];
    if (path === '/api/scenario-tasks' && method === 'GET') {
      const workbenchId = url.searchParams.get('workbenchId');
      const status = url.searchParams.get('status');
      return [200, state.tasks.filter(task => canManageScenario(session, task))
        .filter(task => !workbenchId || task.workbenchId === workbenchId)
        .filter(task => !status || task.status === status)];
    }
    if (path === '/api/scenario-tasks' && method === 'POST') return [200, createScenarioTask(session, body)];
    const taskMatch = path.match(/^\/api\/scenario-tasks\/([^/]+)$/);
    if (taskMatch && method === 'POST') return [200, updateScenarioTask(session, taskMatch[1], body)];
    return [404, { code: 'NOT_FOUND', message: '接口不存在' }];
  }

  return { route, tick, handleRecordEvent, close() { clearInterval(timer); }, state };
}
