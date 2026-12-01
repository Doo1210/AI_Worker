// 交付包导出的网关权限与租户范围（真实 platform/plugins.js + 桩私有仓库 + 真实网关）。
//   1. 租户管理员：导出自动带会话租户，前端传的 tenant 被忽略；本租户未启用的包被拒（409）。
//   2. 平台管理员：/api/plugins/export 与 /api/platform/plugins/export 都可用，不带 tenant。
//   3. 普通成员：403。导入端校验沿用新 verifyManifest，缺依赖包时 message 透出。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { start, startStack, stop } from './support.mjs';

const PLATFORM_KEY = 'test-platform-key'.padEnd(40, 'p');
const REGISTRY_KEY = 'test-registry-key'.padEnd(40, 'r');

const definitions = [
  { name: '@wanwu/device', version: '1.0.0', dependencies: {} },
  { name: '@wanwu/device-telemetry', version: '1.0.0', dependencies: { '@wanwu/device': '^1.0.0' } },
  { name: '@wanwu/kb', version: '1.0.0', dependencies: {} },
];

const manifestOf = ({ name, version, dependencies }) => ({
  name, version, dependencies,
  dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } },
  engines: { dsh: '>=0.2.2-rc.1 <0.3.0' },
  wanwu: { title: { zh: name, en: name }, description: { zh: name, en: name }, category: 'device', publisher: { name: '万悟平台', type: 'platform' }, readOnlyTools: [] },
});

let registry;       // 桩私有仓库（搜索 + 包文档 + tarball）
let plugins;        // platform/plugins.js
let pluginsUrl;
let stack;          // 网关 + 企业服务

