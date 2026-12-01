// 模型网关（Agent 原型）：平台唯一持有模型 Key 的进程。用户 Host 的 DSH 把模型请求发到这里
// （DEEPSEEK_BASE_URL），用的"API Key"其实是本 Host 的模型凭证 <hostId>.<secret>；
// 网关向边缘网关核验后，换成真正的 Key 转发上游，并按平台用户记录用量。Key 不进入任何租户容器。
//
// 协议无关：/anthropic/* 原样转发到 MODEL_UPSTREAM 同路径（DSH 的 DeepSeek 路由用 Anthropic Messages）。
// 环境变量：MODEL_UPSTREAM（默认 https://api.deepseek.com）、MODEL_API_KEY、GATEWAY_URL、MODEL_AUTH_KEY（与网关共享）、
//          ADMIN_KEY（读用量）、MODEL_GATEWAY_PORT（默认 7300）、BIND_HOST。
import { request as httpsRequest } from 'node:https';
import { writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { demand } from '../enterprise/policy.js';
import { safeEqual } from '../enterprise/credential.js';
import { announce, call, readJson, send, serve } from '../enterprise/http.js';

const env = process.env;
for (const key of ['MODEL_API_KEY', 'GATEWAY_URL', 'MODEL_AUTH_KEY', 'ADMIN_KEY']) demand(env[key], 500, 'CONFIG', `缺少 ${key}`);
let upstream = new URL(env.MODEL_UPSTREAM || 'https://api.deepseek.com');
// 上游路径改写：有的兼容服务没有 /anthropic 前缀（如 Magpie 的 /v1/messages）。
const stripPrefix = env.MODEL_STRIP_PREFIX || '';
// 模型别名：平台统一模型名（DSH 默认 deepseek-flash）换成上游目录里的真实模型 id。
const aliasModel = env.MODEL_ALIAS_MODEL || '';
const usage = []; // { at, userId, tenantId, hostId, delegation, path, status, ms, inputTokens, outputTokens, cacheReadTokens }
const startedAt = new Date().toISOString();

const authCache = new Map();
async function authenticate(token) {
  const [hostId, secret] = String(token ?? '').split('.');
  if (!hostId || !secret) return null;
  const hit = authCache.get(token);
  if (hit && Date.now() - hit.at < 5000) return hit.value;
  const { status, body } = await call(`${env.GATEWAY_URL}/internal/model-auth`, {
    method: 'POST', headers: { 'x-model-key': env.MODEL_AUTH_KEY }, body: { hostId, secret },
  }).catch(() => ({ status: 503, body: {} }));
  const value = status === 200 ? body : null;
  authCache.set(token, { at: Date.now(), value });
  return value;
}

// 从 SSE 或 JSON 响应里取最后出现的用量数字（Anthropic Messages 的 usage 字段）。
function tapUsage(record) {
  let tail = '';
  return chunk => {
    tail = (tail + chunk.toString('utf8')).slice(-4096);
    for (const [key, field] of [['inputTokens', 'input_tokens'], ['outputTokens', 'output_tokens'], ['cacheReadTokens', 'cache_read_input_tokens']]) {
      const matches = [...tail.matchAll(new RegExp(`"${field}":(\\d+)`, 'g'))];
      if (matches.length) record[key] = Math.max(record[key] ?? 0, Number(matches.at(-1)[1]));
    }
  };
}

async function relay(req, res) {
  const who = await authenticate(req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, ''));
  // 需要改写模型名时缓冲请求体（仅 Anthropic Messages 的 POST）；其余请求保持流式透传。
  let payload = null;
  const upstreamPath = stripPrefix && req.url.startsWith(stripPrefix) ? req.url.slice(stripPrefix.length) || '/' : req.url;
  if (aliasModel && req.method === 'POST' && upstreamPath.endsWith('/v1/messages')) {
    payload = await new Promise(resolve => {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks)));
    });
    try {
      const parsed = JSON.parse(payload.toString('utf8'));
      if (env.MODEL_DEBUG) {
        try { writeFileSync('/tmp/magpie-request.json', JSON.stringify({ headers: req.headers, body: parsed }, null, 2)); } catch {}
      }
      parsed.model = aliasModel;
      // DSH 扩展字段（插件包清单、会话日志）只对 DSH 自身有意义；兼容上游不认识它们，
      // 部分聚合服务（如 Magpie）会因此拒绝路由，转发前移除。
      for (const key of ['dsh_plugin_packages', 'dsh_session_log']) delete parsed[key];
      payload = Buffer.from(JSON.stringify(parsed));
    } catch { /* 非 JSON 原样转发，交给上游报错 */ }
  }
  if (!who) { send(res, 401, { type: 'error', error: { type: 'authentication_error', message: '模型凭证无效或 Host 已回收' } }); return; }
  // 租户月度 Token 配额：达到上限直接 429，不转发上游。
  if (who.quotaTokensPerMonth) {
    const month = new Date().toISOString().slice(0, 7);
    const used = usage.filter(row => row.tenantId === who.tenantId && row.at.slice(0, 7) === month)
      .reduce((sum, row) => sum + (row.inputTokens ?? 0) + (row.outputTokens ?? 0), 0);
    if (used >= who.quotaTokensPerMonth) {
      send(res, 429, { type: 'error', error: { type: 'quota_exceeded', message: `本月模型用量已达租户配额（${who.quotaTokensPerMonth} Token）` } });
      return;
    }
  }
  const record = { at: new Date().toISOString(), userId: who.userId, tenantId: who.tenantId, hostId: who.hostId,
    ...(who.delegation ? { delegation: who.delegation } : {}), path: req.url.split('?')[0], status: 0 };
  const started = Date.now();
  const headers = { ...req.headers, host: upstream.host, 'x-api-key': env.MODEL_API_KEY };
  if (payload) headers['content-length'] = String(payload.length);
  // 去掉 accept-encoding：要求上游返回未压缩的流，网关才能从中读出 usage
  for (const name of ['authorization', 'x-dsh-auth-token', 'connection', 'proxy-connection', 'keep-alive', 'accept-encoding']) delete headers[name];
  const transport = upstream.protocol === 'https:' ? httpsRequest : httpRequest;
  const out = transport({ host: upstream.hostname, port: upstream.port || undefined, method: req.method, path: upstreamPath, headers }, answer => {
    record.status = answer.statusCode;
    res.writeHead(answer.statusCode, answer.headers);
    const tap = tapUsage(record);
    answer.on('data', tap);
    answer.on('end', () => { record.ms = Date.now() - started; usage.push(record); if (usage.length > 2000) usage.shift(); });
    answer.pipe(res);
  });
  out.on('error', error => {
    record.status = 502; record.error = error.code; usage.push(record);
    if (!res.headersSent) send(res, 502, { type: 'error', error: { type: 'api_error', message: '上游模型不可达' } }); else res.destroy();
  });
  if (payload) out.end(payload); else req.pipe(out);
}

