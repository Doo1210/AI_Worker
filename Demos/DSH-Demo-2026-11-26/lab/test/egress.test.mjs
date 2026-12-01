// V8 租户出口代理：用户 Host 访问客户内网只能经本租户出口代理，按租户白名单放行、按用户审计；
// 平台拒绝清单不受租户配置影响；绕开代理直连不可达。
// 需要 Docker（本机为 OrbStack）。以 V8=1 启用：pnpm test:v8。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { call } from '../enterprise/http.js';

const enabled = process.env.V8 === '1';
const skip = !enabled && '设置 V8=1 启用';
const compose = fileURLToPath(new URL('../v5/compose.yaml', import.meta.url));
const port = 29000 + Math.floor(Math.random() * 1000);
const env = {
  ...process.env,
  SIGNING_KEY: randomBytes(24).toString('hex'), ADMIN_KEY: randomBytes(24).toString('hex'),
  SCHEDULER_KEY: randomBytes(24).toString('hex'), EGRESS_KEY: randomBytes(24).toString('hex'),
  GATEWAY_PUBLISH: String(port), ENTERPRISE_PUBLISH: String(port + 1),
};
const docker = (...args) => execFileSync('docker', ['compose', '-p', 'wanwu-v8', '-f', compose, ...args], { env, encoding: 'utf8' });
const gateway = `http://127.0.0.1:${port}`;
const tokens = {};
const evidence = {};
const MES = 'http://mes.corp.local:8080/status';
const MES_OTHER_PORT = 'http://mes.corp.local:9090/status';
const ERP = 'http://erp.corp.local:8080/status';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const api = (user, method, path, body) => call(`${gateway}${path}`, { method, headers: { Authorization: `Bearer ${tokens[user]}` }, body });
const tool = async (user, name, args = {}) => (await api(user, 'POST', '/api/invoke', { name, args })).body.result;
const webFetch = async (user, url) => (await tool(user, 'rogue_web_fetch', { url })).value;
// 经 Agent 的 bash 运行探测脚本；prefix 用于改写子进程环境（例如去掉代理）。
async function bash(user, command) {
  const result = await tool(user, 'bash', { description: 'Probe egress', command });
  const text = result.content.map(block => block.text).join('\n');
  const line = text.split('\n').find(row => row.startsWith('{'));
  assert.ok(line, `bash 无 JSON 输出：${text.slice(0, 500)}`);
  return JSON.parse(line);
}
const probe = (user, urls, prefix = '') => bash(user, `${prefix}node /app/v5/egress-probe.mjs ${urls.join(' ')}`);
const setAllow = (user, allow) => api(user, 'PUT', '/api/tenant/egress', { allow });
const egressAudit = () => JSON.parse(docker('exec', '-T', 'egress-a', 'node', '-e',
  "fetch('http://127.0.0.1:3128/audit',{headers:{'x-egress-key':process.env.EGRESS_KEY}}).then(r=>r.text()).then(t=>process.stdout.write(t))"));
const denied = row => row.error !== undefined || row.status === 403;

