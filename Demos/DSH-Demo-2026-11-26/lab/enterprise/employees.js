// 数字员工配置与版本（S2）：员工是治理对象，草稿→发布版本→生效版本。
// 负责人（ownerId）与共同负责人（configuratorIds）改配置，发布权（publisherIds）发版，管理员可建与启停。
// 交办时网关按本模块的生效版本取配置快照，因此员工目录不再写死在网关里。
import { Fault, decide, demand } from './policy.js';

const now = () => new Date().toISOString();
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// 与网关旧目录保持同一批 id，避免已有任务与页面断链。
function seedEmployees() {
  const row = (id, tenantId, orgId, name, role, description, color, ownerId) => ({ id, tenantId, orgId, name, role,
    description, color, ownerId, configuratorIds: [], publisherIds: [ownerId],
    allowedUserIds: tenantId === 'tenant-a' ? ['a-admin', 'sun', 'li', 'wang'] : ['b-admin'],
    resourceIds: [], trainingNotes: [], status: 'published', activeVersion: '1.0.0',
    instructions: `${description}严格遵守交办范围，只依据实际资料交付；企业数据只读，不能声称已经修改企业业务数据。`,
    versions: [{ version: '1.0.0', publishedAt: now(), publishedBy: ownerId }], createdAt: now(), updatedAt: now() });
  return [
    row('employee-office', 'tenant-a', 'group', '综合事务专员', '办公协作', '整理资料、起草文档、汇总清单并交付文件。', '#537ac6', 'a-admin'),
    row('employee-service', 'tenant-a', 'group', '售后服务专员', '售后服务', '梳理工单、查询可见的设备与知识资料，形成处理建议。', '#287f74', 'a-admin'),
    row('employee-design', 'tenant-a', 'group', '设计交付专员', '设计交付', '核对交付资料，整理版本差异和待确认事项。', '#8d6ab2', 'a-admin'),
    row('employee-office-b', 'tenant-b', 'plant-b', '综合事务专员', '办公协作', '整理资料、起草文档、汇总清单并交付文件。', '#537ac6', 'b-admin'),
  ];
}

