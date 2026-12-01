// 开发用 Host 插件（wanwu-plugin-devkit）：在开发者本机的真实 DSH 中代替平台运行时插件 wanwu-user-host。
//   1. 提供与平台同名同形的 wanwuEnterprise 服务，两种数据来源：
//      静态模式：开发者 fixtures 文件中的"路由 → 响应"；
//      平台模式：本机拉起的真实企业服务＋模拟上游（万悟、DES），由本插件按所选用户与组织签发短时凭证，
//               走完整的验签 → 实时目录确认主体 → 授权决策（平台资源）/ 上游自判可见性（包装的现有服务）；
//      两种模式下 fixtures 中写了的路由都优先，便于补充尚未有模拟的接口；
//   2. 模拟平台的两层子 Agent 只读：工具层（只放行 DSH 读类工具与被测插件声明的只读工具，旧 readOnlyTools 兼容）
//      与凭证层（子 Agent 范围内的非 GET 请求返回 403 AGENT_READ_ONLY）；
//   3. 控制口（只绑定 loopback，带一次性令牌）：经 DSH 工具管线调用工具、读取企业服务调用记录、查询 Cordis 运行时 API。
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
// 原型直接复用 lab 的凭证格式、合成目录与适配层白名单；发布套件时需随包内置这三份
import { issue } from '../../enterprise/credential.js';
import { directoryFixture } from '../../enterprise/fixture.js';
import { findRoute } from '../../enterprise/upstreams.js';
import { readOnlyToolsOf } from '../lib/scan.js';

export const name = 'wanwu-dev-host';
export const inject = ['tools'];

// 与平台运行时插件一致：子 Agent 可用的 DSH 自带工具
const BUILTIN_READ_ONLY = ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'send_message'];

class EnterpriseError extends Error {
  constructor(status, body) { super(body?.message || `企业服务返回 ${status}`); this.status = status; this.code = body?.code; }
}

