// 企业网关进程（V2/V5）：认证用户、为每个用户拉起独立 DSH Host、签发短时调用凭证。
// 网关是唯一持有签名密钥的进程；用户 Host 只拿到自己的 hostSecret。
//
// 环境变量：GATEWAY_SIGNING_KEY、ENTERPRISE_URL、ENTERPRISE_ADMIN_KEY、CREDENTIAL_TTL（秒，默认 60）、
//          GATEWAY_PORT（默认 0）、BIND_HOST（默认 127.0.0.1）、GATEWAY_INTERNAL_URL（Host 回连网关的地址）。
//   本机拉起（V2/V3）：LAB_HOME（各用户 DSH_HOME 的父目录）、HOST_FLAVOR（slim|web）、
//          EXTRA_BUNDLES（JSON：{包名: 目录}，V3 装入第三方插件用）。
//   租户运行区（V5）：TENANT_SCHEDULERS（JSON：{租户ID: 调度器 URL}）、SCHEDULER_KEY。
//   FIXTURE_LOAD_USERS：V7 追加的压测用户数，须与企业服务一致。
//   TASK_MAX_SECONDS：离线任务最长运行时间（默认 300），到点强制回收 Host。
//   TENANT_EGRESS（V8）：JSON {租户ID: {proxy: "主机:端口", key: 与该租户出口代理共享的密钥}}；
//     配置后该租户的 Host 经出口代理访问外部，平台服务（网关、企业服务）直连。
//   Agent 原型（设置 MODEL_GATEWAY_URL 时启用）：
//     MODEL_GATEWAY_URL、MODEL_AUTH_KEY（模型网关核验 Host 模型凭证）、MODEL_ADMIN_KEY（读用量）；
//     PLUGINS_URL、PLATFORM_KEY（插件平台）、REGISTRY_KEY（派生按租户×角色的仓库入口令牌）；
//     PUBLIC_URL（浏览器访问网关的地址）；PORTAL_FILE（门户页面）。
// 身份对接（V12，可选）：IDENTITY_URL、IDENTITY_KEY。设置后登录改由身份对接进程完成（客户 LDAP/AD 账号密码、OIDC 跳转），
//     会话中的身份与组织来自万悟 IAM；合成目录登录（/login）关闭。
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fault, demand } from '../enterprise/policy.js';
import { issue, safeEqual } from '../enterprise/credential.js';
import { announce, call, readJson, serve } from '../enterprise/http.js';
import { directoryFixture } from '../enterprise/fixture.js';
import { forward, forwardUpgrade } from '../platform/proxy.js';
import { registryToken } from '../platform/tokens.js';
import { localProvider, remoteProvider } from './providers.js';
import { employeeService } from './employees.js';
import { createAutomationService } from './automation.js';
import { createScenarioService } from './scenario.js';

const env = process.env;
for (const key of ['GATEWAY_SIGNING_KEY', 'ENTERPRISE_URL', 'ENTERPRISE_ADMIN_KEY']) {
  if (!env[key]) throw new Error(`缺少 ${key}`);
}
const ttlSeconds = Number(env.CREDENTIAL_TTL || 60);
const taskMaxSeconds = Number(env.TASK_MAX_SECONDS || 300);
const egress = env.TENANT_EGRESS ? JSON.parse(env.TENANT_EGRESS) : {};
const egressPolicies = new Map(); // 租户ID → { allow: [{ host, ports }], updatedBy, updatedAt }；默认空，即全部拒绝
const agentMode = Boolean(env.MODEL_GATEWAY_URL);
const webMode = agentMode || env.HOST_FLAVOR === 'web' || env.HOST_FLAVOR === 'agent';
const provider = env.TENANT_SCHEDULERS
  ? remoteProvider({ schedulers: JSON.parse(env.TENANT_SCHEDULERS), key: env.SCHEDULER_KEY })
  : localProvider({ labHome: env.LAB_HOME, flavor: env.HOST_FLAVOR || 'slim',
    extraBundles: env.EXTRA_BUNDLES ? JSON.parse(env.EXTRA_BUNDLES) : undefined });
if (!env.TENANT_SCHEDULERS && !env.LAB_HOME) throw new Error('缺少 LAB_HOME 或 TENANT_SCHEDULERS');
// 登录用夹具代替企业 SSO；授权仍由企业服务按实时目录判定。
// 目录以企业服务为准：启动拉一次，之后定时刷新。企业服务不可达时退回合成目录，保证本机演示可用。
const fixtureDirectory = directoryFixture({ loadUsers: Number(env.FIXTURE_LOAD_USERS || 0) });
const directory = { users: fixtureDirectory.users, orgs: fixtureDirectory.orgs, employees: null };
// MCP 连接按租户缓存：目录刷新时预取，拉起 Host 时同步读取，避免把异步等待带进启动路径。
const mcpByTenant = new Map();
const tenantStatus = new Map(); // tenantId → 'active' | 'disabled'（平台管理员维护，停用后登录被拒）
const tenantLimits = new Map(); // tenantId → { members, tokensPerMonth, renewalAt }
async function refreshDirectory() {
  try {
    const response = await call(`${env.ENTERPRISE_URL}/admin/users`, { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } });
    if (response.status === 200 && Array.isArray(response.body.users)) {
      directory.users = response.body.users;
      directory.orgs = Array.isArray(response.body.orgs) ? response.body.orgs : directory.orgs;
    }
    // 租户状态（平台管理员可停用/启用）：停用租户不能再登录，已登录会话也拒绝。
    const tenantsInfo = await call(`${env.ENTERPRISE_URL}/admin/tenants`, { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } });
    if (tenantsInfo.status === 200 && Array.isArray(tenantsInfo.body)) {
      for (const row of tenantsInfo.body) {
        tenantStatus.set(row.id, row.status ?? 'active');
        if (row.quota) tenantLimits.set(row.id, { ...row.quota, renewalAt: row.renewalAt });
      }
    }
    // 员工目录同样以企业服务为准（生效版本与授权在治理侧维护）。
    const staff = await call(`${env.ENTERPRISE_URL}/admin/employees`, { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } });
    if (staff.status === 200 && Array.isArray(staff.body)) directory.employees = staff.body;
    // 各租户的 MCP 连接与凭据（决策：凭据随 Host 下发），只留在网关内存。
    const tenants = [...new Set(directory.users.map(user => user.tenantId))];
    await Promise.all(tenants.map(async tenant => {
      const response = await call(`${env.ENTERPRISE_URL}/admin/mcp?tenant=${encodeURIComponent(tenant)}`,
        { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } }).catch(() => null);
      if (response?.status === 200 && Array.isArray(response.body)) mcpByTenant.set(tenant, response.body);
    }));
  } catch {}
}
await refreshDirectory();
setInterval(refreshDirectory, 2000).unref();

const sessions = new Map();   // token → { userId, tenantId, orgId }
const hosts = new Map();      // userId → host record
const hostById = new Map();   // hostId → host record（含离线任务的 Host）
const tasks = new Map();      // taskId → 离线任务
let origin;

