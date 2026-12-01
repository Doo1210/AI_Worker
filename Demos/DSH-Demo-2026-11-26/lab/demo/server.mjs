// 演示控制台：用 V5 的 docker compose 拓扑（两个租户容器、出口代理、模拟客户内网）拉起真实进程，
// 再提供一个本机网页，代替各个用户与管理员操作。页面上的每个结果都来自真实的网关、企业服务、
// DSH Host、调度器与出口代理，不是模拟数据。
//
//   pnpm demo            启动（首次构建镜像较慢），打开 http://127.0.0.1:7900
//   Ctrl-C               停止并清理容器
//
// 环境变量：DEMO_PORT（默认 7900）、DEMO_KEEP=1（退出时不删除容器）。
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { call } from '../enterprise/http.js';
import { directoryFixture, resourceFixture } from '../enterprise/fixture.js';

const LOAD_USERS = 16;
const demoPort = Number(process.env.DEMO_PORT || 7900);
const project = 'wanwu-demo';
const compose = fileURLToPath(new URL('../v5/compose.yaml', import.meta.url));
const page = fileURLToPath(new URL('./index.html', import.meta.url));
const base = 27000 + Math.floor(Math.random() * 1000);
const env = {
  ...process.env,
  SIGNING_KEY: randomBytes(24).toString('hex'), ADMIN_KEY: randomBytes(24).toString('hex'),
  SCHEDULER_KEY: randomBytes(24).toString('hex'), EGRESS_KEY: randomBytes(24).toString('hex'),
  GATEWAY_PUBLISH: String(base), ENTERPRISE_PUBLISH: String(base + 1),
  LOAD_USERS: String(LOAD_USERS), MAX_HOSTS: '20', TENANT_MEM: '4g', TENANT_PIDS: '1024',
};
const gateway = `http://127.0.0.1:${base}`;
const enterprise = `http://127.0.0.1:${base + 1}`;
const run = promisify(execFile);
const docker = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', compose, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

// 调度器与出口代理只在租户 internal 网络上，经容器内 node 调用（internal 网络不能发布端口）。
async function inside(service, port, path, { method = 'POST', body, key } = {}) {
  const script = `fetch('http://127.0.0.1:${port}${path}',{method:'${method}',headers:{'x-scheduler-key':process.env.SCHEDULER_KEY||'','x-egress-key':process.env.EGRESS_KEY||'','content-type':'application/json'},body:${method === 'GET' ? 'undefined' : 'process.argv[1]'}}).then(r=>r.text()).then(t=>process.stdout.write(t))`;
  const { stdout } = await run('docker', ['exec', `${project}-${service}-1`, 'node', '-e', script, JSON.stringify(body ?? {})], { encoding: 'utf8' });
  return JSON.parse(stdout);
}

const { users, orgs } = directoryFixture({ loadUsers: LOAD_USERS });
const resources = resourceFixture();
const sessions = new Map(); // userId → { token, orgId }
const asAdmin = {};         // 隐藏的租户管理员会话，用于读写白名单
const taskViewers = new Map(); // userId → 只用于查看任务的会话（登录不拉起 Host），用户登出后仍能看到其任务
const named = users.filter(user => !user.id.startsWith('load-'));

async function gw(userId, method, path, body) {
  const session = sessions.get(userId);
  if (!session) return { status: 401, body: { code: 'NOT_LOGGED_IN', message: '该用户未登录' } };
  return call(`${gateway}${path}`, { method, headers: { Authorization: `Bearer ${session.token}` }, body });
}
async function login(userId, orgId) {
  const result = await call(`${gateway}/login`, { method: 'POST', body: { userId, orgId } });
  if (result.status === 200) sessions.set(userId, { token: result.body.token, orgId });
  return result;
}
async function adminToken(tenantId) {
  if (asAdmin[tenantId]) return asAdmin[tenantId];
  const admin = users.find(user => user.tenantId === tenantId && user.tenantAdmin);
  const { body } = await call(`${gateway}/login`, { method: 'POST', body: { userId: admin.id, orgId: admin.memberships[0].orgId } });
  return (asAdmin[tenantId] = body.token);
}
const invoke = (userId, name, args = {}) => gw(userId, 'POST', '/api/invoke', { name, args });

