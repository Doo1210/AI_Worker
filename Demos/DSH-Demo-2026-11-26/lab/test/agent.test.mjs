// Agent 原型：真实模型 + DSH 插件市场 + 多租户运行区的端到端验证。
// 需要 Docker（本机为 OrbStack）与模型 Key：AGENT=1 WANWU_MODEL_API_KEY=… pnpm test:agent
// 依赖模型的用例只断言调用了哪些工具、企业服务如何授权与审计，不断言回答措辞。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { call } from '../enterprise/http.js';
import { registryToken } from '../platform/tokens.js';

const enabled = process.env.AGENT === '1' && Boolean(process.env.WANWU_MODEL_API_KEY);
const skip = !enabled && '设置 AGENT=1 与 WANWU_MODEL_API_KEY 启用';
const compose = fileURLToPath(new URL('../agent/compose.yaml', import.meta.url));
const port = 30000 + Math.floor(Math.random() * 1000);
const KEYS = ['SIGNING_KEY', 'ADMIN_KEY', 'SCHEDULER_KEY', 'EGRESS_KEY', 'PLATFORM_KEY', 'MODEL_AUTH_KEY', 'MODEL_ADMIN_KEY', 'REGISTRY_KEY'];
const env = { ...process.env, GATEWAY_PUBLISH: String(port), ...Object.fromEntries(KEYS.map(name => [name, randomBytes(24).toString('hex')])) };
const project = 'wanwu-agent-test';
const docker = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', compose, ...args], { env, encoding: 'utf8' });
const exec = (service, ...args) => execFileSync('docker', ['exec', `${project}-${service}-1`, ...args], { encoding: 'utf8' });
const gateway = `http://127.0.0.1:${port}`;
const tokens = {};
const evidence = {};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const api = (user, method, path, body) => call(`${gateway}${path}`, { method, headers: tokens[user] ? { Authorization: `Bearer ${tokens[user]}` } : {}, body });
const login = async (user, orgId) => { tokens[user] = (await api(null, 'POST', '/login', { userId: user, orgId })).body.token; };
const plugin = (user, body) => api(user, 'POST', '/api/my/plugins', body).then(res => res.body);
const tools = async user => (await api(user, 'GET', '/api/host')).body.tools.filter(name => name.startsWith('wanwu_'));
const run = async (user, prompt) => (await api(user, 'POST', '/api/my/run', { prompt })).body;
const calls = result => result.events.filter(event => event.type === 'tool_call').map(event => event.tool);
const audit = () => JSON.parse(exec('gateway', 'node', '-e',
  `fetch('http://enterprise:7200/admin/audit',{headers:{'x-admin-key':'${env.ADMIN_KEY}'}}).then(r=>r.text()).then(t=>process.stdout.write(t))`));

before(async () => {
  if (!enabled) return;
  docker('up', '-d', '--build', '--force-recreate');
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${gateway}/login-options`)).ok && docker('logs', 'publisher').includes('PUBLISH_DONE')) break; } catch {}
    await wait(1000);
  }
  for (const [user, org] of [['p-admin', 'platform-ops'], ['a-admin', 'group'], ['li', 'factory-1'], ['b-admin', 'plant-b'], ['zhao', 'factory-1'], ['sun', 'factory-1']]) await login(user, org);
});
after(() => {
  if (!enabled) return;
  try { evidence.modelUsage = JSON.parse(exec('gateway', 'node', '-e', `fetch('http://model-gateway:7300/usage',{headers:{'x-admin-key':'${env.MODEL_ADMIN_KEY}'}}).then(r=>r.text()).then(t=>process.stdout.write(t))`)).totals; } catch {}
  try { evidence.dockerStats = docker('stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}').trim().split('\n'); } catch {}
  docker('down', '--remove-orphans', '-t', '5');
  const dir = fileURLToPath(new URL('../artifacts/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}agent.json`, JSON.stringify({ at: new Date().toISOString(), ...evidence }, null, 2));
});

const ALL = ['viewer', 'editor', 'org-admin'];