export function createEmployeeStore({ users }) {
  const employees = seedEmployees();
  const changes = [];

  const employeeById = id => employees.find(row => row.id === id);
  const inOrgScope = (dir, principal, orgId) => Boolean(principal.tenantAdmin)
    || (principal.role === 'org-admin' && (orgId === principal.orgId || dir.isWithin(orgId, principal.orgId)));
  const canConfigure = (dir, principal, row) => inOrgScope(dir, principal, row.orgId)
    || row.ownerId === principal.userId || row.configuratorIds.includes(principal.userId);
  const canPublish = (dir, principal, row) => inOrgScope(dir, principal, row.orgId) || row.publisherIds.includes(principal.userId);

  function record(principal, action, row, before, after) {
    changes.unshift({ id: `echg-${changes.length + 1}`, at: now(), tenantId: principal.tenantId, actorId: principal.userId,
      action, objectType: 'AI 员工', objectId: row.id, objectTitle: row.name, before, after });
    if (changes.length > 200) changes.pop();
  }

  const view = row => ({ ...row });

  // 普通用户只看到已发布且被授权的员工；管理员可要全部（all=1），用于管理页。
  function list(dir, principal, url) {
    const all = url.searchParams.get('all') === '1' && (principal.tenantAdmin || principal.role === 'org-admin');
    return employees.filter(row => row.tenantId === principal.tenantId)
      .filter(row => all ? inOrgScope(dir, principal, row.orgId) || principal.tenantAdmin
        : row.status === 'published' && row.allowedUserIds.includes(principal.userId))
      .map(view);
  }

  function create(dir, principal, body) {
    const orgId = String(body.orgId ?? principal.orgId);
    demand(inOrgScope(dir, principal, orgId), 403, 'ADMIN_ONLY', '只有管理员可以新建员工');
    const name = String(body.name ?? '').trim();
    demand(name && name.length <= 20, 400, 'INVALID_NAME', '名称不能为空且不超过 20 字');
    const row = { id: `employee-${slug(name)}-${employees.length + 1}`, tenantId: principal.tenantId, orgId, name,
      role: String(body.role ?? '').slice(0, 20), description: String(body.description ?? '').slice(0, 200), color: '#537ac6',
      ownerId: principal.userId, configuratorIds: [], publisherIds: [principal.userId], allowedUserIds: [principal.userId],
      resourceIds: [], trainingNotes: [], instructions: String(body.instructions ?? '').slice(0, 2000),
      status: 'draft', activeVersion: null, versions: [], createdAt: now(), updatedAt: now() };
    employees.push(row);
    record(principal, 'create-employee', row, null, { name });
    return view(row);
  }

  function update(dir, principal, id, body) {
    const row = employeeById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'EMPLOYEE_NOT_FOUND', '员工不存在');
    demand(canConfigure(dir, principal, row), 403, 'CONFIGURE_DENIED', '没有该员工的配置权');
    const before = { name: row.name, instructions: row.instructions, role: row.role, description: row.description };
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      demand(name && name.length <= 20, 400, 'INVALID_NAME', '名称不能为空且不超过 20 字');
      row.name = name;
    }
    if (body.role !== undefined) row.role = String(body.role).slice(0, 20);
    if (body.description !== undefined) row.description = String(body.description).slice(0, 200);
    if (body.instructions !== undefined) row.instructions = String(body.instructions).slice(0, 2000);
    if (body.resourceIds !== undefined) row.resourceIds = [...body.resourceIds];
    if (body.configuratorIds !== undefined) row.configuratorIds = [...body.configuratorIds];
    if (body.publisherIds !== undefined) demand(inOrgScope(dir, principal, row.orgId), 403, 'ADMIN_ONLY', '只有管理员可以改发布权'), row.publisherIds = [...body.publisherIds];
    if (body.allowedUserIds !== undefined) row.allowedUserIds = [...body.allowedUserIds];
    row.updatedAt = now();
    record(principal, 'update-employee', row, before, { name: row.name, instructions: row.instructions });
    return view(row);
  }

  // 发布版本：把当前配置固化成一个版本并设为生效版本；版本号只能递增的字符串由调用方给，重复拒绝。
  function publish(dir, principal, id, body) {
    const row = employeeById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'EMPLOYEE_NOT_FOUND', '员工不存在');
    demand(canPublish(dir, principal, row), 403, 'PUBLISH_DENIED', '没有该员工的版本发布权');
    const version = String(body.version ?? '').trim();
    demand(/^\d+\.\d+\.\d+$/.test(version), 400, 'INVALID_VERSION', '版本号形如 1.2.0');
    demand(!row.versions.some(item => item.version === version), 409, 'VERSION_TAKEN', '该版本已发布');
    row.versions.push({ version, publishedAt: now(), publishedBy: principal.userId,
      config: { name: row.name, role: row.role, description: row.description, instructions: row.instructions, resourceIds: [...row.resourceIds] } });
    row.activeVersion = version;
    row.status = 'published';
    row.updatedAt = now();
    record(principal, 'publish-employee', row, null, { version });
    return view(row);
  }

  function setStatus(dir, principal, id, body) {
    const row = employeeById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'EMPLOYEE_NOT_FOUND', '员工不存在');
    demand(inOrgScope(dir, principal, row.orgId), 403, 'ADMIN_ONLY', '只有管理员可以启停员工');
    demand(['draft', 'published', 'disabled'].includes(body.status), 400, 'INVALID_STATUS', '状态无效');
    demand(body.status !== 'published' || row.versions.length, 409, 'NO_VERSION', '没有已发布版本不能启用');
    row.status = body.status;
    row.updatedAt = now();
    record(principal, 'set-employee-status', row, null, { status: row.status });
    return view(row);
  }

  // 供网关取得某租户的生效员工（任务交办时按快照取配置）。
  function catalogFor(tenantId) {
    return employees.filter(row => row.tenantId === tenantId).map(view);
  }

  async function route({ path, method, body, principal, dir, url }) {
    if (!path.startsWith('/v1/org/employees')) return null;
    const rest = path.slice('/v1/org/employees'.length) || '/';
    if (rest === '/' && method === 'GET') return [200, list(dir, principal, url)];
    if (rest === '/' && method === 'POST') return [200, create(dir, principal, body)];
    const match = rest.match(/^\/([^/]+)$/);
    if (match && method === 'POST') return [200, update(dir, principal, match[1], body)];
    const publishMatch = rest.match(/^\/([^/]+)\/versions$/);
    if (publishMatch && method === 'POST') return [200, publish(dir, principal, publishMatch[1], body)];
    const statusMatch = rest.match(/^\/([^/]+)\/status$/);
    if (statusMatch && method === 'POST') return [200, setStatus(dir, principal, statusMatch[1], body)];
    throw new Fault(404, 'NOT_FOUND', '接口不存在');
  }

  return { route, catalogFor, employees };
}
