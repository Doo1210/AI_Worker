// 租户调度器（V5）：在租户容器内以 root 运行，为每个平台用户建立独立系统用户与 0700 的 home，
// 再以该 uid 拉起 DSH Host。只接受持有 SCHEDULER_KEY 的网关调用；Host 控制口仅绑定容器 loopback，
// 由本调度器代理，网关不直连。
//
// 环境变量：SCHEDULER_KEY、TENANT_ID、HOMES_ROOT（默认 /tenant/homes）、HOST_FLAVOR、EXTRA_BUNDLES、
//          SCHEDULER_PORT（默认 7100）、BIND_HOST（默认 0.0.0.0）、
//          MAX_HOSTS（同时存活 Host 上限，0 为不限）、IDLE_SECONDS（空闲回收阈值，0 为不回收；可经 /config 调整）、
//          PLUGIN_SCOPES（agent 档位：平台管理的插件作用域，默认 "@wanwu/,@qingkong/"）。
//
// agent 档位另外提供：/hosts/:id/web/*（HTTP 与 WebSocket 流式转发到该用户的 DSH Web）、
// /hosts/:id/run（以该用户 uid 跑一次 headless Agent）。
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demand } from '../enterprise/policy.js';
import { safeEqual } from '../enterprise/credential.js';
import { announce, call, readJson, send, serve } from '../enterprise/http.js';
import { prepareCliProfile, prepareHome, prunePlugins, runAgent, spawnHost } from '../gateway/host.js';
import { forward, forwardUpgrade } from '../platform/proxy.js';

const env = process.env;
demand(env.SCHEDULER_KEY && env.TENANT_ID, 500, 'CONFIG', '缺少 SCHEDULER_KEY 或 TENANT_ID');
demand(process.getuid() === 0, 500, 'CONFIG', '调度器需要 root 才能为用户切换 uid');
const homesRoot = env.HOMES_ROOT || '/tenant/homes';
const flavor = env.HOST_FLAVOR || 'slim';
const extraBundles = env.EXTRA_BUNDLES ? JSON.parse(env.EXTRA_BUNDLES) : undefined;
// 0711：各用户可进入自己的 home，但不能列出有哪些其他用户。
mkdirSync(homesRoot, { recursive: true });
chmodSync(homesRoot, 0o711);

const maxHosts = Number(env.MAX_HOSTS || 0);
let idleMs = Number(env.IDLE_SECONDS || 0) * 1000;
const hosts = new Map(); // hostId → { child, port, uid, secret, exited, active, lastUsed, info }
const reaped = [];       // { hostId, idleMs }
let userCreation = Promise.resolve();
const live = () => [...hosts.values()].filter(row => !row.exited);
let nextWebPort = 20000; // agent 档位：每个 Host 的 Web 端口（容器 loopback）
const scopes = (env.PLUGIN_SCOPES || '@wanwu/,@qingkong/').split(',');

// 平台用户 → 系统用户；串行执行，避免并发 useradd 冲突。
function systemUser(userId) {
  const name = `wu_${userId.replace(/-/g, '_')}`;
  const run = async () => {
    try { execFileSync('id', ['-u', name], { stdio: 'ignore' }); }
    catch { execFileSync('useradd', ['-M', '-U', '-s', '/bin/bash', '-d', join(homesRoot, userId), name]); }
    return {
      uid: Number(execFileSync('id', ['-u', name]).toString()),
      gid: Number(execFileSync('id', ['-g', name]).toString()),
    };
  };
  const next = userCreation.then(run);
  userCreation = next.catch(() => {});
  return next;
}