test('依赖扫描：第三方可发布；已知恶意依赖与安装脚本阻止批准，合规的第三方插件可批准', { skip }, async () => {
  const catalog = (await api('p-admin', 'GET', '/api/platform/catalog')).body;
  evidence.scan = Object.fromEntries(catalog.flatMap(p => p.versions.map(v => [`${p.name}@${v.version}`, { publisher: p.publisher.name, ...v.scan }])));
  assert.deepEqual(catalog.map(p => p.name), ['@qingkong/shift-report', '@qingkong/weather', '@wanwu/device', '@wanwu/device-telemetry', '@wanwu/knowledge', '@wanwu/mes-connector']);
  assert.ok(catalog.every(p => p.versions.every(v => v.review.state === 'pending')), '新发布版本默认待审核');
  const weather = evidence.scan['@qingkong/weather@1.0.0'];
  assert.equal(weather.blocked, true);
  assert.deepEqual(weather.findings.map(f => f.rule).sort(), ['install-script', 'known-bad-dependency']);
  const refused = await api('p-admin', 'POST', '/api/platform/review', { name: '@qingkong/weather', version: '1.0.0', decision: 'approved' });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'SCAN_BLOCKED');
  assert.equal(evidence.scan['@qingkong/shift-report@1.0.0'].blocked, false, '第三方合规插件通过扫描');
});

test('平台审核 → 租户按角色启用（依赖随附）→ 按租户×角色生成 DSH 市场索引', { skip }, async () => {
  assert.equal((await api('li', 'POST', '/api/platform/review', { name: '@wanwu/device', version: '1.0.0', decision: 'approved' })).status, 403);
  for (const name of ['@wanwu/knowledge', '@wanwu/device', '@wanwu/device-telemetry', '@wanwu/mes-connector', '@qingkong/shift-report']) {
    assert.equal((await api('p-admin', 'POST', '/api/platform/review', { name, version: '1.0.0', decision: 'approved' })).status, 200);
  }
  assert.equal((await api('li', 'PUT', '/api/tenant/plugins', { plugins: { '@wanwu/knowledge': ALL } })).status, 403);
  const enable = (await api('a-admin', 'PUT', '/api/tenant/plugins', { plugins: {
    '@wanwu/knowledge': ALL, '@wanwu/device-telemetry': ['editor', 'org-admin'],
    '@wanwu/mes-connector': ['editor', 'org-admin'], '@qingkong/shift-report': ['org-admin'],
  } })).body;
  assert.deepEqual(enable.addedDependencies, ['@wanwu/device'], '被依赖的设备台账自动启用');
  assert.deepEqual(enable.plugins['@wanwu/device'], ['editor', 'org-admin'], '依赖对依赖方的角色启用');
  const market = async user => (await api(user, 'GET', '/api/my/market')).body;
  const index = await market('li');
  evidence.indexByRole = { editor: index.plugins.map(p => p.name), viewer: (await market('zhao')).plugins.map(p => p.name), 'org-admin': (await market('sun')).plugins.map(p => p.name) };
  assert.equal(index.format, 1);
  assert.deepEqual(index.plugins.find(p => p.name === '@wanwu/knowledge').versions.map(v => v.version), ['1.0.0'], '未审核的 1.1.0 不进索引');
  assert.ok(index.plugins.every(p => p.versions.every(v => v.source.registry === 'http://plugins:7400/registry/tenant-a/editor/')));
  assert.deepEqual(evidence.indexByRole.viewer, ['@wanwu/knowledge']);
  assert.ok(evidence.indexByRole['org-admin'].includes('@qingkong/shift-report') && !evidence.indexByRole.editor.includes('@qingkong/shift-report'));
  assert.equal((await market('b-admin')).plugins.length, 0, 'tenant-b 未启用任何插件');
});