// 会话令牌：API 用 Authorization 头，浏览器用 HttpOnly Cookie（门户与 /dsh/）。
const tokenOf = req => req.headers.authorization?.replace(/^Bearer /, '') ?? /(?:^|;\s*)wanwu_session=([0-9a-f]+)/.exec(req.headers.cookie ?? '')?.[1];
const sessionOf = req => {
  const session = sessions.get(tokenOf(req));
  demand(session, 401, 'UNAUTHENTICATED', '请先登录');
  demand(tenantStatus.get(session.tenantId) !== 'disabled', 401, 'TENANT_DISABLED', '该租户已停用，请联系平台管理员');
  return session;
};
// 身份对接模式下用户档案来自 IAM（登录与切换组织时刷新），否则取合成目录
const userOf = session => session.profile ?? directory.users.find(row => row.id === session.userId);
const identityMode = Boolean(env.IDENTITY_URL);
async function identityCall(path, body) {
  const res = await fetch(`${env.IDENTITY_URL}${path}`, { method: body ? 'POST' : 'GET',
    headers: { 'x-identity-key': env.IDENTITY_KEY, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Fault(res.status, json.code ?? 'IDENTITY_ERROR', json.message ?? '身份对接失败');
  return json;
}
// IAM 档案 → 会话；当前组织取请求指定的（须是成员），否则取第一个
const asProfile = p => ({ id: p.userId, name: p.name, tenantAdmin: p.tenantAdmin, memberships: p.memberships });
function openSession(profile, orgId) {
  demand(profile.tenantId && profile.memberships.length, 403, 'NO_ORG', '账号不属于任何组织');
  const org = orgId ? profile.memberships.find(m => m.orgId === orgId) : profile.memberships[0];
  demand(org, 403, 'NOT_A_MEMBER', '不属于该组织');
  const token = randomBytes(32).toString('hex');
  sessions.set(token, { userId: profile.userId, tenantId: profile.tenantId, orgId: org.orgId, profile: asProfile(profile) });
  return token;
}
const sessionCookie = token => `wanwu_session=${token}; Path=/; HttpOnly; SameSite=Lax`;
// 插件按角色启用：用户在当前组织中的角色决定市场与仓库入口
const roleOf = session => userOf(session)?.memberships.find(m => m.orgId === session.orgId)?.role ?? 'viewer';

async function retire(record, reason) {
  if (record.retired) return;
  record.retired = reason;
  hostById.delete(record.hostId);
  if (hosts.get(record.userId) === record) hosts.delete(record.userId);
  // 立即作废该 Host 已领取但未过期的凭证。
  await call(`${env.ENTERPRISE_URL}/admin/revoke-host`, {
    method: 'POST', headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY }, body: { hostId: record.hostId },
  }).catch(() => {});
}

// 按租户取 MCP 连接与凭据（读缓存，刷新见 refreshDirectory）；网关不落盘。
function mcpFor(tenantId) {
  const rows = mcpByTenant.get(tenantId) ?? [];
  const extraEnv = {};
  rows.forEach((row, index) => { if (row.credential) extraEnv[`WANWU_MCP_TOKEN_${index}`] = row.credential; });
  return { servers: rows.map(({ id, serverName, endpoint }) => ({ id, serverName, endpoint })), env: extraEnv };
}

// 固定拉起时的上下文：切组织后旧 Host 在被回收前也只能领到旧组织的凭证。
function launch(session, extra = {}) {
  const mcp = mcpFor(session.tenantId);
  const record = { hostId: randomUUID(), secret: randomBytes(32).toString('hex'), egressSecret: randomBytes(24).toString('hex'),
    modelSecret: randomBytes(24).toString('hex'), userId: session.userId, session: { ...session }, ...extra };
  const gatewayUrl = env.GATEWAY_INTERNAL_URL || origin;
  const proxy = egress[session.tenantId];
  const platformHosts = [gatewayUrl, env.ENTERPRISE_URL, ...(agentMode ? [env.MODEL_GATEWAY_URL, env.PLUGINS_URL] : [])].map(url => new URL(url).hostname);
  const host = provider.start(record, {
    WANWU_GATEWAY_URL: gatewayUrl, WANWU_ENTERPRISE_URL: env.ENTERPRISE_URL, WANWU_COST_URL: env.COST_URL || '',
    ...(mcp.servers.length ? { WANWU_MCP_SERVERS: JSON.stringify(mcp.servers), ...mcp.env } : {}),
    WANWU_HOST_SECRET: record.secret, WANWU_HOST_ID: record.hostId,
    ...(webMode ? { WANWU_PUBLIC_URL: `${env.PUBLIC_URL || origin}/dsh/` } : {}),
    // 每个 Host 一份出口凭证，代理据此按用户审计；Host 回收即失效。
    ...(proxy ? {
      HTTP_PROXY: `http://${record.hostId}:${record.egressSecret}@${proxy.proxy}`,
      HTTPS_PROXY: `http://${record.hostId}:${record.egressSecret}@${proxy.proxy}`,
      NO_PROXY: platformHosts.join(','),
    } : {}),
    // Agent 原型：模型请求经平台模型网关（Host 只有本 Host 的模型凭证）；插件来自本租户的市场索引与仓库入口
    ...(agentMode ? {
      DEEPSEEK_API_KEY: `${record.hostId}.${record.modelSecret}`,
      DEEPSEEK_BASE_URL: `${env.MODEL_GATEWAY_URL}/anthropic`,
      WANWU_MARKET_INDEX: `${env.PLUGINS_URL}/index/${session.tenantId}/${roleOf(session)}.json`,
      WANWU_PLUGIN_REGISTRY: `${env.PLUGINS_URL}/registry/${session.tenantId}/${roleOf(session)}/`,
      WANWU_REGISTRY_TOKEN: registryToken(env.REGISTRY_KEY, session.tenantId, roleOf(session)),
      WANWU_REGISTER_TOOLS: '0',
    } : {}),
  });
  record.kill = host.kill;
  record.ready = host.ready.then(info => Object.assign(record, info));
  record.ready.catch(() => retire(record, 'boot-failed'));
  host.onExit(() => retire(record, 'exited'));
  hostById.set(record.hostId, record);
  return record;
}

function ensureHost(session) {
  const existing = hosts.get(session.userId);
  if (existing) return existing.ready;
  const record = launch(session);
  hosts.set(session.userId, record);
  return record.ready;
}

// 离线任务：由平台到点拉起专用 Host（独立 DSH_HOME，与用户在线时的 Host 互不影响），
// 以创建任务时的用户与组织执行，凭证带任务范围；结束、超时或取消即回收。
// 这里任务内容是工具调用序列，代替"按提示词运行一次 Agent"。
async function runTask(task) {
  task.status = 'running';
  task.startedAt = new Date().toISOString();
  const deadline = Date.now() + task.maxSeconds * 1000;
  const record = launch({ userId: task.userId, tenantId: task.tenantId, orgId: task.orgId }, {
    homeName: `${task.userId}.task-${task.taskId.slice(0, 8)}`,
    delegation: { taskId: task.taskId, scope: task.scope, deadline },
  });
  task.record = record;
  const end = (status, error) => {
    if (task.status !== 'running') return;
    Object.assign(task, { status, finishedAt: new Date().toISOString() }, error ? { error } : {});
  };
  const timer = setTimeout(async () => {
    end('timeout', '超过最长运行时间');
    await retire(record, 'task-timeout');
    record.kill('SIGKILL');
  }, deadline - Date.now());
  try {
    await record.ready;
    if (task.prompt) {
      // 真实 Agent：以 headless 档位在该用户的 uid 下运行一次，模型请求与企业调用都带委托身份
      const run = await provider.run(record, task.prompt, task.maxSeconds * 1000);
      task.results.push({ name: 'agent', value: { final: run.final, toolCalls: run.events.filter(e => e.type === 'tool_call').map(e => e.tool) } });
      if (run.exitCode !== 0 || !run.final) task.results.at(-1).error = run.stderr.slice(-300) || 'Agent 未给出结果';
    }
    for (const step of task.steps) {
      if (task.status !== 'running') break;
      const { body } = await provider.request(record, '/invoke', step);
      const result = body.result ?? {};
      task.results.push(result.isError ? { name: step.name, error: result.error?.message ?? body.message } : { name: step.name, value: result.value });
    }
    end(task.results.some(row => row.error) ? 'failed' : 'succeeded');
  } catch (error) {
    end('failed', error.message);
  } finally {
    clearTimeout(timer);
    // 先登记回收（作废凭证）再停进程。
    await retire(record, `task-${task.status}`);
    await record.kill('SIGTERM');
  }
}
setInterval(() => {
  for (const task of tasks.values()) if (task.status === 'scheduled' && task.runAt <= Date.now()) runTask(task);
}, 250).unref();

const HOST_PATTERN = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/;
const CIDR_PATTERN = /^\d{1,3}(\.\d{1,3}){3}\/(8|9|[12]\d|3[0-2])$/;
// 白名单粒度：域名（可带 *. 前缀）或 IPv4 网段（不宽于 /8），必须列出端口。
const validAllow = list => Array.isArray(list) && list.length <= 100 && list.every(entry =>
  typeof entry?.host === 'string' && (HOST_PATTERN.test(entry.host) || CIDR_PATTERN.test(entry.host)) &&
  Array.isArray(entry.ports) && entry.ports.length >= 1 && entry.ports.every(port => Number.isInteger(port) && port > 0 && port < 65536));

const taskView = ({ record, ...task }) => ({ ...task, hostId: record?.hostId, hostRetired: record?.retired ?? null });
const employees = employeeService({ home: env.LAB_HOME ? `${env.LAB_HOME}-employee-work` : '/app/.data/employee-work',
  launch, provider, retire, toHost, maxSeconds: Number(env.TASK_MAX_SECONDS || 300),
  // 目录由 refreshDirectory 从企业服务同步；未同步前用内置兜底目录。
  catalog: () => directory.employees ?? null });
// 自主任务：定时与记录变更触发，执行身份是规则负责人，复用 V14 的只读委托链路。
const automations = createAutomationService({
  home: env.LAB_HOME ? `${env.LAB_HOME}-automation` : '/app/.data/automation',
  async startTask(actor, employeeId, draft) {
    const [status, thread] = await employees.route(actor, '/api/employees/threads', { employeeId });
    demand(status === 200, status, thread.code, thread.message);
    // 交办是异步的：202 表示已受理、后台拉起委托 Host，和 200 一样都算成功。
    const [created, task] = await employees.route(actor, `/api/employees/threads/${thread.id}/tasks`, draft);
    demand([200, 202].includes(created), created, task.code, task.message);
    return task;
  },
});

// 个人自动化与场景任务（B 切片）。个人自动化的执行复用离线任务的 headless Agent；
// 未配置模型网关时只记触发，不假装执行。
const scenario = createScenarioService({
  home: env.LAB_HOME ? `${env.LAB_HOME}-scenario` : '/app/.data/scenario',
  async startPromptTask(actor, prompt) {
    if (!agentMode) return null;
    const task = { taskId: randomUUID(), userId: actor.userId, tenantId: actor.tenantId, orgId: actor.orgId,
      steps: [], prompt, scope: 'read', maxSeconds: taskMaxSeconds, runAt: Date.now(), status: 'scheduled', results: [] };
    tasks.set(task.taskId, task);
    void runTask(task);
    return task.taskId;
  },
});

function ownTask(session, taskId) {
  const task = tasks.get(taskId);
  demand(task && task.userId === session.userId, 404, 'TASK_NOT_FOUND', '任务不存在');
  return task;
}

async function toHost(session, path, body) {
  try {
    return await provider.request(await ensureHost(session), path, body);
  } catch (error) {
    // Host 在请求转发前已退出（空闲回收或崩溃），请求未执行，按当前会话重新拉起后重试一次。
    if (error.code !== 'HOST_GONE') throw error;
    return provider.request(await ensureHost(session), path, body);
  }
}

// ---------- Agent 原型：门户与平台服务 ----------
const platformCall = (path, init = {}) => call(`${env.PLUGINS_URL}${path}`, { ...init, headers: { 'x-platform-key': env.PLATFORM_KEY } });
const usageOf = query => call(`${env.MODEL_GATEWAY_URL}/usage${query}`, { headers: { 'x-admin-key': env.MODEL_ADMIN_KEY } });
const requirePlatformAdmin = session => demand(userOf(session)?.platformAdmin, 403, 'PLATFORM_ADMIN_ONLY', '需要平台管理员');
const requireRole = (session, role) => demand(userOf(session)?.[role], 403, 'ROLE_REQUIRED',
  role === 'platformAdmin' ? '需要平台管理员' : '需要租户管理员');
const hasRuntime = session => Boolean(env.LAB_HOME || JSON.parse(env.TENANT_SCHEDULERS || '{}')[session.tenantId]);
const redirect = (res, location) => { res.writeHead(303, { Location: location, 'Cache-Control': 'no-store' }); res.end(); return true; };

// 浏览器入口：门户页、/agent（拉起本人 Host 并用一次性进程令牌登录 DSH Web）、/dsh/*（转发到本人的 DSH Web）
async function rawRoute(req, res, url) {
  if (req.method === 'GET' && (url.pathname === '/workbench' || url.pathname.startsWith('/workbench/'))) {
    const root = resolve(fileURLToPath(new URL('../workbench/dist/', import.meta.url)));
    const file = resolve(root, decodeURIComponent(url.pathname.replace(/^\/workbench\/?/, '')) || 'index.html');
    demand(file.startsWith(`${root}/`), 400, 'INVALID_PATH', '路径无效');
    demand(existsSync(file), 404, 'WORKBENCH_NOT_BUILT', '请先在 lab/workbench 中执行 npm ci 和 npm run build');
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file)); return true;
  }
  if (!webMode) return false;
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/portal') && env.PORTAL_FILE) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(env.PORTAL_FILE));
    return true;
  }
  if (url.pathname !== '/agent' && !url.pathname.startsWith('/dsh/')) return false;
  const session = sessions.get(tokenOf(req));
  if (!session || !hasRuntime(session)) return redirect(res, env.PORTAL_FILE ? '/' : '/workbench/');
  if (url.pathname === '/agent') {
    const record = await ensureHost(session);
    return redirect(res, `/dsh/?token=${record.webToken}`);
  }
  const record = await ensureHost(session);
  forward(req, res, provider.webTarget(record, req.url.slice('/dsh'.length)));
  return true;
}

