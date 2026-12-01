// 身份对接进程（V12）：平台控制面中专门承载"身份连接器插件"的 Cordis 宿主。
//   - 只加载身份对接相关插件：IAM 客户端、身份对接核心、各租户配置的连接器（LDAP/AD、OIDC 等）；
//   - 客户身份源的密钥只在本进程环境中（配置里写环境变量名，键以 Env 结尾），连接器从配置拿到解析后的值；
//   - 可达范围：万悟 IAM 与客户身份源；只接受网关（IDENTITY_KEY）的调用，不对用户 Host 开放。
//
// 环境变量：HUB_CONFIG（部署配置 JSON 路径）、IDENTITY_KEY、IAM_URL、IDENTITY_PORT（默认 0）、BIND_HOST，以及配置中引用的密钥变量。
// 部署配置：{ dataDir, roleMap?, plugins: { 包名: 包目录 }, tenants: [{ key, rootName, sources: [{ id, plugin, config }] }] }
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { demand } from '../enterprise/policy.js';
import { safeEqual } from '../enterprise/credential.js';
import { announce, readJson, serve } from '../enterprise/http.js';
import { iamClient } from './iam-profile.js';
import * as core from './core.js';

const env = process.env;
for (const key of ['HUB_CONFIG', 'IDENTITY_KEY', 'IAM_URL']) demand(env[key], 500, 'CONFIG', `缺少 ${key}`);
const configPath = resolve(env.HUB_CONFIG);
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const require = createRequire(import.meta.url);
const { Context } = await import(pathToFileURL(createRequire(require.resolve('@deepseek-ai/dsh/package.json')).resolve('@deepseek-ai/cordis')).href);

// 配置中以 Env 结尾的键：从本进程环境取值后去掉后缀交给插件；缺失时拒绝加载该来源
function resolveSecrets(source) {
  const out = {};
  for (const [key, value] of Object.entries(source.config ?? {})) {
    if (key.endsWith('Env')) {
      demand(env[value], 500, 'SECRET_MISSING', `身份来源 ${source.id} 引用的环境变量 ${value} 未设置`);
      out[key.slice(0, -3)] = env[value];
    } else out[key] = value;
  }
  return out;
}

const root = new Context();
const call = iamClient(env.IAM_URL);
root.plugin({ name: 'wanwu-iam', apply: ctx => ctx.provide('iam', call) });
root.plugin(core, { tenants: config.tenants, roleMap: config.roleMap, mapFile: join(resolve(configPath, '..', config.dataDir ?? '.identity'), 'identity-map.json') });
const loadErrors = [];
for (const tenant of config.tenants) {
  for (const source of tenant.sources) {
    try {
      const dir = resolve(configPath, '..', config.plugins[source.plugin]);
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      // 只加载声明为平台控制面、扩展点为身份来源的插件包
      demand(manifest.wanwu?.kind === 'platform' && manifest.wanwu?.extensionPoint === 'identity-source', 400, 'NOT_IDENTITY_PLUGIN', `${source.plugin} 不是身份来源插件`);
      const plugin = await import(pathToFileURL(join(dir, manifest.main)).href);
      root.plugin(plugin, { ...resolveSecrets(source), tenant: tenant.key, id: source.id });
    } catch (error) {
      loadErrors.push({ tenant: tenant.key, source: source.id, plugin: source.plugin, error: error.message });
    }
  }
}
// 等插件激活（Cordis 按依赖就绪启动）；连接器 apply 抛错时 Cordis 只记日志，这里按"预期的来源是否注册"判断
const identity = () => root.get('identity');
const expected = config.tenants.flatMap(t => t.sources.map(s => `${t.key}/${s.id}`))
  .filter(key => !loadErrors.some(e => `${e.tenant}/${e.source}` === key));
const inactive = () => expected.filter(key => !identity()?.sources().some(s => `${s.tenant}/${s.id}` === key));
for (let i = 0; i < 100 && (!identity() || inactive().length); i++) await new Promise(r => setTimeout(r, 20));
const audit = [];
const log = entry => { audit.push({ at: new Date().toISOString(), ...entry }); if (audit.length > 500) audit.shift(); };

const server = await serve('identity', async (req, url) => {
  demand(safeEqual(req.headers['x-identity-key'], env.IDENTITY_KEY), 403, 'IDENTITY_DENIED', '身份对接进程只接受网关调用');
  const path = url.pathname;
  const tenantRoute = path.match(/^\/tenants\/([\w-]+)(\/.*)$/);
  try {
    if (path === '/status') return [200, { sources: identity().sources(), inactive: inactive(), reports: identity().reports(), loadErrors }];
    if (path === '/admin/audit') return [200, audit.slice(-200)];
    if (path === '/login/finish' && req.method === 'POST') {
      const { state, code } = await readJson(req);
      const user = await identity().finishLogin(state, code);
      log({ kind: 'login', method: 'redirect', userId: user.userId, result: 'ok' });
      return [200, user];
    }
    if (path.startsWith('/users/')) return [200, await identity().profile(path.slice(7))];
    if (tenantRoute) {
      const [, tenant, rest] = tenantRoute;
      if (rest === '/sync' && req.method === 'POST') {
        const { source } = await readJson(req);
        const reports = await identity().sync(tenant, source);
        log({ kind: 'sync', tenant, reports });
        return [200, reports];
      }
      if (rest === '/login/password' && req.method === 'POST') {
        const { username, password } = await readJson(req);
        try {
          const user = await identity().loginPassword(tenant, username, password);
          log({ kind: 'login', method: 'password', tenant, username, userId: user.userId, result: 'ok' });
          return [200, user];
        } catch (error) { log({ kind: 'login', method: 'password', tenant, username, result: error.code ?? 'ERROR' }); throw error; }
      }
      const start = rest.match(/^\/sources\/([\w-]+)\/login$/);
      if (start && req.method === 'POST') {
        const { redirectUri } = await readJson(req);
        return [200, await identity().startLogin(tenant, start[1], redirectUri)];
      }
    }
  } catch (error) {
    if (error.status) return [error.status, { code: error.code ?? 'IDENTITY_ERROR', message: error.message }];
    throw error;
  }
  return [404, { code: 'NOT_FOUND', message: '接口不存在' }];
}, { port: Number(env.IDENTITY_PORT || 0), host: env.BIND_HOST || '127.0.0.1' });

announce('IDENTITY_READY', { port: server.address().port, pid: process.pid, sources: identity()?.sources().length ?? 0, inactive: inactive(), loadErrors });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(async () => { await root.fiber?.dispose?.(); process.exit(0); }));