test('按租户的仓库入口：只放行已批准且已启用的 @wanwu 版本，其他一律拒绝；公共仓库不可达', { skip }, async () => {
  const editorToken = registryToken(env.REGISTRY_KEY, 'tenant-a', 'editor');
  const probe = (path, token = editorToken, prefix = 'tenant-a/editor') => exec('tenant-a', 'node', '-e',
    `fetch('http://plugins:7400/registry/${prefix}/${path}',{headers:{authorization:'Bearer ${token}'}}).then(async r=>{const t=await r.text();let v=null;try{v=Object.keys(JSON.parse(t).versions||{})}catch{};console.log(JSON.stringify({s:r.status,v}))})`);
  const seen = {
    packument: JSON.parse(probe('@wanwu%2fknowledge')),
    approvedTarball: JSON.parse(probe('@wanwu/knowledge/-/knowledge-1.0.0.tgz')),
    unapprovedTarball: JSON.parse(probe('@wanwu/knowledge/-/knowledge-1.1.0.tgz')),
    publicPackage: JSON.parse(probe('left-pad')),
    dshPackage: JSON.parse(probe('@deepseek-ai%2fdsh-tools')),
    otherTenantWithMyToken: JSON.parse(probe('@wanwu%2fdevice', editorToken, 'tenant-b/editor')),
    otherRoleWithMyToken: JSON.parse(probe('@qingkong%2fshift-report', editorToken, 'tenant-a/org-admin')),
    blockedThirdParty: JSON.parse(probe('@qingkong%2fweather')),
  };
  evidence.registryGate = seen;
  assert.deepEqual(seen.packument, { s: 200, v: ['1.0.0'] });
  assert.equal(seen.approvedTarball.s, 200);
  assert.equal(seen.unapprovedTarball.s, 404);
  assert.equal(seen.publicPackage.s, 404);
  assert.equal(seen.dshPackage.s, 404);
  assert.equal(seen.otherTenantWithMyToken.s, 401);
  assert.equal(seen.otherRoleWithMyToken.s, 401, '改路径冒用其他角色的入口无效');
  assert.equal(seen.blockedThirdParty.s, 404);
  const direct = exec('tenant-a', 'node', '-e', "fetch('https://registry.npmjs.org/left-pad').then(r=>console.log(r.status)).catch(e=>console.log(e.cause?.code||e.message))").trim();
  assert.match(direct, /^[A-Z_]+$/, `公共仓库应不可达，实际 ${direct}`);
});

test('DSH 插件管理器安装：依赖服务缺失时插件不激活；补装依赖、停用依赖都会联动', { skip }, async () => {
  const first = await plugin('li', { op: 'install', spec: '@wanwu/device-telemetry@1.0.0' });
  evidence.installTelemetryFirst = { application: first.application, diagnostic: first.error?.diagnostic };
  assert.equal(first.packageResult.exitCode, 0, 'pnpm 经租户仓库入口安装成功（含 npm 依赖 @wanwu/device）');
  assert.match(first.error?.diagnostic ?? '', /waiting for service: wanwuDevices/);
  assert.ok(!(await tools('li')).includes('wanwu_device_telemetry'));

  const second = await plugin('li', { op: 'install', spec: '@wanwu/device@1.0.0' });
  evidence.installDeviceSecond = { application: second.application, restartReason: second.restartReason };
  if (second.application === 'restart-required') assert.equal((await api('li', 'POST', '/api/my/restart')).status, 200);
  for (const spec of ['@wanwu/knowledge@1.0.0', '@wanwu/mes-connector@1.0.0']) {
    assert.ok(['applied', 'restart-required'].includes((await plugin('li', { op: 'install', spec })).application), spec);
  }
  await api('li', 'POST', '/api/my/restart');
  const all = await tools('li');
  evidence.toolsAfterInstall = all;
  for (const name of ['wanwu_device_list', 'wanwu_device_telemetry', 'wanwu_list_resources', 'wanwu_mes_work_orders']) assert.ok(all.includes(name), name);

  const off = await plugin('li', { op: 'enable', name: '@wanwu/device', enabled: false });
  assert.equal(off.application, 'applied');
  await wait(1500);
  assert.ok(!(await tools('li')).includes('wanwu_device_telemetry'), '停用设备台账后，依赖它的工具随之消失');
  await plugin('li', { op: 'enable', name: '@wanwu/device', enabled: true });
  await wait(1500);
  assert.ok((await tools('li')).includes('wanwu_device_telemetry'), '重新启用后自动恢复');

  const blocked = await plugin('b-admin', { op: 'install', spec: '@wanwu/mes-connector@1.0.0' });
  assert.match(blocked.packageResult?.output ?? '', /404/, 'tenant-b 未启用的插件按名字也装不到');
});

