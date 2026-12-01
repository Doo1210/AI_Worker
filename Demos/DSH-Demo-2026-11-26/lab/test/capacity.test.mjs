// V7 容量与回收：单个租户容器内逐批拉起几十个用户 Host，记录内存与启动耗时；
// 验证到上限时拒绝新用户、空闲回收释放资源、回收后用户无感重新拉起。
// 需要 Docker（本机为 OrbStack）。以 V7=1 启用：pnpm test:v7。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { call } from '../enterprise/http.js';

const enabled = process.env.V7 === '1';
const skip = !enabled && '设置 V7=1 启用';
const MAX_HOSTS = Number(process.env.V7_MAX_HOSTS || 30);
const BATCH = Number(process.env.V7_BATCH || 6);
const LOAD_USERS = MAX_HOSTS + 2;
const compose = fileURLToPath(new URL('../v5/compose.yaml', import.meta.url));
const port = 28000 + Math.floor(Math.random() * 1000);
const env = {
  ...process.env,
  SIGNING_KEY: randomBytes(24).toString('hex'), ADMIN_KEY: randomBytes(24).toString('hex'),
  SCHEDULER_KEY: randomBytes(24).toString('hex'), EGRESS_KEY: randomBytes(24).toString('hex'),
  GATEWAY_PUBLISH: String(port), ENTERPRISE_PUBLISH: String(port + 1),
  LOAD_USERS: String(LOAD_USERS), MAX_HOSTS: String(MAX_HOSTS),
  TENANT_MEM: process.env.V7_TENANT_MEM || '6g', TENANT_PIDS: '4096',
};
const docker = (...args) => execFileSync('docker', ['compose', '-p', 'wanwu-v7', '-f', compose, ...args], { env, encoding: 'utf8' });
const gateway = `http://127.0.0.1:${port}`;
const users = Array.from({ length: LOAD_USERS }, (_, i) => `load-${String(i + 1).padStart(2, '0')}`);
const tokens = {};
const evidence = { params: { MAX_HOSTS, BATCH, tenantMem: env.TENANT_MEM }, ramp: [] };

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const mb = bytes => Math.round(bytes / 1048576);
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];
// 调度器只在租户 internal 网络上，经容器内 node 调用。
function scheduler(path, body = {}) {
  const script = `fetch('http://127.0.0.1:7100${path}',{method:'POST',headers:{'x-scheduler-key':process.env.SCHEDULER_KEY,'content-type':'application/json'},body:process.argv[1]}).then(r=>r.text()).then(t=>process.stdout.write(t))`;
  return JSON.parse(docker('exec', '-T', 'tenant-a', 'node', '-e', script, JSON.stringify(body)));
}
async function invoke(user) {
  const started = Date.now();
  const { status, body } = await call(`${gateway}/api/invoke`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens[user]}` }, body: { name: 'wanwu_list_resources', args: {} },
  });
  return { status, body, ms: Date.now() - started };
}
const hostOf = async user => (await call(`${gateway}/api/host`, { headers: { Authorization: `Bearer ${tokens[user]}` } })).body;
const snapshot = () => {
  const s = scheduler('/stats');
  const rss = s.hosts.map(row => row.rssKB / 1024);
  return {
    live: s.live, memoryMB: mb(s.memoryBytes), anonMB: mb(s.memoryStat.anon), fileMB: mb(s.memoryStat.file), pids: s.pids,
    rssAvgMB: rss.length ? Math.round(rss.reduce((a, b) => a + b, 0) / rss.length) : 0,
    threadsPerHost: s.hosts[0]?.threads ?? null, reaped: s.reaped,
  };
};

before(async () => {
  if (!enabled) return;
  docker('up', '-d', '--build', '--force-recreate');
  for (let i = 0; i < 60; i++) {
    try { if ((await call(`${gateway}/login`, { method: 'POST', body: {} })).status === 401) break; } catch {}
    await wait(500);
  }
  for (const userId of users) {
    tokens[userId] = (await call(`${gateway}/login`, { method: 'POST', body: { userId, orgId: 'factory-1' } })).body.token;
  }
});
after(() => {
  if (!enabled) return;
  try { evidence.dockerStats = docker('stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}} {{.PIDs}}').trim().split('\n'); } catch {}
  docker('down', '--remove-orphans', '-t', '5');
  const dir = fileURLToPath(new URL('../artifacts/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}capacity-v7.json`, JSON.stringify({ at: new Date().toISOString(), ...evidence }, null, 2));
});

