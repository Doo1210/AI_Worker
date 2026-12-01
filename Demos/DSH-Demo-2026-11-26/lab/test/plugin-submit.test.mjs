// 开发者提交插件包 → 平台审核：提交存储、安全校验、扫描结论、重复/非法包拒绝、审核通过/驳回，
// 以及网关两条路由的权限（租户管理员提交、平台管理员审核）。
// 私有仓库用本地桩（搜索返回空、包文档 404），不需要 Verdaccio。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, startStack, stop } from './support.mjs';

const lab = fileURLToPath(new URL('../', import.meta.url));
const costDir = join(lab, 'wanwu-plugins', 'packages', 'cost');
const PLATFORM_KEY = 'test-platform-key-'.padEnd(40, 'p');
const REGISTRY_KEY = 'test-registry-key-'.padEnd(40, 'r');

let registry;        // 本地桩仓库
let registryUrl;
let plugins;         // platform/plugins.js
let pluginsUrl;
let workDir;         // 打包与临时目录
let tgzPath;
let tgzBase64;

const readBody = req => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (error) { reject(error); } });
  req.on('error', reject);
});

before(async () => {
  // 桩仓库：搜索返回空列表，其余（包文档）返回 404，等价"私有仓库里没有这些包"。
  registry = createServer((req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/-/v1/search')) return send(200, { objects: [] });
    send(404, { error: 'not found' });
  });
  await new Promise(resolve => registry.listen(0, '127.0.0.1', resolve));
  registryUrl = `http://127.0.0.1:${registry.address().port}`;

  plugins = start('platform/plugins.js', 'PLUGINS_READY', {
    REGISTRY_URL: registryUrl, PUBLIC_URL: 'http://127.0.0.1:7000', PLATFORM_KEY, REGISTRY_KEY,
    PLUGINS_PORT: '0', BIND_HOST: '127.0.0.1', PLUGIN_SCOPES: '@wanwu/,@qingkong/',
  });
  const { port } = await plugins.ready;
  pluginsUrl = `http://127.0.0.1:${port}`;

  // 用真实 cost 插件打包：真实 package.json + 发布文件，验证扫描结论。
  workDir = mkdtempSync(join(tmpdir(), 'wanwu-submit-test-'));
  // 指定临时 npm 缓存，避免使用被 root 污染的用户级缓存。
  const npmEnv = { ...process.env, npm_config_cache: join(workDir, '.npm-cache') };
  const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', workDir], { cwd: costDir, env: npmEnv, encoding: 'utf8' });
  assert.equal(pack.status, 0, `npm pack 失败：${pack.stderr}`);
  const name = pack.stdout.trim().split('\n').pop().trim();
  tgzPath = join(workDir, name);
  assert.ok(existsSync(tgzPath), `没有生成 ${tgzPath}`);
  tgzBase64 = readFileSync(tgzPath).toString('base64');
});