export function apply(ctx, config) {
  const loadFixtures = () => (config.fixtures ? JSON.parse(readFileSync(config.fixtures, 'utf8')) : {});
  const plugins = JSON.parse(config.plugins || '[]');
  const readOnly = new Set(BUILTIN_READ_ONLY);
  for (const dir of plugins) {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    for (const tool of readOnlyToolsOf(manifest)) readOnly.add(tool);
  }
  const scope = new AsyncLocalStorage(); // 'full' | 'read'
  const calls = [];
  // 平台模式：当前调用身份（可经控制口或单次调用切换），租户取自合成目录
  const platform = config.enterpriseUrl ? { url: config.enterpriseUrl, key: config.signingKey } : null;
  const users = new Map(directoryFixture().users.map(user => [user.id, user]));
  let identity = JSON.parse(config.identity || '{"user":"li","org":"factory-1"}');
  const who = new AsyncLocalStorage();
  const principal = () => {
    const { user, org } = who.getStore() ?? identity;
    const row = users.get(user);
    if (!row) throw new EnterpriseError(400, { code: 'DEV_UNKNOWN_USER', message: `合成目录中没有用户 ${user}（wanwu-plugin users 查看）` });
    return { userId: user, orgId: org ?? row.memberships[0]?.orgId, tenantId: row.tenantId };
  };

  // fixtures：{ user, routes: { "GET /v1/devices": 响应体 | { status, body } } }；
  // 路由按"方法 路径（含查询）"、"方法 路径"、带 :参数 的模式依次匹配。每次请求重新读文件，改 fixtures 不必重启。
  function route(method, path) {
    const routes = loadFixtures().routes ?? {};
    const bare = path.split('?')[0];
    const hit = routes[`${method} ${path}`] ?? routes[`${method} ${bare}`]
      ?? Object.entries(routes).find(([key]) => {
        const [m, pattern] = key.split(' ');
        if (m !== method || !pattern?.includes(':')) return false;
        const a = pattern.split('/'), b = bare.split('/');
        return a.length === b.length && a.every((part, i) => part.startsWith(':') || part === decodeURIComponent(b[i]));
      })?.[1];
    if (hit === undefined) return { status: 404, body: { code: 'NOT_FOUND', message: `资源不存在（开发桩：fixtures.routes 中没有 "${method} ${bare}"）` } };
    return hit && typeof hit === 'object' && 'status' in hit && 'body' in hit ? hit : { status: 200, body: hit };
  }

  // 读写类别：上游接口按适配层白名单登记的类别；平台自有接口 GET 为读、其他为写
  function kindOf(method, path) {
    const upstream = path.match(/^\/v1\/upstream\/([a-z]+)(\/[^?]*)/);
    if (!upstream) return method === 'GET' ? 'read' : 'write';
    const route = findRoute(upstream[1], method, upstream[2]);
    if (!route) throw new EnterpriseError(404, { code: 'UPSTREAM_ROUTE_NOT_ALLOWED', message: `${upstream[1]} ${method} ${upstream[2]} 未登记到平台适配层（enterprise/upstreams.js）` });
    return route.kind;
  }

  async function request(path, { method = 'GET', body } = {}) {
    const current = scope.getStore() === 'full' ? 'full' : 'read';
    const caller = platform ? principal() : undefined;
    calls.push({ at: new Date().toISOString(), method, path, scope: current, ...(caller ? { user: caller.userId, org: caller.orgId } : {}), ...(body ? { body } : {}) });
    const kind = kindOf(method, path);
    const fixed = route(method, path);
    if (fixed.status !== 404 || !platform) {
      if (kind === 'write' && current === 'read') {
        throw new EnterpriseError(403, { code: 'AGENT_READ_ONLY', message: '子 Agent 的凭证只读，写入请交由主 Agent 执行' });
      }
      if (fixed.status >= 400) throw new EnterpriseError(fixed.status, fixed.body);
      return structuredClone(fixed.body);
    }
    // 平台模式：与网关相同的凭证格式，子 Agent 范围带 scp: read，由企业服务判定
    const token = issue(platform.key, { sub: caller.userId, tid: caller.tenantId, oid: caller.orgId, aud: 'wanwu-enterprise', hid: 'dev-host',
      ...(current === 'read' ? { scp: 'read' } : {}) });
    const res = await fetch(`${platform.url}${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new EnterpriseError(res.status, json);
    return json;
  }
  ctx.provide('wanwuEnterprise', {
    request,
    whoami: async () => (platform ? request('/v1/whoami') : loadFixtures().user ?? { userId: 'dev-user', tenantId: 'dev-tenant', orgId: 'dev-org', role: 'editor' }),
    list: () => request('/v1/resources'),
    read: id => request(`/v1/resources/${encodeURIComponent(id)}`),
    write: (id, content) => request(`/v1/resources/${encodeURIComponent(id)}`, { method: 'POST', body: { content } }),
    upstream: (system, path, options) => request(`/v1/upstream/${system}${path}`, options),
  });

  // 范围只会收窄，与平台一致
  ctx.on('tools/execute', (_exec, next) => scope.run(scope.getStore() === 'read' ? 'read' : 'full', next));

  const server = createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const readBody = async () => { let raw = ''; for await (const chunk of req) raw += chunk; return JSON.parse(raw || '{}'); };
    try {
      const given = Buffer.from(String(req.headers['x-wanwu-dev-token'] ?? '')), expected = Buffer.from(config.token);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(403, { code: 'DEV_TOKEN' });
      if (req.url === '/health') {
        return reply(200, { pid: process.pid, tools: ctx.tools.schemas().map(tool => ({ name: tool.name, readOnly: readOnly.has(tool.name) })) });
      }
      if (req.url === '/invoke' && req.method === 'POST') {
        const { name: tool, args = {}, asSubagent, as } = await readBody();
        // asSubagent：模拟子 Agent 调用——先过工具层只读清单，再以只读凭证范围执行
        if (asSubagent && !readOnly.has(tool)) {
          return reply(200, { isError: true, guard: true, message: `子 Agent 只能使用只读工具，${tool} 不在只读清单中（wanwu.capabilities.tools 的 read 项）` });
        }
        const run = () => ctx.tools.execute({
          calls: [{ type: 'tool-call', id: randomUUID(), name: tool, arguments: JSON.stringify(args) }],
          signal: AbortSignal.timeout(30000),
        });
        const scoped = () => (asSubagent ? scope.run('read', run) : run());
        // as：{ user, org } 只对这一次调用切换身份（平台模式）
        const batch = await (as ? who.run(as, scoped) : scoped());
        return reply(200, batch.results[0]);
      }
      if (req.url === '/as' && req.method === 'POST') {
        const next = await readBody();
        identity = { user: next.user, org: next.org };
        return reply(200, platform ? principal() : { note: '静态模式不区分身份' });
      }
      if (req.url === '/calls') {
        const list = calls.slice();
        if (req.method === 'DELETE') calls.length = 0;
        return reply(200, list);
      }
      // Cordis 运行时检查：与 DSH 创造模式的 cordis_inspect_list / cordis_inspect_query 读同一份数据
      if (req.url === '/inspect' && req.method === 'POST') {
        const inspect = ctx.get('cordisInspect');
        if (!inspect) return reply(503, { code: 'NO_INSPECT' });
        const { platform, provider, method, input } = await readBody();
        if (!provider) return reply(200, { providers: inspect.list() });
        return reply(200, await inspect.query(platform ?? 'host', provider, method, input, { id: 'wanwu-devkit' }, AbortSignal.timeout(15000)));
      }
      reply(404, { code: 'NOT_FOUND' });
    } catch (error) {
      reply(500, { code: 'HOST_ERROR', message: String(error?.message || error) });
    }
  });
  ctx.effect(() => {
    server.listen(0, '127.0.0.1', () => {
      process.stdout.write(`WANWU_DEV_READY ${JSON.stringify({ port: server.address().port, pid: process.pid })}\n`);
    });
    return () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }, '开发控制口');
}
