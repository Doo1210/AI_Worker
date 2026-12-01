// 插件平台治理回归：租户版本策略、兼容检查、第三方源码证据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { start, stop } from './support.mjs';

const PLATFORM_KEY = 'test-platform-key-'.padEnd(40, 'p');
const REGISTRY_KEY = 'test-registry-key-'.padEnd(40, 'r');
const PACKAGES = {
  '@wanwu/demo': ['1.0.0', '1.1.0', '2.0.0'],
  '@wanwu/incompatible': ['1.0.0'],
  '@qingkong/demo': ['1.0.0'],
};

const manifestOf = (name, version, { publisher = 'platform', engines = '>=0.2.2-rc.1 <0.3.0' } = {}) => ({
  name, version, description: 'governance fixture',
  dsh: { manifestVersion: 1, bundle: { patch: 'cordis.patch.yml' } },
  engines: { dsh: engines },
  wanwu: {
    category: 'connector', title: { zh: name }, description: { zh: name },
    publisher: { name: publisher === 'third-party' ? '晴空科技' : '万悟平台', type: publisher },
    capabilities: { tools: [{ name: `${name.replace(/[^a-z0-9]/gi, '_')}_read`, access: 'read', title: { zh: '读取' }, scopes: ['shared'] }] },
  },
});

test('租户版本策略、兼容检查与第三方源码证据', async t => {
  const versions = {};
  for (const [name, list] of Object.entries(PACKAGES)) {
    versions[name] = Object.fromEntries(list.map((version, index) => [version, manifestOf(name, version, {
      publisher: name.startsWith('@qingkong/') ? 'third-party' : 'platform',
      engines: name === '@wanwu/incompatible' ? '>=99.0.0' : '>=0.2.2-rc.1 <0.3.0',
    })]));
  }
  const registry = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/-/v1/search')) {
      return res.end(JSON.stringify({ objects: Object.keys(PACKAGES).map(name => ({ package: { name } })) }));
    }
    const name = decodeURIComponent(req.url.slice(1)).replace(/\/$/, '');
    if (!versions[name]) { res.statusCode = 404; return res.end('{}'); }
    return res.end(JSON.stringify({ name, versions: versions[name], time: Object.fromEntries(Object.keys(versions[name]).map(version => [version, new Date().toISOString()])) }));
  });
  await new Promise(resolve => registry.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => registry.close(resolve)));

  const platform = start('platform/plugins.js', 'PLUGINS_READY', {
    REGISTRY_URL: `http://127.0.0.1:${registry.address().port}`, PUBLIC_URL: 'http://plugins.test',
    PLATFORM_KEY, REGISTRY_KEY, PLUGINS_PORT: '0', BIND_HOST: '127.0.0.1',
  });
  t.after(() => stop(platform.child));
  const { port } = await platform.ready;
  const api = async (path, { method = 'GET', body, key = PLATFORM_KEY } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { ...(key ? { 'x-platform-key': key } : {}), 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const index = async (tenant = 'tenant-a', role = 'editor') => (await api(`/index/${tenant}/${role}.json`, { key: null })).body;

  for (const version of ['1.0.0', '1.1.0', '2.0.0']) {
    assert.equal((await api('/api/review', { method: 'POST', body: { name: '@wanwu/demo', version, decision: 'approved', by: 'p-admin' } })).status, 200);
  }
  assert.equal((await api('/api/review', { method: 'POST', body: { name: '@wanwu/incompatible', version: '1.0.0', decision: 'approved', by: 'p-admin' } })).status, 409);

  // range：只出现 1.x；exact：只出现 1.0.0。
  let put = await api('/api/tenants/tenant-a/plugins', { method: 'PUT', body: {
    plugins: { '@wanwu/demo': ['editor'] },
    versionPolicies: { '@wanwu/demo': { mode: 'range', range: '1.x' } },
    by: 'tenant-admin',
  } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body.versionPolicies['@wanwu/demo'], { mode: 'range', range: '1.x', normalizedRange: '>=1.0.0 <2.0.0', allowPrerelease: false });
  let body = await index();
  assert.deepEqual(body.plugins.find(pkg => pkg.name === '@wanwu/demo').versions.map(row => row.version), ['1.0.0', '1.1.0']);

  put = await api('/api/tenants/tenant-a/plugins', { method: 'PUT', body: {
    plugins: { '@wanwu/demo': ['editor'] },
    versionPolicies: { '@wanwu/demo': { mode: 'exact', version: '1.0.0' } },
    by: 'tenant-admin',
  } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  body = await index();
  assert.deepEqual(body.plugins.find(pkg => pkg.name === '@wanwu/demo').versions.map(row => row.version), ['1.0.0']);
  const loaded = await api('/api/tenants/tenant-a/plugins');
  assert.deepEqual(loaded.body.versionPolicies['@wanwu/demo'], { mode: 'exact', version: '1.0.0' });

  // 第三方版本：没有证据不能批准；补齐源码与 7 项检查后可以批准。
  const denied = await api('/api/review', { method: 'POST', body: { name: '@qingkong/demo', version: '1.0.0', decision: 'approved', by: 'p-admin' } });
  assert.deepEqual([denied.status, denied.body.code], [409, 'REVIEW_EVIDENCE_INCOMPLETE']);
  const source = { provider: 'gitea', repository: 'https://git.example.com/team/demo', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` };
  const checks = ['dependency', 'sast', 'secrets', 'license', 'obfuscation', 'network', 'client-slots'].map(id => ({ id, status: 'passed' }));
  const approved = await api('/api/review', { method: 'POST', body: { name: '@qingkong/demo', version: '1.0.0', decision: 'approved', by: 'p-admin', source, checks } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.review.evidence.source.digest, source.digest);
  assert.equal(approved.body.review.evidence.checks.length, 7);
});
