// 组织治理对象（S1）：能力目录、使用授权、负责人/发布权/配套、连接、变更记录、共享工作空间。
//
// 判定复用 V1 策略：能力按资源形状（tenantId/orgId/ownerId/scope/grants）走 authorize/decide，
// 不另建一套 RBAC。管理类写入（启用停用、授权、连接、空间成员）只给租户管理员与归属组织管理员；
// 版本发布另给 publisherIds 中的成员。空间只在本组织内可见（2026-11-17 决策）。
//
// 成员与组织树来自实时目录（dir）：停用、调岗在下一次调用即生效。IAM 模式下成员列表尚未接入，
// 返回 503，等身份对接的目录查询补齐。
import { Fault, decide, demand } from './policy.js';

const CAPABILITY_TYPES = ['组织助理', 'AI 员工', '工作台', '模型', '技能', 'MCP', '知识', '工具'];
const CONNECTION_TYPES = ['模型', 'MCP', '业务系统'];
const SPACE_ROLES = ['admin', 'member', 'viewer'];

const capability = row => ({ enabled: true, ready: true, grants: [], configuratorIds: [], publisherIds: [],
  dependencyIds: [], availableVersions: [row.version ?? '1.0.0'], scope: 'org', ...row });
const connection = row => ({ status: '正常', lastCheckedAt: null, ...row });
const now = () => new Date().toISOString();
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// 合成治理数据：只表达"目录里有这些能力"这一层；生产中由各业务服务登记。
function seedCapabilities() {
  return [
    capability({ id: 'cap-workbench-cost', tenantId: 'tenant-a', orgId: 'factory-1', type: '工作台', name: '造价工作台',
      description: '项目、台账与产值', maintainerId: 'li', configuratorIds: ['li'], publisherIds: ['sun'],
      connectionId: 'conn-mes', version: '1.0.0', availableVersions: ['1.0.0', '1.1.0'], scope: 'org-tree' }),
    capability({ id: 'cap-workbench-design', tenantId: 'tenant-a', orgId: 'factory-1', type: '工作台', name: '设计工作台',
      description: '设计稿检查与导出', maintainerId: 'wang', publisherIds: ['sun'], version: '1.0.0', availableVersions: ['1.0.0', '1.1.0'] }),
    capability({ id: 'cap-workbench-project', tenantId: 'tenant-a', orgId: 'factory-1', type: '工作台', name: '项目工作台',
      description: '项目、任务、想法与复盘', maintainerId: 'li', configuratorIds: ['li'], publisherIds: ['sun'],
      version: '1.0.0', availableVersions: ['1.0.0'], grants: [{ userId: 'li', actions: ['read'] }] }),
    capability({ id: 'cap-workbench-tender', tenantId: 'tenant-a', orgId: 'factory-1', type: '工作台', name: '招投标工作台',
      description: '机会查询、初筛与人工复核', maintainerId: 'li', configuratorIds: ['li'], publisherIds: ['sun'],
      version: '1.0.0', availableVersions: ['1.0.0'], grants: [{ userId: 'li', actions: ['read'] }] }),
    capability({ id: 'cap-workbench-design-studio', tenantId: 'tenant-a', orgId: 'factory-1', type: '工作台', name: '设计工作台',
      description: '三屏设计稿检查与导出', maintainerId: 'li', configuratorIds: ['li'], publisherIds: ['sun'],
      version: '1.0.0', availableVersions: ['1.0.0'], grants: [{ userId: 'li', actions: ['read'] }] }),
    capability({ id: 'cap-workbench-trade', tenantId: 'tenant-a', orgId: 'factory-1', type: '工作台', name: '外贸装柜工作台',
      description: '柜型车型、装载计算与装箱单', maintainerId: 'li', configuratorIds: ['li'], publisherIds: ['sun'],
      version: '1.0.0', availableVersions: ['1.0.0'], grants: [{ userId: 'li', actions: ['read'] }] }),
    capability({ id: 'cap-model-deepseek', tenantId: 'tenant-a', orgId: 'group', type: '模型', name: 'DeepSeek 模型',
      description: '平台统一模型入口', maintainerId: 'a-admin', connectionId: 'conn-model', version: '1.0.0', scope: 'tenant' }),
    capability({ id: 'cap-mcp-files', tenantId: 'tenant-a', orgId: 'group', type: 'MCP', name: '文件 MCP 服务',
      description: '文档解析与转换', maintainerId: 'a-admin', connectionId: 'conn-mcp', version: '1.0.0', scope: 'tenant' }),
    capability({ id: 'cap-knowledge-design', tenantId: 'tenant-a', orgId: 'factory-1', type: '知识', name: '设计规范知识库',
      description: '设计规范与历史评审记录', maintainerId: 'li', version: '1.0.0' }),
    capability({ id: 'cap-skill-summary', tenantId: 'tenant-a', orgId: 'factory-1', type: '技能', name: '会议纪要技能',
      description: '把会话整理成纪要', maintainerId: 'li', version: '1.0.0' }),
    capability({ id: 'cap-tool-sheet', tenantId: 'tenant-a', orgId: 'line-1', type: '工具', name: '产线报表工具',
      description: '导出产线日/周报', maintainerId: 'wang', version: '1.0.0' }),
    capability({ id: 'cap-b-assistant', tenantId: 'tenant-b', orgId: 'plant-b', type: '组织助理', name: '星海装配助理',
      description: '装配工艺与工单问答', maintainerId: 'b-admin', publisherIds: ['b-admin'], version: '1.0.0', scope: 'tenant' }),
  ];
}

