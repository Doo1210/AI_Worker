import { demand, Fault } from '../enterprise/policy.js';

// Super Agent 8c32a9d Executor.start/deliver/stop 的固定 Ticket 适配。
// request 由宿主绑定工作台会话；Ticket 的 actor、channels、directory 都不能授予企业权限。
export function v14Executor({ request, engine, employeeId = 'employee-office', pollMs = 100 }) {
  const bindings = new Map();
  const jobs = new Map();
  const errors = [];
  let closed = false;
  async function api(path, body) {
    const result = await request(path, body);
    if (result.status >= 400) throw new Fault(result.status, result.body.code, result.body.message);
    return result.body;
  }
  function enqueue(op, ticket, assignment) {
    const key = `${ticket.id}/${assignment.id}`;
    let binding = bindings.get(key);
    if (!binding) {
      binding = { ticketId: ticket.id, assignmentId: assignment.id, stopped: false, started: false, delivered: new Set(), read: new Set() };
      bindings.set(key, binding);
    }
    if (op === 'stop') binding.stopped = true;
    // 按 Assignment 排序，Engine.assignmentStarted 回调中重入 deliver 也不会重复交办。
    const work = (jobs.get(key) ?? Promise.resolve()).then(async () => {
      if (closed || binding.stopped && op !== 'stop') return;
      const state = await api('/api/employees/state');
      let task = state.tasks.find(row => row.superagent?.ticketId === ticket.id && row.superagent.assignmentId === assignment.id);
      if (op === 'stop') {
        if (task && ['进行中', '待审批', '待补充'].includes(task.status)) await api(`/api/employees/tasks/${task.id}/cancel`, {});
        return;
      }
      // shortcut: 只验证显式交办的文本 Ticket；真实 Source 输入和对外通道另行适配。
      demand(ticket.mandate.strength === 'explicit' && ticket.channels.length === 0 && !ticket.follows?.length,
        400, 'TICKET_UNSUPPORTED', '固定 Ticket 实验仅支持显式交办，不接外部通道或订阅');
      const inputs = ticket.inputs.filter(input => ticket.undelivered.includes(input.id));
      demand(inputs.every(input => ['text', 'note'].includes(input.kind)), 400, 'INPUT_UNSUPPORTED', '固定 Ticket 仅支持文本输入');
      if (op === 'start' && !task) {
        const thread = await api('/api/employees/threads', { employeeId });
        task = await api(`/api/employees/threads/${thread.id}/tasks`, {
          title: ticket.title, request: [ticket.execution?.assignment, ...inputs.map(input => input.text)].filter(Boolean).join('\n'),
          superagent: { ticketId: ticket.id, assignmentId: assignment.id, inputIds: inputs.map(input => input.id) },
        });
      } else if (op === 'deliver') {
        demand(task, 404, 'ASSIGNMENT_NOT_STARTED', 'Assignment 尚未交办');
        const pending = inputs.filter(input => !task.superagent.inputIds.includes(input.id));
        if (!pending.length) return;
        task = await api(`/api/employees/tasks/${task.id}/supplement`, { text: pending.map(input => input.text).join('\n'), inputIds: pending.map(input => input.id) });
        binding.report = undefined;
      }
      binding.taskId = task.id;
      while (!closed) {
        if (binding.stopped) {
          if (['进行中', '待审批', '待补充'].includes(task.status)) await api(`/api/employees/tasks/${task.id}/cancel`, {});
          return;
        }
        if (task.turnAccepted) {
          if (!binding.started) { binding.started = true; engine.assignmentStarted(ticket.id, assignment.id); }
          const delivered = task.superagent.acceptedInputIds.filter(id => !binding.delivered.has(id));
          if (delivered.length) {
            delivered.forEach(id => binding.delivered.add(id));
            engine.inputsDelivered(ticket.id, assignment.id, delivered);
          }
        }
        const states = { '待补充': 'waiting', '已完成': 'ready', '执行失败': 'failed', '已中断': 'blocked', '已取消': 'dropped' };
        const status = states[task.status];
        if (status) {
          const read = task.superagent.readInputIds.filter(id => !binding.read.has(id));
          if (read.length) { read.forEach(id => binding.read.add(id)); engine.inputsRead(ticket.id, read); }
          if (binding.report !== status) {
            binding.report = status;
            engine.report(ticket.id, { state: status, summary: task.result || task.detail, question: status === 'waiting' ? task.detail : null });
            engine.turnEnded(ticket.id, assignment.id);
          }
          return;
        }
        if (task.status === '待审批') throw new Fault(409, 'UNEXPECTED_APPROVAL', '只读 Ticket 不应请求工具审批');
        await new Promise(resolve => setTimeout(resolve, pollMs));
        task = await api(`/api/employees/tasks/${task.id}`);
      }
    }).catch(error => {
      errors.push({ ticketId: ticket.id, assignmentId: assignment.id, operation: op, code: error.code, message: error.message });
      if (closed || binding.stopped) return;
      if (op === 'deliver') engine.deliveryFailed(ticket.id, assignment.id, error.message);
      else engine.report(ticket.id, { state: 'failed', summary: error.message });
    }).finally(() => { if (jobs.get(key) === work) jobs.delete(key); });
    jobs.set(key, work);
  }
  return {
    start(ticket, assignment) { enqueue('start', structuredClone(ticket), structuredClone(assignment)); },
    deliver(ticket, assignment) { enqueue('deliver', structuredClone(ticket), structuredClone(assignment)); },
    stop(ticket, assignment, _reason) { enqueue('stop', structuredClone(ticket), structuredClone(assignment)); },
    async drain() { while (jobs.size) await Promise.all([...jobs.values()]); },
    close() { closed = true; },
    errors,
    bindings: () => [...bindings.values()].map(({ ticketId, assignmentId, taskId }) => ({ ticketId, assignmentId, taskId })),
  };
}
