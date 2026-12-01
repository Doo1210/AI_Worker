// 在开发者本机拉起真实 DSH Host（dsh-base ＋ 开发用 Host 插件 ＋ 被测插件），不需要平台、模型或容器。
// 被测插件以符号链接装进独立 DSH_HOME（默认 <插件目录>/.wanwu-dev/home），改代码后重启即可。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const devkit = fileURLToPath(new URL('../', import.meta.url));
const PROFILE = 'wanwu-dev';

export function dshBin() {
  return join(dirname(createRequire(join(devkit, 'package.json')).resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js');
}

// 插件目录 → { name, rowId, dir }；rowId 取补丁里第一个 insert 行的 id，用来覆盖该行配置
function describe(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const patch = manifest.dsh?.bundle?.patch;
  const text = patch && existsSync(join(dir, patch)) ? readFileSync(join(dir, patch), 'utf8') : '';
  return { name: manifest.name, rowId: text.match(/-\s+id:\s*['"]?([\w.-]+)/)?.[1], dir };
}

// 开发配置：<插件目录>/wanwu-dev.json，
//   { with: [依赖的其他插件目录], fixtures: 路径, config: { 行id: 配置 }, platform: 布尔, identity: { user, org } }
export function readDevConfig(dir) {
  const file = join(dir, 'wanwu-dev.json');
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return {
    with: (raw.with ?? []).map(path => resolve(dir, path)),
    fixtures: raw.fixtures ? resolve(dir, raw.fixtures) : (existsSync(join(dir, 'dev/fixtures.json')) ? join(dir, 'dev/fixtures.json') : undefined),
    config: raw.config ?? {},
    platform: Boolean(raw.platform),
    identity: raw.identity,
  };
}

export function prepareDevHome(home, plugins, config = {}) {
  rmSync(home, { recursive: true, force: true });
  const profile = join(home, 'profiles', PROFILE);
  mkdirSync(join(profile, 'node_modules'), { recursive: true });
  const link = (name, target) => {
    const path = join(profile, 'node_modules', name);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path, 'dir');
  };
  link('wanwu-dev-host', join(devkit, 'dev-host'));
  for (const plugin of plugins) link(plugin.name, plugin.dir);
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'wanwu-dev-profile', private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'wanwu-dev-host', ...plugins.map(plugin => plugin.name)] } },
  }, null, 2));
  // 插件配置：按行 id 覆盖（JSON 是合法的 YAML）
  const rows = Object.entries(config).map(([id, value]) => `- id: ${id}\n  config: ${JSON.stringify(value)}`);
  if (rows.length) writeFileSync(join(profile, 'cordis.patch.yml'), `${rows.join('\n')}\n`);
  return profile;
}