async function start({ userId, homeName = userId, hostId, env: hostEnv }) {
  demand(/^[a-z0-9-]{1,30}$/.test(userId ?? '') && typeof hostId === 'string', 400, 'INVALID_HOST', '用户或 Host 标识无效');
  // 离线任务的 Host 用 "<用户>.task-<8 位>" 的独立 home，归该用户的委托系统身份。
  demand(homeName === userId || new RegExp(`^${userId}\\.task-[0-9a-f]{8}$`).test(homeName), 400, 'INVALID_HOST', 'home 名无效');
  demand(hostEnv?.WANWU_HOST_SECRET, 400, 'INVALID_HOST', '缺少 hostSecret');
  const existing = hosts.get(hostId);
  if (existing && !existing.exited) return existing.starting;
  // 先占位再做耗时步骤，并发拉起时上限才算得准；拉起中的 Host 也计入。
  demand(!maxHosts || live().length < maxHosts, 429, 'TENANT_BUSY', `租户运行区已满（${maxHosts} 个 Host），请稍后重试`);
  const record = { userId, homeName, secret: hostEnv.WANWU_HOST_SECRET, hostEnv, exited: false, active: 0, lastUsed: Date.now() };
  hosts.set(hostId, record);
  // 离线任务（委托执行）用该用户的第二个系统身份：与本人在线 Host 不同 uid，读不到它的 /proc/*/environ 与 home，
  // 否则任务里的 bash 能拿到在线 Host 的 hostSecret，换出不带委托范围的凭证（Agent 原型实测发生过）。
  const delegated = homeName !== userId;
  record.starting = (async () => {
    try {
      const { uid, gid } = await systemUser(delegated ? `${userId}.task` : userId);
      const home = join(homesRoot, homeName);
      const userProfile = join(homesRoot, userId, 'profiles', 'wanwu-user');
      if (delegated && flavor === 'agent' && existsSync(userProfile) && !existsSync(join(home, 'profiles', 'wanwu-user'))) {
        // 任务沿用本人已安装、已启用的插件：复制一份配置与 node_modules，不共享目录
        mkdirSync(join(home, 'profiles'), { recursive: true });
        execFileSync('cp', ['-a', userProfile, join(home, 'profiles', 'wanwu-user')]);
      }
      prepareHome(home, { flavor, extraBundles });
      // 每次启动刷新审核快照；索引不可用时仅保留内置只读工具、不沿用旧快照。
      hostEnv.WANWU_READ_ONLY_PLUGINS = '{}';
      hostEnv.WANWU_TOOL_SCOPES = '{}';
      if (flavor === 'agent' && hostEnv.WANWU_PLUGIN_REGISTRY) {
        // pnpm 按仓库地址前缀带令牌；令牌只代表"本租户×当前角色"，可读到的也只是对该角色启用的插件
        const prefix = hostEnv.WANWU_PLUGIN_REGISTRY.replace(/^https?:/, '');
        writeFileSync(join(home, '.npmrc'), `${prefix}:_authToken=${hostEnv.WANWU_REGISTRY_TOKEN ?? ''}\n`);
        // 当前角色的市场索引就是允许清单；读不到索引时不卸载（避免平台故障误删）
        const index = await call(hostEnv.WANWU_MARKET_INDEX).catch(() => null);
        if (index?.status === 200) {
          hostEnv.WANWU_READ_ONLY_PLUGINS = JSON.stringify(index.body.metadata?.wanwuReadOnlyPlugins ?? {});
          // 工具作用域快照与只读快照同源下发；Host 按实际安装的包名/版本匹配后裁剪会话可见工具。
          hostEnv.WANWU_TOOL_SCOPES = JSON.stringify(index.body.metadata?.wanwuToolScopes ?? {});
          const { removed, personal } = prunePlugins(home, index.body.plugins.map(row => row.name), scopes);
          if (removed.length) record.pruned = removed;
          if (personal.length) record.personal = personal;
        }
      }
      execFileSync('chown', ['-R', `${uid}:${gid}`, home]);
      chmodSync(home, 0o700);
      const webPort = flavor === 'agent' ? nextWebPort++ : undefined;
      const { child, ready } = spawnHost({ home, env: hostEnv, flavor, extraBundles, uid, gid, webPort });
      Object.assign(record, { child, uid, gid, home, webPort });
      record.done = new Promise(resolve => child.once('exit', () => { record.exited = true; resolve(); }));
      const { port, pid, bootMs, webToken } = await ready;
      Object.assign(record, { port, lastUsed: Date.now(), info: { pid, uid, bootMs, tenantId: env.TENANT_ID,
        ...(webToken ? { webToken } : {}), ...(record.pruned ? { prunedPlugins: record.pruned } : {}),
        ...(record.personal ? { personalPlugins: record.personal } : {}) } });
      return record.info;
    } catch (error) {
      record.child?.kill('SIGKILL');
      record.exited = true;
      hosts.delete(hostId);
      throw error;
    }
  })();
  return record.starting;
}

// 空闲回收：没有进行中的请求且超过阈值未被使用。网关在下次请求收到 410 后按当前会话重新拉起。
setInterval(() => {
  if (!idleMs) return;
  const now = Date.now();
  for (const [hostId, record] of hosts) {
    if (record.exited || record.reaping || !record.info || record.active || now - record.lastUsed < idleMs) continue;
    record.reaping = true;
    reaped.push({ hostId, idleMs: now - record.lastUsed });
    record.child.kill('SIGTERM');
  }
}, 1000).unref();

const statusField = (pid, key) => {
  try { return Number(readFileSync(`/proc/${pid}/status`, 'utf8').match(new RegExp(`${key}:\\s+(\\d+)`))[1]); } catch { return null; }
};
const cgroupText = name => { try { return readFileSync(`/sys/fs/cgroup/${name}`, 'utf8'); } catch { return null; } };
const cgroup = name => { const text = cgroupText(name); return text === null ? null : Number(text); };
function memoryStat(keys) {
  try {
    return Object.fromEntries(readFileSync('/sys/fs/cgroup/memory.stat', 'utf8').trim().split('\n')
      .map(line => line.split(' ')).filter(([key]) => keys.includes(key)).map(([key, value]) => [key, Number(value)]));
  } catch { return null; }
}
function stats() {
  const now = Date.now();
  const rows = live().filter(row => row.info).map(row => ({
    userId: row.userId, task: row.homeName !== row.userId, uid: row.uid, rssKB: statusField(row.info.pid, 'VmRSS'), threads: statusField(row.info.pid, 'Threads'),
    idleMs: now - row.lastUsed, active: row.active,
  }));
  return {
    tenantId: env.TENANT_ID, maxHosts, idleSeconds: idleMs / 1000, live: live().length, ready: rows.length,
    reaped: reaped.length, memoryBytes: cgroup('memory.current'), memoryPeakBytes: cgroup('memory.peak'),
    memoryStat: memoryStat(['anon', 'file', 'shmem']),
    cpuUsageUsec: Number(cgroupText('cpu.stat')?.match(/usage_usec (\d+)/)?.[1] ?? NaN),
    pids: cgroup('pids.current'), hosts: rows,
  };
}

