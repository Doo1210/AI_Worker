// 企业服务进程（V2）：资源读写的唯一入口。每次调用独立校验凭证并按 V1 策略授权，
// 不信任调用方（用户 Host 内的插件）传来的任何身份或归属字段。生产中由 Go 服务承担。
//
// 环境变量：ENTERPRISE_SIGNING_KEY（与网关共享，验签）、ENTERPRISE_ADMIN_KEY（测试与网关的管理通道）、
//          ENTERPRISE_PORT（默认 0）、FIXTURE_LOAD_USERS（V7 追加的压测用户数）、
//          UPSTREAM_<系统>_URL / UPSTREAM_<系统>_TOKEN（平台适配层转发现有服务，见 upstreams.js；服务凭据只在本进程）、
//          DIRECTORY_IAM_URL（设置时目录取自万悟 IAM：每次请求按 IAM 实时确认主体、组织树与角色，见 identity/iam-profile.js；
//          此时资源经 /admin/resources 登记，归属组织为 IAM 组织 ID）。
import { Fault, authorize, createDirectory, demand, resolveActor, visible } from './policy.js';
import { safeEqual, verify } from './credential.js';
import { announce, readJson, serve } from './http.js';
import { deviceFixture, directoryFixture, resourceFixture, telemetry } from './fixture.js';
import { UPSTREAMS, findRoute, parseSse, redact } from './upstreams.js';
import { iamClient, iamDirectory } from '../identity/iam-profile.js';
import { superagentFixture } from './superagent-fixture.js';
import { createOrgStore } from './org.js';
import { createEmployeeStore } from './employees.js';
import { createAssistantStore } from './assistants.js';

export const AUDIENCE = 'wanwu-enterprise';

const signingKey = process.env.ENTERPRISE_SIGNING_KEY;
const adminKey = process.env.ENTERPRISE_ADMIN_KEY;
if (!signingKey || !adminKey) throw new Error('缺少 ENTERPRISE_SIGNING_KEY 或 ENTERPRISE_ADMIN_KEY');

const state = { ...directoryFixture({ loadUsers: Number(process.env.FIXTURE_LOAD_USERS || 0) }), resources: resourceFixture(),
  devices: deviceFixture(), revokedHosts: new Set(), audit: [], tenantStatus: new Map(),
  tenantQuota: new Map(), tenantRenewal: new Map() };
const iam = process.env.DIRECTORY_IAM_URL ? iamClient(process.env.DIRECTORY_IAM_URL) : null;
if (iam) { state.resources = []; state.devices = []; }
// 固定事件实验不连接桌面 Super Agent；真实 IAM 模式也不能加载合成租户样本。
const activity = process.env.SUPERAGENT_FIXTURE === '1' && !iam ? superagentFixture() : null;
// 目录：合成数据（默认），或按当前主体从万悟 IAM 实时取（只含该主体与组织树）
const directory = async principal => createDirectory(iam ? await iamDirectory(iam, principal.userId) : state);
const summary = ({ content, grants, ...rest }) => rest;
// 组织治理（S1）：能力目录、授权、连接、变更与共享空间，成员列表取自实时目录。
const staff = createEmployeeStore({ users: () => state.users });
const assistants = createAssistantStore({ orgs: () => state.orgs });
const org = createOrgStore({ users: () => state.users, orgs: () => state.orgs, staff, assistants,
  memberLimit: tenantId => state.tenantQuota.get(tenantId)?.members || null });

async function principalOf(req) {
  const claims = verify(signingKey, req.headers.authorization?.replace(/^Bearer /, ''), AUDIENCE);
  // 网关回收 Host 时登记，凭证未过期也立即失效。
  demand(!state.revokedHosts.has(claims.hid), 401, 'HOST_REVOKED', '签发该凭证的用户 Host 已被回收');
  const principal = { userId: claims.sub, tenantId: claims.tid, orgId: claims.oid, hostId: claims.hid,
    ...(claims.dlg ? { delegation: claims.dlg } : {}), ...(claims.scp ? { scope: claims.scp } : {}) };
  // 每个请求入口都按实时目录确认主体仍有效；否则列表类接口会对停用用户静默返回空集而不是拒绝。
  const dir = await directory(principal);
  // resolveActor 回填当前组织角色与租户管理员标记：组织治理的授权判定要用它们。
  return { principal: resolveActor(dir, principal), dir };
}

