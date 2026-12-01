// 身份对接核心插件（V12，平台控制面插件）：提供 identity 服务，身份连接器插件经它注册；把客户目录同步进万悟 IAM，
// 并把客户侧登录结果换算成 IAM 中的用户。连接器只负责"读客户身份源、校验登录"，不直接写 IAM。
//
// 连接器注册（ctx.identity.registerSource，返回撤销函数）：
//   { tenant, id, kinds: ['directory' | 'password' | 'redirect'],
//     pullDirectory(): { orgs: [{ externalId, name, parentExternalId }], users: [{ externalId, username, name, email, phone, active,
//                        orgExternalIds: [], roles: ['编辑' | '查看' | 'admin', ...] }] },
//     authenticatePassword(username, password): { externalId, username },
//     startLogin({ redirectUri, state }): { url, pending },  finishLogin({ code, pending, redirectUri }): { externalId, username, email },
//     link?: 来源 ID（redirect 登录按用户名关联到哪个目录来源同步的用户） }
//
// 客户为准：组织与人员由客户身份源决定；客户侧删除的组织与人员在 IAM 中停用而不删除；
// 只管理本来源同步出的组织中的成员关系，平台管理员在其他组织中手工加的成员关系不动。
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { iamProfile } from './iam-profile.js';

export const name = 'wanwu-identity-core';
export const inject = ['iam'];