// /hosts/:id/web/* → 该 Host 的 DSH Web。原样保留 Host/Origin 头，DSH 按 --trusted-host 校验浏览器来源。
function webRoute(req) {
  const match = req.url.match(/^\/hosts\/([^/]+)\/web(\/.*)?$/);
  if (!match) return null;
  if (!safeEqual(req.headers['x-scheduler-key'], env.SCHEDULER_KEY)) return { error: 403 };
  const record = hosts.get(match[1]);
  if (!record?.webPort || record.exited) return { error: 410 };
  record.lastUsed = Date.now();
  return { record, target: { port: record.webPort, path: match[2] || '/', headers: { 'x-scheduler-key': undefined } } };
}

const server = await serve('scheduler', async (req, url) => {
  demand(safeEqual(req.headers['x-scheduler-key'], env.SCHEDULER_KEY), 403, 'SCHEDULER_DENIED', '调度器密钥错误');
  demand(req.method === 'POST', 405, 'METHOD', '仅接受 POST');
  const body = await readJson(req, 2 * 1024 * 1024);
  if (url.pathname === '/hosts') return [200, await start(body)];
  if (url.pathname === '/stats') return [200, stats()];
  if (url.pathname === '/config') {
    if (body.idleSeconds !== undefined) idleMs = Number(body.idleSeconds) * 1000;
    return [200, { idleSeconds: idleMs / 1000, maxHosts }];
  }
  const match = url.pathname.match(/^\/hosts\/([^/]+)\/(request|kill|run)$/);
  demand(match, 404, 'NOT_FOUND', '接口不存在');
  const record = hosts.get(match[1]);
  demand(record, 404, 'HOST_NOT_FOUND', 'Host 不存在');
  if (match[2] === 'kill') {
    await record.starting?.catch(() => {});
    if (!record.exited) record.child.kill(body.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM');
    await record.done;
    return [200, { ok: true }];
  }
  demand(!record.exited, 410, 'HOST_GONE', 'Host 已退出');
  if (match[2] === 'run') {
    demand(typeof body.prompt === 'string' && body.prompt.trim(), 400, 'INVALID_PROMPT', '缺少 prompt');
    record.active++;
    try {
      prepareCliProfile(record.home);
      execFileSync('chown', ['-R', `${record.uid}:${record.gid}`, join(record.home, 'profiles', 'wanwu-cli'), join(record.home, 'work')]);
      return [200, await runAgent({ home: record.home, env: record.hostEnv, uid: record.uid, gid: record.gid, prompt: body.prompt, timeoutMs: body.timeoutMs })];
    } finally {
      record.active--;
      record.lastUsed = Date.now();
    }
  }
  demand(['/invoke', '/health', '/plugins'].includes(body.path) || /^\/personal\/[a-zA-Z0-9_/-]+$/.test(body.path),
    400, 'INVALID_PATH', '不支持的 Host 接口');
  record.active++;
  try {
    const result = await call(`http://127.0.0.1:${record.port}${body.path}`, {
      method: body.body ? 'POST' : 'GET', headers: { 'x-wanwu-host-secret': record.secret }, body: body.body,
    });
    return [result.status, result.body];
  } finally {
    record.active--;
    record.lastUsed = Date.now();
  }
}, {
  port: Number(env.SCHEDULER_PORT || 7100), host: env.BIND_HOST || '0.0.0.0',
  raw: (req, res) => {
    const route = webRoute(req);
    if (!route) return false;
    if (route.error) { send(res, route.error, { code: route.error === 410 ? 'HOST_GONE' : 'SCHEDULER_DENIED' }); return true; }
    forward(req, res, route.target);
    return true;
  },
});
// WebSocket 连接存续期间算作"使用中"，空闲回收不会断开正在使用的会话
server.on('upgrade', (req, socket, head) => {
  const route = webRoute(req);
  if (!route || route.error) { socket.end(`HTTP/1.1 ${route?.error ?? 404} Rejected\r\n\r\n`); return; }
  route.record.active++;
  socket.once('close', () => { route.record.active--; route.record.lastUsed = Date.now(); });
  forwardUpgrade(req, socket, head, route.target);
});

announce('SCHEDULER_READY', { port: server.address().port, tenantId: env.TENANT_ID });
const shutdown = async () => {
  await Promise.all(live().filter(row => row.child).map(row => { row.child.kill('SIGTERM'); return row.done; }));
  server.close(() => process.exit(0));
};
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