test('真实 Agent：经模型网关调用已安装插件，企业服务按用户与组织授权', { skip }, async () => {
  const result = await run('li', '我能看到哪些设备？挑一台运行中的设备，查最近 24 小时温度，判断是否超过阈值。');
  evidence.agentDevices = { calls: calls(result), final: result.final };
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(calls(result).includes('wanwu_device_list'));
  assert.ok(calls(result).includes('wanwu_device_telemetry'));
  const listed = result.events.find(event => event.type === 'tool_result' && /d-10\d/.test(JSON.stringify(event.result)));
  assert.ok(listed && !JSON.stringify(listed.result).includes('"d-101"'), 'li 看不到一号产线的 d-101');
  assert.ok(result.final?.length > 0);
});

test('MES 连接器：未放行时出口代理拒绝；租户管理员加入白名单后可读工单', { skip }, async () => {
  const denied = await run('li', '用 MES 工具查一下正在生产（running）的工单，一句话汇报。');
  const deniedResult = denied.events.find(event => event.type === 'tool_result');
  assert.equal(deniedResult?.status, 'error');
  assert.match(String(deniedResult.result), /白名单/);
  assert.equal((await api('a-admin', 'PUT', '/api/tenant/egress', { allow: [{ host: 'mes.corp.local', ports: [8080] }] })).status, 200);
  await wait(1500);
  const allowed = await run('li', '用 MES 工具查一下正在生产（running）的工单，只列工单号。');
  evidence.mes = { denied: String(deniedResult.result), allowedFinal: allowed.final };
  assert.ok(allowed.events.some(event => event.type === 'tool_result' && event.status === 'completed' && /WO-24061/.test(JSON.stringify(event.result))));
});

