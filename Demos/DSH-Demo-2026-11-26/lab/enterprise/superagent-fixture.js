// 固定样本，仅由 SUPERAGENT_FIXTURE=1 的合成目录实验启用。
// Trigger / Health 形状对齐 Super Agent 8c32a9d；归属与可见范围由平台登记，不能取自事件 meta。
export function superagentFixture() {
  const sources = [
    ['sa-factory-1', '一号工厂协作', 'tenant-a', 'factory-1', 'sun', 'org-tree', 'ready', '最近一次样本轮询成功'],
    ['sa-private', '李工个人协作', 'tenant-a', 'factory-1', 'li', 'private', 'paused', '样本来源已暂停'],
    ['sa-factory-2', '二号工厂 CI', 'tenant-a', 'factory-2', 'a-admin', 'org', 'error', '样本轮询失败，等待人工检查'],
    ['sa-tenant', '集团协作公告', 'tenant-a', 'group', 'a-admin', 'tenant', 'starting', '等待样本来源就绪'],
    ['sa-tenant-b', '星海协作', 'tenant-b', 'plant-b', 'b-admin', 'org', 'ready', '最近一次样本轮询成功'],
  ].map(([id, title, tenantId, orgId, ownerId, scope, state, detail]) => ({
    id, title, tenantId, orgId, ownerId, scope,
    health: { state, detail, at: '2026-11-16T02:00:00.000Z', values: { token: 'fixture-health-secret' } },
    config: { token: 'fixture-source-secret', repository: 'private/sample-only' },
  }));
  const events = [
    ['ev-issue', 'sa-factory-1', 'org-tree', 'issue', '巡检数据缺失', '请核对一号产线的巡检数据。'],
    ['ev-pr', 'sa-factory-1', 'org', 'pull_request', '巡检报表修复待评审', '修复已提交，等待一号工厂成员评审。'],
    ['ev-comment', 'sa-private', 'private', 'comment', '个人协作备注', '原始文本样本：<img src=x onerror="alert(1)">，只按文字展示。'],
    ['ev-ci', 'sa-factory-2', 'org', 'ci', '二号工厂构建失败', '构建检查未通过；仅记录，不重试、不创建执行任务。'],
    ['ev-announcement', 'sa-tenant', 'tenant', 'comment', '集团巡检窗口通知', '本周巡检窗口已更新。'],
    ['ev-b-issue', 'sa-tenant-b', 'org', 'issue', '星海装配问题', '此样本仅属于 tenant-b。'],
    // 即使事件范围更宽，也不能穿过私有来源边界。
    ['ev-private-summary', 'sa-private', 'tenant', 'comment', '个人来源摘要', '事件声明租户可见，仍须具备来源读取权限。'],
  ].map(([id, sourceId, scope, kind, title, text], index) => {
    const source = sources.find(row => row.id === sourceId);
    return {
      id, sourceId, scope, kind, title, tenantId: source.tenantId, orgId: source.orgId, ownerId: source.ownerId,
      trigger: {
        id, source: 'github', threads: [{ source: 'github', id: `sample-thread-${index + 1}` }],
        actor: { source: 'github', id: kind === 'ci' ? 'sample-ci-bot' : 'sample-member' }, human: kind !== 'ci',
        at: `2026-11-16T01:${String(index * 5).padStart(2, '0')}:00.000Z`, text,
        channel: { source: 'github', thread: `sample-thread-${index + 1}`, address: { token: 'fixture-channel-secret' } },
        url: 'https://private.example/sample', meta: { token: 'fixture-event-secret' },
      },
    };
  });
  return { sources, events };
}