test(`逐批拉起到 ${MAX_HOSTS} 个 Host：记录容器内存、单 Host 增量与首次调用耗时`, { skip }, async () => {
  evidence.baseline = snapshot();
  for (let from = 0; from < MAX_HOSTS; from += BATCH) {
    const batch = users.slice(from, Math.min(from + BATCH, MAX_HOSTS));
    const results = await Promise.all(batch.map(invoke));
    for (const [i, result] of results.entries()) {
      assert.equal(result.status, 200, `${batch[i]} 拉起失败：${JSON.stringify(result.body)}`);
      assert.equal(result.body.result.value.length, 4, '一号工厂编辑可见 4 条（非所有者，无私有与授权资源）');
    }
    const ms = results.map(result => result.ms);
    evidence.ramp.push({ concurrent: batch.length, coldInvokeMs: { p50: percentile(ms, 0.5), max: Math.max(...ms) }, ...snapshot() });
  }
  const first = evidence.ramp[0], last = evidence.ramp.at(-1);
  evidence.perHostMB = Math.round((last.memoryMB - first.memoryMB) / (last.live - first.live));
  assert.equal(last.live, MAX_HOSTS);
  // 全部空闲时的 CPU 占用（容器 cgroup 累计值之差）
  const cpu0 = scheduler('/stats').cpuUsageUsec;
  await wait(10000);
  evidence.idleCpuCores = Number(((scheduler('/stats').cpuUsageUsec - cpu0) / 10e6).toFixed(3));
  // 已在线用户的后续调用应很快（不再拉起）
  const warm = await Promise.all(users.slice(0, BATCH).map(invoke));
  evidence.warmInvokeMs = { p50: percentile(warm.map(row => row.ms), 0.5), max: Math.max(...warm.map(row => row.ms)) };
  assert.ok(warm.every(row => row.status === 200));
});

test('到达上限：新用户立即得到 429 TENANT_BUSY，已在线用户不受影响', { skip }, async () => {
  const extra = users[MAX_HOSTS];
  const rejected = await invoke(extra);
  evidence.busy = { status: rejected.status, code: rejected.body.code, ms: rejected.ms };
  assert.equal(rejected.status, 429);
  assert.equal(rejected.body.code, 'TENANT_BUSY');
  assert.ok(rejected.ms < 2000, `拒绝应快速返回，实际 ${rejected.ms} ms`);
  assert.equal((await invoke(users[0])).status, 200);
  assert.equal(snapshot().live, MAX_HOSTS, '被拒绝的请求不占位');
});

test('空闲回收：持续使用的 Host 保留，其余回收并释放内存；被回收用户下次调用无感重新拉起', { skip }, async () => {
  const keep = users[0], victim = users[1];
  const before = { hostId: (await hostOf(victim)).hostId, ...snapshot() };
  scheduler('/config', { idleSeconds: 8 });
  const started = Date.now();
  // keep 每 2 秒用一次，其余不再调用。
  while (Date.now() - started < 20000) {
    assert.equal((await invoke(keep)).status, 200);
    await wait(2000);
  }
  scheduler('/config', { idleSeconds: 0 });
  await wait(2000);
  const afterReap = snapshot();
  evidence.reap = { before: { live: before.live, memoryMB: before.memoryMB }, after: afterReap };
  assert.equal(afterReap.live, 1, '只剩持续使用的 Host');
  assert.ok(afterReap.memoryMB < before.memoryMB / 4, `内存应大幅回落：${before.memoryMB} → ${afterReap.memoryMB} MB`);

  const again = await invoke(victim);
  assert.equal(again.status, 200, `回收后应自动重新拉起：${JSON.stringify(again.body)}`);
  const now = await hostOf(victim);
  assert.notEqual(now.hostId, before.hostId, '是新的 Host');
  evidence.reap.respawnInvokeMs = again.ms;
  // 回收腾出名额后，之前被拒的用户可以进入
  assert.equal((await invoke(users[MAX_HOSTS])).status, 200);
});

test('登录高峰：回收后同时拉起一批 Host，记录启动耗时分布', { skip }, async () => {
  const storm = users.slice(2, 2 + Math.min(20, MAX_HOSTS - 3));
  const before = snapshot();
  const results = await Promise.all(storm.map(invoke));
  assert.ok(results.every(row => row.status === 200), JSON.stringify(results.find(row => row.status !== 200)?.body));
  const ms = results.map(row => row.ms);
  const boot = await Promise.all(storm.map(async user => (await hostOf(user)).bootMs));
  evidence.storm = {
    concurrent: storm.length, coldInvokeMs: { p50: percentile(ms, 0.5), p95: percentile(ms, 0.95), max: Math.max(...ms) },
    hostBootMs: { p50: percentile(boot, 0.5), max: Math.max(...boot) }, before: before.memoryMB, after: snapshot(),
  };
});