after(async () => {
  await stop(plugins?.child);
  await new Promise(resolve => registry?.close(resolve));
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

async function platformApi(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${pluginsUrl}${path}`, {
    method,
    headers: { 'x-platform-key': PLATFORM_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

// 造一个只含 package.json 的 tgz（用于非法包名/版本）。
function makeTgz(manifest) {
  const dir = mkdtempSync(join(tmpdir(), 'wanwu-submit-fake-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  const out = join(workDir, `${manifest.name?.replace(/[^a-z0-9-]/gi, '_') || 'fake'}-${Date.now()}.tgz`);
  const tar = spawnSync('tar', ['-czf', out, '-C', dir, 'package.json'], { encoding: 'utf8' });
  assert.equal(tar.status, 0, tar.stderr);
  rmSync(dir, { recursive: true, force: true });
  return readFileSync(out).toString('base64');
}

test('preview：只解析包名/版本并扫描，不创建提交', async () => {
  const { status, body } = await platformApi('/api/submissions', { method: 'POST', body: { tarball: tgzBase64, preview: true, submittedBy: 'dev-1' } });
  assert.equal(status, 200);
  assert.equal(body.preview, true);
  assert.equal(body.name, '@wanwu/cost');
  assert.equal(body.version, '0.1.0');
  assert.equal(body.scan.blocked, false);
  // 预览不落库
  const list = await platformApi('/api/submissions?submitter=dev-1');
  assert.equal(list.body.submissions.length, 0);
});

test('提交成功：状态 pending、记录扫描结论与提交人', async () => {
  const { status, body } = await platformApi('/api/submissions', { method: 'POST', body: { tarball: tgzBase64, submittedBy: 'dev-1' } });
  assert.equal(status, 201);
  assert.equal(body.name, '@wanwu/cost');
  assert.equal(body.version, '0.1.0');
  assert.equal(body.state, 'pending');
  assert.equal(body.submittedBy, 'dev-1');
  assert.equal(body.scan.blocked, false);
  assert.ok(body.id);
  assert.equal('tarballPath' in body, false, '对外视图不应包含临时路径');

  // 我的提交：按提交人过滤
  const mine = await platformApi('/api/submissions?submitter=dev-1');
  assert.equal(mine.body.submissions.length, 1);
  assert.equal(mine.body.submissions[0].id, body.id);
  const other = await platformApi('/api/submissions?submitter=someone-else');
  assert.equal(other.body.submissions.length, 0);
});

test('同一 name@version 重复提交返回 409', async () => {
  const { status, body } = await platformApi('/api/submissions', { method: 'POST', body: { tarball: tgzBase64, submittedBy: 'dev-1' } });
  assert.equal(status, 409);
  assert.equal(body.code, 'DUPLICATE_SUBMISSION');
});

test('审核通过：状态 approved，返回"需发布到私有仓库"的说明', async () => {
  const mine = await platformApi('/api/submissions?submitter=dev-1');
  const id = mine.body.submissions[0].id;
  const { status, body } = await platformApi(`/api/submissions/${id}/review`, { method: 'POST', body: { decision: 'approved', by: 'p-admin', note: '扫描无误' } });
  assert.equal(status, 200);
  assert.equal(body.state, 'approved');
  assert.match(body.note ?? '', /私有仓库/);
  assert.equal(body.review.by, 'p-admin');

  const afterApprove = await platformApi('/api/submissions?submitter=dev-1');
  assert.equal(afterApprove.body.submissions[0].state, 'approved');
});

test('审核驳回：状态 rejected 并记录原因', async () => {
  const mine = await platformApi('/api/submissions?submitter=dev-1');
  const id = mine.body.submissions[0].id;
  const { status, body } = await platformApi(`/api/submissions/${id}/review`, { method: 'POST', body: { decision: 'rejected', by: 'p-admin', note: '说明写得不清楚' } });
  assert.equal(status, 200);
  assert.equal(body.state, 'rejected');
  assert.equal(body.review.note, '说明写得不清楚');

  const afterReject = await platformApi('/api/submissions?submitter=dev-1');
  assert.equal(afterReject.body.submissions[0].state, 'rejected');
});

test('非法包名（不在平台作用域内）返回 400', async () => {
  const tarball = makeTgz({ name: 'not-scoped-name', version: '1.0.0' });
  const { status, body } = await platformApi('/api/submissions', { method: 'POST', body: { tarball, submittedBy: 'dev-2' } });
  assert.equal(status, 400);
  assert.equal(body.code, 'INVALID_NAME');
});

test('非法版本号返回 400', async () => {
  const tarball = makeTgz({ name: '@wanwu/bad-version', version: 'not-semver' });
  const { status, body } = await platformApi('/api/submissions', { method: 'POST', body: { tarball, submittedBy: 'dev-2' } });
  assert.equal(status, 400);
  assert.equal(body.code, 'INVALID_VERSION');
});

test('非 gzip 内容返回 400 INVALID_TARBALL', async () => {
  const tarball = Buffer.from('this is not a tarball').toString('base64');
  const { status, body } = await platformApi('/api/submissions', { method: 'POST', body: { tarball, submittedBy: 'dev-2' } });
  assert.equal(status, 400);
  assert.equal(body.code, 'INVALID_TARBALL');
});

test('包体超过 10MB 返回 413', async () => {
  const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0).toString('base64');
  const { status, body } = await platformApi('/api/submissions', { method: 'POST', body: { tarball: big, submittedBy: 'dev-2' } });
  assert.equal(status, 413);
  assert.equal(body.code, 'PACKAGE_TOO_LARGE');
});

test('网关权限：租户管理员可提交/查看，平台管理员可审队列，普通成员被拒', async () => {
  const stack = await startStack({ gatewayEnv: { PLUGINS_URL: pluginsUrl, PLATFORM_KEY, REGISTRY_KEY } });
  try {
    const login = async (userId, orgId) => {
      const response = await fetch(`${stack.gatewayUrl}/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId, orgId }),
      });
      assert.equal(response.status, 200, `登录 ${userId} 失败`);
      return (await response.json()).token;
    };
    const as = (token, path, { method = 'GET', body } = {}) => fetch(`${stack.gatewayUrl}${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

    // 租户管理员：提交（用 preview 避免与前面的直接提交重复）与查看本人提交
    const admin = await login('a-admin', 'group');
    const preview = await as(admin, '/api/plugins/submissions', { method: 'POST', body: { tarball: tgzBase64, preview: true } });
    assert.equal(preview.status, 200);
    assert.equal((await preview.json()).name, '@wanwu/cost');
    const mine = await as(admin, '/api/plugins/submissions');
    assert.equal(mine.status, 200);
    assert.ok(Array.isArray((await mine.json()).submissions));

    // 普通成员（editor）不能提交
    const member = await login('li', 'factory-1');
    const denied = await as(member, '/api/plugins/submissions', { method: 'POST', body: { tarball: tgzBase64, preview: true } });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'ROLE_REQUIRED');

    // 平台管理员：可看全量提交队列
    const platformAdmin = await login('p-admin', 'platform-ops');
    const queue = await as(platformAdmin, '/api/platform/submissions');
    assert.equal(queue.status, 200);
    assert.ok(Array.isArray((await queue.json()).submissions));

    // 租户管理员不能看平台审核队列
    const notPlatform = await as(admin, '/api/platform/submissions');
    assert.equal(notPlatform.status, 403);
    assert.equal((await notPlatform.json()).code, 'PLATFORM_ADMIN_ONLY');
  } finally {
    await stack.close();
  }
});
