// 一键启动本机开发栈：企业服务、造价与通用工作台业务域、模型网关（可选）、插件平台、边缘网关、工作台前端。
// 默认不需要任何模型 Key、不依赖 Docker：模型走协议替身，私有仓库走本地桩。
//
//   cd lab && pnpm devstack                 # 全栈，模型替身 + 仓库桩
//   MODEL_MODE=off pnpm devstack            # 不启动模型网关（对话不可用，平台用量显示未启用）
//   MODEL_MODE=real MODEL_API_KEY=sk-... pnpm devstack   # 真实模型（上游默认 DeepSeek）
//   MODEL_MODE=magpie pnpm devstack                       # 本机 Magpie（默认 Auto DeepSeek V4.1 Flash）
//   REGISTRY_MODE=verdaccio REGISTRY_URL=http://127.0.0.1:4873 pnpm devstack  # 用真实仓库
//
// 所有进程都是本机独立进程；Ctrl-C 会依次停掉。业务数据写在 DATA_DIR（默认临时目录）。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const lab = dirname(dirname(fileURLToPath(import.meta.url)));
const env = process.env;
const modelMode = env.MODEL_MODE || 'stub';
const registryMode = env.REGISTRY_MODE || 'stub';
if (!['stub', 'real', 'magpie', 'off'].includes(modelMode)) throw new Error('MODEL_MODE 只能是 stub、real、magpie 或 off');
if (!['stub', 'verdaccio'].includes(registryMode)) throw new Error('REGISTRY_MODE 只能是 stub 或 verdaccio');
if (modelMode === 'real' && !env.MODEL_API_KEY) throw new Error('MODEL_MODE=real 需要 MODEL_API_KEY');
if (registryMode === 'verdaccio' && !env.REGISTRY_URL) throw new Error('REGISTRY_MODE=verdaccio 需要 REGISTRY_URL');

const home = env.DATA_DIR || mkdtempSync(join(tmpdir(), 'wanwu' + '-devstack-'));
const keys = { signing: randomBytes(32).toString('hex'), admin: randomBytes(32).toString('hex'),
  platform: randomBytes(24).toString('hex'), registry: randomBytes(24).toString('hex'), model: randomBytes(24).toString('hex') };
