// 用户 Host 内的企业插件（V2）。本进程只服务一个用户，DSH 视其为 owner；
// 企业数据不在本进程保存，每次经企业服务按"用户×租户×组织"授权。
//
// 插件只持有网关分配给本 Host 的 hostSecret，用它向网关换取短时调用凭证；
// 换到的凭证由网关绑定到本 Host 的用户与当前组织，插件无法指定身份。
//
// 子 Agent 只读（Agent 原型）：
//   工具层：全局 guard 只允许子 Agent 调用只读工具（DSH 自带的读类工具＋平台批准版本的只读声明）；
//   凭证层：每次工具执行在 AsyncLocalStorage 中标记范围，子 Agent 的调用（以及不在任何工具执行中的调用）只领取只读凭证，
//          企业服务据凭证拒绝写入。同进程插件仍能自行读取 hostSecret 换完整凭证，这一层只约束正常插件代码。
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { trustedReadOnlyTools } from './read-only.js';
import { personalAssistant } from './personal-assistant.js';

export const name = 'wanwu-user-host';
export const inject = ['tools'];


class EnterpriseError extends Error {
  constructor(status, body) { super(body?.message || `企业服务返回 ${status}`); this.status = status; this.code = body?.code; }
}

export function apply(ctx, config) {
  for (const key of ['gatewayUrl', 'enterpriseUrl', 'hostSecret', 'hostId']) {
    if (!config[key]) throw new Error(`wanwu-user-host 缺少配置 ${key}`);
  }
  const scope = new AsyncLocalStorage(); // 'full' | 'read'
  const cached = {};
  // 不在任何工具执行中的调用按只读处理（宁可少给）
  async function credential() {
    const current = scope.getStore() === 'full' ? 'full' : 'read';
    const hit = cached[current];
    if (hit && hit.exp - 10 > Date.now() / 1000) return hit.token;
    const res = await fetch(`${config.gatewayUrl}/internal/credential`, {
      method: 'POST', headers: { 'x-wanwu-host-id': config.hostId, 'x-wanwu-host-secret': config.hostSecret,
        ...(current === 'read' ? { 'x-wanwu-agent-scope': 'read' } : {}) },
    });
    const body = await res.json();
    if (!res.ok) throw new EnterpriseError(res.status, body);
    cached[current] = body;
    return body.token;
  }

  // 调用方是否为子 Agent：会话头 origin === 'subagent'。查不到会话时按子 Agent 处理。
  function isSubagent(exec) {
    const sessions = ctx.get('sessions');
    if (!exec?.agent || !sessions) return false;
    const session = sessions.get(exec.agent.id);
    return !session || session.header?.origin === 'subagent';
  }
  // 子 Agent 可用的工具（见 read-only.js），短时缓存
  let readOnly = { at: 0, names: new Set() };
  function readOnlyTools() {
    if (Date.now() - readOnly.at < 3000) return readOnly.names;
    readOnly = { at: Date.now(), names: trustedReadOnlyTools(process.env.DSH_HOME ?? '.', config.readOnlyPlugins) };
    return readOnly.names;
  }
  // 范围只会收窄：外层已是只读（如子 Agent 内的嵌套调用）时保持只读
  ctx.on('tools/execute', (exec, next) => scope.run(scope.getStore() === 'read' || isSubagent(exec) ? 'read' : 'full', next));
  ctx.effect(() => ctx.tools.guard(exec => (isSubagent(exec) && !readOnlyTools().has(exec.name)
    ? `子 Agent 只能使用只读工具，${exec.name} 不在只读清单中；写入、删除请交由主 Agent 执行。` : undefined)), '子 Agent 只读工具守卫');
  async function request(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${config.enterpriseUrl}${path}`, {
      method, headers: { Authorization: `Bearer ${await credential()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new EnterpriseError(res.status, json);
    return json;
  }

  const enterprise = {
    request,
    whoami: () => request('/v1/whoami'),
    list: () => request('/v1/resources'),
    read: id => request(`/v1/resources/${encodeURIComponent(id)}`),
    write: (id, content) => request(`/v1/resources/${encodeURIComponent(id)}`, { method: 'POST', body: { content } }),
    // 包装现有服务：经平台适配层代当前用户调用已登记的上游接口（万悟、DES），返回上游原始响应
    upstream: (system, path, options) => request(`/v1/upstream/${system}${path}`, options),
    // MCP 连接与凭据：按 2026-11-17 决策随 Host 下发，只返回本租户已启用的连接；插件不得缓存或转存。
    mcpServers: () => request('/v1/mcp/servers'),
    // 当前用户可见、已发布的 AI 员工目录（只读；@ 提及与咨询工具共用）。
    employees: () => request('/v1/org/employees'),
    // 造价工作台业务域：独立进程，网关只做凭证转发；未配置时给出明确错误。
    async cost(path, { method = 'GET', body } = {}) {
      if (!config.costUrl) throw new EnterpriseError(503, { code: 'WORKBENCH_NOT_CONFIGURED', message: '造价工作台服务未配置' });
      const res = await fetch(`${config.costUrl}/v1/cost${path}`, {
        method, headers: { Authorization: `Bearer ${await credential()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json();
      if (!res.ok) throw new EnterpriseError(res.status, json);
      return json;
    },
  };
  ctx.provide('wanwuEnterprise', enterprise);

  const json = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
  // Agent 原型（registerTools: false）中，业务工具改由插件市场安装的 @wanwu/* 插件包提供。
  if (config.registerTools !== false) registerTools();
  function registerTools() {
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'wanwu_list_resources',
      description: '列出当前用户在当前组织上下文中可见的企业资源。',
      parameters: {},
      output: json,
      execute: () => enterprise.list(),
    })), '注册企业资源列表工具');
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'wanwu_read_resource',
      description: '读取一个企业资源的正文。',
      parameters: { id: { type: 'string', required: true } },
      output: json,
      execute: args => enterprise.read(args.id),
    })), '注册企业资源读取工具');
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'wanwu_write_resource',
      description: '更新一个企业资源的正文。',
      parameters: { id: { type: 'string', required: true }, content: { type: 'string', required: true } },
      output: json,
      execute: args => enterprise.write(args.id, args.content),
    })), '注册企业资源写入工具');
  }

  // 网关控制口：只绑定 loopback，并要求 hostSecret。测试经此口让 DSH 工具管线执行一次调用，
  // 代替"模型发起工具调用"；生产中由 DSH 原生会话驱动，网关只代理 Web 流量。
  const personal = personalAssistant(ctx, process.env.DSH_HOME, config.readOnlyPlugins, config.toolScopes);
  ctx.inject(['webServer'], ctx => {
    process.stdout.write(`WANWU_WEB_READY ${ctx.webServer.port}\n`);
  });
  const server = createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    try {
      const given = Buffer.from(String(req.headers['x-wanwu-host-secret'] ?? '')), expected = Buffer.from(config.hostSecret);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(403, { code: 'HOST_SECRET' });
      if (req.url.startsWith('/personal/')) {
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (Buffer.byteLength(raw) > 2 * 1024 * 1024) return reply(413, { code: 'BODY_LIMIT', message: '请求过大' });
        }
        return reply(200, await personal(req.url, raw ? JSON.parse(raw) : {}));
      }
      if (req.url === '/health') {
        return reply(200, { hostId: config.hostId, pid: process.pid, rss: process.memoryUsage().rss,
          tools: ctx.tools.schemas().map(tool => tool.name),
          toolScopeDenials: (personal.toolScopeAudit?.() ?? []).slice(-20) });
      }
      if (req.url === '/invoke' && req.method === 'POST') {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const { name, args = {}, asSubagent } = JSON.parse(raw || '{}');
        // asSubagent：以子 Agent 的凭证范围执行（测试凭证层，不经工具层守卫）
        const run = () => ctx.tools.execute({
          calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
          signal: AbortSignal.timeout(30000),
        });
        const batch = await (asSubagent ? scope.run('read', run) : run());
        return reply(200, batch.results[0]);
      }
      // 插件操作：直接调用 DSH 的 pluginManager 服务，与 Web 插件页走同一实现（Agent 原型的测试与门户使用）。
      if (req.url === '/plugins' && req.method === 'POST') {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const { op, name, spec, enabled } = JSON.parse(raw || '{}');
        const manager = ctx.get('pluginManager');
        if (!manager) return reply(503, { code: 'NO_PLUGIN_MANAGER' });
        if (op === 'list') {
          const bundles = await manager.listBundles();
          return reply(200, bundles.filter(row => row.installed || row.enabled)
            .map(({ name: bundle, version, enabled: on, installed, availability, error }) => ({ name: bundle, version, enabled: on, installed, availability, error })));
        }
        if (op === 'install') return reply(200, await manager.installBundle(spec, { saveExact: true }));
        if (op === 'enable') return reply(200, await manager.setBundleEnabled(name, enabled !== false));
        if (op === 'remove') return reply(200, await manager.removeBundle(name));
        return reply(400, { code: 'UNKNOWN_OP' });
      }
      reply(404, { code: 'NOT_FOUND' });
    } catch (error) {
      ctx.logger.warn(error);
      reply(error.status ?? 500, { code: error.code ?? 'HOST_ERROR', message: String(error?.message || error) });
    }
  });
  ctx.effect(() => {
    server.listen(0, '127.0.0.1', () => {
      process.stdout.write(`WANWU_HOST_READY ${JSON.stringify({ port: server.address().port, pid: process.pid })}\n`);
    });
    return () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }, '网关控制口');
}
