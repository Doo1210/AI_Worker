// 万悟 IAM 的替身（V12 身份对接）。表结构与语义按万悟 internal/iam-service（b49ecef9f）：
//   orgs（parentId=0 为一级组织；创建组织时自动建该组织的内置管理员角色）、users、org_users（成员关系与状态）、
//   roles（全局角色 orgId=0 或组织角色；isAdmin 为组织内置管理员）、user_roles（用户在某组织中的角色，可多个）。
//   GetUserPermission 与真实实现一致：管理员沿当前组织的祖先向上查找（上级组织管理员管下级）；只返回启用的角色。
//   接口以 POST /rpc/<方法名> 的 JSON 形式暴露真实 RPC 的同名方法（真实为 gRPC）。
// 与真实 IAM 一样不做调用鉴权：只能放在仅平台核心服务可达的网络中（网络隔离）。
//
// 环境变量：IAM_PORT（默认 0）。
import { announce, readJson, serve } from '../enterprise/http.js';
import { demand } from '../enterprise/policy.js';

const state = { orgs: [], users: [], orgUsers: [], roles: [], userRoles: [], seq: 1 };
const nextId = () => ++state.seq;
// 内置数据：系统组织 1（顶层系统组织，不是客户企业）与系统管理员 1
state.orgs.push({ orgId: 1, parentId: 0, name: '系统', status: true, adminRoleId: 0 });
state.users.push({ userId: 1, userName: 'admin', nickName: '系统管理员', status: true, isSystem: true });

const org = id => state.orgs.find(row => row.orgId === Number(id));
const user = id => state.users.find(row => row.userId === Number(id));
const role = id => state.roles.find(row => row.roleId === Number(id));
const ancestors = id => { const out = []; for (let o = org(org(id)?.parentId); o; o = org(o.parentId)) out.push(o.orgId); return out; };