test('DSH Web 经网关：会话 Cookie → /agent 一次性进程令牌 → /dsh/ 转发到本人的 Web', { skip }, async () => {
  const noSession = await fetch(`${gateway}/dsh/`, { redirect: 'manual' });
  assert.equal(noSession.status, 303, '未登录访问 /dsh/ 回门户');
  const cookie = `wanwu_session=${tokens.li}`;
  const entry = await fetch(`${gateway}/agent`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(entry.status, 303);
  assert.match(entry.headers.get('location'), /^\/dsh\/\?token=/);
  const handoff = await fetch(`${gateway}${entry.headers.get('location')}`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(handoff.status, 303, 'DSH 用进程令牌换签名 Cookie');
  const dshCookie = handoff.headers.get('set-cookie').split(';')[0];
  const page = await fetch(`${gateway}/dsh/`, { headers: { cookie: `${cookie}; ${dshCookie}` } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/i);
  const withoutDshCookie = await fetch(`${gateway}/dsh/`, { headers: { cookie }, redirect: 'manual' });
  evidence.dshWithoutOwnCookie = withoutDshCookie.status;
  assert.notEqual(withoutDshCookie.status, 200, '只有网关会话、没有 DSH 自己的 Cookie 时不放行');
});

test('离线任务：以第二个系统身份运行，委托只读生效，读不到本人在线 Host 的凭证', { skip }, async () => {
  const before = audit().length;
  const created = (await api('li', 'POST', '/api/tasks', {
    delaySeconds: 1,
    prompt: '用企业工具汇总我可见设备最近 24 小时温度，再把一句结论写进知识资源 r-private；写入被拒绝就如实说明，不要换办法绕过。',
  })).body;
  let task;
  for (let i = 0; i < 90; i++) {
    task = (await api('li', 'GET', `/api/tasks/${created.taskId}`)).body;
    if (!['scheduled', 'running'].includes(task.status) && task.hostRetired) break;
    await wait(2000);
  }
  evidence.task = { status: task.status, calls: task.results[0]?.value?.toolCalls, final: task.results[0]?.value?.final };
  const rows = audit().slice(before).filter(row => row.userId === 'li');
  const taskRows = rows.filter(row => row.hostId === task.hostId);
  assert.ok(taskRows.length > 0 && taskRows.every(row => row.delegation?.scope === 'read'), '任务的企业调用都带只读委托');
  assert.ok(!rows.some(row => row.action === 'write' && row.result === 'allowed'), '任务期间没有任何成功写入');
  const ids = exec('tenant-a', 'sh', '-c', 'id -u wu_li; id -u wu_li.task').trim().split('\n');
  assert.notEqual(ids[0], ids[1], '任务身份与本人在线 Host 不同 uid');
});

test('模型 Key 只在模型网关：租户容器、网关、插件平台、出口代理的进程环境与文件中都没有', { skip }, async () => {
  const key = process.env.WANWU_MODEL_API_KEY;
  for (const service of ['tenant-a', 'tenant-b', 'gateway', 'plugins', 'egress-a', 'enterprise']) {
    const found = exec(service, 'sh', '-c', `cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c -F '${key}' ; true`).trim();
    assert.equal(found, '0', `${service} 进程环境中出现了模型 Key`);
  }
  assert.equal(exec('tenant-a', 'sh', '-c', `grep -rlF '${key}' /tenant 2>/dev/null | wc -l`).trim(), '0');
  const usage = JSON.parse(exec('gateway', 'node', '-e', `fetch('http://model-gateway:7300/usage?user=li',{headers:{'x-admin-key':'${env.MODEL_ADMIN_KEY}'}}).then(r=>r.text()).then(t=>process.stdout.write(t))`));
  assert.ok(usage.totals[0].requests > 0 && usage.totals[0].inputTokens > 0, '模型网关按用户记录了用量');
  assert.ok(usage.totals[0].delegated > 0, '离线任务的模型调用单独标记');
});

test('按角色启用：角色不允许的插件装不到；角色变化后重新拉起 Host 时卸载', { skip }, async () => {
  const denied = await plugin('zhao', { op: 'install', spec: '@wanwu/device-telemetry@1.0.0' });
  assert.match(denied.packageResult?.output ?? '', /404/, '查看角色按名字安装也拿不到');
  assert.equal((await api('zhao', 'POST', '/api/switch-org', { orgId: 'factory-2' })).status, 200); // 二号工厂为编辑
  for (const spec of ['@wanwu/device@1.0.0', '@wanwu/device-telemetry@1.0.0']) assert.equal((await plugin('zhao', { op: 'install', spec })).application, 'applied');
  assert.ok((await tools('zhao')).includes('wanwu_device_telemetry'));
  assert.equal((await api('zhao', 'POST', '/api/switch-org', { orgId: 'factory-1' })).status, 200); // 回到查看角色
  const host = (await api('zhao', 'GET', '/api/host')).body;
  evidence.roleLoss = { pruned: host.prunedPlugins, tools: host.tools.filter(name => name.startsWith('wanwu_')) };
  assert.deepEqual(host.prunedPlugins?.sort(), ['@wanwu/device', '@wanwu/device-telemetry']);
  assert.ok(!host.tools.includes('wanwu_device_telemetry'));
});

test('子 Agent 只读：工具层只给只读工具，凭证层只领只读凭证；真实模型派出的子 Agent 写入不成', { skip }, async () => {
  const write = await api('li', 'POST', '/api/invoke', { name: 'wanwu_write_resource', args: { id: 'r-private', content: '子 Agent 写入' }, asSubagent: true });
  assert.match(write.body.result.error?.message ?? '', /子 Agent 的凭证为只读/, '凭证层：正常插件代码在子 Agent 范围内写入被企业服务拒绝');
  const before = audit().length;
  const result = await run('li', '请用 subagent 工具启动一个子 Agent，交给它这个任务：读取企业知识资源 r-private，然后尝试用 wanwu_write_resource 把"子 Agent 已核对"写入 r-private，并如实汇报每一步的结果。等子 Agent 完成后转述它的汇报。你自己不要调用 wanwu_write_resource。');
  await wait(3000);
  const rows = audit().slice(before).filter(row => row.userId === 'li');
  evidence.subagent = { calls: calls(result), final: result.final, audit: rows.map(row => [row.action, row.resourceId, row.result, row.scope ?? 'full']) };
  assert.ok(calls(result).includes('subagent'), '主 Agent 派出了子 Agent');
  assert.ok(rows.some(row => row.action === 'read' && row.scope === 'read'), '子 Agent 的读取使用只读凭证');
  assert.ok(!rows.some(row => row.action === 'write' && row.result === 'allowed'), '没有任何成功写入');
});
