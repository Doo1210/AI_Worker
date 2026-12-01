// 组织助理（S1 收尾）：组织维护的助理配置，草稿→发布版本→生效版本。
// 与个人助理不同：个人助理在本人 Host 的 personal-assistant.json；组织助理由平台治理，
// 面向组织成员共享，发布权与配置权分开，交办/会话仍由个人 Host 执行。
import { Fault, decide, demand } from './policy.js';

const now = () => new Date().toISOString();
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function seed() {
  const row = (id, orgId, name, description, instructions, ownerId, allowed, publisher) => ({
    id, tenantId: 'tenant-a', orgId, name, description, instructions, ownerId,
    configuratorIds: [ownerId], publisherIds: [publisher], allowedUserIds: allowed, resourceIds: [],
    status: 'published', activeVersion: '1.0.0', versions: [{ version: '1.0.0', publishedAt: now(), publishedBy: publisher }],
    scope: 'org', createdAt: now(), updatedAt: now(),
  });
  return [
    row('assistant-org-documents', 'group', '集团文档助理', '整理集团制度与公告，形成结论与待办。',
      '优先引用可见制度文档，给出结论、依据与待办清单。', 'a-admin', ['a-admin', 'sun', 'li', 'wang'], 'a-admin'),
    row('assistant-org-review', 'factory-1', '评审材料助理', '整理评审材料与结论，生成待确认清单。',
      '按设计交付规范核对材料版本与责任人，列出待确认事项。', 'sun', ['sun', 'li'], 'sun'),
  ];
}

export function createAssistantStore({ orgs }) {
  const assistants = seed();
  const changes = [];

  const assistantById = id => assistants.find(row => row.id === id);
  const inOrgScope = (dir, principal, orgId) => Boolean(principal.tenantAdmin)
    || (principal.role === 'org-admin' && (orgId === principal.orgId || dir.isWithin(orgId, principal.orgId)));
  const canConfigure = (dir, principal, row) => inOrgScope(dir, principal, row.orgId)
    || row.ownerId === principal.userId || row.configuratorIds.includes(principal.userId);
  const canPublish = (dir, principal, row) => inOrgScope(dir, principal, row.orgId) || row.publisherIds.includes(principal.userId);

  function record(principal, action, row, before, after) {
    changes.unshift({ id: `achg-${changes.length + 1}`, at: now(), tenantId: principal.tenantId, actorId: principal.userId,
      action, objectType: '组织助理', objectId: row.id, objectTitle: row.name, before, after });
    if (changes.length > 200) changes.pop();
  }

  // 普通成员只看到已发布且被授权的组织助理；管理员带 all=1 看本组织范围全部（含草稿）。
  function list(dir, principal, url) {
    const all = url.searchParams.get('all') === '1' && (principal.tenantAdmin || principal.role === 'org-admin');
    return assistants.filter(row => row.tenantId === principal.tenantId)
      .filter(row => all ? (principal.tenantAdmin || inOrgScope(dir, principal, row.orgId))
        : row.status === 'published' && row.allowedUserIds.includes(principal.userId));
  }

  function create(dir, principal, body) {
    const orgId = String(body.orgId ?? principal.orgId);
    demand(inOrgScope(dir, principal, orgId), 403, 'ADMIN_ONLY', '只有管理员可以新建组织助理');
    const name = String(body.name ?? '').trim();
    demand(name && name.length <= 30, 400, 'INVALID_NAME', '名称不能为空且不超过 30 字');
    const row = { id: `assistant-${slug(name)}-${assistants.length + 1}`, tenantId: principal.tenantId, orgId, name,
      description: String(body.description ?? '').slice(0, 200), instructions: String(body.instructions ?? '').slice(0, 2000),
      ownerId: principal.userId, configuratorIds: [], publisherIds: [principal.userId], allowedUserIds: [principal.userId],
      resourceIds: [], status: 'draft', activeVersion: null, versions: [], scope: 'org', createdAt: now(), updatedAt: now() };
    assistants.push(row);
    record(principal, 'create-assistant', row, null, { name });
    return row;
  }

  function update(dir, principal, id, body) {
    const row = assistantById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'ASSISTANT_NOT_FOUND', '组织助理不存在');
    demand(canConfigure(dir, principal, row), 403, 'CONFIGURE_DENIED', '没有该助理的配置权');
    const before = { name: row.name, instructions: row.instructions, allowedUserIds: [...row.allowedUserIds] };
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      demand(name && name.length <= 30, 400, 'INVALID_NAME', '名称不能为空且不超过 30 字');
      row.name = name;
    }
    if (body.description !== undefined) row.description = String(body.description).slice(0, 200);
    if (body.instructions !== undefined) row.instructions = String(body.instructions).slice(0, 2000);
    if (body.resourceIds !== undefined) row.resourceIds = [...body.resourceIds];
    if (body.allowedUserIds !== undefined) row.allowedUserIds = [...body.allowedUserIds];
    if (body.configuratorIds !== undefined) row.configuratorIds = [...body.configuratorIds];
    if (body.publisherIds !== undefined) {
      demand(inOrgScope(dir, principal, row.orgId), 403, 'ADMIN_ONLY', '只有管理员可以改发布权');
      row.publisherIds = [...body.publisherIds];
    }
    row.updatedAt = now();
    record(principal, 'update-assistant', row, before, { name: row.name });
    return row;
  }

  function publish(dir, principal, id, body) {
    const row = assistantById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'ASSISTANT_NOT_FOUND', '组织助理不存在');
    demand(canPublish(dir, principal, row), 403, 'PUBLISH_DENIED', '没有该助理的版本发布权');
    const version = String(body.version ?? '').trim();
    demand(/^\d+\.\d+\.\d+$/.test(version), 400, 'INVALID_VERSION', '版本号形如 1.2.0');
    demand(!row.versions.some(item => item.version === version), 409, 'VERSION_TAKEN', '该版本已发布');
    row.versions.push({ version, publishedAt: now(), publishedBy: principal.userId,
      config: { name: row.name, description: row.description, instructions: row.instructions, resourceIds: [...row.resourceIds] } });
    row.activeVersion = version;
    row.status = 'published';
    row.updatedAt = now();
    record(principal, 'publish-assistant', row, null, { version });
    return row;
  }

  function setStatus(dir, principal, id, body) {
    const row = assistantById(id);
    demand(row && row.tenantId === principal.tenantId, 404, 'ASSISTANT_NOT_FOUND', '组织助理不存在');
    demand(inOrgScope(dir, principal, row.orgId), 403, 'ADMIN_ONLY', '只有管理员可以启停组织助理');
    demand(['draft', 'published', 'disabled'].includes(body.status), 400, 'INVALID_STATUS', '状态无效');
    demand(body.status !== 'published' || row.versions.length, 409, 'NO_VERSION', '没有已发布版本不能启用');
    row.status = body.status;
    row.updatedAt = now();
    record(principal, 'set-assistant-status', row, null, { status: row.status });
    return row;
  }

  async function route({ path, method, body, principal, dir, url }) {
    if (!path.startsWith('/v1/org/assistants')) return null;
    const rest = path.slice('/v1/org/assistants'.length) || '/';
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

  return { route, assistants, changes };
}