// 平台模式：本机拉起企业服务（真实验签、实时目录、V1 策略、平台适配层）与模拟上游（万悟 /v1、DES）。
// 服务凭据只在企业服务进程中，开发 Host 拿到的只有签名密钥（代替网关签发短时凭证）。
const lab = join(devkit, '..');
function startService(script, tag, env) {
  const child = spawn(process.execPath, [join(lab, script)], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let buffer = '';
  const ready = new Promise((resolveReady, reject) => {
    const onData = chunk => {
      buffer = (buffer + chunk).slice(-16384);
      const line = buffer.split('\n').find(row => row.startsWith(`${tag} `));
      if (line) resolveReady(JSON.parse(line.slice(tag.length + 1)));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', code => reject(new Error(`${script} 提前退出 code=${code}\n${buffer}`)));
  });
  return { child, ready };
}

export async function startMockPlatform() {
  const key = () => randomBytes(24).toString('hex');
  const keys = { signing: key(), admin: key(), upstream: key() };
  const upstream = startService('enterprise/upstream-mock.js', 'UPSTREAM_READY', { UPSTREAM_TOKEN: keys.upstream });
  const upstreamUrl = `http://127.0.0.1:${(await upstream.ready).port}`;
  const enterprise = startService('enterprise/service.js', 'ENTERPRISE_READY', {
    ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin,
    UPSTREAM_WANWU_URL: upstreamUrl, UPSTREAM_WANWU_TOKEN: keys.upstream, UPSTREAM_DES_URL: upstreamUrl, UPSTREAM_DES_TOKEN: keys.upstream,
  });
  const enterpriseUrl = `http://127.0.0.1:${(await enterprise.ready).port}`;
  const children = [upstream.child, enterprise.child];
  const reap = () => children.forEach(child => child.kill('SIGTERM'));
  process.once('exit', reap);
  return {
    enterpriseUrl, upstreamUrl, signingKey: keys.signing, adminKey: keys.admin,
    audit: () => fetch(`${enterpriseUrl}/admin/audit`, { headers: { 'x-admin-key': keys.admin } }).then(res => res.json()),
    upstreamCalls: () => fetch(`${upstreamUrl}/admin/calls`).then(res => res.json()),
    // 模拟目录变更（停用、调岗），验证插件在主体失效时的表现
    updateUser: (id, patch) => fetch(`${enterpriseUrl}/admin/users/${id}`, { method: 'POST', headers: { 'x-admin-key': keys.admin, 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(res => res.json()),
    stop: () => Promise.all(children.map(child => new Promise(done => { if (child.exitCode !== null) return done(); child.once('exit', done); child.kill('SIGTERM'); })))
      .then(() => process.off('exit', reap)),
  };
}

// 返回 { port, token, pid, tools(), invoke(), calls(), inspect(), as(), stop(), platform? }
export async function startDevHost({ dir, with: extra, fixtures, config, home, platform: usePlatform, identity, log = () => {} } = {}) {
  dir = resolve(dir ?? '.');
  const dev = readDevConfig(dir);
  const platform = (usePlatform ?? dev.platform) ? await startMockPlatform() : null;
  const plugins = [describe(dir), ...(extra ?? dev.with).map(describe)];
  home = resolve(home ?? join(dir, '.wanwu-dev', 'home'));
  prepareDevHome(home, plugins, config ?? dev.config);
  const token = randomBytes(16).toString('hex');
  const child = spawn(process.execPath, [dshBin(), '--profile', PROFILE], {
    cwd: home,
    env: {
      PATH: process.env.PATH, HOME: home, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1',
      WANWU_DEV_TOKEN: token, WANWU_DEV_PLUGINS: JSON.stringify(plugins.map(plugin => plugin.dir)),
      ...(fixtures ?? dev.fixtures ? { WANWU_DEV_FIXTURES: resolve(fixtures ?? dev.fixtures) } : {}),
      ...(platform ? { WANWU_DEV_ENTERPRISE_URL: platform.enterpriseUrl, WANWU_DEV_SIGNING_KEY: platform.signingKey,
        WANWU_DEV_IDENTITY: JSON.stringify(identity ?? dev.identity ?? { user: 'li', org: 'factory-1' }) } : {}),
      ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {}),
      ...(process.env.HTTP_PROXY ? { HTTP_PROXY: process.env.HTTP_PROXY } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // 调用方进程退出时一并结束开发 Host，避免残留
  const reap = () => child.kill('SIGTERM');
  process.once('exit', reap);
  child.once('exit', () => process.off('exit', reap));
  let buffer = '';
  const ready = await new Promise((resolveReady, reject) => {
    const onData = chunk => {
      buffer = (buffer + chunk).slice(-65536); log(String(chunk));
      const line = buffer.split('\n').find(row => row.startsWith('WANWU_DEV_READY '));
      if (line) resolveReady(JSON.parse(line.slice('WANWU_DEV_READY '.length)));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', code => reject(new Error(`开发 Host 提前退出 code=${code}\n${buffer.slice(-3000)}`)));
    setTimeout(() => reject(new Error(`开发 Host 启动超时\n${buffer.slice(-3000)}`)), 60000).unref();
  });
  return { ...connect({ port: ready.port, token }), pid: ready.pid, child, home, plugins, platform,
    output: () => buffer,
    stop: async () => {
      await new Promise(done => { if (child.exitCode !== null) return done(); child.once('exit', done); child.kill('SIGTERM'); });
      await platform?.stop();
    } };
}

// 连接一个已在运行的开发 Host（`wanwu-plugin dev` 写下的 .wanwu-dev/host.json）
export function connect({ port, token }) {
  const call = async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { 'x-wanwu-dev-token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`${path} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  return {
    port, token,
    tools: async () => (await call('/health')).tools,
    // 返回 DSH 工具结果；result.value 是规范值，isError 表示工具报错，guard 表示被子 Agent 只读守卫拒绝
    // as：{ user, org }，平台模式下只对这一次调用切换身份
    invoke: (name, args = {}, { asSubagent = false, as } = {}) => call('/invoke', { method: 'POST', body: { name, args, asSubagent, as } }),
    // 切换之后所有调用的默认身份（平台模式）
    as: (user, org) => call('/as', { method: 'POST', body: { user, org } }),
    calls: ({ reset = false } = {}) => call('/calls', { method: reset ? 'DELETE' : 'GET' }),
    inspect: (query = {}) => call('/inspect', { method: 'POST', body: query }),
  };
}
