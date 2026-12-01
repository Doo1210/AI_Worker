// 万悟 IAM → 平台主体与目录的换算（V12）。身份对接进程（登录结果）与企业服务（每次请求确认主体）共用。
// 口径（待定项见 docs/当前决定与开放问题.md）：
//   租户 = 一级组织（parentId 为 0），系统组织 1 不是客户租户；
//   组织内角色：该组织的内置管理员 → org-admin；否则按角色名映射（编辑 → editor，查看 → viewer，取最高），没有角色 → viewer；
//   租户管理员 = 租户根组织的管理员；
//   成员关系只算"本人是该组织成员且用户、组织、成员关系都启用"的组织。IAM 中上级组织管理员对下级的管理权
//   （GetUserPermission 沿祖先查找）在这里不展开为下级组织的成员关系，平台 V1 策略仍按"当前组织"判定。
export const SYSTEM_ORG = 1;
export const DEFAULT_ROLE_MAP = { 编辑: 'editor', 查看: 'viewer' };
const RANK = { viewer: 0, editor: 1, 'org-admin': 2 };

export function iamClient(url) {
  return async (method, body = {}) => {
    const res = await fetch(`${url}/rpc/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) { const error = new Error(`IAM ${method}：${json.message ?? res.status}`); error.status = res.status; error.code = json.code; throw error; }
    return json;
  };
}

// 组织 → 所属租户（一级组织 ID）；系统组织及其下级返回 null
export function tenantIndex(orgs) {
  const byId = new Map(orgs.map(org => [org.orgId, org]));
  const rootOf = id => { let org = byId.get(id); while (org && org.parentId !== 0) org = byId.get(org.parentId); return org?.orgId; };
  return id => { const root = rootOf(id); return root === undefined || root === SYSTEM_ORG ? null : root; };
}

// 返回 { userId, name, status, tenantId, tenantAdmin, memberships: [{ orgId, orgName, role }] }，ID 均为字符串
export async function iamProfile(call, userId, { roleMap = DEFAULT_ROLE_MAP, orgs } = {}) {
  orgs ??= (await call('GetOrgList')).orgs;
  const tenantOf = tenantIndex(orgs);
  const info = await call('GetUserInfo', { userId: Number(userId) });
  const memberships = [];
  for (const entry of info.orgs) {
    const permission = await call('GetUserPermission', { userId: info.userId, orgId: entry.org.id });
    if (!permission.usable || !permission.member) continue;
    const mapped = permission.adminOrgId === entry.org.id ? 'org-admin'
      : permission.roles.map(r => roleMap[r.name]).filter(Boolean).sort((a, b) => RANK[b] - RANK[a])[0] ?? 'viewer';
    memberships.push({ orgId: String(entry.org.id), orgName: entry.org.name, role: mapped });
  }
  const tenants = [...new Set(memberships.map(m => tenantOf(Number(m.orgId))).filter(Boolean))];
  const tenantId = tenants.length === 1 ? tenants[0] : null; // 跨租户成员关系视为无效主体
  const tenantAdmin = tenantId !== null && (await call('GetUserPermission', { userId: info.userId, orgId: tenantId })).adminOrgId === tenantId;
  return { userId: String(info.userId), userName: info.userName, name: info.nickName || info.userName, status: info.status,
    tenantId: tenantId === null ? null : String(tenantId), tenantAdmin, memberships };
}

// 企业服务用：按 V1 策略需要的目录形状（createDirectory 的输入）构造，只含当前主体与组织树
export async function iamDirectory(call, userId, options) {
  const { orgs } = await call('GetOrgList');
  const tenantOf = tenantIndex(orgs);
  const dirOrgs = orgs.filter(org => org.status).map(org => ({ id: String(org.orgId), parentId: org.parentId ? String(org.parentId) : null,
    tenantId: tenantOf(org.orgId) === null ? 'system' : String(tenantOf(org.orgId)), name: org.name }));
  let users = [];
  try {
    const profile = await iamProfile(call, userId, { ...options, orgs });
    users = [{ id: profile.userId, name: profile.name, tenantId: profile.tenantId, status: profile.status && profile.tenantId ? 'active' : 'disabled',
      tenantAdmin: profile.tenantAdmin, memberships: profile.memberships.map(({ orgId, role }) => ({ orgId, role })) }];
  } catch (error) { if (error.status !== 404) throw error; }
  return { orgs: dirOrgs, users };
}