function audit(principal, action, resourceId, result) {
  state.audit.push({ at: new Date().toISOString(), ...principal, action, resourceId, result });
}

const server = await serve('enterprise', async (req, url) => {
  const path = url.pathname;
  if (path.startsWith('/admin/')) {
    demand(safeEqual(req.headers['x-admin-key'], adminKey), 403, 'ADMIN_DENIED', '管理通道密钥错误');
    const body = req.method === 'POST' ? await readJson(req) : {};
    if (path === '/admin/revoke-host') { state.revokedHosts.add(body.hostId); return [200, { ok: true }]; }
    if (path === '/admin/audit') return [200, state.audit];
    // 目录查询：网关据此提供登录账号列表，避免网关与平台各持一份成员数据。
    if (path === '/admin/users' && req.method === 'GET') return [200, { users: state.users, orgs: state.orgs }];
    // 平台管理（P 切片）：租户列表与新建租户。平台管理员不自动获得客户租户业务数据权限，
    // 这里只暴露目录级信息（租户、组织数、成员数），业务数据仍走各租户自己的判定。
    if (path === '/admin/tenants' && req.method === 'GET') {
      const tenants = new Map();
      for (const org of state.orgs) {
        if (org.tenantId === 'platform' || tenants.has(org.tenantId)) continue;
        tenants.set(org.tenantId, { id: org.tenantId, name: org.name, orgs: 0, users: 0 });
      }
      for (const org of state.orgs) { const row = tenants.get(org.tenantId); if (row) row.orgs++; }
      for (const user of state.users) { const row = tenants.get(user.tenantId); if (row) row.users++; }
      return [200, [...tenants.values()].map(row => ({ ...row, status: state.tenantStatus.get(row.id) ?? 'active',
        quota: state.tenantQuota.get(row.id) ?? { members: 50, tokensPerMonth: 5_000_000 },
        renewalAt: state.tenantRenewal.get(row.id) ?? '2027-11-17' }))];
    }
    const tenantStatusMatch = path.match(/^\/admin\/tenants\/([^/]+)\/status$/);
    if (tenantStatusMatch && req.method === 'POST') {
      demand(['active', 'disabled'].includes(body.status), 400, 'INVALID_STATUS', '状态只能是 active 或 disabled');
      const orgs = state.orgs.filter(org => org.tenantId === tenantStatusMatch[1]);
      demand(orgs.length && tenantStatusMatch[1] !== 'platform', 404, 'TENANT_NOT_FOUND', '租户不存在');
      state.tenantStatus.set(tenantStatusMatch[1], body.status);
      state.audit.push({ at: new Date().toISOString(), userId: 'platform-admin', tenantId: tenantStatusMatch[1], orgId: '', hostId: 'platform-api',
        role: 'org-admin', tenantAdmin: false, action: 'tenant-status', resourceId: `tenant ${tenantStatusMatch[1]}`, result: 200, detail: body.status });
      return [200, { id: tenantStatusMatch[1], status: body.status }];
    }
    const quotaMatch = path.match(/^\/admin\/tenants\/([^/]+)\/quota$/);
    if (quotaMatch && req.method === 'POST') {
      const members = Number(body.members), tokensPerMonth = Number(body.tokensPerMonth);
      demand(Number.isInteger(members) && members >= 1 && members <= 10000, 400, 'INVALID_QUOTA', '成员配额为 1–10000 的整数');
      demand(Number.isFinite(tokensPerMonth) && tokensPerMonth >= 0, 400, 'INVALID_QUOTA', 'Token 配额不能为负');
      demand(state.orgs.some(org => org.tenantId === quotaMatch[1]), 404, 'TENANT_NOT_FOUND', '租户不存在');
      state.tenantQuota.set(quotaMatch[1], { members, tokensPerMonth });
      state.audit.push({ at: new Date().toISOString(), userId: 'platform-admin', tenantId: quotaMatch[1], orgId: '', hostId: 'platform-api',
        role: 'org-admin', tenantAdmin: false, action: 'tenant-quota', resourceId: `tenant ${quotaMatch[1]}`, result: 200, detail: { members, tokensPerMonth } });
      return [200, { id: quotaMatch[1], quota: { members, tokensPerMonth } }];
    }
    const renewMatch = path.match(/^\/admin\/tenants\/([^/]+)\/renew$/);
    if (renewMatch && req.method === 'POST') {
      const months = Number(body.months ?? 12);
      demand(Number.isInteger(months) && months >= 1 && months <= 36, 400, 'INVALID_MONTHS', '续期月数为 1–36 的整数');
      demand(state.orgs.some(org => org.tenantId === renewMatch[1]), 404, 'TENANT_NOT_FOUND', '租户不存在');
      const base = new Date(state.tenantRenewal.get(renewMatch[1]) ?? '2027-11-17');
      base.setUTCMonth(base.getUTCMonth() + months);
      const renewalAt = base.toISOString().slice(0, 10);
      state.tenantRenewal.set(renewMatch[1], renewalAt);
      state.audit.push({ at: new Date().toISOString(), userId: 'platform-admin', tenantId: renewMatch[1], orgId: '', hostId: 'platform-api',
        role: 'org-admin', tenantAdmin: false, action: 'tenant-renew', resourceId: `tenant ${renewMatch[1]}`, result: 200, detail: { months, renewalAt } });
      return [200, { id: renewMatch[1], renewalAt }];
    }
    const tenantMembersMatch = path.match(/^\/admin\/tenants\/([^/]+)\/members$/);
    if (tenantMembersMatch && req.method === 'GET') {
      const members = state.users.filter(user => user.tenantId === tenantMembersMatch[1])
        .map(({ id, name, status, tenantAdmin, memberships }) => ({ id, name, status, tenantAdmin, memberships }));
      return [200, { tenantId: tenantMembersMatch[1], members }];
    }
    if (path === '/admin/tenants' && req.method === 'POST') {
      const name = String(body.name ?? '').trim();
      demand(name && name.length <= 30, 400, 'INVALID_NAME', '租户名称不能为空且不超过 30 字');
      const id = `tenant-${state.orgs.length + 1}`;
      demand(!state.orgs.some(org => org.tenantId === id), 409, 'TENANT_EXISTS', '租户已存在');
      const org = { id: `org-${id}`, tenantId: id, parentId: null, name };
      state.orgs.push(org);
      return [200, { id, name, orgs: 1, users: 0, defaultOrgId: org.id }];
    }
    // 网关拉起 Host 前取本租户 MCP 连接与凭据（决策：凭据随 Host 下发）。
    if (path === '/admin/mcp' && req.method === 'GET') {
      return [200, org.mcpServersForTenant(url.searchParams.get('tenant'))];
    }
    // 网关按租户取员工目录（交办任务时用生效版本），不把目录写死在网关里。
    if (path === '/admin/employees' && req.method === 'GET') {
      return [200, url.searchParams.get('tenant') ? staff.catalogFor(url.searchParams.get('tenant')) : staff.employees];
    }
    // 登记资源与设备（IAM 目录模式下归属组织为 IAM 组织 ID）
    if (path === '/admin/resources' && req.method === 'POST') {
      for (const row of body.resources ?? []) state.resources = [...state.resources.filter(r => r.id !== row.id), row];
      for (const row of body.devices ?? []) state.devices = [...state.devices.filter(r => r.id !== row.id), row];
      return [200, { resources: state.resources.length, devices: state.devices.length }];
    }
    const match = path.match(/^\/admin\/users\/([^/]+)$/);
    if (match) {
      const user = state.users.find(row => row.id === match[1]);
      demand(user, 404, 'USER_NOT_FOUND', '用户不存在');
      if (body.status) user.status = body.status;
      if (body.memberships) user.memberships = body.memberships;
      return [200, user];
    }
    throw new Fault(404, 'NOT_FOUND', '接口不存在');
  }

  const { principal, dir } = await principalOf(req);
  if (path === '/v1/whoami') return [200, principal];
  // MCP 连接与凭据交给本人 Host（决策 2026-11-17：凭据随 Host 下发，仅限本租户）。
  if (path === '/v1/mcp/servers' && req.method === 'GET') {
    const rows = org.mcpServers(principal);
    audit(principal, 'mcp:servers', null, rows.length);
    return [200, rows];
  }
  // 组织助理（S1 收尾）：路由在 assistants.js。
  if (path.startsWith('/v1/org/assistants')) {
    const body = req.method === 'POST' ? await readJson(req) : {};
    const result = await assistants.route({ path, method: req.method, body, principal, dir, url });
    demand(result, 404, 'NOT_FOUND', '接口不存在');
    if (req.method === 'POST') audit(principal, 'org-assistant', `${req.method} ${path}`, result[0]);
    return result;
  }
  // 数字员工配置与版本（S2）：路由在 employees.js。
  if (path.startsWith('/v1/org/employees')) {
    const body = req.method === 'POST' ? await readJson(req) : {};
    const result = await staff.route({ path, method: req.method, body, principal, dir, url });
    demand(result, 404, 'NOT_FOUND', '接口不存在');
    if (req.method === 'POST') audit(principal, 'employee-config', `${req.method} ${path}`, result[0]);
    return result;
  }
  // 组织治理：路由在 org.js，判定仍走 V1 策略；写操作记企业审计。
  if (path.startsWith('/v1/org')) {
    const body = req.method === 'POST' ? await readJson(req) : {};
    const result = await org.route({ path, method: req.method, body, principal, dir, url });
    demand(result, 404, 'NOT_FOUND', '接口不存在');
    if (req.method === 'POST') audit(principal, 'org', `${req.method} ${path}`, result[0]);
    return result;
  }
  if (path === '/v1/resources' && req.method === 'GET') {
    const rows = visible(dir, principal, state.resources).map(summary);
    audit(principal, 'list', null, rows.length);
    return [200, rows];
  }
  if (path === '/v1/superagent' || path.startsWith('/v1/superagent/')) {
    if (req.method !== 'GET') {
      audit(principal, 'superagent:write', path, 'ACTIVITY_READ_ONLY');
      throw new Fault(405, 'ACTIVITY_READ_ONLY', '活动视图仅支持读取');
    }
    const match = path.match(/^\/v1\/superagent\/activity(?:\/([^/]+))?$/);
    demand(match, 404, 'NOT_FOUND', '接口不存在');
    demand(activity, 503, 'SUPERAGENT_NOT_CONFIGURED', '尚未配置活动数据源');
    const sources = visible(dir, principal, activity.sources);
    const sourceIds = new Set(sources.map(row => row.id));
    // 先授权来源和事件，再投影及计数；详情沿用同一集合，隐藏记录与不存在记录均为 404。
    const events = visible(dir, principal, activity.events).filter(row => sourceIds.has(row.sourceId));
    const selected = match[1] ? events.find(row => row.id === match[1]) : null;
    if (match[1] && !selected) {
      audit(principal, 'superagent:read', match[1], 'RESOURCE_NOT_FOUND');
      throw new Fault(404, 'RESOURCE_NOT_FOUND', '资源不存在或不可见');
    }
    const rows = (selected ? [selected] : events).map(({ id, sourceId, kind, title, trigger }) => ({
      id, sourceId, kind, title, at: trigger.at, actor: trigger.actor.id, human: trigger.human,
      ...(selected ? { text: trigger.text } : {}),
    })).sort((a, b) => b.at.localeCompare(a.at));
    const member = { userId: principal.userId, tenantId: principal.tenantId, orgId: principal.orgId };
    audit(principal, selected ? 'superagent:read' : 'superagent:list', selected?.id ?? null, rows.length);
    return [200, { mode: 'fixture', member, ...(selected ? { event: rows[0] } : {
      summary: { events: events.length, sources: sources.length },
      sources: sources.map(({ id, title, health }) => ({ id, title, health: { state: health.state, detail: health.detail, at: health.at } })),
      events: rows,
    }) }];
  }
  // 设备（Agent 原型）：只读，授权规则与知识资源相同
  if (path === '/v1/devices' && req.method === 'GET') {
    const rows = visible(dir, principal, state.devices);
    audit(principal, 'list-devices', null, rows.length);
    return [200, rows];
  }
  const deviceMatch = path.match(/^\/v1\/devices\/([^/]+)(\/telemetry)?$/);
  if (deviceMatch && req.method === 'GET') {
    const device = state.devices.find(row => row.id === deviceMatch[1]);
    try { authorize(dir, principal, 'read', device); } catch (error) { audit(principal, 'read-device', deviceMatch[1], error.code); throw error; }
    if (!deviceMatch[2]) { audit(principal, 'read-device', device.id, 'allowed'); return [200, device]; }
    const metric = url.searchParams.get('metric') || 'temperature';
    const hours = Math.min(Math.max(Number(url.searchParams.get('hours')) || 24, 1), 168);
    const data = telemetry(device.id, metric, hours);
    demand(data, 400, 'INVALID_METRIC', '指标只能是 temperature、vibration、output');
    audit(principal, 'telemetry', device.id, 'allowed');
    return [200, { ...data, deviceTitle: device.title }];
  }
  // 平台适配层：插件经此调用已有业务系统（万悟、DES）。平台只做凭证、主体、读写范围与审计，
  // 以已验证的用户与组织代为调用；上游按自己的权限判定可见性。
  const upstream = path.match(/^\/v1\/upstream\/([a-z]+)(\/.*)$/);
  if (upstream) {
    const [, system, upstreamPath] = upstream;
    const route = findRoute(system, req.method, upstreamPath);
    const record = result => audit(principal, `upstream:${system}`, `${req.method} ${upstreamPath}`, result);
    if (!route) { record('ROUTE_NOT_ALLOWED'); throw new Fault(404, 'UPSTREAM_ROUTE_NOT_ALLOWED', `${system} ${req.method} ${upstreamPath} 未登记到适配层`); }
    try {
      demand(route.kind === 'read' || principal.delegation?.scope !== 'read', 403, 'DELEGATION_READ_ONLY', '委托任务为只读，不能执行写入');
      demand(route.kind === 'read' || principal.scope !== 'read', 403, 'AGENT_READ_ONLY', '子 Agent 的凭证为只读，不能执行写入');
    } catch (error) { record(error.code); throw error; }
    const base = process.env[UPSTREAMS[system].env.url], token = process.env[UPSTREAMS[system].env.token];
    demand(base && token, 503, 'UPSTREAM_NOT_CONFIGURED', `${system} 未配置`);
    const body = req.method === 'POST' ? await readJson(req, 262144) : undefined;
    let res;
    try {
      res = await fetch(`${base}${upstreamPath}${url.search}`, {
        method: req.method, signal: AbortSignal.timeout(300000),
        headers: { Authorization: `Bearer ${token}`, 'x-user-id': principal.userId, 'x-org-id': principal.orgId, 'x-tenant-id': principal.tenantId,
          ...(principal.delegation ? { 'x-wanwu-delegation': principal.delegation.task } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) { record('UPSTREAM_UNAVAILABLE'); throw new Fault(502, 'UPSTREAM_UNAVAILABLE', `${system} 不可达：${error.cause?.code || error.message}`); }
    const text = await res.text();
    let payload;
    if (route.sse && /event-stream/.test(res.headers.get('content-type') ?? '')) payload = { events: parseSse(text) };
    else { try { payload = JSON.parse(text); } catch { record(`UPSTREAM_${res.status}`); throw new Fault(502, 'UPSTREAM_BAD_RESPONSE', `${system} 返回的不是 JSON`); } }
    record(res.ok ? (payload?.code && payload.code !== 0 ? `code ${payload.code}` : 'ok') : `HTTP ${res.status}`);
    // 上游鉴权失败（服务凭据或用户无效）不透传细节给插件
    demand(res.status !== 401, 502, 'UPSTREAM_AUTH', `${system} 拒绝了平台的调用`);
    return [res.ok ? 200 : res.status, redact(payload, route.redact)];
  }

  const match = path.match(/^\/v1\/resources\/([^/]+)$/);
  demand(match, 404, 'NOT_FOUND', '接口不存在');
  const resource = state.resources.find(row => row.id === match[1]);
  const action = req.method === 'GET' ? 'read' : 'write';
  try {
    // 委托凭证按任务声明的范围收窄，不超过用户本人权限；只读任务不能写。
    demand(action === 'read' || principal.delegation?.scope !== 'read', 403, 'DELEGATION_READ_ONLY', '委托任务为只读，不能执行写入');
    // 子 Agent 的凭证只读（Agent 原型）
    demand(action === 'read' || principal.scope !== 'read', 403, 'AGENT_READ_ONLY', '子 Agent 的凭证为只读，不能执行写入');
    authorize(dir, principal, action, resource);
  } catch (error) {
    audit(principal, action, match[1], error.code); throw error;
  }
  audit(principal, action, resource.id, 'allowed');
  if (action === 'read') return [200, { ...summary(resource), content: resource.content }];
  const body = await readJson(req);
  // 只接受正文；归属、范围、授权字段即使传来也忽略，避免借写入改归属。
  demand(typeof body.content === 'string' && body.content.length <= 4000, 400, 'INVALID_CONTENT', '正文无效');
  resource.content = body.content;
  return [200, summary(resource)];
}, { port: Number(process.env.ENTERPRISE_PORT || 0), host: process.env.BIND_HOST || '127.0.0.1' });

announce('ENTERPRISE_READY', { port: server.address().port, pid: process.pid });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
