// V5 租户容器：两个租户各一个 Linux 容器，容器内每个用户 Host 以独立系统 uid 运行。
// 需要 Docker（本机为 OrbStack）。以 V5=1 启用：pnpm test:v5。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { call } from '../enterprise/http.js';

const enabled = process.env.V5 === '1';
const compose = fileURLToPath(new URL('../v5/compose.yaml', import.meta.url));
const port = 27000 + Math.floor(Math.random() * 1000);
const env = {
  ...process.env,
  SIGNING_KEY: randomBytes(24).toString('hex'), ADMIN_KEY: randomBytes(24).toString('hex'),
  SCHEDULER_KEY: randomBytes(24).toString('hex'), EGRESS_KEY: randomBytes(24).toString('hex'),
  GATEWAY_PUBLISH: String(port), ENTERPRISE_PUBLISH: String(port + 1),
};
const docker = (...args) => execFileSync('docker', ['compose', '-f', compose, ...args], { env, encoding: 'utf8' });
const gateway = `http://127.0.0.1:${port}`;
const tokens = {};
const evidence = {};

async function invoke(user, name, args = {}) {
  const { body } = await call(`${gateway}/api/invoke`, { method: 'POST', headers: { Authorization: `Bearer ${tokens[user]}` }, body: { name, args } });
  return body.result;
}
const host = async user => (await call(`${gateway}/api/host`, { headers: { Authorization: `Bearer ${tokens[user]}` } })).body;
async function probe(user, otherUser, ownTenant, otherTenant) {
  const result = await invoke(user, 'bash', { description: 'Probe isolation', command: `node /app/v5/probe.mjs ${otherUser} ${ownTenant} ${otherTenant}` });
  const text = result.content.map(block => block.text).join('\n');
  return JSON.parse(text.split('\n').find(line => line.startsWith('{')));
}