const rpc = {
  GetOrgList: () => ({ orgs: state.orgs.map(({ orgId, parentId, name, status, adminRoleId }) => ({ orgId, parentId, name, status, adminRoleId })) }),
  CreateOrg({ parentId = 0, name }) {
    demand(name, 400, 'INVALID', '组织名不能为空');
    demand(parentId === 0 || org(parentId), 404, 'ORG_NOT_FOUND', '上级组织不存在');
    demand(!state.orgs.some(row => row.parentId === Number(parentId) && row.name === name), 409, 'ORG_EXISTS', `同级已有组织 ${name}`);
    const orgId = nextId(), adminRoleId = nextId();
    state.roles.push({ roleId: adminRoleId, orgId, name: '管理员', isAdmin: true, isGlobal: false, status: true });
    state.orgs.push({ orgId, parentId: Number(parentId), name, status: true, adminRoleId });
    return { orgId, adminRoleId };
  },
  UpdateOrg({ orgId, name, parentId }) {
    const row = org(orgId); demand(row, 404, 'ORG_NOT_FOUND', '组织不存在');
    if (parentId !== undefined) {
      demand(Number(parentId) !== row.orgId && !ancestors(parentId).includes(row.orgId), 400, 'ORG_CYCLE', '不能移到自己的下级');
      row.parentId = Number(parentId);
    }
    if (name) row.name = name;
    return {};
  },
  ChangeOrgStatus({ orgId, status }) { const row = org(orgId); demand(row, 404, 'ORG_NOT_FOUND', '组织不存在'); row.status = Boolean(status); return {}; },
  CreateRole({ orgId = 0, name, isGlobal = true }) {
    const existing = state.roles.find(row => row.name === name && row.orgId === Number(orgId) && !row.isAdmin);
    if (existing) return { roleId: existing.roleId };
    const roleId = nextId();
    state.roles.push({ roleId, orgId: Number(orgId), name, isAdmin: false, isGlobal, status: true });
    return { roleId };
  },
  ChangeRoleStatus({ roleId, status }) { const row = role(roleId); demand(row, 404, 'ROLE_NOT_FOUND', '角色不存在'); row.status = Boolean(status); return {}; },
  GetRoleList: () => ({ roles: state.roles }),
  CreateUser({ userName, nickName = '', email = '', phone = '' }) {
    demand(userName && !state.users.some(row => row.userName === userName), 409, 'USER_EXISTS', `用户名 ${userName} 已存在`);
    const userId = nextId();
    state.users.push({ userId, userName, nickName, email, phone, status: true });
    return { userId };
  },
  // 与真实 UpdateUser 相同：带 orgId 与 roleIds 时替换该用户在该组织中的角色
  UpdateUser({ userId, nickName, email, phone, orgId, roleIds }) {
    const row = user(userId); demand(row, 404, 'USER_NOT_FOUND', '用户不存在');
    Object.assign(row, Object.fromEntries(Object.entries({ nickName, email, phone }).filter(([, v]) => v !== undefined)));
    if (orgId !== undefined && roleIds) {
      state.userRoles = state.userRoles.filter(r => !(r.userId === row.userId && r.orgId === Number(orgId)));
      for (const id of roleIds) state.userRoles.push({ orgId: Number(orgId), userId: row.userId, roleId: Number(id), isAdmin: Boolean(role(id)?.isAdmin) });
    }
    return {};
  },
  ChangeUserStatus({ userId, status }) { const row = user(userId); demand(row, 404, 'USER_NOT_FOUND', '用户不存在'); row.status = Boolean(status); return {}; },
  GetUserList: () => ({ users: state.users.map(({ userId, userName, nickName, email, status }) => ({ userId, userName, nickName, email, status })) }),
  AddOrgUser({ orgId, userId, roleId }) {
    demand(org(orgId) && user(userId), 404, 'NOT_FOUND', '组织或用户不存在');
    if (!state.orgUsers.some(r => r.orgId === Number(orgId) && r.userId === Number(userId))) state.orgUsers.push({ orgId: Number(orgId), userId: Number(userId), status: 'enable' });
    if (roleId) rpc.UpdateUser({ userId, orgId, roleIds: [roleId] });
    return {};
  },
  RemoveOrgUser({ orgId, userId }) {
    state.orgUsers = state.orgUsers.filter(r => !(r.orgId === Number(orgId) && r.userId === Number(userId)));
    state.userRoles = state.userRoles.filter(r => !(r.orgId === Number(orgId) && r.userId === Number(userId)));
    return {};
  },
  GetUserInfo({ userId }) {
    const row = user(userId); demand(row, 404, 'USER_NOT_FOUND', '用户不存在');
    return { userId: row.userId, userName: row.userName, nickName: row.nickName, email: row.email, status: row.status,
      orgs: state.orgUsers.filter(r => r.userId === row.userId).map(r => ({ org: { id: r.orgId, name: org(r.orgId)?.name }, status: r.status,
        roles: state.userRoles.filter(ur => ur.userId === row.userId && ur.orgId === r.orgId).map(ur => ({ roleId: ur.roleId, name: role(ur.roleId)?.name })) })) };
  },
  // 用户在某组织中的有效权限：用户与组织启用、成员关系未停用；管理员沿祖先查找；角色只含启用的
  GetUserPermission({ userId, orgId }) {
    const row = user(userId), target = org(orgId);
    demand(row && target, 404, 'NOT_FOUND', '用户或组织不存在');
    const membership = state.orgUsers.find(r => r.userId === row.userId && r.orgId === target.orgId);
    const usable = row.status && target.status && membership?.status !== 'disable';
    const adminOf = [target.orgId, ...ancestors(target.orgId)].find(id => {
      const m = state.orgUsers.find(r => r.userId === row.userId && r.orgId === id);
      return m && m.status !== 'disable' && state.userRoles.some(r => r.userId === row.userId && r.orgId === id && r.isAdmin);
    });
    const roles = state.userRoles.filter(r => r.userId === row.userId && r.orgId === target.orgId && !r.isAdmin)
      .map(r => role(r.roleId)).filter(r => r?.status).map(r => ({ roleId: r.roleId, name: r.name }));
    return { userId: row.userId, org: { id: target.orgId, name: target.name }, member: Boolean(membership), usable,
      isAdmin: usable && adminOf !== undefined, adminOrgId: adminOf ?? null, isSystem: Boolean(row.isSystem), roles };
  },
};

const server = await serve('iam', async (req, url) => {
  const method = url.pathname.match(/^\/rpc\/(\w+)$/)?.[1];
  if (url.pathname === '/admin/state') return [200, state];
  demand(req.method === 'POST' && rpc[method], 404, 'NO_SUCH_RPC', `IAM 没有方法 ${method}`);
  return [200, rpc[method](await readJson(req))];
}, { port: Number(process.env.IAM_PORT || 0), host: process.env.BIND_HOST || '127.0.0.1' });

announce('IAM_READY', { port: server.address().port, pid: process.pid });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