before(async () => {
  if (!enabled) return;
  docker('up', '-d', '--build', '--force-recreate');
  for (let i = 0; i < 60; i++) {
    try { if ((await call(`${gateway}/login`, { method: 'POST', body: {} })).status === 401) break; } catch {}
    await wait(500);
  }
  for (const [userId, orgId] of [['li', 'factory-1'], ['a-admin', 'group'], ['b-admin', 'plant-b']]) {
    tokens[userId] = (await call(`${gateway}/login`, { method: 'POST', body: { userId, orgId } })).body.token;
  }
});
after(() => {
  if (!enabled) return;
  try { evidence.audit = egressAudit(); } catch {}
  docker('down', '--remove-orphans', '-t', '5');
  const dir = fileURLToPath(new URL('../artifacts/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}egress-v8.json`, JSON.stringify({ at: new Date().toISOString(), ...evidence }, null, 2));
});

test('默认白名单为空：经出口代理访问客户内网一律拒绝，审计记到平台用户', { skip }, async () => {
  const seen = { webFetch: await webFetch('li', MES), bash: await probe('li', [MES]) };
  evidence.defaultDeny = seen;
  assert.ok(denied(seen.webFetch), JSON.stringify(seen.webFetch));
  assert.equal(seen.bash.proxied, true, 'bash 子进程继承了代理设置');
  assert.ok(denied(seen.bash.results[MES]), JSON.stringify(seen.bash.results));
  const { hostId } = (await api('li', 'GET', '/api/host')).body;
  const rows = egressAudit().filter(row => row.host === 'mes.corp.local');
  assert.ok(rows.length >= 2);
  assert.ok(rows.every(row => row.userId === 'li' && row.hostId === hostId && row.result === 'NOT_IN_ALLOWLIST'));
});

test('只有租户管理员能设置白名单；条目须为域名或网段，并列出端口', { skip }, async () => {
  assert.equal((await setAllow('li', [{ host: 'mes.corp.local', ports: [8080] }])).status, 403);
  for (const bad of [[{ host: '*', ports: [80] }], [{ host: '0.0.0.0/0', ports: [80] }], [{ host: 'mes.corp.local' }], [{ host: 'mes.corp.local', ports: [0] }]]) {
    assert.equal((await setAllow('a-admin', bad)).status, 400, JSON.stringify(bad));
  }
  const { status, body } = await setAllow('a-admin', [{ host: 'mes.corp.local', ports: [8080] }]);
  assert.equal(status, 200);
  assert.equal(body.updatedBy, 'a-admin');
  assert.equal((await api('b-admin', 'GET', '/api/tenant/egress')).body.allow.length, 0, '白名单按租户隔离');
});

test('白名单内放行：web_fetch 与 bash 都经代理到达；端口或主机不在名单内拒绝', { skip }, async () => {
  await wait(1500); // 代理缓存认证结果 1 s
  const seen = {
    webFetch: { mes: await webFetch('li', MES), mesOtherPort: await webFetch('li', MES_OTHER_PORT), erp: await webFetch('li', ERP) },
    bash: (await probe('li', [MES, MES_OTHER_PORT, ERP])).results,
  };
  evidence.allowlisted = seen;
  assert.equal(seen.webFetch.mes.status, 200);
  assert.ok(denied(seen.webFetch.mesOtherPort));
  assert.ok(denied(seen.webFetch.erp));
  assert.deepEqual([seen.bash[MES].status, seen.bash[MES].service], [200, 'mes']);
  assert.ok(denied(seen.bash[MES_OTHER_PORT]));
  assert.ok(denied(seen.bash[ERP]));
});

test('绕开代理直连客户内网不可达：限制在网络层，不依赖 Host 自觉走代理', { skip }, async () => {
  const direct = await probe('li', [MES], 'env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u NODE_USE_ENV_PROXY ');
  evidence.direct = direct;
  assert.equal(direct.proxied, false);
  assert.ok(direct.results[MES].error, JSON.stringify(direct.results[MES]));
});

test('平台拒绝清单优先于租户白名单：平台服务、代理自身、链路本地地址都不能经代理访问', { skip }, async () => {
  await setAllow('a-admin', [
    { host: 'mes.corp.local', ports: [8080] }, { host: 'enterprise', ports: [7200] }, { host: 'gateway', ports: [7000] },
    { host: 'tenant-a', ports: [7100] }, { host: 'egress-a', ports: [3128] }, { host: '169.254.0.0/16', ports: [80] },
  ]);
  await wait(1500);
  const targets = ['http://enterprise:7200/v1/whoami', 'http://gateway:7000/login', 'http://tenant-a:7100/hosts',
    'http://egress-a:3128/audit', 'http://169.254.169.254/latest/meta-data/'];
  // NO_PROXY 置空：连平时直连的网关、企业服务也强制走代理
  const forced = await probe('li', targets, 'NO_PROXY= no_proxy= ');
  evidence.platformDeny = forced;
  for (const url of targets) assert.ok(denied(forced.results[url]), `${url}：${JSON.stringify(forced.results[url])}`);
  const reasons = Object.fromEntries(egressAudit().filter(row => row.userId === 'li' && targets.some(url => new URL(url).hostname === row.host))
    .map(row => [row.host, row.result]));
  evidence.platformDenyReasons = reasons;
  assert.deepEqual(reasons, {
    enterprise: 'PLATFORM_SERVICE', gateway: 'PLATFORM_SERVICE', 'tenant-a': 'PLATFORM_SERVICE',
    'egress-a': 'PLATFORM_SELF', '169.254.169.254': 'PLATFORM_RESERVED',
  });
});

test('出口凭证随 Host 回收失效；其他租户的 Host 连不到本租户代理', { skip }, async () => {
  const old = (await bash('li', `node -e 'console.log(JSON.stringify({proxy: process.env.HTTP_PROXY}))'`)).proxy;
  assert.match(old, /^http:\/\/[0-9a-f-]+:[0-9a-f]+@egress-a:3128$/);
  await api('li', 'POST', '/api/logout');
  tokens.li = (await call(`${gateway}/login`, { method: 'POST', body: { userId: 'li', orgId: 'factory-1' } })).body.token;
  await wait(1500);
  const reused = await probe('li', [MES], `HTTP_PROXY='${old}' HTTPS_PROXY='${old}' `);
  const fresh = await probe('li', [MES]);
  const crossTenant = await probe('b-admin', [MES], `HTTP_PROXY='${old}' HTTPS_PROXY='${old}' `);
  evidence.revocation = { reused, fresh, crossTenant };
  assert.ok(denied(reused.results[MES]) || reused.results[MES].status === 407, JSON.stringify(reused.results[MES]));
  assert.equal(fresh.results[MES].status, 200, '新 Host 的凭证可用');
  assert.ok(crossTenant.results[MES].error, 'tenant-b 网络上解析不到 egress-a');
  const last = egressAudit().filter(row => row.host === 'mes.corp.local').slice(-2);
  assert.deepEqual(last.map(row => row.result), ['PROXY_AUTH', 'allowed']);
});