function seedConnections() {
  return [
    connection({ id: 'conn-model', tenantId: 'tenant-a', name: '平台模型网关', type: '模型', endpoint: 'https://model.example/v1', lastCheckedAt: now() }),
    // MCP 连接默认不启用：启用后平台的 Host 会真正去连该地址，演示环境里避免连不上拖慢启动。
    connection({ id: 'conn-mcp', tenantId: 'tenant-a', name: '文件 MCP 服务', type: 'MCP', endpoint: 'https://mcp.example', status: '待检测', enabled: false }),
    connection({ id: 'conn-mes', tenantId: 'tenant-a', name: '一号工厂 MES', type: '业务系统', endpoint: 'https://mes.corp.local:8080', lastCheckedAt: now() }),
    connection({ id: 'conn-b-model', tenantId: 'tenant-b', name: '星海模型入口', type: '模型', endpoint: 'https://model.example/v1', lastCheckedAt: now() }),
  ];
}

function seedSpaces() {
  return [{
    id: 'space-factory-1', tenantId: 'tenant-a', orgId: 'factory-1', name: '一号工厂协作空间', ownerId: 'li',
    members: [{ userId: 'li', role: 'admin' }, { userId: 'sun', role: 'member' }, { userId: 'zhao', role: 'viewer' }],
    assistantIds: ['cap-assistant-docs'], folders: [], files: [], createdAt: now(),
  }];
}