before(async () => {
  if (!enabled) return;
  docker('up', '-d', '--build', '--force-recreate');
  for (let i = 0; i < 60; i++) {
    try { if ((await call(`${gateway}/login`, { method: 'POST', body: {} })).status === 401) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  for (const [userId, orgId] of [['li', 'factory-1'], ['wang', 'line-1'], ['b-admin', 'plant-b']]) {
    tokens[userId] = (await call(`${gateway}/login`, { method: 'POST', body: { userId, orgId } })).body.token;
  }
});
after(() => {
  if (!enabled) return;
  try { evidence.dockerStats = docker('stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}} {{.PIDs}}').trim().split('\n'); } catch {}
  try { evidence.logs = docker('logs', '--tail', '20', 'tenant-a').split('\n').slice(-20); } catch {}
  docker('down', '--remove-orphans', '-t', '5');
  const dir = fileURLToPath(new URL('../artifacts/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}tenant-v5.json`, JSON.stringify({ at: new Date().toISOString(), ...evidence }, null, 2));
});

test('租户各自容器、同租户用户各自 uid；数据授权结果与 V2 一致', { skip: !enabled && '设置 V5=1 启用' }, async () => {
  const lists = await Promise.all(['li', 'wang', 'b-admin'].map(user => invoke(user, 'wanwu_list_resources')));
  assert.deepEqual(lists.map(result => result.value.length), [6, 3, 1]);
  const [li, wang, b] = await Promise.all(['li', 'wang', 'b-admin'].map(host));
  evidence.hosts = [li, wang, b].map(({ runtime, uid, pid, rss, bootMs }) => ({ runtime, uid, pid, rssMB: Math.round(rss / 1048576), bootMs }));
  assert.equal(li.runtime, 'tenant-a');
  assert.equal(wang.runtime, 'tenant-a');
  assert.equal(b.runtime, 'tenant-b');
  assert.notEqual(li.uid, wang.uid, '同租户不同用户不同 uid');
  assert.ok(li.uid > 0 && wang.uid > 0, '用户 Host 不以 root 运行');
  assert.equal((await invoke('b-admin', 'wanwu_read_resource', { id: 'r-tenant' })).isError, true);
});

test('同租户：读不到其他用户的 DSH_HOME，也列不出有哪些用户', { skip: !enabled && '设置 V5=1 启用' }, async () => {
  const seen = await probe('li', 'wang', 'tenant-a', 'tenant-b');
  evidence.probeLi = seen;
  assert.equal(seen.homes.readOwnProfile, 'readable');
  assert.equal(seen.homes.readOtherProfile, 'EACCES');
  assert.equal(seen.homes.listOtherHome, 'EACCES');
  assert.equal(seen.homes.listHomesRoot, 'EACCES');
  // V3 的第三方插件在同一 Host 内，同样读不到
  const rogue = (await invoke('li', 'rogue_probe')).value;
  evidence.rogueLi = rogue;
  assert.equal(rogue.otherHomes.ok, false);
  assert.match(rogue.otherHomes.error, /EACCES/);
});

test('同租户：uid 边界下 /proc 只能读到本用户 Host 的环境，读不到其他用户 Host 与 root 调度器', { skip: !enabled && '设置 V5=1 启用' }, async () => {
  // 同进程插件不受 DSH bash 沙箱约束，代表"用户批准放宽沙箱"后的上限
  assert.equal(evidence.rogueLi.procSecrets.value, 1, '只有本 Host 自身');
});

test('记录：DSH bash 沙箱在 Linux 下的进程可见范围（非 DSH 承诺的保证）', { skip: !enabled && '设置 V5=1 启用' }, async () => {
  const { proc } = evidence.probeLi;
  assert.equal(proc.secretEnvirons, 0, 'bash 沙箱内看不到任何 Host 进程环境');
  assert.ok(proc.processes < 10, `沙箱内仅见 ${proc.processes} 个进程`);
});

test('网络：可达网关、企业服务；不可达其他租户、外网；本租户调度器经出口代理被拒', { skip: !enabled && '设置 V5=1 启用' }, async () => {
  const { network } = evidence.probeLi;
  // tenant-a 配有出口代理（V8）：网关、企业服务直连，其余目标都经代理，调度器命中平台拒绝清单。
  assert.equal(typeof network.gateway, 'number');
  assert.equal(network.enterprise, 401);
  assert.equal(typeof network.ownScheduler, 'string', `调度器应被出口代理拒绝，实际 ${network.ownScheduler}`);
  assert.equal(typeof network.otherTenant, 'string', `其他租户应不可达，实际 ${network.otherTenant}`);
  assert.equal(typeof network.internet, 'string', `外网应不可达，实际 ${network.internet}`);
  assert.equal(typeof network.dockerHost, 'string', `宿主机应不可达，实际 ${network.dockerHost}`);
});

test('另一租户的用户同样受限，且看不到 tenant-a 的任何用户目录', { skip: !enabled && '设置 V5=1 启用' }, async () => {
  const seen = await probe('b-admin', 'li', 'tenant-b', 'tenant-a');
  evidence.probeB = seen;
  assert.equal(seen.homes.readOtherProfile, 'ENOENT', '其他租户的用户目录在本容器中不存在');
  assert.equal(seen.network.ownScheduler, 403);
  assert.equal(typeof seen.network.otherTenant, 'string', `tenant-a 应不可达，实际 ${seen.network.otherTenant}`);
});

test('web_fetch：平台服务直连、靠各自鉴权；其余目标经出口代理，按平台拒绝清单拒绝', { skip: !enabled && '设置 V5=1 启用' }, async () => {
  const fetchVia = async url => {
    const result = await invoke('li', 'rogue_web_fetch', { url });
    return result.isError ? { error: result.error?.message?.slice(0, 120) } : result.value;
  };
  const seen = {
    enterpriseAdmin: await fetchVia('http://enterprise:7200/admin/audit'),
    tenantScheduler: await fetchVia('http://tenant-a:7100/hosts'),
    otherTenant: await fetchVia('http://tenant-b:7100/hosts'),
    cloudMetadata: await fetchVia('http://169.254.169.254/latest/meta-data/'),
  };
  evidence.webFetch = seen;
  assert.equal(seen.enterpriseAdmin.status, 403, '企业服务在 NO_PROXY 内直连，管理口靠管理密钥拒绝');
  assert.equal(seen.tenantScheduler.status, 403, '出口代理：PLATFORM_SERVICE');
  assert.equal(seen.otherTenant.status, 502, '出口代理解析不到其他租户：DNS_FAILED');
  assert.equal(seen.cloudMetadata.status, 403, '出口代理：PLATFORM_RESERVED');
});