const children = [];
const start = (script, tag, extra = {}) => {
  const child = spawn(process.execPath, [join(lab, script)], {
    env: { PATH: env.PATH, NODE_ENV: 'development', ...extra }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let output = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${script} 启动超时\n${output.slice(-1500)}`)), 60_000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const line = output.split('\n').find(row => row.startsWith(`${tag} `));
      if (line) { clearTimeout(timer); resolve(JSON.parse(line.slice(tag.length + 1))); }
    });
    child.stderr.on('data', chunk => { output += chunk; if (env.DEVSTACK_VERBOSE) process.stderr.write(`[${tag}] ${chunk}`); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`${script} 退出 code=${code}\n${output.slice(-1500)}`)); });
  });
  return { child, ready, output: () => output };
};
const stopAll = () => { for (const child of children) { try { child.kill('SIGTERM'); } catch {} } };
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopAll(); process.exit(0); });

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

try {
  // 1) 模型替身与仓库桩（可选）
  let stubModelUrl = null;
  if (modelMode === 'magpie' && !env.MODEL_UPSTREAM) env.MODEL_UPSTREAM = env.MAGPIE_URL || 'http://127.0.0.1:3425';
if (modelMode === 'stub') {
    const stub = start('devstack/model-stub.mjs', 'STUB_MODEL_READY');
    stubModelUrl = `http://127.0.0.1:${(await stub.ready).port}`;
  }
  let registryUrl = env.REGISTRY_URL || null;
  if (registryMode === 'stub') {
    const stub = start('devstack/registry-stub.mjs', 'STUB_REGISTRY_READY');
    registryUrl = `http://127.0.0.1:${(await stub.ready).port}`;
  }
  const gatewayPort = Number(env.GATEWAY_PORT) || await freePort();
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  // 2) 企业服务与两个业务域
  const enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', {
    ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin,
  });
  const enterpriseUrl = `http://127.0.0.1:${(await enterprise.ready).port}`;
  const cost = start('domain/cost.js', 'COST_READY', { ENTERPRISE_SIGNING_KEY: keys.signing,
    ENTERPRISE_URL: enterpriseUrl, ENTERPRISE_ADMIN_KEY: keys.admin, COST_DATA: join(home, 'cost') });
  const costUrl = `http://127.0.0.1:${(await cost.ready).port}`;
  const workbenchDomain = start('domain/workbench.js', 'WORKBENCH_READY', { ENTERPRISE_SIGNING_KEY: keys.signing,
    ENTERPRISE_URL: enterpriseUrl, WORKBENCH_DATA: join(home, 'workbench') });
  const workbenchUrl = `http://127.0.0.1:${(await workbenchDomain.ready).port}`;

  // 3) 插件平台（公共地址要提前知道网关端口）
  let pluginsUrl = null;
  if (registryUrl) {
    const plugins = start('platform/plugins.js', 'PLUGINS_READY', {
      REGISTRY_URL: registryUrl, PUBLIC_URL: gatewayUrl, PLATFORM_KEY: keys.platform, REGISTRY_KEY: keys.registry,
      PLUGINS_PORT: String(await freePort()), BIND_HOST: '127.0.0.1', PLUGIN_SCOPES: '@wanwu/,@qingkong/',
    });
    pluginsUrl = `http://127.0.0.1:${(await plugins.ready).port}`;
  }

  // 4) 模型网关（可选）
  let modelGatewayUrl = null;
  if (modelMode !== 'off') {
    const gatewayPortModel = await freePort();
    const magpie = modelMode === 'magpie';
    const modelGateway = start('platform/model-gateway.js', 'MODEL_GATEWAY_READY', {
      MODEL_UPSTREAM: env.MODEL_UPSTREAM || stubModelUrl || 'https://api.deepseek.com',
      MODEL_API_KEY: env.MODEL_API_KEY || 'devstack-stub-key', GATEWAY_URL: gatewayUrl, MODEL_AUTH_KEY: keys.model,
      ADMIN_KEY: keys.admin, MODEL_GATEWAY_PORT: String(gatewayPortModel), BIND_HOST: '127.0.0.1',
      ...(env.MODEL_DEBUG ? { MODEL_DEBUG: env.MODEL_DEBUG } : {}),
      ...(magpie ? { MODEL_STRIP_PREFIX: '/anthropic',
        MODEL_ALIAS_MODEL: env.MODEL_ALIAS_MODEL || 'home-m4/auto/deepseek-v4.1-flash' } : {}),
    });
    modelGatewayUrl = `http://127.0.0.1:${(await modelGateway.ready).port}`;
  }

  // 5) 边缘网关（工作台前端由它托管）
  const gateway = start('gateway/gateway.js', 'GATEWAY_READY', {
    GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl, ENTERPRISE_ADMIN_KEY: keys.admin,
    LAB_HOME: home, HOST_FLAVOR: env.HOST_FLAVOR || 'web', COST_URL: costUrl, WORKBENCH_URL: workbenchUrl,
    ...(modelGatewayUrl ? { MODEL_GATEWAY_URL: modelGatewayUrl, MODEL_AUTH_KEY: keys.model, MODEL_ADMIN_KEY: keys.admin } : {}),
    ...(pluginsUrl ? { PLUGINS_URL: pluginsUrl, PLATFORM_KEY: keys.platform, REGISTRY_KEY: keys.registry } : {}),
    PUBLIC_URL: env.PUBLIC_URL || gatewayUrl, GATEWAY_PORT: String(gatewayPort), PORTAL_FILE: '',
  });
  const { port } = await gateway.ready;

  const http = `http://127.0.0.1:${port}`;
  const lines = [
    '',
    '万悟平台本机开发栈已就绪',
    `  工作台      ${http}/workbench/`,
    `  网关        ${http}`,
    `  企业服务    ${enterpriseUrl}`,
    costUrl ? `  造价业务域  ${costUrl}` : '',
    `  工作台业务域 ${workbenchUrl}`,
    modelGatewayUrl ? `  模型网关    ${modelGatewayUrl}` : '  模型网关    未启用（MODEL_MODE=off）',
    pluginsUrl ? `  插件平台    ${pluginsUrl}${registryMode === 'stub' ? '（仓库为本地桩，交付包导出不可用）' : ''}` : '  插件平台    未启用（无可用仓库）',
    `  数据目录    ${home}`,
    '',
    '登录账号（登录页直接选择）',
    '  平台运营    p-admin     平台租户      平台管理控制台',
    '  林岚        a-admin     group         租户管理员',
    '  李工        li          factory-1     编辑',
    '  周宁        b-admin     plant-b       另一租户管理员',
    '',
    modelMode === 'stub' ? '模型：协议替身，对话可用但回复为回显；要接真实模型用 MODEL_MODE=real MODEL_API_KEY=…' : '',
    modelMode === 'magpie' ? `模型：本机 Magpie ${env.MODEL_UPSTREAM || 'http://127.0.0.1:3425'}，别名 ${env.MODEL_ALIAS_MODEL || 'home-m4/auto/deepseek-v4.1-flash'}` : '',
    existsSync(join(lab, 'workbench', 'dist', 'index.html')) ? '' : '提示：未找到 lab/workbench/dist，先运行 pnpm workbench:build（或 cd workbench && npm ci && npm run build）',
    '按 Ctrl-C 停止全部进程。',
    '',
  ].filter(line => line !== '');
  console.log(lines.join('\n'));
  setInterval(() => {}, 60_000);
} catch (error) {
  console.error(`启动失败：${error.message}`);
  stopAll();
  process.exit(1);
}