const server = await serve('gateway', async (req, url) => {
  const path = url.pathname;
  // 演示登录页的账号列表（代替企业 SSO 的账号选择）
  if (path === '/login-options' && req.method === 'GET') {
    return [200, directory.users.filter(user => !user.id.startsWith('load-')).map(user => ({
      id: user.id, name: user.name, tenantId: user.tenantId, platformAdmin: Boolean(user.platformAdmin), tenantAdmin: Boolean(user.tenantAdmin),
      memberships: user.memberships.map(m => ({ ...m, orgName: directory.orgs.find(org => org.id === m.orgId)?.name ?? m.orgId })),
    }))];
  }
  if (identityMode && path === '/login/password' && req.method === 'POST') {
    const { tenant, username, password, orgId } = await readJson(req);
    const token = openSession(await identityCall(`/tenants/${encodeURIComponent(tenant)}/login/password`, { username, password }), orgId);
    return [200, { token }, { 'Set-Cookie': sessionCookie(token) }];
  }
  // 客户 OIDC 登录：跳到客户身份提供方，回调后建会话
  if (identityMode && path === '/login/sso' && req.method === 'GET') {
    const tenant = url.searchParams.get('tenant'), source = url.searchParams.get('source') ?? 'sso';
    const { url: location } = await identityCall(`/tenants/${encodeURIComponent(tenant)}/sources/${encodeURIComponent(source)}/login`,
      { redirectUri: `${env.PUBLIC_URL || origin}/login/sso/callback` });
    return [303, {}, { Location: location }];
  }
  if (identityMode && path === '/login/sso/callback' && req.method === 'GET') {
    const token = openSession(await identityCall('/login/finish', { state: url.searchParams.get('state'), code: url.searchParams.get('code') }));
    return [303, {}, { Location: '/', 'Set-Cookie': sessionCookie(token) }];
  }
  if (path === '/login' && req.method === 'POST') {
    demand(!identityMode, 404, 'NOT_FOUND', '已启用企业身份登录');
    const { userId, orgId } = await readJson(req);
    const user = directory.users.find(row => row.id === userId);
    demand(user && user.memberships.some(row => row.orgId === orgId), 401, 'LOGIN_FAILED', '用户或组织无效');
    demand(tenantStatus.get(user.tenantId) !== 'disabled', 403, 'TENANT_DISABLED', '该租户已停用，请联系平台管理员');
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { userId, tenantId: user.tenantId, orgId });
    return [200, { token }, { 'Set-Cookie': `wanwu_session=${token}; Path=/; HttpOnly; SameSite=Lax` }];
  }
  if (path === '/internal/credential' && req.method === 'POST') {
    const record = hostById.get(req.headers['x-wanwu-host-id']);
    demand(record && !record.retired && safeEqual(req.headers['x-wanwu-host-secret'], record.secret),
      401, 'HOST_UNKNOWN', 'Host 身份无效');
    const { userId, tenantId, orgId } = record.session;
    let ttl = ttlSeconds, dlg;
    // 子 Agent 的调用由 Host 运行时标记为只读范围；凭证本身带 scp: read，企业服务据此拒绝写入
    const scp = req.headers['x-wanwu-agent-scope'] === 'read' ? 'read' : undefined;
    if (record.delegation) {
      // 委托凭证：有效期不超过任务截止时间，并带任务范围供企业服务收窄。
      const left = Math.floor((record.delegation.deadline - Date.now()) / 1000);
      demand(left > 0, 401, 'TASK_EXPIRED', '委托任务已到截止时间');
      ttl = Math.min(ttl, left);
      dlg = { task: record.delegation.taskId, scope: record.delegation.scope };
    }
    const token = issue(env.GATEWAY_SIGNING_KEY,
      { sub: userId, tid: tenantId, oid: orgId, aud: 'wanwu-enterprise', hid: record.hostId, dlg, scp, ttlSeconds: ttl });
    return [200, { token, exp: Math.floor(Date.now() / 1000) + ttl }];
  }
  if (path === '/internal/model-auth' && req.method === 'POST') {
    demand(agentMode && safeEqual(req.headers['x-model-key'], env.MODEL_AUTH_KEY), 403, 'MODEL_AUTH_DENIED', '模型网关密钥错误');
    const { hostId, secret } = await readJson(req);
    const record = hostById.get(hostId);
    demand(record && !record.retired && safeEqual(secret, record.modelSecret), 401, 'MODEL_CREDENTIAL', '模型凭证无效');
    const { userId, tenantId, orgId } = record.session;
    return [200, { userId, tenantId, orgId, hostId, quotaTokensPerMonth: tenantLimits.get(tenantId)?.tokensPerMonth ?? null,
      ...(record.delegation ? { delegation: { task: record.delegation.taskId } } : {}) }];
  }
  if (path === '/internal/egress-auth' && req.method === 'POST') {
    const { hostId, secret } = await readJson(req);
    const record = hostById.get(hostId);
    // 代理密钥按租户区分：一个租户的代理核验不了其他租户的 Host。
    demand(record && !record.retired && safeEqual(secret, record.egressSecret) &&
      safeEqual(req.headers['x-egress-key'], egress[record.session.tenantId]?.key), 401, 'EGRESS_UNKNOWN', '出口凭证无效');
    const { userId, tenantId } = record.session;
    return [200, { userId, tenantId, hostId, allow: egressPolicies.get(tenantId)?.allow ?? [] }];
  }
  // Host 内的只读员工咨询工具（@ 提及 → 向员工提问）：只认本 Host 的 hostSecret，
  // 员工可见性由网关按该 Host 固定的会话主体判定；不创建任务。
  if (path === '/internal/employee-ask' && req.method === 'POST') {
    const record = hostById.get(req.headers['x-wanwu-host-id']);
    demand(record && !record.retired && safeEqual(req.headers['x-wanwu-host-secret'], record.secret),
      401, 'HOST_UNKNOWN', 'Host 身份无效');
    return [200, await employees.ask(record.session, await readJson(req, 64 * 1024))];
  }
  if (path === '/admin/crash-host' && req.method === 'POST') {
    demand(safeEqual(req.headers['x-admin-key'], env.ENTERPRISE_ADMIN_KEY), 403, 'ADMIN_DENIED', '管理密钥错误');
    const record = hosts.get((await readJson(req)).userId);
    demand(record, 404, 'HOST_NOT_FOUND', 'Host 不存在');
    await record.kill('SIGKILL');
    await retire(record, 'crashed');
    return [200, { ok: true }];
  }

  if (path === '/internal/domain-event' && req.method === 'POST') {
    demand(safeEqual(req.headers['x-admin-key'], env.ENTERPRISE_ADMIN_KEY), 403, 'ADMIN_DENIED', '事件密钥错误');
    const event = await readJson(req);
    const matchedEmployees = automations.handleEvent(event);
    const matchedPersonal = scenario.handleRecordEvent(event);
    return [200, { matched: matchedEmployees + matchedPersonal }];
  }
  const session = sessionOf(req);
  // 个人自动化与场景任务（B 切片）。
  if (path === '/api/automations' || path.startsWith('/api/automations/') || path === '/api/scenario-tasks' || path.startsWith('/api/scenario-tasks/')) {
    // 角色与租户管理员标记来自当前目录，不信任会话快照里的历史值。
    const actor = { ...session, role: roleOf(session), tenantAdmin: Boolean(userOf(session)?.tenantAdmin) };
    return scenario.route(actor, path, req.method, ['POST', 'DELETE'].includes(req.method) ? await readJson(req) : {}, url);
  }
  // 自主任务（S4）：规则与运行记录；记录变更事件由业务域经管理密钥推来。
  if (path.startsWith('/api/org/automations')) {
    const result = await automations.route(session, path, req.method, req.method === 'POST' || req.method === 'DELETE' ? await readJson(req) : {});
    return result;
  }
  if (path.startsWith('/api/employees/')) {
    demand(hasRuntime(session), 403, 'NO_RUNTIME', '当前账号没有可用的租户运行区');
    const readable = path === '/api/employees/state' || /^\/api\/employees\/tasks\/[\w-]+(?:\/artifacts\/[\w-]+)?$/.test(path);
    demand(req.method === (readable ? 'GET' : 'POST'), 405, 'METHOD', '请求方法不支持');
    // 任务控制与结果访问同样服从实时停用/调岗；登录快照不能继续授予旧组织的任务权限。
    const actor = await call(`${env.ENTERPRISE_URL}/v1/whoami`, { headers: { authorization: `Bearer ${issue(env.GATEWAY_SIGNING_KEY,
      { sub: session.userId, tid: session.tenantId, oid: session.orgId, hid: 'employee-api', aud: 'wanwu-enterprise', ttlSeconds: 10 })}` } });
    demand(actor.status === 200, actor.status, actor.body.code, actor.body.message);
    return employees.route(session, path, req.method === 'POST' ? await readJson(req, 2 * 1024 * 1024) : {});
  }
  async function platformSettings() {
    const pluginsSettings = env.PLUGINS_URL ? await platformCall('/api/settings').catch(() => null) : null;
    const modelSettings = agentMode ? await call(`${env.MODEL_GATEWAY_URL}/config`, {
      headers: { 'x-admin-key': env.MODEL_ADMIN_KEY } }).catch(() => null) : null;
    return {
      gateway: { publicUrl: env.PUBLIC_URL || origin, hostFlavor: env.HOST_FLAVOR || 'slim', agentMode,
        enterpriseUrl: env.ENTERPRISE_URL },
      model: modelSettings?.status === 200 ? modelSettings.body : null,
      plugins: pluginsSettings?.status === 200 ? pluginsSettings.body : null,
      billing: { pricePer1kTokens: Number(env.BILLING_PRICE_PER_1K || 0.002) },
    };
  }
  // 平台管理（P 切片）：租户、插件审核与分发、平台用量与审计。平台管理员只看管理面，
  // 不自动获得客户租户业务数据权限；插件平台未配置时明确 503。
  if (path === '/api/platform' || path.startsWith('/api/platform/')) {
    requirePlatformAdmin(session);
    const platformPlugins = async (pathname, init) => {
      demand(env.PLUGINS_URL, 503, 'PLUGINS_NOT_CONFIGURED', '插件平台未配置');
      const { status, body } = await platformCall(pathname, init);
      return [status, body];
    };
    const rest = path.slice('/api/platform'.length);
    if (rest === '/tenants' && req.method === 'GET') {
      const response = await call(`${env.ENTERPRISE_URL}/admin/tenants`, { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } });
      return [response.status, response.body];
    }
    if (rest === '/tenants' && req.method === 'POST') {
      const response = await call(`${env.ENTERPRISE_URL}/admin/tenants`, { method: 'POST',
        headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY }, body: await readJson(req) });
      return [response.status, response.body];
    }
    const memberMatch = rest.match(/^\/tenants\/([^/]+)\/members$/);
    if (memberMatch && req.method === 'GET') {
      const response = await call(`${env.ENTERPRISE_URL}/admin/tenants/${encodeURIComponent(memberMatch[1])}/members`,
        { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } });
      return [response.status, response.body];
    }
    const statusMatch = rest.match(/^\/tenants\/([^/]+)\/status$/);
    if (statusMatch && req.method === 'POST') {
      const response = await call(`${env.ENTERPRISE_URL}/admin/tenants/${encodeURIComponent(statusMatch[1])}/status`,
        { method: 'POST', headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY }, body: await readJson(req) });
      if (response.status === 200) tenantStatus.set(statusMatch[1], response.body.status);
      return [response.status, response.body];
    }
    if (rest === '/settings' && req.method === 'GET') return [200, await platformSettings()];
    if (rest === '/settings' && req.method === 'POST') {
      // 运行期修改：模型上游与私有仓库地址支持热更新（进程内生效）；其余配置仍由部署环境变量决定。
      const body = await readJson(req);
      if (body.modelUpstream) {
        demand(agentMode, 409, 'MODEL_DISABLED', '未启用模型网关，无法修改上游');
        const response = await call(`${env.MODEL_GATEWAY_URL}/config`, { method: 'POST',
          headers: { 'x-admin-key': env.MODEL_ADMIN_KEY }, body: { upstream: body.modelUpstream } });
        demand(response.status === 200, response.status, response.body.code, response.body.message);
      }
      if (body.registryUrl) {
        demand(env.PLUGINS_URL, 409, 'PLUGINS_DISABLED', '未启用插件平台，无法修改仓库地址');
        const response = await platformCall('/api/settings', { method: 'POST', body: { registryUrl: body.registryUrl } });
        demand(response.status === 200, response.status, response.body.code, response.body.message);
      }
      return [200, await platformSettings()];
    }
    if (rest === '/metrics' && req.method === 'GET') {
      const hostList = [...hosts.values()];
      return [200, {
        uptimeSeconds: Math.round(process.uptime()),
        memoryBytes: process.memoryUsage().rss,
        sessions: sessions.size,
        hosts: { total: hostList.length, online: hostList.filter(record => !record.retired && record.child?.exitCode === null).length },
        tasks: { scheduled: [...tasks.values()].filter(task => task.status === 'scheduled').length,
          running: [...tasks.values()].filter(task => task.status === 'running').length },
        tenants: { total: tenantStatus.size, disabled: [...tenantStatus.values()].filter(status => status === 'disabled').length },
      }];
    }
    if (rest === '/health' && req.method === 'GET') {
      const started = Date.now();
      const check = async (name, fn) => {
        const at = Date.now();
        try { const ok = await fn(); return { name, ok: Boolean(ok), latencyMs: Date.now() - at }; }
        catch (error) { return { name, ok: false, latencyMs: Date.now() - at, error: error.message }; }
      };
      const checks = await Promise.all([
        check('enterprise', async () => (await call(`${env.ENTERPRISE_URL}/admin/users`, { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } })).status === 200),
        check('model', async () => agentMode && (await call(`${env.MODEL_GATEWAY_URL}/config`, { headers: { 'x-admin-key': env.MODEL_ADMIN_KEY } })).status === 200),
        check('plugins', async () => Boolean(env.PLUGINS_URL) && (await platformCall('/api/settings')).status === 200),
        check('gateway', async () => true),
      ]);
      return [200, { at: new Date().toISOString(), latencyMs: Date.now() - started, checks, ok: checks.every(row => row.ok) }];
    }
    const quotaMatch = rest.match(/^\/tenants\/([^/]+)\/quota$/);
    if (quotaMatch && req.method === 'POST') {
      const response = await call(`${env.ENTERPRISE_URL}/admin/tenants/${encodeURIComponent(quotaMatch[1])}/quota`,
        { method: 'POST', headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY }, body: await readJson(req) });
      return [response.status, response.body];
    }
    const renewMatch = rest.match(/^\/tenants\/([^/]+)\/renew$/);
    if (renewMatch && req.method === 'POST') {
      const response = await call(`${env.ENTERPRISE_URL}/admin/tenants/${encodeURIComponent(renewMatch[1])}/renew`,
        { method: 'POST', headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY }, body: await readJson(req) });
      return [response.status, response.body];
    }
    if (rest === '/audit' && req.method === 'GET') {
      const response = await call(`${env.ENTERPRISE_URL}/admin/audit`, { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } });
      demand(response.status === 200, response.status, response.body.code, response.body.message);
      const tenant = url.searchParams.get('tenantId');
      const rows = (Array.isArray(response.body) ? response.body : []).filter(row => !tenant || row.tenantId === tenant).slice().reverse().slice(0, 200);
      return [200, { total: rows.length, rows }];
    }
    if (rest === '/usage' && req.method === 'GET') {
      if (!agentMode) return [200, { available: false, reason: '未启用模型网关' }];
      const { status, body } = await usageOf('');
      return [status, { available: status === 200, ...(status === 200 ? { usage: body } : { reason: body.message }) }];
    }
    if (rest === '/plugins' && req.method === 'GET') return platformPlugins('/api/catalog');
    // 平台管理员导出交付包：与 /api/plugins/export 同一后端入口，不带 tenant（不受租户范围限制）。
    if (rest === '/plugins/export' && req.method === 'GET') {
      const query = new URLSearchParams(url.searchParams);
      query.delete('tenant');
      return platformPlugins(`/api/export${query.toString() ? `?${query}` : ''}`);
    }
    if (rest === '/plugins/review' && req.method === 'POST') return platformPlugins('/api/review', { method: 'POST', body: { ...(await readJson(req)), by: session.userId } });
    // 开发者提交审核队列：平台管理员列出全部提交（含扫描结论），按 id 通过/驳回。
    if (rest === '/submissions' && req.method === 'GET') return platformPlugins('/api/submissions');
    // 兼容 POST /api/platform/submissions { id, decision, note } 的写法，内部转发到按 id 审核。
    if (rest === '/submissions' && req.method === 'POST') {
      const body = await readJson(req);
      demand(body.id, 400, 'INVALID_SUBMISSION', '缺少提交 id');
      return platformPlugins(`/api/submissions/${encodeURIComponent(body.id)}/review`,
        { method: 'POST', body: { decision: body.decision, note: body.note, by: session.userId } });
    }
    const submissionEvidence = rest.match(/^\/submissions\/([^/]+)\/evidence$/);
    if (submissionEvidence && ['GET', 'POST'].includes(req.method)) {
      return platformPlugins(`/api/submissions/${submissionEvidence[1]}/evidence`, req.method === 'POST'
        ? { method: 'POST', body: { ...(await readJson(req)), by: session.userId } }
        : {});
      return platformPlugins(`/api/submissions/${submissionEvidence[1]}/evidence`,
        { method: 'POST', body: { ...(await readJson(req)), by: session.userId } });
    }
    const submissionReview = rest.match(/^\/submissions\/([^/]+)\/review$/);
    if (submissionReview && req.method === 'POST') {
      // by 用会话身份覆盖，不信任请求体；错误 message 由插件平台原样返回。
      return platformPlugins(`/api/submissions/${submissionReview[1]}/review`,
        { method: 'POST', body: { ...(await readJson(req)), by: session.userId } });
    }
    const tenantPlugins = rest.match(/^\/tenants\/([^/]+)\/plugins$/);
    if (tenantPlugins && req.method === 'GET') return platformPlugins(`/api/tenants/${tenantPlugins[1]}/plugins`);
    if (tenantPlugins && req.method === 'PUT') return platformPlugins(`/api/tenants/${tenantPlugins[1]}/plugins`, { method: 'PUT', body: await readJson(req) });
    return [404, { code: 'NOT_FOUND', message: '接口不存在' }];
  }
  // 开发者提交入口（工作台/CLI）：租户管理员上传 .tgz、查看自己的提交。
  // 不依赖 agentMode（只要求插件平台已配置）；提交人身份用会话 userId 覆盖请求体。
  if (path === '/api/plugins/submissions' && ['GET', 'POST'].includes(req.method)) {
    demand(env.PLUGINS_URL, 503, 'PLUGINS_NOT_CONFIGURED', '插件平台未配置');
    requireRole(session, 'tenantAdmin');
    if (req.method === 'POST') {
      const body = await readJson(req, 16 * 1024 * 1024); // base64 的 .tgz，包体上限 10MB
      const result = await platformCall('/api/submissions', {
        method: 'POST', body: { tarball: body.tarball, preview: body.preview === true, submittedBy: session.userId,
          ...(body.source !== undefined ? { source: body.source } : {}) },
      });
      return [result.status, result.body];
    }
    // GET：默认只看本人的提交；允许显式 submitter 便于同一管理员排查，但不放开到全平台。
    const submitter = url.searchParams.get('submitter') || session.userId;
    const { status, body } = await platformCall(`/api/submissions?submitter=${encodeURIComponent(submitter)}`);
    return [status, body];
  }
  // 审计查询（G 切片）：租户管理员查看本租户的调用审计，按人员/动作过滤。
  if (path === '/api/org/audit' && req.method === 'GET') {
    requireRole(session, 'tenantAdmin');
    const response = await call(`${env.ENTERPRISE_URL}/admin/audit`, { headers: { 'x-admin-key': env.ENTERPRISE_ADMIN_KEY } });
    demand(response.status === 200, response.status, response.body.code, response.body.message);
    const actor = url.searchParams.get('actor');
    const action = url.searchParams.get('action');
    const limit = Math.min(Number(url.searchParams.get('limit')) || 100, 500);
    const rows = (Array.isArray(response.body) ? response.body : [])
      .filter(row => row.tenantId === session.tenantId)
      .filter(row => !actor || row.userId === actor)
      .filter(row => !action || String(row.action).includes(action))
      .slice(-limit).reverse();
    return [200, { total: rows.length, rows }];
  }
  // 用量统计（G 切片）：模型网关按租户聚合；未启用模型网关时明确返回不可用。
  if (path === '/api/org/usage' && req.method === 'GET') {
    requireRole(session, 'tenantAdmin');
    if (!agentMode) return [200, { available: false, reason: '未启用模型网关' }];
    const { status, body } = await usageOf(`?tenant=${session.tenantId}`);
    return [status, { available: status === 200, ...(status === 200 ? { usage: body } : { reason: body.message }) }];
  }
  // 组织治理（S1）：管理后台与管理页面读写。主体每次实时确认；写权限由企业服务按 V1 策略判定。
  // 不要求运行区：管理员在个人 Host 未拉起时也要能配置能力与授权。
  if (path === '/api/org' || path.startsWith('/api/org/')) {
    demand(['GET', 'POST'].includes(req.method), 405, 'METHOD', '仅支持读取和提交');
    const actor = await call(`${env.ENTERPRISE_URL}/v1/whoami`, { headers: { authorization: `Bearer ${issue(env.GATEWAY_SIGNING_KEY,
      { sub: session.userId, tid: session.tenantId, oid: session.orgId, hid: 'org-api', aud: 'wanwu-enterprise', ttlSeconds: 10 })}` } });
    demand(actor.status === 200, actor.status, actor.body.code, actor.body.message);
    const body = req.method === 'POST' ? await readJson(req, 256 * 1024) : undefined;
    const response = await call(`${env.ENTERPRISE_URL}/v1/org${path.slice('/api/org'.length)}${url.search}`, {
      method: req.method,
      headers: { authorization: `Bearer ${issue(env.GATEWAY_SIGNING_KEY,
        { sub: session.userId, tid: session.tenantId, oid: session.orgId, hid: 'org-api', aud: 'wanwu-enterprise', ttlSeconds: 30 })}` },
      ...(body ? { body } : {}),
    });
    return [response.status, response.body];
  }
  // 造价工作台（S3）：业务域独立进程，网关只做会话、实时主体确认与凭证转发。
  if (path === '/api/cost' || path.startsWith('/api/cost/')) {
    demand(env.COST_URL, 503, 'WORKBENCH_NOT_CONFIGURED', '造价工作台服务未配置');
    demand(['GET', 'POST'].includes(req.method), 405, 'METHOD', '仅支持读取和提交');
    const actor = await call(`${env.ENTERPRISE_URL}/v1/whoami`, { headers: { authorization: `Bearer ${issue(env.GATEWAY_SIGNING_KEY,
      { sub: session.userId, tid: session.tenantId, oid: session.orgId, hid: 'cost-api', aud: 'wanwu-enterprise', ttlSeconds: 10 })}` } });
    demand(actor.status === 200, actor.status, actor.body.code, actor.body.message);
    const body = req.method === 'POST' ? await readJson(req, 2 * 1024 * 1024) : undefined;
    const target = `${env.COST_URL}/v1/cost${path.slice('/api/cost'.length)}${url.search}`;
    try {
      const response = await call(target, { method: req.method, headers: { authorization: `Bearer ${issue(env.GATEWAY_SIGNING_KEY,
        { sub: session.userId, tid: session.tenantId, oid: session.orgId, hid: 'cost-api', aud: 'wanwu-enterprise', ttlSeconds: 30 })}` },
        ...(body ? { body } : {}) });
      return [response.status, response.body];
    } catch (error) {
      throw new Fault(502, 'WORKBENCH_UNAVAILABLE', `造价工作台不可达：${error.cause?.code || error.message}`);
    }
  }
  // 通用工作台业务域（A 切片）：记录与附件；网关只做会话、实时主体确认与凭证转发。
  if (path === '/api/workbench' || path.startsWith('/api/workbench/')) {
    demand(env.WORKBENCH_URL, 503, 'WORKBENCH_NOT_CONFIGURED', '工作台业务域服务未配置');
    demand(['GET', 'POST', 'DELETE'].includes(req.method), 405, 'METHOD', '请求方法不支持');
    const actor = await call(`${env.ENTERPRISE_URL}/v1/whoami`, { headers: { authorization: `Bearer ${issue(env.GATEWAY_SIGNING_KEY,
      { sub: session.userId, tid: session.tenantId, oid: session.orgId, hid: 'workbench-api', aud: 'wanwu-enterprise', ttlSeconds: 10 })}` } });
    demand(actor.status === 200, actor.status, actor.body.code, actor.body.message);
    const body = req.method === 'POST' ? await readJson(req, 2 * 1024 * 1024) : undefined;
    try {
      const response = await call(`${env.WORKBENCH_URL}/v1/workbench${path.slice('/api/workbench'.length)}${url.search}`, {
        method: req.method, headers: { authorization: `Bearer ${issue(env.GATEWAY_SIGNING_KEY,
          { sub: session.userId, tid: session.tenantId, oid: session.orgId, hid: 'workbench-api', aud: 'wanwu-enterprise', ttlSeconds: 30 })}` },
        ...(body ? { body } : {}) });
      return [response.status, response.body];
    } catch (error) {
      throw new Fault(502, 'WORKBENCH_UNAVAILABLE', `工作台业务域不可达：${error.cause?.code || error.message}`);
    }
  }
  if (path.startsWith('/api/personal/')) {
    demand(hasRuntime(session), 403, 'NO_RUNTIME', '该账号没有个人运行区');
    demand(['GET', 'POST'].includes(req.method), 405, 'METHOD', '仅支持读取和提交');
    demand(req.method === 'POST' || path === '/api/personal/state' || /^\/api\/personal\/conversations\/[^/]+$/.test(path), 405, 'METHOD', '此操作需要提交');
    const { status, body } = await toHost(session, path.slice('/api'.length), req.method === 'POST' ? await readJson(req, 2 * 1024 * 1024) : undefined);
    return [status, body];
  }
  if (path === '/api/invoke' && req.method === 'POST') {
    const { status, body } = await toHost(session, '/invoke', await readJson(req));
    return [status, body];
  }
  if (path === '/api/host' && req.method === 'GET') {
    const { status, body } = await toHost(session, '/health');
    const record = hosts.get(session.userId);
    const { bootMs, uid, tenantId } = await record.ready;
    return [status, { ...body, bootMs, hostId: record.hostId, uid, runtime: tenantId, ...(record.prunedPlugins ? { prunedPlugins: record.prunedPlugins } : {}),
      ...(record.personalPlugins ? { personalPlugins: record.personalPlugins } : {}) }];
  }
  if (path === '/api/switch-org' && req.method === 'POST') {
    const { orgId } = await readJson(req);
    // 身份对接模式：按 IAM 实时成员关系校验（客户侧调岗同步后立即反映）
    if (identityMode) session.profile = asProfile(await identityCall(`/users/${encodeURIComponent(session.userId)}`));
    const user = userOf(session);
    demand(user.memberships.some(row => row.orgId === orgId), 403, 'NOT_A_MEMBER', '不属于该组织');
    session.orgId = orgId;
    // 换组织即换 Host：旧 Host 已领取的凭证带旧组织，回收后由下次请求按新上下文拉起。
    const record = hosts.get(session.userId);
    if (record) { record.kill('SIGTERM'); await retire(record, 'org-switched'); }
    return [200, { orgId }];
  }
  if (path === '/api/tenant/egress') {
    const user = userOf(session);
    demand(user.tenantAdmin, 403, 'TENANT_ADMIN_REQUIRED', '只有租户管理员可以设置内网白名单');
    if (req.method === 'PUT') {
      const { allow } = await readJson(req);
      demand(validAllow(allow), 400, 'INVALID_ALLOWLIST', '白名单条目须为域名或 IPv4 网段（不宽于 /8），并列出端口');
      egressPolicies.set(session.tenantId, { allow, updatedBy: session.userId, updatedAt: new Date().toISOString() });
    }
    return [200, egressPolicies.get(session.tenantId) ?? { allow: [] }];
  }
  if (path === '/api/tasks' && req.method === 'POST') {
    const { steps = [], prompt, delaySeconds = 0, scope = 'read', maxSeconds = taskMaxSeconds } = await readJson(req);
    demand(prompt === undefined || (agentMode && typeof prompt === 'string' && prompt.trim().length <= 4000), 400, 'INVALID_TASK', '提示词无效');
    demand(Array.isArray(steps) && steps.length >= (prompt ? 0 : 1) && steps.length <= 10 &&
      steps.every(step => typeof step?.name === 'string' && (step.args === undefined || typeof step.args === 'object')),
      400, 'INVALID_TASK', '任务步骤无效');
    demand(['read', 'write'].includes(scope), 400, 'INVALID_TASK', '范围只能是 read 或 write');
    demand(Number.isFinite(Number(delaySeconds)) && Number(delaySeconds) >= 0, 400, 'INVALID_TASK', '延迟无效');
    const task = {
      taskId: randomUUID(), userId: session.userId, tenantId: session.tenantId, orgId: session.orgId,
      steps: steps.map(({ name, args = {} }) => ({ name, args })), ...(prompt ? { prompt } : {}), scope,
      maxSeconds: Math.min(Number(maxSeconds) || taskMaxSeconds, taskMaxSeconds),
      runAt: Date.now() + Number(delaySeconds) * 1000, status: 'scheduled', results: [],
    };
    tasks.set(task.taskId, task);
    return [201, taskView(task)];
  }
  if (path === '/api/tasks' && req.method === 'GET') {
    return [200, [...tasks.values()].filter(task => task.userId === session.userId).map(taskView)];
  }
  const taskMatch = path.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskMatch && req.method === 'GET') return [200, taskView(ownTask(session, taskMatch[1]))];
  if (taskMatch && req.method === 'DELETE') {
    const task = ownTask(session, taskMatch[1]);
    if (task.status === 'scheduled' || task.status === 'running') {
      const running = task.status === 'running';
      Object.assign(task, { status: 'cancelled', finishedAt: new Date().toISOString() });
      if (running) { await retire(task.record, 'task-cancelled'); await task.record.kill('SIGTERM'); }
    }
    return [200, taskView(task)];
  }
  if (path === '/api/me' && req.method === 'GET') {
    const user = userOf(session);
    return [200, {
      userId: user.id, name: user.name, tenantId: session.tenantId, orgId: session.orgId,
      memberships: user.memberships, role: roleOf(session), platformAdmin: Boolean(user.platformAdmin), tenantAdmin: Boolean(user.tenantAdmin),
      hasRuntime: hasRuntime(session), hostOnline: hosts.has(session.userId),
    }];
  }
  // 平台管理员：插件审核、全平台模型用量、插件平台审计
  if (agentMode && path.startsWith('/api/platform/')) {
    requireRole(session, 'platformAdmin');
    if (path === '/api/platform/catalog') { const { status, body } = await platformCall('/api/catalog'); return [status, body]; }
    if (path === '/api/platform/review' && req.method === 'POST') {
      const { status, body } = await platformCall('/api/review', { method: 'POST', body: { ...(await readJson(req)), by: session.userId } });
      return [status, body];
    }
    if (path === '/api/platform/audit') { const { status, body } = await platformCall('/api/audit'); return [status, body]; }
    if (path === '/api/platform/usage') { const { status, body } = await usageOf(''); return [status, body]; }
  }
  // 租户管理员：本租户启用哪些已审核插件、本租户模型用量（内网白名单见 /api/tenant/egress）
  if (agentMode && path === '/api/tenant/plugins') {
    requireRole(session, 'tenantAdmin');
    if (req.method === 'PUT') {
      const { plugins } = await readJson(req);
      const { status, body } = await platformCall(`/api/tenants/${session.tenantId}/plugins`, { method: 'PUT', body: { plugins, by: session.userId } });
      return [status, body];
    }
    const [mine, catalog] = await Promise.all([platformCall(`/api/tenants/${session.tenantId}/plugins`), platformCall('/api/catalog')]);
    return [200, { ...mine.body, catalog: catalog.body }];
  }
  if (agentMode && path === '/api/tenant/usage') {
    requireRole(session, 'tenantAdmin');
    const { status, body } = await usageOf(`?tenant=${session.tenantId}`);
    return [status, body];
  }
  // 用户本人：已装插件（DSH pluginManager）、代跑一次 Agent、本人用量
  if (agentMode && path === '/api/my/plugins') {
    demand(hasRuntime(session), 400, 'NO_RUNTIME', '该账号没有智能体运行区');
    const { status, body } = await toHost(session, '/plugins', req.method === 'POST' ? await readJson(req) : { op: 'list' });
    return [status, body];
  }
  if (webMode && path === '/api/my/restart' && req.method === 'POST') {
    // 插件管理器返回 restart-required 时（如依赖包位置变化），回收本人 Host，下次访问按同一会话重新拉起
    const record = hosts.get(session.userId);
    if (record) { await retire(record, 'restart'); await record.kill('SIGTERM'); }
    await ensureHost(session);
    return [200, { ok: true }];
  }
  if (agentMode && path === '/api/my/market' && req.method === 'GET') {
    // 与 DSH Discover 读取的是同一份本租户索引
    const { status, body } = await call(`${env.PLUGINS_URL}/index/${session.tenantId}/${roleOf(session)}.json`);
    return [status, body];
  }
  // 交付包导出（H 切片）：平台管理员或租户管理员可用；导入只校验，仍需目标环境重新扫描与审核。
  // 租户范围由网关按会话注入 - 租户管理员只能导出本租户已启用且已批准的版本，前端传的 tenant 一律忽略。
  if (path === '/api/plugins/export' && req.method === 'GET') {
    demand(env.PLUGINS_URL, 503, 'PLUGINS_NOT_CONFIGURED', '插件平台未配置');
    const user = userOf(session);
    demand(Boolean(user?.platformAdmin) || Boolean(user?.tenantAdmin), 403, 'ROLE_REQUIRED', '需要平台管理员或租户管理员');
    const query = new URLSearchParams(url.searchParams);
    query.delete('tenant');
    if (!user?.platformAdmin) query.set('tenant', session.tenantId);
    const { status, body } = await platformCall(`/api/export${query.toString() ? `?${query}` : ''}`);
    return [status, body];
  }
  if (path === '/api/plugins/import' && req.method === 'POST') {
    // 交付包导入只允许目标环境的平台管理员（指南 9.4）：租户管理员只能导出本租户范围。
    // 与导出同口径：插件平台没配置就 503，不依赖模型网关是否启用。
    demand(env.PLUGINS_URL, 503, 'PLUGINS_NOT_CONFIGURED', '插件平台未配置');
    requirePlatformAdmin(session);
    const { status, body } = await platformCall('/api/import', { method: 'POST', body: await readJson(req, 64 * 1024 * 1024) });
    return [status, body];
  }
  if (agentMode && path === '/api/my/run' && req.method === 'POST') {
    demand(hasRuntime(session), 400, 'NO_RUNTIME', '该账号没有智能体运行区');
    const { prompt } = await readJson(req);
    demand(typeof prompt === 'string' && prompt.trim() && prompt.length <= 4000, 400, 'INVALID_PROMPT', '提示词无效');
    return [200, await provider.run(await ensureHost(session), prompt)];
  }
  if (agentMode && path === '/api/my/usage') {
    const { status, body } = await usageOf(`?tenant=${session.tenantId}&user=${session.userId}`);
    return [status, body];
  }
  if (path === '/api/logout' && req.method === 'POST') {
    const record = hosts.get(session.userId);
    if (record) { record.kill('SIGTERM'); await retire(record, 'logout'); }
    sessions.delete(tokenOf(req));
    return [200, { ok: true }, { 'Set-Cookie': 'wanwu_session=; Path=/; Max-Age=0' }];
  }
  demand(false, 404, 'NOT_FOUND', '接口不存在');
}, { port: Number(env.GATEWAY_PORT || 0), host: env.BIND_HOST || '127.0.0.1', raw: rawRoute });

// DSH Web 的 WebSocket：按会话 Cookie 找到本人的 Host，经调度器透传
server.on('upgrade', (req, socket, head) => {
  const session = webMode && req.url.startsWith('/dsh/') ? sessions.get(tokenOf(req)) : null;
  const record = session && hosts.get(session.userId);
  if (!record?.webToken) { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
  forwardUpgrade(req, socket, head, provider.webTarget(record, req.url.slice('/dsh'.length)));
});

origin = `http://127.0.0.1:${server.address().port}`;
announce('GATEWAY_READY', { port: server.address().port, pid: process.pid });
const shutdown = async () => {
  await employees.shutdown();
  await provider.shutdown();
  server.close(() => process.exit(0));
};
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
