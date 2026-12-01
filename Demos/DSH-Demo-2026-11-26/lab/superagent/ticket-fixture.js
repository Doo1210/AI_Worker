// 对齐上游 Ticket / Assignment 形状，不启动 Source、Assessor、Outbox 或桌面 Runtime。
export function fixedTicket(id = 'ticket-read', text = '列出我在当前组织可读的企业资源。') {
  const at = '2026-11-16T03:00:00.000Z';
  const assignment = { id: `${id}-assignment-1`, state: 'pending', createdAt: at };
  const input = { id: `${id}-input-1`, kind: 'text', text, at };
  return { id, title: '企业资源只读核对', decisionId: `${id}-decision`,
    mandate: { strength: 'explicit', policyVersion: 'fixture-v1', basis: { via: 'addressed', addressed: 'direct' },
      actor: { source: 'fixture', id: 'untrusted-source-actor' }, scope: '只读核对企业资源' }, channels: [], assignments: [assignment],
    inputs: [input], undelivered: [input.id], createdAt: at, updatedAt: at,
    origin: { triggerId: `${id}-trigger`, triggerIds: [`${id}-trigger`] },
    execution: { name: 'read-only-review', directory: '/untrusted-ticket-directory', assignment: '按交办人当前组织权限读取；只交付核对结果。' } };
}
