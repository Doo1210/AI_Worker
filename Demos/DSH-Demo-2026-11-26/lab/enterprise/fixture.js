// 合成目录与资源，代替万悟 IAM/BFF 与业务库。V1 测试与 V2 企业服务共用。
// loadUsers：V7 容量测试追加的同质用户（load-01…，一号工厂编辑），默认不加。
export function directoryFixture({ loadUsers = 0 } = {}) {
  const user = (id, name, tenantId, memberships, extra = {}) =>
    ({ id, name, tenantId, status: 'active', tenantAdmin: false, memberships, ...extra });
  return {
    orgs: [
      { id: 'group', tenantId: 'tenant-a', parentId: null, name: '云川集团' },
      { id: 'factory-1', tenantId: 'tenant-a', parentId: 'group', name: '一号工厂' },
      { id: 'line-1', tenantId: 'tenant-a', parentId: 'factory-1', name: '一号产线' },
      { id: 'factory-2', tenantId: 'tenant-a', parentId: 'group', name: '二号工厂' },
      { id: 'plant-b', tenantId: 'tenant-b', parentId: null, name: '星海装配厂' },
      { id: 'platform-ops', tenantId: 'platform', parentId: null, name: '平台运营' },
    ],
    users: [
      user('a-admin', '林岚', 'tenant-a', [{ orgId: 'group', role: 'viewer' }], { tenantAdmin: true }),
      user('sun', '孙工', 'tenant-a', [{ orgId: 'factory-1', role: 'org-admin' }]),
      user('li', '李工', 'tenant-a', [{ orgId: 'factory-1', role: 'editor' }]),
      user('wang', '王工', 'tenant-a', [{ orgId: 'line-1', role: 'editor' }]),
      user('zhao', '赵工', 'tenant-a', [{ orgId: 'factory-2', role: 'editor' }, { orgId: 'factory-1', role: 'viewer' }]),
      user('b-admin', '周宁', 'tenant-b', [{ orgId: 'plant-b', role: 'org-admin' }], { tenantAdmin: true }),
      // 平台管理员：审核插件、查看全平台模型用量；不属于任何客户租户，不拉起 Agent
      user('p-admin', '平台运营', 'platform', [{ orgId: 'platform-ops', role: 'org-admin' }], { platformAdmin: true }),
      ...Array.from({ length: loadUsers }, (_, i) => {
        const id = `load-${String(i + 1).padStart(2, '0')}`;
        return user(id, id, 'tenant-a', [{ orgId: 'factory-1', role: 'editor' }]);
      }),
    ],
  };
}

export function resourceFixture() {
  const resource = (id, title, orgId, scope, extra = {}) =>
    ({ id, title, type: 'wanwu.knowledge', tenantId: 'tenant-a', orgId, ownerId: 'li', scope, content: `${title}正文`, ...extra });
  return [
    resource('r-private', '李工私有笔记', 'factory-1', 'private'),
    resource('r-org', '一号工厂巡检规程', 'factory-1', 'org'),
    resource('r-tree', '一号工厂设备台账', 'factory-1', 'org-tree'),
    resource('r-tenant', '集团安全制度', 'factory-1', 'tenant'),
    resource('r-root-public', '集团公告', 'group', 'tenant', { ownerId: 'a-admin' }),
    resource('r-granted', '跨厂协作清单', 'factory-1', 'private', { grants: [{ userId: 'zhao', actions: ['read', 'write'] }] }),
    { id: 'b-secret', title: '星海工艺参数', type: 'wanwu.knowledge', tenantId: 'tenant-b', orgId: 'plant-b',
      ownerId: 'b-admin', scope: 'tenant', content: '星海工艺参数正文' },
  ];
}

// Agent 原型的设备台账。设备与知识资源共用"归属组织＋可见范围"的授权规则。
export function deviceFixture() {
  const device = (id, title, orgId, scope, extra) =>
    ({ id, title, type: 'wanwu.device', tenantId: 'tenant-a', orgId, ownerId: 'sun', scope, metrics: ['temperature', 'vibration', 'output'], ...extra });
  return [
    device('d-101', '一号产线注塑机', 'line-1', 'org', { model: 'HX-680', location: '一号工厂 一号产线 A 区', status: 'running' }),
    device('d-102', '一号工厂空压站', 'factory-1', 'org-tree', { model: 'AC-55', location: '一号工厂 动力车间', status: 'running' }),
    device('d-103', '一号工厂冷却塔', 'factory-1', 'org', { model: 'CT-12', location: '一号工厂 屋面', status: 'maintenance' }),
    device('d-201', '二号工厂数控车床', 'factory-2', 'org', { model: 'CK-6150', location: '二号工厂 机加工车间', status: 'running' }),
    { id: 'b-d-301', title: '星海装配机器人', type: 'wanwu.device', tenantId: 'tenant-b', orgId: 'plant-b', ownerId: 'b-admin', scope: 'tenant',
      metrics: ['temperature', 'vibration', 'output'], model: 'RB-20', location: '星海装配厂', status: 'running' },
  ];
}

// 确定性的运行数据：同一设备、指标、小时总是得到同一个值，便于测试与演示。
const METRICS = {
  temperature: { unit: '℃', base: 62, swing: 9, threshold: 85 },
  vibration: { unit: 'mm/s', base: 3.2, swing: 1.4, threshold: 7.1 },
  output: { unit: '件/小时', base: 118, swing: 22, threshold: null },
};
export function telemetry(deviceId, metric, hours, now = Date.now()) {
  const spec = METRICS[metric];
  if (!spec) return null;
  const seed = [...`${deviceId}:${metric}`].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  const hour = Math.floor(now / 3600000);
  const points = [];
  for (let i = hours - 1; i >= 0; i--) {
    const h = hour - i;
    let value = spec.base + spec.swing * Math.sin((h + seed) / 3.7) + (spec.swing / 3) * Math.sin(h * 1.9 + seed);
    // d-101 的温度在每天固定时段偏高，用于演示超阈值
    if (deviceId === 'd-101' && metric === 'temperature' && (h % 24 === 14 || h % 24 === 15)) value += 26;
    points.push({ at: new Date(h * 3600000).toISOString(), value: Math.round(value * 10) / 10 });
  }
  const values = points.map(p => p.value);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    deviceId, metric, unit: spec.unit, hours, threshold: spec.threshold,
    stats: { avg: Math.round(avg * 10) / 10, max: Math.max(...values), min: Math.min(...values),
      overThreshold: spec.threshold === null ? 0 : values.filter(v => v > spec.threshold).length },
    points,
  };
}
