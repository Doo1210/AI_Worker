// 自主任务（S4）：数字员工的自动化规则与运行记录。
//
// 触发方式按已定决策：定时（schedule）与记录变更（record）；执行身份是规则负责人（ownerId），
// 复用 V14 交办链路的只读委托凭证，因此不引入组织服务账号，也不做企业写操作。
// 运行结果需要人工复核：运行记录停在 submitted，等负责人或租户管理员 accept/reject。
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demand } from '../enterprise/policy.js';

const KINDS = ['schedule', 'record'];
const now = () => new Date().toISOString();

export function createAutomationService({ home, startTask, intervalMs = 5000 }) {
  mkdirSync(home, { recursive: true });
  const manifest = join(home, 'automation.json');
  const state = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : { rules: [], runs: [] };
  const save = () => {
    writeFileSync(`${manifest}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${manifest}.tmp`, manifest);
  };
  const visible = (session, rule) => rule.tenantId === session.tenantId
    && (rule.ownerId === session.userId || session.tenantAdmin || session.role === 'org-admin');

  function saveRule(session, body, id) {
    const rule = id ? state.rules.find(row => row.id === id) : null;
    demand(!id || (rule && visible(session, rule)), 404, 'RULE_NOT_FOUND', '规则不存在或不可见');
    const name = String(body.name ?? rule?.name ?? '').trim();
    demand(name && name.length <= 40, 400, 'INVALID_NAME', '规则名称不能为空且不超过 40 字');
    const kind = body.kind ?? rule?.kind ?? 'schedule';
    demand(KINDS.includes(kind), 400, 'INVALID_KIND', '触发方式只能是 schedule 或 record');
    if (kind === 'schedule') {
      const seconds = Number(body.intervalSeconds ?? rule?.intervalSeconds ?? 0);
      demand(Number.isInteger(seconds) && seconds >= 10 && seconds <= 86400, 400, 'INVALID_INTERVAL', '定时间隔为 10 秒到 24 小时');
    } else {
      demand(!body.keyword || String(body.keyword).length <= 40, 400, 'INVALID_KEYWORD', '关键词不能超过 40 字');
    }
    const employeeId = String(body.employeeId ?? rule?.employeeId ?? '').trim();
    demand(employeeId, 400, 'INVALID_EMPLOYEE', '需要指定员工');
    const request = String(body.request ?? rule?.request ?? '').trim();
    demand(request && request.length <= 2000, 400, 'INVALID_REQUEST', '任务要求不能为空且不超过 2000 字');
    const next = rule ?? { id: `auto-${state.rules.length + 1}`, tenantId: session.tenantId, orgId: session.orgId,
      ownerId: session.userId, createdAt: now(), lastRunAt: null, enabled: true };
    Object.assign(next, { name, kind, employeeId, request,
      ...(kind === 'schedule' ? { intervalSeconds: Number(body.intervalSeconds ?? rule?.intervalSeconds ?? 60) } : {}),
      ...(kind === 'record' ? { keyword: String(body.keyword ?? rule?.keyword ?? '').slice(0, 40) } : {}),
      deliverable: String(body.deliverable ?? rule?.deliverable ?? '').slice(0, 200),
      ...(body.enabled === undefined ? {} : { enabled: Boolean(body.enabled) }) });
    if (!rule) state.rules.push(next);
    save();
    return next;
  }

  function enqueue(rule, triggeredBy, detail) {
    const run = { id: `run-${state.runs.length + 1}`, ruleId: rule.id, ruleName: rule.name, tenantId: rule.tenantId, orgId: rule.orgId,
      ownerId: rule.ownerId, employeeId: rule.employeeId, status: 'submitted', triggeredBy, detail, taskId: null,
      createdAt: now(), reviewedAt: null, review: null };
    state.runs.unshift(run);
    if (state.runs.length > 200) state.runs.pop();
    rule.lastRunAt = run.createdAt;
    save();
    // 交办是异步的：失败只落在运行记录上，不阻断调度。
    Promise.resolve(startTask({ userId: rule.ownerId, tenantId: rule.tenantId, orgId: rule.orgId }, rule.employeeId,
      { title: rule.name, request: rule.request, deliverable: rule.deliverable }))
      .then(task => { run.taskId = task?.id ?? null; save(); })
      .catch(error => { run.status = 'failed'; run.error = error instanceof Error ? error.message : String(error); save(); });
    return run;
  }

  async function tick(at = Date.now()) {
    for (const rule of state.rules.filter(row => row.enabled && row.kind === 'schedule')) {
      const last = Date.parse(rule.lastRunAt ?? rule.createdAt);
      if (at - last >= (rule.intervalSeconds || 60) * 1000) enqueue(rule, 'schedule', `定时触发（每 ${rule.intervalSeconds} 秒）`);
    }
  }

  // 记录变更事件由业务域服务推来：匹配本租户、本组织、关键词包含的启用规则。
  function handleEvent({ tenantId, orgId, text = '' }) {
    const matched = state.rules.filter(row => row.enabled && row.kind === 'record'
      && row.tenantId === tenantId && row.orgId === orgId
      && (!row.keyword || String(text).includes(row.keyword)));
    matched.forEach(rule => enqueue(rule, 'record', String(text).slice(0, 200)));
    return matched.length;
  }

  function review(session, runId, body) {
    const run = state.runs.find(row => row.id === runId);
    demand(run && run.tenantId === session.tenantId && (run.ownerId === session.userId || session.tenantAdmin || session.role === 'org-admin'),
      404, 'RUN_NOT_FOUND', '运行记录不存在或不可见');
    demand(['accept', 'reject'].includes(body.decision), 400, 'INVALID_DECISION', '复核只能是 accept 或 reject');
    demand(run.status === 'submitted', 409, 'RUN_NOT_REVIEWABLE', '当前状态不能复核');
    run.status = body.decision === 'accept' ? 'accepted' : 'rejected';
    run.review = String(body.note ?? '').slice(0, 200) || null;
    run.reviewedAt = now();
    save();
    return run;
  }

  const timer = setInterval(() => { void tick().catch(() => {}); }, intervalMs);
  timer.unref?.();

  return {
    async route(session, path, method, body = {}) {
      const rest = path.slice('/api/org/automations'.length) || '/';
      const runsVisible = row => row.tenantId === session.tenantId
        && (row.ownerId === session.userId || session.tenantAdmin || session.role === 'org-admin');
      if (rest === '/' && method === 'GET') {
        return [200, { rules: state.rules.filter(row => visible(session, row)), runs: state.runs.filter(runsVisible) }];
      }
      if (rest === '/rules' && method === 'POST') return [200, saveRule(session, body)];
      const ruleMatch = rest.match(/^\/rules\/([^/]+)$/);
      if (ruleMatch && method === 'POST') return [200, saveRule(session, body, ruleMatch[1])];
      if (ruleMatch && method === 'DELETE') {
        const rule = state.rules.find(row => row.id === ruleMatch[1]);
        demand(rule && visible(session, rule), 404, 'RULE_NOT_FOUND', '规则不存在或不可见');
        state.rules = state.rules.filter(row => row.id !== rule.id);
        save();
        return [200, { ok: true }];
      }
      const runMatch = rest.match(/^\/rules\/([^/]+)\/run$/);
      if (runMatch && method === 'POST') {
        const rule = state.rules.find(row => row.id === runMatch[1]);
        demand(rule && visible(session, rule) && rule.ownerId === session.userId, 404, 'RULE_NOT_FOUND', '规则不存在或不可见');
        return [200, enqueue(rule, 'manual', '手动触发')];
      }
      if (rest === '/runs' && method === 'GET') return [200, state.runs.filter(runsVisible)];
      const reviewMatch = rest.match(/^\/runs\/([^/]+)\/review$/);
      if (reviewMatch && method === 'POST') return [200, review(session, reviewMatch[1], body)];
      return [404, { code: 'NOT_FOUND', message: '接口不存在' }];
    },
    tick,
    handleEvent,
    close() { clearInterval(timer); },
    state,
  };
}