const server = await serve('model-gateway', async (req, url) => {
  demand(safeEqual(req.headers['x-admin-key'], env.ADMIN_KEY), 403, 'ADMIN_DENIED', '管理密钥错误');
  if (url.pathname === '/usage') {
    const tenantId = url.searchParams.get('tenant'), userId = url.searchParams.get('user');
    const rows = usage.filter(row => (!tenantId || row.tenantId === tenantId) && (!userId || row.userId === userId));
    const totals = {};
    for (const row of rows) {
      const key = `${row.tenantId}/${row.userId}`;
      const t = (totals[key] ??= { tenantId: row.tenantId, userId: row.userId, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, delegated: 0 });
      t.requests++; t.inputTokens += row.inputTokens ?? 0; t.outputTokens += row.outputTokens ?? 0; t.cacheReadTokens += row.cacheReadTokens ?? 0;
      if (row.delegation) t.delegated++;
    }
    return [200, { totals: Object.values(totals), recent: rows.slice(-50).reverse() }];
  }
  if (url.pathname === '/config' && req.method === 'GET') return [200, { upstream: upstream.origin, startedAt, protocol: 'anthropic',
    stripPrefix: stripPrefix || null, aliasModel: aliasModel || null }];
  if (url.pathname === '/config' && req.method === 'POST') {
    const body = await readJson(req);
    let next;
    try { next = new URL(String(body.upstream ?? '')); } catch { demand(false, 400, 'INVALID_UPSTREAM', '上游地址无效'); }
    demand(['http:', 'https:'].includes(next.protocol), 400, 'INVALID_UPSTREAM', '上游地址必须是 http(s)');
    upstream = next;
    return [200, { upstream: upstream.origin, startedAt, protocol: 'anthropic' }];
  }
  demand(false, 404, 'NOT_FOUND', '接口不存在');
}, {
  port: Number(env.MODEL_GATEWAY_PORT || 7300), host: env.BIND_HOST || '0.0.0.0',
  raw: async (req, res, url) => {
    if (!url.pathname.startsWith('/anthropic/')) return false;
    await relay(req, res);
    return true;
  },
});

announce('MODEL_GATEWAY_READY', { port: server.address().port, upstream: upstream.origin });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