before(async () => {
  const docs = new Map();
  const origin = () => `http://127.0.0.1:${registry.address().port}`;
  registry = createServer((req, res) => {
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/-/v1/search')) {
      return json(200, { objects: definitions.map(({ name }) => ({ package: { name } })) });
    }
    if (req.url.startsWith('/tarballs/')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(Buffer.from(`tarball:${req.url}`));
    }
    const name = decodeURIComponent(req.url.replace(/^\//, ''));
    const doc = docs.get(name);
    return doc ? json(200, doc) : json(404, { error: 'not found' });
  });
  await new Promise(resolve => registry.listen(0, '127.0.0.1', resolve));
  for (const definition of definitions) {
    const manifest = manifestOf(definition);
    if (!docs.has(definition.name)) docs.set(definition.name, { versions: {}, time: {} });
    const doc = docs.get(definition.name);
    doc.versions[definition.version] = { ...manifest, dist: { tarball: `${origin()}/tarballs/${definition.name.replace('/', '-')}-${definition.version}.tgz` } };
    doc.time[definition.version] = '2026-11-19T00:00:00.000Z';
  }

  plugins = start('platform/plugins.js', 'PLUGINS_READY', {
    REGISTRY_URL: `http://127.0.0.1:${registry.address().port}`, PUBLIC_URL: 'http://127.0.0.1:7000',
    PLATFORM_KEY, REGISTRY_KEY, PLUGINS_PORT: '0', BIND_HOST: '127.0.0.1', PLUGIN_SCOPES: '@wanwu/,@qingkong/',
  });
  const { port } = await plugins.ready;
  pluginsUrl = `http://127.0.0.1:${port}`;

  const platformApi = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(`${pluginsUrl}${path}`, {
      method, headers: { 'x-platform-key': PLATFORM_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  for (const { name, version } of definitions) {
    const approved = await platformApi('/api/review', { method: 'POST', body: { name, version, decision: 'approved', by: 'p-admin' } });
    assert.equal(approved.status, 200, `${name}@${version} 批准失败`);
  }
  // tenant-a 启用运行数据插件（依赖台账自动随之启用）；kb 不启用，用于验证租户范围。
  const enabled = await platformApi('/api/tenants/tenant-a/plugins', { method: 'PUT', body: { plugins: { '@wanwu/device-telemetry': ['viewer'] }, by: 'a-admin' } });
  assert.equal(enabled.status, 200);
  assert.deepEqual(enabled.body.addedDependencies, ['@wanwu/device']);

  stack = await startStack({ gatewayEnv: { PLUGINS_URL: pluginsUrl, PLATFORM_KEY, REGISTRY_KEY } });
});

after(async () => {
  await stack?.close();
  await stop(plugins?.child);
  await new Promise(resolve => registry?.close(resolve));
});

const login = async (userId, orgId) => {
  const response = await fetch(`${stack.gatewayUrl}/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId, orgId }),
  });
  assert.equal(response.status, 200, `登录 ${userId} 失败`);
  return (await response.json()).token;
};
const as = (token, path) => fetch(`${stack.gatewayUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
const json = async response => ({ status: response.status, body: await response.json() });

test('租户管理员导出：自动补齐台账，tenant 按会话注入且忽略前端传值', async () => {
  const admin = await login('a-admin', 'group');
  const exported = await json(await as(admin, '/api/plugins/export?packages=@wanwu/device-telemetry@1.0.0'));
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.body.order, ['@wanwu/device', '@wanwu/device-telemetry']);
  const device = exported.body.packages.find(row => row.name === '@wanwu/device');
  const telemetry = exported.body.packages.find(row => row.name === '@wanwu/device-telemetry');
  assert.equal(device.autoAdded, true);
  assert.deepEqual(device.requestedBy, ['@wanwu/device-telemetry']);
  assert.equal(telemetry.autoAdded, false);
  assert.ok(device.sha512 && device.bytes > 0);

  // 前端伪造 tenant=tenant-b：网关必须忽略，仍按会话租户（tenant-a）判定。
  const forged = await json(await as(admin, '/api/plugins/export?packages=@wanwu/device-telemetry@1.0.0&tenant=tenant-b'));
  assert.equal(forged.status, 200);
  assert.deepEqual(forged.body.order, exported.body.order);
});

test('租户管理员不能导出本租户未启用的包，平台管理员不受租户范围限制', async () => {
  const admin = await login('a-admin', 'group');
  const denied = await json(await as(admin, '/api/plugins/export?packages=@wanwu/kb@1.0.0'));
  assert.equal(denied.status, 409);
  assert.equal(denied.body.code, 'DEPENDENCY_NOT_ALLOWED');
  assert.match(denied.body.message, /@wanwu\/kb@1\.0\.0/);

  const platformAdmin = await login('p-admin', 'platform-ops');
  const allowed = await json(await as(platformAdmin, '/api/plugins/export?packages=@wanwu/kb@1.0.0'));
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body.packages.map(row => row.name), ['@wanwu/kb']);

  // 平台管理员同一入口（平台页）：不带 tenant，可导出任意已批准版本。
  const viaPlatform = await json(await as(platformAdmin, '/api/platform/plugins/export?packages=@wanwu/device-telemetry@1.0.0'));
  assert.equal(viaPlatform.status, 200);
  assert.equal(viaPlatform.body.packages.length, 2);
});

test('普通成员不能导出：403', async () => {
  const member = await login('li', 'factory-1');
  const denied = await json(await as(member, '/api/plugins/export?packages=@wanwu/kb@1.0.0'));
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'ROLE_REQUIRED');
});

test('导入校验：缺依赖包失败并透出 message，完整清单通过', async () => {
  const platformApi = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(`${pluginsUrl}${path}`, {
      method, headers: { 'x-platform-key': PLATFORM_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const exported = await platformApi('/api/export?packages=@wanwu/device-telemetry@1.0.0');
  assert.equal(exported.status, 200);

  const pruned = structuredClone(exported.body);
  pruned.packages = pruned.packages.filter(row => row.name !== '@wanwu/device');
  pruned.order = pruned.order.filter(name => name !== '@wanwu/device');
  const rejected = await platformApi('/api/import', { method: 'POST', body: { manifest: pruned } });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.code, 'DEPENDENCY_MISSING');
  assert.match(rejected.body.message, /@wanwu\/device-telemetry@1\.0\.0/);

  const accepted = await platformApi('/api/import', { method: 'POST', body: { manifest: exported.body } });
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body.accepted.map(row => row.name), ['@wanwu/device', '@wanwu/device-telemetry']);
});

test('导入只允许平台管理员：租户管理员 403，平台管理员可导入', async () => {
  const post = (token, body) => fetch(`${stack.gatewayUrl}/api/plugins/import`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  const tenantAdmin = await login('a-admin', 'group');
  const denied = await json(await post(tenantAdmin, { manifest: { manifestVersion: 1, packages: [] } }));
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'PLATFORM_ADMIN_ONLY');

  const platformAdmin = await login('p-admin', 'platform-ops');
  const exported = await json(await as(platformAdmin, '/api/plugins/export?packages=@wanwu/device-telemetry@1.0.0'));
  assert.equal(exported.status, 200);
  const accepted = await json(await post(platformAdmin, { manifest: exported.body }));
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body.accepted.map(row => row.name), ['@wanwu/device', '@wanwu/device-telemetry']);
});