export function createOrgStore({ users, orgs, staff, assistants, memberLimit }) {
  const capabilities = seedCapabilities();
  const connections = seedConnections();
  const spaces = seedSpaces();
  const changes = [];

  const capabilityById = id => capabilities.find(row => row.id === id);
  const spaceById = id => spaces.find(row => row.id === id);
  const connectionById = id => connections.find(row => row.id === id);

  // 能力按资源形状交给 V1 策略：ownerId 取维护负责人；负责人、共同负责人、发布人在资源规则之外
  // 也能看到自己负责的能力。
  const asResource = row => ({ ...row, ownerId: row.maintainerId });
  const canRead = (dir, principal, row) =>
    decide(dir, principal, 'read', asResource(row)).allow
    || [row.maintainerId, ...row.configuratorIds, ...row.publisherIds].includes(principal.userId);
  // 组织范围：租户管理员无限制；组织管理员限本组织及下级。
  const inOrgScope = (dir, principal, orgId) => Boolean(principal.tenantAdmin)
    || (principal.role === 'org-admin' && (orgId === principal.orgId || dir.isWithin(orgId, principal.orgId)));
  const canManage = (dir, principal, row) => Boolean(principal.tenantAdmin) || decide(dir, principal, 'manage', asResource(row)).allow;
  const canPublish = (dir, principal, row) => canManage(dir, principal, row) || row.publisherIds.includes(principal.userId);

  const capabilitiesOf = userId => capabilities.filter(row => row.maintainerId === userId
    || row.configuratorIds.includes(userId) || row.publisherIds.includes(userId)
    || row.grants.some(grant => grant.userId === userId)).map(row => row.id);

  function record(principal, action, target, before, after) {
    changes.unshift({ id: `chg-${changes.length + 1}`, at: now(), tenantId: principal.tenantId, actorId: principal.userId,
      action, objectType: target.type, objectId: target.id, objectTitle: target.name, before, after });
    if (changes.length > 200) changes.pop();
  }

  // 员工能力不单独存一份：按员工目录派生，版本取 activeVersion，授权取 allowedUserIds。
  const employeeCapability = row => ({
    id: row.id, tenantId: row.tenantId, orgId: row.orgId, type: 'AI 员工', name: row.name, description: row.description,
    enabled: row.status === 'published', ready: row.status === 'published',
    grants: row.allowedUserIds.map(userId => ({ userId, actions: ['read'] })),
    maintainerId: row.ownerId, configuratorIds: [...row.configuratorIds], publisherIds: [...row.publisherIds],
    dependencyIds: [...row.resourceIds], pairedId: undefined, connectionId: undefined, scope: 'org',
    version: row.activeVersion ?? '0.0.0', availableVersions: row.versions.map(item => item.version).sort(),
  });
  const canReadEmployee = (dir, principal, row) => Boolean(principal.tenantAdmin)
    || (row.status === 'published' && row.allowedUserIds.includes(principal.userId))
    || (principal.role === 'org-admin' && dir.isWithin(row.orgId, principal.orgId));
  const visibleEmployees = (dir, principal) => (staff?.employees ?? [])
    .filter(row => row.tenantId === principal.tenantId && canReadEmployee(dir, principal, row))
    .map(employeeCapability);
  // 组织助理能力同样按组织助理目录派生，避免与独立记录分叉。
  const assistantCapability = row => ({
    id: row.id, tenantId: row.tenantId, orgId: row.orgId, type: '组织助理', name: row.name, description: row.description,
    enabled: row.status === 'published', ready: row.status === 'published',
    grants: row.allowedUserIds.map(userId => ({ userId, actions: ['read'] })),
    maintainerId: row.ownerId, configuratorIds: [...row.configuratorIds], publisherIds: [...row.publisherIds],
    dependencyIds: [...row.resourceIds], pairedId: undefined, connectionId: undefined, scope: 'org',
    version: row.activeVersion ?? '0.0.0', availableVersions: row.versions.map(item => item.version).sort(),
  });
  const canReadAssistant = (dir, principal, row) => Boolean(principal.tenantAdmin)
    || (row.status === 'published' && row.allowedUserIds.includes(principal.userId))
    || (principal.role === 'org-admin' && dir.isWithin(row.orgId, principal.orgId));
  const visibleAssistants = (dir, principal) => (assistants?.assistants ?? [])
    .filter(row => row.tenantId === principal.tenantId && canReadAssistant(dir, principal, row))
    .map(assistantCapability);
  const allCapabilityRows = (dir, principal) => [...capabilities, ...visibleEmployees(dir, principal), ...visibleAssistants(dir, principal)];
  const listCapabilities = (dir, principal) => allCapabilityRows(dir, principal)
    .filter(row => row.tenantId === principal.tenantId
      && (['AI 员工', '组织助理'].includes(row.type) || canRead(dir, principal, row)))
    .map(row => ({ ...row,
      responsibilities: { maintainer: row.maintainerId === principal.userId,
        configurator: row.configuratorIds.includes(principal.userId), publisher: row.publisherIds.includes(principal.userId) },
      connectionReady: row.connectionId ? connectionById(row.connectionId)?.status === '正常' : true }));

  // 管理范围：租户管理员无限制；组织管理员限本组织及下级（与 V1 组织树口径一致）。
  const canManageOrg = (dir, principal, orgId) => Boolean(principal.tenantAdmin)
    || (principal.role === 'org-admin' && (orgId === principal.orgId || dir.isWithin(orgId, principal.orgId)));
  const memberView = user => ({ userId: user.id, name: user.name, status: user.status, tenantAdmin: Boolean(user.tenantAdmin),
    memberships: user.memberships ?? [], capabilities: capabilitiesOf(user.id) });

  // 部门树取自目录：前端用它对齐成员的归属组织。
  function departments(principal) {
    return orgs().filter(row => row.tenantId === principal.tenantId)
      .map(({ id, parentId, name }) => ({ id, parentId: parentId ?? null, name }));
  }

  function createMember(dir, principal, body) {
    const orgId = String(body.orgId ?? principal.orgId);
    demand(canManageOrg(dir, principal, orgId), 403, 'ADMIN_ONLY', '只有该组织或其上级的管理员可以新增成员');
    const name = String(body.name ?? '').trim();
    demand(name && name.length <= 20, 400, 'INVALID_NAME', '姓名不能为空且不超过 20 字');
    demand(!users().some(row => row.tenantId === principal.tenantId && row.name === name), 409, 'NAME_TAKEN', '本租户已有同名成员');
    const limit = memberLimit?.(principal.tenantId);
    if (limit) demand(users().filter(row => row.tenantId === principal.tenantId).length < limit, 409, 'TENANT_QUOTA_EXCEEDED',
      `成员数已达租户配额（${limit} 人），请联系平台管理员调整`);
    const role = body.role ?? 'viewer';
    demand(['viewer', 'editor', 'org-admin'].includes(role), 400, 'INVALID_ROLE', '角色只能是 viewer、editor、org-admin');
    const user = { id: `u-${slug(name)}-${users().length + 1}`, name, tenantId: principal.tenantId, status: 'active',
      tenantAdmin: false, memberships: [{ orgId, role }] };
    users().push(user);
    record(principal, 'create-member', { id: user.id, type: '成员', name }, null, { orgId, role });
    return memberView(user);
  }

  function updateMember(dir, principal, id, body) {
    const user = users().find(row => row.id === id && row.tenantId === principal.tenantId);
    demand(user && (user.memberships ?? []).some(row => canManageOrg(dir, principal, row.orgId)), 404, 'MEMBER_NOT_FOUND', '成员不存在或不在管理范围');
    const before = { name: user.name, status: user.status, memberships: user.memberships };
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      demand(name && name.length <= 20, 400, 'INVALID_NAME', '姓名不能为空且不超过 20 字');
      user.name = name;
    }
    if (body.status !== undefined) {
      demand(['active', 'disabled'].includes(body.status), 400, 'INVALID_STATUS', '状态只能是 active 或 disabled');
      demand(!(user.id === principal.userId && body.status === 'disabled'), 400, 'CANNOT_DISABLE_SELF', '不能停用自己');
      user.status = body.status;
    }
    if (body.memberships !== undefined) {
      demand(Array.isArray(body.memberships) && body.memberships.length, 400, 'INVALID_MEMBERSHIPS', '成员至少属于一个组织');
      for (const row of body.memberships) {
        demand(orgs().some(org => org.id === row.orgId && org.tenantId === principal.tenantId), 400, 'UNKNOWN_ORG', '组织不存在');
        demand(['viewer', 'editor', 'org-admin'].includes(row.role), 400, 'INVALID_ROLE', '角色无效');
        demand(canManageOrg(dir, principal, row.orgId), 403, 'ADMIN_ONLY', '不能把成员放到管理范围之外的组织');
      }
      user.memberships = body.memberships.map(({ orgId, role }) => ({ orgId, role }));
    }
    record(principal, 'update-member', { id: user.id, type: '成员', name: user.name }, before, { name: user.name, status: user.status, memberships: user.memberships });
    return memberView(user);
  }

  // 调岗：把成员的目标组织整体替换，交给调用方决定是否保留旧组织。
  function transferMember(dir, principal, id, body) {
    demand(body.orgId, 400, 'INVALID_MEMBERSHIPS', '缺少目标组织');
    return updateMember(dir, principal, id, { memberships: [{ orgId: body.orgId, role: body.role ?? 'viewer' }] });
  }

  // 成员列表：租户管理员看本租户；组织管理员看自己组织及下级（与 V1 的组织树口径一致）。
  function members(dir, principal, url) {
    const isOrgAdmin = principal.role === 'org-admin';
    demand(principal.tenantAdmin || isOrgAdmin, 403, 'ADMIN_ONLY', '只有管理员可以查看成员');
    const rows = [];
    for (const user of users()) {
      if (user.tenantId !== principal.tenantId) continue;
      const memberships = user.memberships ?? [];
      const inScope = principal.tenantAdmin
        || memberships.some(row => row.orgId === principal.orgId || dir.isWithin(row.orgId, principal.orgId));
      if (!inScope) continue;
      rows.push({ userId: user.id, name: user.name, status: user.status, tenantAdmin: Boolean(user.tenantAdmin),
        memberships, capabilities: capabilitiesOf(user.id) });
    }
    const org = url.searchParams.get('orgId');
    return org ? rows.filter(row => row.memberships.some(item => item.orgId === org)) : rows;
  }

  // 新建组织资源/能力（C 切片）：资源维护页用它创建草稿；版本从 0 开始，发布后再进入可用版本。
  function createCapability(dir, principal, body) {
    demand(inOrgScope(dir, principal, String(body.orgId ?? principal.orgId)), 403, 'ADMIN_ONLY', '只有管理员可以新建能力');
    const name = String(body.name ?? '').trim();
    demand(name && name.length <= 40, 400, 'INVALID_NAME', '名称不能为空且不超过 40 字');
    demand(CAPABILITY_TYPES.includes(body.type), 400, 'INVALID_TYPE', '能力类型无效');
    const row = capability({ id: `cap-${slug(name)}-${capabilities.length + 1}`, tenantId: principal.tenantId,
      orgId: String(body.orgId ?? principal.orgId), type: body.type, name,
      description: String(body.description ?? '').slice(0, 500), maintainerId: principal.userId, configuratorIds: [],
      publisherIds: [principal.userId], enabled: false, version: null, availableVersions: [], scope: body.scope ?? 'org' });
    capabilities.push(row);
    record(principal, 'create-capability', row, null, { type: row.type });
    return row;
  }

  function publishCapabilityVersion(dir, principal, id, body) {
    const row = capabilityById(id);
    demand(row && row.tenantId === principal.tenantId && canRead(dir, principal, row), 404, 'CAPABILITY_NOT_FOUND', '能力不存在或不可见');
    demand(canPublish(dir, principal, row), 403, 'PUBLISH_DENIED', '没有该能力的版本发布权');
    const version = String(body.version ?? '').trim();
    demand(/^\d+\.\d+\.\d+$/.test(version), 400, 'INVALID_VERSION', '版本号形如 1.2.0');
    demand(!row.availableVersions.includes(version), 409, 'VERSION_TAKEN', '该版本已存在');
    row.availableVersions = [...row.availableVersions, version].sort();
    row.version = version;
    record(principal, 'publish-capability-version', row, null, { version });
    return row;
  }

  function updateCapability(dir, principal, id, body) {
    // 员工名称、指令与版本属于员工配置，只能走 /v1/org/employees。
    demand(!staff?.employees.some(item => item.id === id), 409, 'EMPLOYEE_CONFIG_API', 'AI 员工请使用员工配置接口');
    demand(!assistants?.assistants.some(item => item.id === id), 409, 'ASSISTANT_CONFIG_API', '组织助理请使用组织助理接口');
    const row = capabilityById(id);
    demand(row && row.tenantId === principal.tenantId && canRead(dir, principal, row), 404, 'CAPABILITY_NOT_FOUND', '能力不存在或不可见');
    const before = { enabled: row.enabled, version: row.version, connectionId: row.connectionId,
      maintainerId: row.maintainerId, configuratorIds: [...row.configuratorIds], publisherIds: [...row.publisherIds] };
    const publishing = body.version !== undefined && body.version !== row.version;
    if (publishing) {
      demand(canPublish(dir, principal, row), 403, 'PUBLISH_DENIED', '没有该能力的版本发布权');
      demand(row.availableVersions.includes(body.version), 400, 'UNKNOWN_VERSION', '版本不在可发布列表中');
      row.version = body.version;
    }
    const managing = ['enabled', 'connectionId', 'maintainerId', 'configuratorIds', 'publisherIds', 'pairedId', 'name', 'description', 'dependencyIds']
      .some(key => body[key] !== undefined);
    if (managing) demand(canManage(dir, principal, row), 403, 'MANAGE_DENIED', '没有该能力的管理权');
    if (body.enabled !== undefined) row.enabled = Boolean(body.enabled);
    if (body.connectionId !== undefined) {
      demand(!body.connectionId || connectionById(body.connectionId), 400, 'UNKNOWN_CONNECTION', '连接不存在');
      row.connectionId = body.connectionId || undefined;
    }
    if (body.maintainerId !== undefined) row.maintainerId = body.maintainerId;
    if (body.configuratorIds !== undefined) row.configuratorIds = [...body.configuratorIds];
    if (body.publisherIds !== undefined) row.publisherIds = [...body.publisherIds];
    if (body.dependencyIds !== undefined) row.dependencyIds = [...body.dependencyIds];
    if (body.pairedId !== undefined) row.pairedId = body.pairedId || undefined;
    if (body.name !== undefined) {
      demand(typeof body.name === 'string' && body.name.trim(), 400, 'INVALID_NAME', '名称不能为空');
      row.name = body.name.trim();
    }
    if (body.description !== undefined) row.description = String(body.description).slice(0, 500);
    record(principal, 'update-capability', row, before, { enabled: row.enabled, version: row.version, connectionId: row.connectionId });
    return row;
  }

  function setGrants(dir, principal, id, body) {
    demand(!staff?.employees.some(item => item.id === id), 409, 'EMPLOYEE_CONFIG_API', 'AI 员工的授权请使用员工配置接口');
    demand(!assistants?.assistants.some(item => item.id === id), 409, 'ASSISTANT_CONFIG_API', '组织助理的授权请使用组织助理接口');
    const row = capabilityById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'CAPABILITY_NOT_FOUND', '能力不存在或不可见');
    demand(canManage(dir, principal, row), 403, 'MANAGE_DENIED', '没有该能力的授权管理权');
    demand(Array.isArray(body.memberIds), 400, 'INVALID_MEMBERS', 'memberIds 必须是数组');
    const before = row.grants.map(grant => grant.userId);
    row.grants = body.memberIds.map(userId => ({ userId, actions: ['read'] }));
    record(principal, 'update-grants', row, before, body.memberIds);
    return row;
  }

  function listChanges(principal, url) {
    demand(principal.tenantAdmin || principal.role === 'org-admin', 403, 'ADMIN_ONLY', '只有管理员可以查看变更记录');
    const objectId = url.searchParams.get('objectId');
    const action = url.searchParams.get('action');
    return changes.filter(row => row.tenantId === principal.tenantId)
      .filter(row => !objectId || row.objectId === objectId)
      .filter(row => !action || row.action === action);
  }

  const redactConnection = ({ credential, ...rest }) => ({ ...rest, hasCredential: Boolean(credential) });
  function listConnections(principal) {
    demand(principal.tenantAdmin || principal.role === 'org-admin', 403, 'ADMIN_ONLY', '只有管理员可以查看连接');
    return connections.filter(row => row.tenantId === principal.tenantId).map(redactConnection);
  }

  // MCP 连接与凭据随 Host 下发（2026-11-17 决策）：只返回本租户、已启用、类型为 MCP 的连接。
  // 凭据因此只代表本租户；调用方必须在 Host 回收时丢弃，网关不缓存。
  function mcpServers(principal) {
    return connections.filter(row => row.tenantId === principal.tenantId && row.type === 'MCP' && row.enabled !== false)
      .map(row => ({ id: row.id, name: row.name, endpoint: row.endpoint, credential: row.credential ?? null,
        updatedAt: row.lastCheckedAt }));
  }

  function saveConnection(principal, body, id) {
    demand(principal.tenantAdmin, 403, 'ADMIN_ONLY', '只有租户管理员可以维护连接');
    const existing = id ? connectionById(id) : null;
    demand(!id || existing, 404, 'CONNECTION_NOT_FOUND', '连接不存在');
    // 局部更新（例如只改凭据或名称）时沿用已有地址。
    const endpoint = String(body.endpoint ?? existing?.endpoint ?? '').trim();
    demand(/^https?:\/\/[^\s?#@]+$/.test(endpoint), 400, 'INVALID_ENDPOINT', '地址必须是 http(s) 且不含凭据、查询串或片段');
    demand(!body.type || CONNECTION_TYPES.includes(body.type), 400, 'INVALID_TYPE', '连接类型无效');
    const row = existing ?? { id: `conn-${slug(body.name ?? 'new')}-${connections.length + 1}`, tenantId: principal.tenantId,
      name: '未命名连接', type: '业务系统', endpoint, status: '待检测', lastCheckedAt: null };
    if (!existing) connections.push(row);
    row.name = String(body.name ?? row.name).trim() || row.name;
    if (body.credential !== undefined) {
      demand(body.credential === null || (typeof body.credential === 'string' && body.credential.length <= 512),
        400, 'INVALID_CREDENTIAL', '凭据格式无效');
      row.credential = body.credential === null ? undefined : body.credential;
    }
    row.enabled = body.enabled === undefined ? (row.enabled ?? true) : Boolean(body.enabled);
    row.type = body.type ?? row.type;
    row.endpoint = endpoint;
    row.status = '待检测';
    row.lastCheckedAt = null;
    // 连接状态影响引用它的能力是否就绪。
    for (const item of capabilities.filter(cap => cap.connectionId === row.id)) item.ready = row.status === '正常';
    record(principal, existing ? 'update-connection' : 'create-connection', { id: row.id, type: '连接', name: row.name }, null, { endpoint });
    return redactConnection(row);
  }

  function checkConnection(principal, id) {
    demand(principal.tenantAdmin, 403, 'ADMIN_ONLY', '只有租户管理员可以检测连接');
    const row = connectionById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'CONNECTION_NOT_FOUND', '连接不存在');
    // 原型阶段只做格式校验并置为正常；真实探测由适配层完成。
    row.status = '正常';
    row.lastCheckedAt = now();
    for (const item of capabilities.filter(cap => cap.connectionId === row.id)) item.ready = true;
    return redactConnection(row);
  }

  function setConnectionEnabled(principal, id, body) {
    demand(principal.tenantAdmin, 403, 'ADMIN_ONLY', '只有租户管理员可以启停连接');
    const row = connectionById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'CONNECTION_NOT_FOUND', '连接不存在');
    demand(typeof body.enabled === 'boolean', 400, 'INVALID_STATUS', 'enabled 必须是布尔值');
    row.enabled = body.enabled;
    row.status = body.enabled ? '待检测' : '已停用';
    row.lastCheckedAt = null;
    for (const item of capabilities.filter(cap => cap.connectionId === row.id)) item.ready = false;
    record(principal, body.enabled ? 'enable-connection' : 'disable-connection', { id: row.id, type: '连接', name: row.name }, null, { enabled: body.enabled });
    return redactConnection(row);
  }

  // 空间只在本组织内可见；租户管理员可看本租户当前组织的全部空间。
  function listSpaces(principal) {
    return spaces.filter(row => row.tenantId === principal.tenantId && row.orgId === principal.orgId)
      .filter(row => principal.tenantAdmin || row.members.some(member => member.userId === principal.userId));
  }

  function createSpace(principal, body) {
    const name = String(body.name ?? '').trim();
    demand(name && name.length <= 40, 400, 'INVALID_NAME', '空间名称不能为空且不超过 40 字');
    demand(!spaces.some(row => row.tenantId === principal.tenantId && row.orgId === principal.orgId && row.name === name),
      409, 'NAME_TAKEN', '本组织已有同名空间');
    const space = { id: `space-${spaces.length + 1}-${slug(name)}`, tenantId: principal.tenantId, orgId: principal.orgId,
      name, ownerId: principal.userId, members: [{ userId: principal.userId, role: 'admin' }], assistantIds: [], folders: [], files: [], createdAt: now() };
    spaces.push(space);
    record(principal, 'create-space', { id: space.id, type: '共享空间', name }, null, { name });
    return space;
  }

  function spaceFor(principal, id) {
    const space = spaceById(id);
    demand(space && space.tenantId === principal.tenantId && space.orgId === principal.orgId
      && (principal.tenantAdmin || space.members.some(member => member.userId === principal.userId)),
    404, 'SPACE_NOT_FOUND', '空间不存在或不可见');
    return space;
  }

  function addSpaceMember(principal, id, body) {
    const space = spaceFor(principal, id);
    const actor = space.members.find(member => member.userId === principal.userId);
    demand(principal.tenantAdmin || actor?.role === 'admin', 403, 'SPACE_ADMIN_ONLY', '只有空间管理员可以添加成员');
    demand(SPACE_ROLES.includes(body.role ?? 'member'), 400, 'INVALID_ROLE', '角色只能是 admin、member、viewer');
    const user = users().find(row => row.id === body.userId);
    demand(user && user.tenantId === principal.tenantId && user.status === 'active', 404, 'MEMBER_NOT_FOUND', '成员不存在或已停用');
    // 空间不跨组织（2026-11-17 决策）。
    demand((user.memberships ?? []).some(row => row.orgId === space.orgId), 403, 'MEMBER_OUT_OF_ORG', '只能邀请本组织成员');
    const existing = space.members.find(member => member.userId === body.userId);
    if (existing) existing.role = body.role ?? 'member';
    else space.members.push({ userId: body.userId, role: body.role ?? 'member' });
    record(principal, 'add-space-member', { id: space.id, type: '共享空间', name: space.name }, null, { userId: body.userId, role: body.role ?? 'member' });
    return space;
  }

  // 空间内条目：助理引用、文件夹与文件。文件夹与文件按"同一目录下不重名"校验，文件单份 ≤1 MB。
  function addSpaceItem(principal, id, body, kind) {
    const space = spaceFor(principal, id);
    const actor = space.members.find(member => member.userId === principal.userId);
    demand(principal.tenantAdmin || ['admin', 'member'].includes(actor?.role), 403, 'SPACE_VIEWER', '只读成员不能修改空间内容');
    if (kind === 'assistants') {
      const value = body.assistantId;
      demand(value, 400, 'INVALID_ITEM', '内容为空');
      if (!space.assistantIds.includes(value)) space.assistantIds.push(value);
      record(principal, 'add-space-assistants', { id: space.id, type: '共享空间', name: space.name }, null, { value });
      return space;
    }
    const name = String(body.folder?.name ?? body.file?.name ?? '').trim();
    demand(name && name.length <= 80, 400, 'INVALID_NAME', '名称不能为空且不超过 80 字');
    const parentId = kind === 'folders' ? body.folder?.parentId : body.file?.folderId;
    const siblings = kind === 'folders' ? space.folders : space.files;
    demand(!siblings.some(row => (row.parentId ?? undefined) === (parentId || undefined) && row.name === name),
      409, 'NAME_TAKEN', '同一目录下已有同名项目');
    if (kind === 'folders') {
      space.folders.push({ id: `folder-${space.folders.length + 1}-${slug(name)}`, name, parentId: parentId || undefined,
        createdById: principal.userId, createdAt: now() });
    } else {
      const content = typeof body.file.content === 'string' ? body.file.content : '';
      demand(content.length <= 1024 * 1024, 413, 'FILE_TOO_LARGE', '单个文件不能超过 1 MB');
      space.files.push({ id: `file-${space.files.length + 1}-${slug(name)}`, name, type: body.file.type ?? 'text',
        size: Number(body.file.size) || content.length, content, ...(body.file.dataUrl ? { dataUrl: body.file.dataUrl } : {}),
        folderId: parentId || undefined, uploadedById: principal.userId, uploadedAt: now() });
    }
    record(principal, `add-space-${kind}`, { id: space.id, type: '共享空间', name: space.name }, null, { name });
    return space;
  }

  // 返回 [status, body]，不是组织治理路由时返回 null。
  async function route({ path, method, body, principal, dir, url }) {
    if (!path.startsWith('/v1/org')) return null;
    const rest = path.slice('/v1/org'.length) || '/';
    if (rest === '/capabilities' && method === 'GET') return [200, listCapabilities(dir, principal)];
    if (rest === '/capabilities' && method === 'POST') return [200, createCapability(dir, principal, body)];
    const capabilityMatch = rest.match(/^\/capabilities\/([^/]+)$/);
    if (capabilityMatch && method === 'GET') {
      const row = listCapabilities(dir, principal).find(item => item.id === capabilityMatch[1]);
      demand(row, 404, 'CAPABILITY_NOT_FOUND', '能力不存在或不可见');
      return [200, row];
    }
    if (capabilityMatch && method === 'POST') return [200, updateCapability(dir, principal, capabilityMatch[1], body)];
    const versionsMatch = rest.match(/^\/capabilities\/([^/]+)\/versions$/);
    if (versionsMatch && method === 'POST') return [200, publishCapabilityVersion(dir, principal, versionsMatch[1], body)];
    const grantsMatch = rest.match(/^\/capabilities\/([^/]+)\/grants$/);
    if (grantsMatch && method === 'POST') return [200, setGrants(dir, principal, grantsMatch[1], body)];
    if (rest === '/members' && method === 'GET') return [200, members(dir, principal, url)];
    if (rest === '/members' && method === 'POST') return [200, createMember(dir, principal, body)];
    const memberMatch = rest.match(/^\/members\/([^/]+)$/);
    if (memberMatch && method === 'POST') return [200, updateMember(dir, principal, memberMatch[1], body)];
    const transferMatch = rest.match(/^\/members\/([^/]+)\/transfer$/);
    if (transferMatch && method === 'POST') return [200, transferMember(dir, principal, transferMatch[1], body)];
    if (rest === '/departments' && method === 'GET') return [200, departments(principal)];
    if (rest === '/changes' && method === 'GET') return [200, listChanges(principal, url)];
    if (rest === '/connections' && method === 'GET') return [200, listConnections(principal)];
    if (rest === '/connections' && method === 'POST') return [200, saveConnection(principal, body)];
    const connectionMatch = rest.match(/^\/connections\/([^/]+)$/);
    if (connectionMatch && method === 'POST') return [200, saveConnection(principal, body, connectionMatch[1])];
    const enabledMatch = rest.match(/^\/connections\/([^/]+)\/enabled$/);
    if (enabledMatch && method === 'POST') return [200, setConnectionEnabled(principal, enabledMatch[1], body)];
    const checkMatch = rest.match(/^\/connections\/([^/]+)\/check$/);
    if (checkMatch && method === 'POST') return [200, checkConnection(principal, checkMatch[1])];
    if (rest === '/spaces' && method === 'GET') return [200, listSpaces(principal)];
    if (rest === '/spaces' && method === 'POST') return [200, createSpace(principal, body)];
    const spaceMatch = rest.match(/^\/spaces\/([^/]+)$/);
    if (spaceMatch && method === 'GET') return [200, spaceFor(principal, spaceMatch[1])];
    const spaceMemberMatch = rest.match(/^\/spaces\/([^/]+)\/members$/);
    if (spaceMemberMatch && method === 'POST') return [200, addSpaceMember(principal, spaceMemberMatch[1], body)];
    const spaceItemMatch = rest.match(/^\/spaces\/([^/]+)\/(assistants|files|folders)$/);
    if (spaceItemMatch && method === 'POST') return [200, addSpaceItem(principal, spaceItemMatch[1], body, spaceItemMatch[2])];
    throw new Fault(404, 'NOT_FOUND', '接口不存在');
  }

  // 网关在拉起 Host 前按租户取 MCP 配置（含凭据），与 /v1/mcp/servers 同一份数据。
  const mcpServersForTenant = tenantId => connections
    .filter(row => row.tenantId === tenantId && row.type === 'MCP' && row.enabled !== false)
    .map(row => ({ id: row.id, serverName: `mcp_${row.id.replace(/[^a-z0-9]+/gi, '_').slice(0, 24)}`, name: row.name,
      endpoint: row.endpoint, credential: row.credential ?? null }));

  return { route, mcpServers, mcpServersForTenant };
}