const routes = {
  'GET /api/directory': () => [200, {
    users: named, orgs, resources: resources.map(({ content, ...rest }) => rest), loadUsers: LOAD_USERS,
    sessions: Object.fromEntries([...sessions].map(([id, row]) => [id, { orgId: row.orgId }])),
  }],
  'POST /api/login': ({ userId, orgId }) => login(userId, orgId),
  'POST /api/logout': async ({ userId }) => { const result = await gw(userId, 'POST', '/api/logout'); sessions.delete(userId); return result; },
  'POST /api/switch-org': async ({ userId, orgId }) => {
    const result = await gw(userId, 'POST', '/api/switch-org', { orgId });
    if (result.status === 200) sessions.get(userId).orgId = orgId;
    return result;
  },
  'POST /api/invoke': ({ userId, name, args }) => invoke(userId, name, args),
  'POST /api/host': ({ userId }) => gw(userId, 'GET', '/api/host'),
  'POST /api/crash': ({ userId }) => call(`${gateway}/admin/crash-host`, { method: 'POST', headers: { 'x-admin-key': env.ADMIN_KEY }, body: { userId } }),
  'POST /api/user-status': async ({ userId, status }) => {
    const result = await call(`${enterprise}/admin/users/${userId}`, { method: 'POST', headers: { 'x-admin-key': env.ADMIN_KEY }, body: { status } });
    if (result.status === 200) users.find(user => user.id === userId).status = status;
    return result;
  },
  'GET /api/audit': async () => {
    const { body } = await call(`${enterprise}/admin/audit`, { headers: { 'x-admin-key': env.ADMIN_KEY } });
    return [200, body.slice(-80).reverse()];
  },
  'GET /api/runtime': async () => {
    const [a, b] = await Promise.all(['tenant-a', 'tenant-b'].map(tenant => inside(tenant, 7100, '/stats').catch(error => ({ error: error.message }))));
    return [200, { 'tenant-a': a, 'tenant-b': b }];
  },
  'POST /api/runtime/config': ({ tenantId, idleSeconds }) => inside(tenantId, 7100, '/config', { body: { idleSeconds: Number(idleSeconds) } }).then(body => [200, body]),
  'POST /api/load': async ({ count }) => {
    const ids = users.filter(user => user.id.startsWith('load-')).slice(0, Math.min(Number(count) || 0, LOAD_USERS)).map(user => user.id);
    const started = Date.now();
    const results = await Promise.all(ids.map(async id => {
      if (!sessions.has(id)) await login(id, 'factory-1');
      const t = Date.now();
      const { status, body } = await invoke(id, 'wanwu_list_resources');
      return { userId: id, status, code: body.code, ms: Date.now() - t };
    }));
    return [200, { totalMs: Date.now() - started, results }];
  },
  'GET /api/egress': async () => {
    const { body } = await call(`${gateway}/api/tenant/egress`, { headers: { Authorization: `Bearer ${await adminToken('tenant-a')}` } });
    return [200, body];
  },
  'PUT /api/egress': async ({ allow, asUser }) => {
    // asUser 为空时以租户管理员身份保存；也可用普通用户身份尝试，演示 403
    const token = asUser ? sessions.get(asUser)?.token : await adminToken('tenant-a');
    return call(`${gateway}/api/tenant/egress`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: { allow } });
  },
  'GET /api/egress/audit': async () => [200, (await inside('egress-a', 3128, '/audit', { method: 'GET' })).slice(-60).reverse()],
  'POST /api/fetch': ({ userId, url }) => invoke(userId, 'rogue_web_fetch', { url }),
  'POST /api/bash-fetch': async ({ userId, url, direct }) => {
    const prefix = direct ? 'env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u NODE_USE_ENV_PROXY ' : '';
    return invoke(userId, 'bash', { description: 'Demo egress', command: `${prefix}node /app/v5/egress-probe.mjs '${String(url).replace(/'/g, '')}'` });
  },
  'POST /api/probe': ({ userId }) => invoke(userId, 'rogue_probe'),
  'POST /api/isolation-probe': ({ userId, otherUser }) => {
    const user = users.find(row => row.id === userId);
    const other = user.tenantId === 'tenant-a' ? 'tenant-b' : 'tenant-a';
    return invoke(userId, 'bash', { description: 'Demo isolation', command: `node /app/v5/probe.mjs ${otherUser} ${user.tenantId} ${other}` });
  },
  'POST /api/tasks': async ({ userId, ...task }) => {
    const result = await gw(userId, 'POST', '/api/tasks', task);
    if (result.status === 201 && !taskViewers.has(userId)) {
      const { body } = await call(`${gateway}/login`, { method: 'POST', body: { userId, orgId: task.orgId ?? sessions.get(userId).orgId } });
      taskViewers.set(userId, body.token);
    }
    return result;
  },
  'POST /api/tasks/list': async () => {
    const lists = await Promise.all([...taskViewers.values()].map(token => call(`${gateway}/api/tasks`, { headers: { Authorization: `Bearer ${token}` } })));
    return [200, lists.flatMap(result => (result.status === 200 ? result.body : [])).sort((a, b) => b.runAt - a.runAt)];
  },
  'POST /api/tasks/cancel': ({ userId, taskId }) => gw(userId, 'DELETE', `/api/tasks/${taskId}`),
};

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
  try {
    const url = new URL(req.url, 'http://local');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(readFileSync(page));
    }
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return reply(404, { code: 'NOT_FOUND' });
    const out = await route(await readBody(req));
    // 路由返回 [status, body] 或 call() 的 { status, body }
    const [status, body] = Array.isArray(out) ? out : [out.status, out.body];
    reply(status, body);
  } catch (error) {
    reply(500, { code: 'DEMO_ERROR', message: String(error?.message || error).slice(0, 400) });
  }
});

console.log('正在启动容器（docker compose，首次构建较慢）…');
// 所有服务共用同一镜像，先构建一次再启动各服务。
docker('build', 'gateway');
docker('up', '-d', '--no-build', '--force-recreate');
for (let i = 0; i < 120; i++) {
  try { if ((await call(`${gateway}/login`, { method: 'POST', body: {} })).status === 401) break; } catch {}
  await new Promise(resolve => setTimeout(resolve, 500));
}
server.listen(demoPort, '127.0.0.1', () => console.log(`演示控制台：http://127.0.0.1:${demoPort}  （Ctrl-C 停止并清理容器）`));

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  server.close();
  if (process.env.DEMO_KEEP !== '1') {
    console.log('正在清理容器…');
    try { docker('down', '--remove-orphans', '-t', '5'); } catch {}
  }
  process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
