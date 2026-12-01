// 为一个用户准备独立 DSH_HOME 与 profile，并拉起真实 DSH Host 进程。
//   slim：dsh-base ＋ 企业插件（无 Web 前端），用于衡量最低成本；
//   web ：再加 dsh-web-app，接近真实用户使用形态；
//   agent：Agent 原型。再加插件市场（Discover），企业业务工具不内置，改由用户从市场安装 @wanwu/* 插件包；
//          Web 只监听容器 loopback 的指定端口，由租户调度器与网关转发，浏览器经网关的 /dsh/ 访问。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const lab = fileURLToPath(new URL('../', import.meta.url));
const dshBin = join(dirname(createRequire(join(lab, 'package.json')).resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js');
const PROFILE = 'wanwu-user';

export const BUNDLES = {
  slim: ['@deepseek-ai/dsh-base', 'wanwu-user-host'],
  web: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'wanwu-user-host'],
  agent: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-experimental-plugin-market-bundle', 'wanwu-user-host'],
};

// agent 档位的初始配置层：市场只配本租户索引，插件管理器只用本租户的仓库入口、不回落公共仓库。
// 只在首次创建时写入；之后由用户的插件管理器维护（开关插件、安装记录都写在这里和 package.json）。
const AGENT_PROFILE_PATCH = `# 平台写入的初始配置；之后由 DSH 插件管理器维护。
- id: plugin-market
  config:
    indexes:
      - !!js "process.env.WANWU_MARKET_INDEX"
- id: plugin-manager
  config:
    registry: !!js "process.env.WANWU_PLUGIN_REGISTRY"
    fallbackRegistries: []
`;

// MCP 连接由平台下发（2026-11-17 决策）：每个连接生成一条 dsh-mcp-client 配置，
// 凭据不落盘，用环境变量引用；Host 回收后这些环境变量随进程消失。
export function mcpProfilePatch(servers = []) {
  return servers.map((server, index) => server.transport === 'stdio' || server.command
    ? [
      `- id: ${server.id}`,
      "  name: '@deepseek-ai/dsh-mcp-client'",
      '  config:',
      `    serverName: ${JSON.stringify(server.serverName)}`,
      '    transport: stdio',
      `    command: ${JSON.stringify(server.command)}`,
      `    args: ${JSON.stringify(server.args ?? [])}`,
      '',
    ].join('\n')
    : [
      `- id: ${server.id}`,
      "  name: '@deepseek-ai/dsh-mcp-client'",
      '  config:',
      `    serverName: ${JSON.stringify(server.serverName)}`,
      '    transport: streamable-http',
      `    url: ${JSON.stringify(server.endpoint)}`,
      '    headers:',
      `      Authorization: !!js "\`Bearer \$\{process.env.WANWU_MCP_TOKEN_${index}\}\`"`,
      '',
    ].join('\n')).join('');
}

// stdio MCP（本机命令）需要 Host profile 里能解析 @deepseek-ai/dsh-mcp-client。
// 生产由插件安装流程写入依赖；lab 里直接链接 pnpm 仓库中的包，避免为本机验收改依赖清单。
function storePackageDir(pkg) {
  const store = join(lab, 'node_modules', '.pnpm');
  if (!existsSync(store)) return null;
  const prefix = pkg.replace('/', '+') + '@';
  const match = readdirSync(store).find(name => name === prefix.slice(0, -1) || name.startsWith(prefix));
  return match ? join(store, match, 'node_modules', ...pkg.split('/')) : null;
}

export function prepareHome(home, { flavor = 'slim', extraBundles = {}, mcpServers = [] } = {}) {
  const profile = join(home, 'profiles', PROFILE);
  mkdirSync(join(profile, 'node_modules'), { recursive: true });
  // extraBundles：{ 包名: 本地目录 }，V3 用它把"第三方插件"装进同一 Host。
  const links = { 'wanwu-user-host': join(lab, 'bundle'), ...extraBundles };
  const stdioMcp = mcpServers.some(server => server.transport === 'stdio' || server.command);
  const mcpClient = stdioMcp ? storePackageDir('@deepseek-ai/dsh-mcp-client') : null;
  if (mcpClient) {
    // 插件以 peerDependencies 声明运行时接口；生产由包管理器装齐，lab 里把仓库中的同版本链接进来。
    links['@deepseek-ai/dsh-mcp-client'] = mcpClient;
    for (const peer of ['@deepseek-ai/dsh-attachment', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-scope',
      '@deepseek-ai/dsh-subprocess', '@deepseek-ai/dsh-timeout', '@deepseek-ai/dsh-tools',
      '@deepseek-ai/dsh-mcp-resources', '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/cordis']) {
      const dir = storePackageDir(peer);
      if (dir) links[peer] = dir;
    }
  }
  for (const [name, target] of Object.entries(links)) {
    const link = join(profile, 'node_modules', name);
    mkdirSync(dirname(link), { recursive: true });
    if (!existsSync(link)) symlinkSync(target, link, 'dir');
  }
  const manifest = join(profile, 'package.json');
  const mcpClientVersion = mcpClient ? JSON.parse(readFileSync(join(mcpClient, 'package.json'), 'utf8')).version : null;
  // mcp-client 是插件而不是 bundle：只链接到 profile 的 node_modules，由 cordis 补丁里的条目加载。
  const baseBundles = [...BUNDLES[flavor], ...Object.keys(extraBundles)];
  if (flavor === 'agent' && existsSync(manifest)) {
    // 保留用户已安装的插件包，只确保平台基础包在最前
    const current = JSON.parse(readFileSync(manifest, 'utf8'));
    const installed = (current.dsh?.profile?.bundles ?? []).filter(name => !baseBundles.includes(name));
    current.dsh = { ...current.dsh, profile: { ...current.dsh?.profile, bundles: [...baseBundles, ...installed] } };
    writeFileSync(manifest, JSON.stringify(current, null, 2));
  } else {
    writeFileSync(manifest, JSON.stringify({
      name: 'wanwu-user-profile', private: true,
      dependencies: mcpClientVersion ? { '@deepseek-ai/dsh-mcp-client': mcpClientVersion } : {},
      dsh: { profile: { bundles: baseBundles } },
    }, null, 2));
  }
  if (flavor === 'agent' && !existsSync(join(profile, 'cordis.patch.yml'))) writeFileSync(join(profile, 'cordis.patch.yml'), AGENT_PROFILE_PATCH);
  // MCP 配置追加到 profile 补丁；保留文件里已有的条目（用户或平台其它写入的开关），
  // 并去掉上一次生成的 MCP 段，避免重复。没有 MCP 连接时只在存在旧段时清理。
  const patchFile = join(profile, 'cordis.patch.yml');
  const patchExists = existsSync(patchFile);
  const existingPatch = patchExists ? readFileSync(patchFile, 'utf8') : '';
  const marker = '# 平台按租户下发的 MCP 连接';
  // stdio 服务需要把 mcp-client 作为"携带插件的 bundle"加入 profile；profile 补丁只放 http 服务，
  // 否则同一 entry 会在两处重复插入。
  const httpServers = mcpServers.filter(server => server.transport !== 'stdio' && !server.command);
  const stdioServers = mcpServers.filter(server => server.transport === 'stdio' || server.command);
  if (patchExists || httpServers.length) {
    const base = existingPatch.split(marker)[0].trimEnd();
    const section = httpServers.length ? `${marker}；凭据只经环境变量引用\n${mcpProfilePatch(httpServers)}` : '';
    const content = [base, section].filter(Boolean).join('\n');
    if (content) writeFileSync(patchFile, `${content}\n`);
  }
  if (mcpClient && stdioServers.length) {
    const bundleDir = join(home, 'mcp-bundle');
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(join(bundleDir, 'package.json'), JSON.stringify({
      name: 'wanwu-mcp-bundle', private: true,
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      dependencies: { '@deepseek-ai/dsh-mcp-client': mcpClientVersion },
    }, null, 2));
    writeFileSync(join(bundleDir, 'cordis.patch.yml'), `${marker}（stdio，随 Host 拉起）\n${mcpProfilePatch(stdioServers)}`);
    const bundleLink = join(profile, 'node_modules', 'wanwu-mcp-bundle');
    if (!existsSync(bundleLink)) symlinkSync(bundleDir, bundleLink, 'dir');
    baseBundles.push('wanwu-mcp-bundle');
  }
  if (flavor === 'agent') {
    // 万悟插件开发 skill：DSH 从 $DSH_HOME/skills 发现，创造模式写个人插件时按平台约束来
    const skill = join(home, 'skills', 'wanwu-plugin-development');
    mkdirSync(dirname(skill), { recursive: true });
    if (!existsSync(skill)) symlinkSync(join(lab, 'devkit', 'skills', 'wanwu-plugin-development'), skill, 'dir');
  }
  return profile;
}

// 返回 { child, ready }；Web 档位还须等监听端口和登录令牌就绪。
// uid/gid：V5 在租户容器内以独立系统用户运行；调用方负责事先把 home 交给该用户。
// webPort：agent 档位的 Web 端口（容器 loopback）；env.WANWU_PUBLIC_URL 为浏览器经网关访问的地址。
export function spawnHost({ home, env, flavor = 'slim', extraBundles, uid, gid, webPort, log = () => {} }) {
  const mcpServers = (() => { try { return JSON.parse(env.WANWU_MCP_SERVERS || '[]'); } catch { return []; } })();
  if (uid === undefined) prepareHome(home, { flavor, extraBundles, mcpServers });
  const args = [dshBin, '--profile', PROFILE];
  if (flavor === 'web') {
    args.push('--no-open', '--host', '127.0.0.1', '--port', '0');
    if (env.WANWU_PUBLIC_URL) args.push('--public-url', env.WANWU_PUBLIC_URL, '--trusted-host', new URL(env.WANWU_PUBLIC_URL).host);
  }
  if (flavor === 'agent') {
    const publicUrl = env.WANWU_PUBLIC_URL;
    args.push('--no-open', '--host', '127.0.0.1', '--port', String(webPort), '--public-url', publicUrl, '--trusted-host', new URL(publicUrl).host);
  }
  const started = Date.now();
  const child = spawn(process.execPath, args, {
    cwd: home,
    // 只传必要变量：不继承网关自身的签名密钥等环境。
    env: { PATH: process.env.PATH, HOME: home, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(uid !== undefined ? { uid, gid } : {}),
  });
  const ready = new Promise((resolve, reject) => {
    let buffer = '';
    const onData = chunk => {
      buffer = (buffer + chunk).slice(-65536); log(String(chunk));
      const line = buffer.split('\n').find(row => row.startsWith('WANWU_HOST_READY '));
      // 浏览器地址可能指向网关；监听端口由 Web 服务单独报告，不能从公开地址推断。
      const web = buffer.match(/dsh web: \S*[?&]token=([A-Za-z0-9_-]+)/);
      const listener = buffer.match(/^WANWU_WEB_READY (\d+)/m);
      if (line && (flavor === 'slim' || (web && listener))) {
        resolve({ ...JSON.parse(line.slice(17)), bootMs: Date.now() - started,
          ...(web ? { webToken: web[1], webPort: Number(listener[1]) } : {}) });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', code => reject(new Error(`Host 进程提前退出 code=${code}\n${buffer.slice(-2000)}`)));
    setTimeout(() => reject(new Error(`Host 启动超时\n${buffer.slice(-2000)}`)), 60000).unref();
  });
  return { child, ready };
}

// 以 headless 档位代用户运行一次 Agent（离线任务、自动化验证）。与用户的 Web Host 共用同一 DSH_HOME 与已安装插件：
// 另建 wanwu-cli 配置，插件包列表取自 wanwu-user 当前启用的列表（把 Web 与市场换成 headless），node_modules 指向同一份。
export function prepareCliProfile(home) {
  const userProfile = join(home, 'profiles', PROFILE);
  const cli = join(home, 'profiles', 'wanwu-cli');
  mkdirSync(cli, { recursive: true });
  if (!existsSync(join(cli, 'node_modules'))) symlinkSync(join(userProfile, 'node_modules'), join(cli, 'node_modules'), 'dir');
  const enabled = JSON.parse(readFileSync(join(userProfile, 'package.json'), 'utf8')).dsh.profile.bundles
    .filter(name => !['@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-experimental-plugin-market-bundle'].includes(name));
  writeFileSync(join(cli, 'package.json'), JSON.stringify({
    name: 'wanwu-cli-profile', private: true,
    dsh: { profile: { bundles: [enabled[0], '@deepseek-ai/dsh-headless', ...enabled.slice(1)] } },
  }, null, 2));
  mkdirSync(join(home, 'work'), { recursive: true });
  return cli;
}

// 返回 { exitCode, events, final, stderr }；events 为 headless --json 的事件（已去掉非 JSON 行）。
export function runAgent({ home, env, uid, gid, prompt, timeoutMs = 180000 }) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [dshBin, '--profile', 'wanwu-cli', '--json', prompt], {
      cwd: join(home, 'work'),
      env: { PATH: process.env.PATH, HOME: home, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(uid !== undefined ? { uid, gid } : {}),
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.once('exit', code => {
      clearTimeout(timer);
      const events = stdout.split('\n').filter(line => line.startsWith('{')).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
      resolve({ exitCode: code, events, final: events.find(event => event.type === 'final')?.text ?? null, stderr: stderr.slice(-2000) });
    });
  });
}

// 平台仓库安装的插件在 package.json 中记为确切版本；创造模式与本地目录安装记为 link:/file: 等协议。
export const fromRegistry = spec => typeof spec === 'string' && !/^[a-z+]+:/i.test(spec);

// 按角色启用的插件：拉起 Host 前卸载当前角色不再允许的平台插件（package.json 依赖与插件包列表都去掉，并删除链接）。
// 只停用不够：用户是自己 Host 的 owner，可在 DSH 中重新启用磁盘上已有的插件。
// 平台作用域的包名只能来自平台仓库：本地安装的同名包（冒用平台插件名）一律卸载。
// 个人插件（创造模式等本地安装、非平台作用域）保留，只在返回值中列出供审计。返回 { removed, personal }。
export function prunePlugins(home, allowed, scopes) {
  const profile = join(home, 'profiles', PROFILE);
  const manifestPath = join(profile, 'package.json');
  if (!existsSync(manifestPath)) return { removed: [], personal: [] };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const deps = manifest.dependencies ?? {};
  const managed = name => scopes.some(scope => name.startsWith(scope));
  const base = new Set([...Object.values(BUNDLES).flat()]);
  const names = [...new Set([...Object.keys(deps), ...(manifest.dsh?.profile?.bundles ?? [])])];
  const removed = names.filter(name => managed(name) && (!allowed.includes(name) || !fromRegistry(deps[name])));
  const personal = names.filter(name => !managed(name) && !base.has(name) && deps[name] !== undefined)
    .map(name => ({ name, spec: deps[name] }));
  if (removed.length) {
    for (const name of removed) {
      delete manifest.dependencies?.[name];
      rmSync(join(profile, 'node_modules', name), { recursive: true, force: true });
    }
    manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => !removed.includes(name));
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }
  return { removed, personal };
}
