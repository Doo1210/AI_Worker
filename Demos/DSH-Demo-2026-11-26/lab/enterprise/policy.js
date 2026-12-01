// 企业资源授权的策略核心（V1）。纯函数，不持有状态：每次决策都读取当前目录与资源，
// 因此停用、调岗、撤权在下一次调用即生效。
//
// 规则来源：archive/wanwu-platform-design/方案说明.md「租户、组织、用户与资源」。
// 规则中尚未定案、由本实现先取一种口径的地方，用「口径」注释标出，并列入 docs/。

export class Fault extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export function demand(condition, status, code, message) {
  if (!condition) throw new Fault(status, code, message);
}

export const SCOPES = ['private', 'org', 'org-tree', 'tenant'];
// review：审核（如通过、驳回、标记），不改变正文、归属与共享范围。
export const ACTIONS = ['read', 'write', 'delete', 'manage', 'review'];

// 目录快照：组织树与成员关系。V2 中由万悟 IAM/BFF 窄接口提供，这里只约定形状。
//   orgs:  [{ id, tenantId, parentId }]
//   users: [{ id, tenantId, status: 'active'|'disabled', tenantAdmin, memberships: [{ orgId, role }] }]
//   role:  'viewer' | 'editor' | 'org-admin'
export function createDirectory({ orgs, users }) {
  const orgById = new Map(orgs.map(org => [org.id, org]));
  const userById = new Map(users.map(user => [user.id, user]));
  return {
    org: id => orgById.get(id),
    user: id => userById.get(id),
    // ancestorId 本身也算：本组织 ⊂ 本组织及下级
    isWithin(orgId, ancestorId) {
      for (let org = orgById.get(orgId); org; org = orgById.get(org.parentId)) {
        if (org.id === ancestorId) return true;
      }
      return false;
    },
  };
}

// 调用主体只由服务端会话或网关凭证给出：{ userId, tenantId, orgId }，orgId 是当前组织上下文。
// 这里重新对照目录校验，不信任主体自带的角色或管理员标记。
export function resolveActor(directory, principal) {
  const user = directory.user(principal?.userId);
  demand(user && user.status === 'active', 401, 'ACTOR_INACTIVE', '用户不存在或已停用');
  demand(user.tenantId === principal.tenantId, 403, 'TENANT_MISMATCH', '凭证租户与用户不一致');
  const membership = user.memberships.find(row => row.orgId === principal.orgId);
  demand(membership, 403, 'NOT_A_MEMBER', '用户已不属于当前组织');
  return { ...principal, role: membership.role, tenantAdmin: Boolean(user.tenantAdmin) };
}

// 返回 { allow, reason }，不抛异常，便于列表过滤和测试。
export function decide(directory, principal, action, resource) {
  demand(ACTIONS.includes(action), 500, 'UNKNOWN_ACTION', `未知操作 ${action}`);
  let actor;
  try { actor = resolveActor(directory, principal); } catch (error) { return { allow: false, reason: error.code }; }
  // 租户是硬边界：任何角色、授权或可见范围都不能跨租户。
  if (resource.tenantId !== actor.tenantId) return { allow: false, reason: 'TENANT_BOUNDARY' };

  // 已确认：审核权来自租户管理员身份或显式指派，不因所有者、组织角色获得，避免自审。
  if (action === 'review') {
    if (actor.tenantAdmin) return { allow: true, reason: 'TENANT_ADMIN_REVIEW' };
    if (resource.grants?.find(row => row.userId === actor.userId)?.actions.includes('review')) return { allow: true, reason: 'GRANT' };
    return { allow: false, reason: 'REVIEW_DENIED' };
  }

  // 口径（待定）：所有者保留全部权限，与当前组织上下文无关。倾向调岗后以新权限为主并走交接流程。
  if (resource.ownerId === actor.userId) return { allow: true, reason: 'OWNER' };

  const grant = resource.grants?.find(row => row.userId === actor.userId);
  if (grant?.actions.includes(action)) return { allow: true, reason: 'GRANT' };

  // 归属组织内的编辑/管理角色可写；只有组织管理员可删除和变更共享。
  if (actor.orgId === resource.orgId) {
    if (action === 'write' && ['editor', 'org-admin'].includes(actor.role)) return { allow: true, reason: 'ORG_EDITOR' };
    if (['delete', 'manage'].includes(action) && actor.role === 'org-admin') return { allow: true, reason: 'ORG_ADMIN' };
  }

  if (action !== 'read') return { allow: false, reason: 'NO_WRITE_PATH' };

  // 已确认：租户管理员可读本租户他人内容，只读；不含写、删除与共享（审核见上）。
  if (actor.tenantAdmin) return { allow: true, reason: 'TENANT_ADMIN_READ' };

  // 可见范围只授予读取；按当前组织上下文判断，切组织即切换可见集合。
  switch (resource.scope) {
    case 'tenant': return { allow: true, reason: 'SCOPE_TENANT' };
    case 'org-tree':
      if (directory.isWithin(actor.orgId, resource.orgId)) return { allow: true, reason: 'SCOPE_ORG_TREE' };
      break;
    case 'org':
      if (actor.orgId === resource.orgId) return { allow: true, reason: 'SCOPE_ORG' };
      break;
  }
  return { allow: false, reason: 'NOT_VISIBLE' };
}

// 服务端入口用：不可读时返回 404，避免用已知 ID 探测其他组织或租户资源是否存在；
// 可读但无权操作时返回 403。
export function authorize(directory, principal, action, resource) {
  demand(resource, 404, 'RESOURCE_NOT_FOUND', '资源不存在');
  const result = decide(directory, principal, action, resource);
  if (result.allow) return result;
  if (result.reason === 'ACTOR_INACTIVE') throw new Fault(401, result.reason, '用户不存在或已停用');
  if (action !== 'read' && decide(directory, principal, 'read', resource).allow) {
    throw new Fault(403, result.reason, `无权执行 ${action}`);
  }
  throw new Fault(404, 'RESOURCE_NOT_FOUND', '资源不存在');
}

export function visible(directory, principal, resources) {
  return resources.filter(resource => decide(directory, principal, 'read', resource).allow);
}

// 场景等聚合资源：自身可见不代表其引用的知识库、数据源、工具可见，每个引用单独判定。
export function expandLinks(directory, principal, resource, lookup) {
  return (resource.links || []).map(lookup).filter(Boolean)
    .filter(linked => decide(directory, principal, 'read', linked).allow);
}
