// 租户出口代理（V8）：每租户一个，独立容器，同时接入租户网络与该租户的客户内网。
// 租户容器不接入客户内网，用户 Host 只能经本代理出网（DSH 按 HTTP(S)_PROXY 路由 fetch，bash 子进程继承）。
//
// 每个请求：
//   1. 认证：Proxy-Authorization 带 hostId:egressSecret（网关拉起 Host 时分配），向网关核验并取得用户与租户白名单；
//   2. 解析目标地址，命中平台拒绝清单（回环、链路本地、平台服务地址、代理自身）一律拒绝，租户配置不能覆盖；
//   3. 按租户白名单（域名或 IPv4 网段＋端口）放行，否则拒绝；
//   4. 连接已解析的 IP（不二次解析，防 DNS 重绑定），逐条记审计（平台用户 ID、hostId、目标、结果）。
//
// 环境变量：TENANT_ID、EGRESS_KEY（与网关共享，本租户独有）、GATEWAY_URL、
//          DENY_HOSTS（逗号分隔的平台服务主机名）、EGRESS_PORT（默认 3128）、AUTH_CACHE_MS（默认 2000）。
import { createServer, request as httpRequest } from 'node:http';
import { connect, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';
import { createHash } from 'node:crypto';
import { demand } from '../enterprise/policy.js';
import { safeEqual } from '../enterprise/credential.js';
import { announce, call, send } from '../enterprise/http.js';

const env = process.env;
demand(env.TENANT_ID && env.EGRESS_KEY && env.GATEWAY_URL, 500, 'CONFIG', '缺少 TENANT_ID、EGRESS_KEY 或 GATEWAY_URL');
const cacheMs = Number(env.AUTH_CACHE_MS || 2000);
const audit = [];

const ipv4 = ip => ip.split('.').reduce((value, part) => value * 256 + Number(part), 0);
const inCidr = (ip, cidr) => {
  const [base, bits] = cidr.split('/');
  const size = 2 ** (32 - Number(bits));
  return isIP(ip) === 4 && Math.floor(ipv4(ip) / size) === Math.floor(ipv4(base) / size);
};
const PLATFORM_DENY_CIDRS = ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4'];

// 平台服务的地址按名字实时解析：容器重建后 IP 会变。
async function platformDenied(ip) {
  if (isIP(ip) !== 4) return 'NON_IPV4';
  if (PLATFORM_DENY_CIDRS.some(cidr => inCidr(ip, cidr))) return 'PLATFORM_RESERVED';
  const own = Object.values(networkInterfaces()).flat().map(row => row.address);
  if (own.includes(ip)) return 'PLATFORM_SELF';
  for (const name of (env.DENY_HOSTS || '').split(',').filter(Boolean)) {
    const addresses = await lookup(name, { all: true }).catch(() => []);
    if (addresses.some(row => row.address === ip)) return 'PLATFORM_SERVICE';
  }
  return null;
}

function tenantAllows(allow, host, ip, port) {
  return allow.some(entry => entry.ports.includes(port) && (
    entry.host.includes('/') ? inCidr(ip, entry.host)
      : entry.host.startsWith('*.') ? host.endsWith(entry.host.slice(1))
        : host === entry.host));
}

const authCache = new Map(); // hash(hostId:secret) → { at, value }
async function authenticate(header) {
  const match = /^Basic (.+)$/.exec(header ?? '');
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString();
  const key = createHash('sha256').update(decoded).digest('hex');
  const hit = authCache.get(key);
  if (hit && Date.now() - hit.at < cacheMs) return hit.value;
  const [hostId, secret] = decoded.split(':');
  const { status, body } = await call(`${env.GATEWAY_URL}/internal/egress-auth`, {
    method: 'POST', headers: { 'x-egress-key': env.EGRESS_KEY }, body: { hostId, secret },
  }).catch(() => ({ status: 503, body: {} }));
  const value = status === 200 && body.tenantId === env.TENANT_ID ? body : null;
  authCache.set(key, { at: Date.now(), value });
  return value;
}

// 返回 { allowed: true, ip } 放行，或 { status, reason, ip? } 拒绝；每次都记审计。
async function decide(req, host, port) {
  const who = await authenticate(req.headers['proxy-authorization']);
  const entry = { at: new Date().toISOString(), userId: who?.userId ?? null, hostId: who?.hostId ?? null, host, port };
  const verdict = await (async () => {
    if (!who) return { status: 407, reason: 'PROXY_AUTH' };
    const ip = isIP(host) ? host : (await lookup(host, { family: 4 }).catch(() => null))?.address;
    if (!ip) return { status: 502, reason: 'DNS_FAILED' };
    const denied = await platformDenied(ip);
    if (denied) return { status: 403, reason: denied, ip };
    if (!tenantAllows(who.allow, host, ip, port)) return { status: 403, reason: 'NOT_IN_ALLOWLIST', ip };
    return { allowed: true, ip };
  })();
  audit.push({ ...entry, ip: verdict.ip ?? null, result: verdict.reason ?? 'allowed' });
  return verdict;
}

// 代理形式（绝对 URI）的 HTTP 请求原样转发；源站形式的请求只有运维口（只读审计，需代理密钥）。
const server = createServer(async (req, res) => {
  try {
    if (!/^http:\/\//.test(req.url)) {
      if (!safeEqual(req.headers['x-egress-key'], env.EGRESS_KEY)) return send(res, 403, { code: 'EGRESS_DENIED' });
      return req.url === '/audit' ? send(res, 200, audit) : send(res, 404, { code: 'NOT_FOUND' });
    }
    const target = new URL(req.url);
    const port = Number(target.port || 80);
    const verdict = await decide(req, target.hostname, port);
    if (!verdict.allowed) return send(res, verdict.status, { code: verdict.reason, message: `出口代理拒绝：${verdict.reason}` });
    const { 'proxy-authorization': _, 'proxy-connection': __, ...headers } = req.headers;
    const upstream = httpRequest({ host: verdict.ip, port, method: req.method, path: target.pathname + target.search, headers }, answer => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) send(res, 502, { code: 'UPSTREAM_FAILED' }); else res.destroy(); });
    req.pipe(upstream);
  } catch {
    if (!res.headersSent) send(res, 500, { code: 'EGRESS_ERROR' });
  }
});

// HTTPS 与 undici 的隧道请求走 CONNECT
server.on('connect', async (req, socket, head) => {
  const fail = (status, reason) => socket.end(`HTTP/1.1 ${status} ${reason}\r\nContent-Length: 0\r\nX-Egress-Reason: ${reason}\r\n\r\n`);
  socket.on('error', () => {});
  try {
    const [host, portText] = req.url.split(':');
    const verdict = await decide(req, host, Number(portText));
    if (!verdict.allowed) return fail(verdict.status, verdict.reason);
    const upstream = connect(Number(portText), verdict.ip, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => fail(502, 'UPSTREAM_FAILED'));
  } catch {
    fail(500, 'EGRESS_ERROR');
  }
});

server.listen(Number(env.EGRESS_PORT || 3128), env.BIND_HOST || '0.0.0.0', () => {
  announce('EGRESS_READY', { port: server.address().port, tenantId: env.TENANT_ID });
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