export function apply(ctx, config) {
  const { iam } = ctx;
  const sources = new Map(); // `${tenant}/${id}` → 定义
  const tenants = new Map((config.tenants ?? []).map(t => [t.key, t]));
  const reports = [];
  const pendingLogins = new Map(); // state → { tenant, source, pending, redirectUri, at }
  // 外部 ID 映射："<租户>/root"、"<租户>/<来源>/org|user/<外部 ID>" → IAM ID；"<租户>/<来源>/username/<用户名>" → 外部 ID
  let map = {};
  try { map = JSON.parse(readFileSync(config.mapFile, 'utf8')); } catch {}
  const save = () => { mkdirSync(dirname(config.mapFile), { recursive: true }); writeFileSync(config.mapFile, JSON.stringify(map, null, 2)); };
  const locks = new Map();
  const serial = (key, fn) => { const run = (locks.get(key) ?? Promise.resolve()).then(fn, fn); locks.set(key, run.catch(() => {})); return run; };

  async function ensureRoot(tenant) {
    const key = `${tenant}/root`;
    const { orgs } = await iam('GetOrgList');
    if (map[key] && orgs.some(o => o.orgId === map[key])) return map[key];
    const name = tenants.get(tenant)?.rootName ?? tenant;
    map[key] = orgs.find(o => o.parentId === 0 && o.name === name)?.orgId ?? (await iam('CreateOrg', { parentId: 0, name })).orgId;
    save();
    return map[key];
  }
  let globalRoles = null;
  async function roleIds(orgId, roles) {
    globalRoles ??= Object.fromEntries(await Promise.all(['查看', '编辑'].map(async n => [n, (await iam('CreateRole', { name: n, isGlobal: true })).roleId])));
    const { orgs } = await iam('GetOrgList');
    const ids = new Set();
    for (const r of roles.length ? roles : ['查看']) {
      if (r === 'admin') ids.add(orgs.find(o => o.orgId === orgId).adminRoleId);
      else if (globalRoles[r]) ids.add(globalRoles[r]);
    }
    return [...ids];
  }

  async function syncSource(tenant, source) {
    const report = { tenant, source: source.id, at: new Date().toISOString(), orgs: { created: 0, updated: 0, disabled: 0 }, users: { created: 0, updated: 0, disabled: 0, moved: 0 } };
    const prefix = `${tenant}/${source.id}`;
    const root = await ensureRoot(tenant);
    const data = await source.pullDirectory();
    // ---- 组织：按父先子后的顺序处理，保持客户侧层级；改名、移动就地更新 ----
    const seenOrgs = new Set(data.orgs.map(o => o.externalId));
    const byExt = new Map(data.orgs.map(o => [o.externalId, o]));
    const ordered = [], visiting = new Set();
    const visit = o => {
      if (ordered.includes(o) || visiting.has(o)) return;
      visiting.add(o);
      if (o.parentExternalId && byExt.has(o.parentExternalId)) visit(byExt.get(o.parentExternalId));
      ordered.push(o);
    };
    data.orgs.forEach(visit);
    const { orgs: before } = await iam('GetOrgList');
    for (const o of ordered) {
      const key = `${prefix}/org/${o.externalId}`;
      const parentId = o.parentExternalId && seenOrgs.has(o.parentExternalId) ? map[`${prefix}/org/${o.parentExternalId}`] : root;
      const current = before.find(row => row.orgId === map[key]);
      if (!current) { map[key] = (await iam('CreateOrg', { parentId, name: o.name })).orgId; report.orgs.created++; continue; }
      if (current.name !== o.name || current.parentId !== parentId || !current.status) {
        await iam('UpdateOrg', { orgId: current.orgId, name: o.name, parentId });
        if (!current.status) await iam('ChangeOrgStatus', { orgId: current.orgId, status: true });
        report.orgs.updated++;
      }
    }
    for (const key of Object.keys(map).filter(k => k.startsWith(`${prefix}/org/`))) {
      if (!seenOrgs.has(key.slice(`${prefix}/org/`.length)) && before.find(row => row.orgId === map[key])?.status) {
        await iam('ChangeOrgStatus', { orgId: map[key], status: false }); report.orgs.disabled++;
      }
    }
    // ---- 人员与成员关系 ----
    const managedOrgs = new Set([root, ...Object.entries(map).filter(([k]) => k.startsWith(`${prefix}/org/`)).map(([, v]) => v)]);
    const seenUsers = new Set();
    for (const u of data.users) {
      seenUsers.add(u.externalId);
      const key = `${prefix}/user/${u.externalId}`;
      let userId = map[key];
      if (!userId) {
        userId = (await iam('CreateUser', { userName: `${tenant}_${u.username}`, nickName: u.name, email: u.email, phone: u.phone })).userId;
        map[key] = userId; report.users.created++;
      } else {
        await iam('UpdateUser', { userId, nickName: u.name, email: u.email ?? '', phone: u.phone ?? '' });
      }
      map[`${prefix}/username/${u.username.toLowerCase()}`] = u.externalId;
      const info = await iam('GetUserInfo', { userId });
      if (info.status !== Boolean(u.active)) { await iam('ChangeUserStatus', { userId, status: Boolean(u.active) }); if (!u.active) report.users.disabled++; else report.users.updated++; }
      const desired = new Map((u.orgExternalIds.length ? u.orgExternalIds : [null]).map(ext => [ext ? map[`${prefix}/org/${ext}`] : root, u.roles ?? []]));
      const current = info.orgs.map(o => o.org.id).filter(id => managedOrgs.has(id));
      let moved = false;
      for (const orgId of current) if (!desired.has(orgId)) { await iam('RemoveOrgUser', { orgId, userId }); moved = true; }
      for (const [orgId, roles] of desired) {
        const ids = await roleIds(orgId, roles);
        if (!current.includes(orgId)) { await iam('AddOrgUser', { orgId, userId }); moved = moved || current.length > 0; }
        const have = (info.orgs.find(o => o.org.id === orgId)?.roles ?? []).map(r => r.roleId).sort().join(',');
        if (have !== [...ids].sort().join(',')) await iam('UpdateUser', { userId, orgId, roleIds: ids });
      }
      if (moved) report.users.moved++;
    }
    for (const key of Object.keys(map).filter(k => k.startsWith(`${prefix}/user/`))) {
      if (!seenUsers.has(key.slice(`${prefix}/user/`.length)) && (await iam('GetUserInfo', { userId: map[key] })).status) {
        await iam('ChangeUserStatus', { userId: map[key], status: false }); report.users.disabled++;
      }
    }
    save();
    reports.push(report); if (reports.length > 50) reports.shift();
    return report;
  }

  const sourceOf = (tenant, id) => {
    const source = sources.get(`${tenant}/${id}`);
    if (!source) throw Object.assign(new Error(`租户 ${tenant} 没有身份来源 ${id}`), { status: 404, code: 'NO_SOURCE' });
    return source;
  };
  // 外部身份 → IAM 用户（必须已由目录来源同步过；未同步或已停用的不能登录）
  async function toUser(tenant, sourceId, externalId) {
    const userId = map[`${tenant}/${sourceId}/user/${externalId}`];
    if (!userId) throw Object.assign(new Error('该账号尚未同步到平台，请联系管理员同步组织架构'), { status: 403, code: 'NOT_PROVISIONED' });
    const profile = await iamProfile(iam, userId, { roleMap: config.roleMap });
    if (!profile.status || !profile.tenantId) throw Object.assign(new Error('账号已停用或不属于任何组织'), { status: 403, code: 'ACCOUNT_DISABLED' });
    if (profile.tenantId !== String(map[`${tenant}/root`])) throw Object.assign(new Error('账号不属于该租户'), { status: 403, code: 'TENANT_MISMATCH' });
    return profile;
  }

  ctx.provide('identity', {
    registerSource(definition) {
      const key = `${definition.tenant}/${definition.id}`;
      sources.set(key, definition);
      return () => sources.delete(key);
    },
    sources: () => [...sources.values()].map(({ tenant, id, kinds, link, describe }) => ({ tenant, id, kinds, link, ...(describe ? { describe: describe() } : {}) })),
    reports: () => reports.slice(),
    sync: (tenant, sourceId) => serial(tenant, async () => {
      const list = [...sources.values()].filter(s => s.tenant === tenant && s.kinds.includes('directory') && (!sourceId || s.id === sourceId));
      if (!list.length) throw Object.assign(new Error(`租户 ${tenant} 没有目录来源`), { status: 404, code: 'NO_SOURCE' });
      const out = [];
      for (const source of list) out.push(await syncSource(tenant, source));
      return out;
    }),
    async loginPassword(tenant, username, password) {
      const source = [...sources.values()].find(s => s.tenant === tenant && s.kinds.includes('password'));
      if (!source) throw Object.assign(new Error(`租户 ${tenant} 未配置账号密码登录`), { status: 404, code: 'NO_SOURCE' });
      const external = await source.authenticatePassword(username, password);
      return toUser(tenant, source.id, external.externalId);
    },
    async startLogin(tenant, sourceId, redirectUri) {
      const source = sourceOf(tenant, sourceId);
      const state = randomBytes(16).toString('base64url');
      const { url, pending } = await source.startLogin({ redirectUri, state });
      pendingLogins.set(state, { tenant, source: sourceId, pending, redirectUri, at: Date.now() });
      return { url, state };
    },
    async finishLogin(state, code) {
      const login = pendingLogins.get(state);
      pendingLogins.delete(state); // 一次性
      if (!login || Date.now() - login.at > 600000) throw Object.assign(new Error('登录请求无效或已过期'), { status: 400, code: 'LOGIN_STATE' });
      const source = sourceOf(login.tenant, login.source);
      const external = await source.finishLogin({ code, pending: login.pending, redirectUri: login.redirectUri });
      // 只做登录的来源（如 OIDC）按用户名关联到目录来源同步出的用户
      const linked = source.link ?? source.id;
      const externalId = source.link ? map[`${login.tenant}/${linked}/username/${String(external.username).toLowerCase()}`] : external.externalId;
      if (!externalId) throw Object.assign(new Error(`客户身份 ${external.username} 未在平台组织架构中`), { status: 403, code: 'NOT_PROVISIONED' });
      return toUser(login.tenant, linked, externalId);
    },
    profile: userId => iamProfile(iam, userId, { roleMap: config.roleMap }),
  });
}
