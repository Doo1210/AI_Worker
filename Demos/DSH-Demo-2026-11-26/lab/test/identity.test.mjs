// V12 身份对接：客户组织架构经平台插件同步进万悟 IAM，客户账号登录，组织与授权按 IAM 实时生效。
//   拓扑：模拟客户身份源（LDAP 两套目录＋OIDC）→ 身份对接进程（Cordis 宿主＋LDAP/AD、OIDC 连接器插件）→ IAM 替身
//         → 网关（身份对接模式）与企业服务（IAM 目录模式）→ 用户 Host（slim）经工具管线读取资源。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keys, start, stop, tempHome } from './support.mjs';

const lab = fileURLToPath(new URL('../', import.meta.url));
const evidence = {};
const procs = [];
let customer, iamUrl, hubUrl, enterpriseUrl, gatewayUrl, configText;
const IDENTITY_KEY = 'identity-key-'.padEnd(40, 'z');
const Y = 'dc=yunchuan,dc=com', X = 'DC=xinghai,DC=local';

async function launch(script, tag, env) { const proc = start(script, tag, env); procs.push(proc); return proc.ready; }
const json = async (url, init = {}) => {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init.headers }, body: init.body && JSON.stringify(init.body) });
  return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
};
const hub = (path, body) => json(`${hubUrl}${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-identity-key': IDENTITY_KEY }, body });
const customerAdmin = body => json(`${customer.issuer}/admin/ldap`, { method: 'POST', body });
const iamState = async () => (await json(`${iamUrl}/admin/state`)).body;
const orgId = async name => String((await iamState()).orgs.find(o => o.name === name).orgId);
const login = async (tenant, username, password) => json(`${gatewayUrl}/login/password`, { method: 'POST', body: { tenant, username, password } });
const api = (token, path, body) => json(`${gatewayUrl}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}` }, body });
const listIds = async token => {
  const { body } = await api(token, '/api/invoke', { name: 'wanwu_list_resources', args: {} });
  return body.result.isError ? { error: body.result.content?.[0]?.text ?? 'error' } : body.result.value.map(r => r.id).sort();
};

before(async () => {
  customer = await launch('identity/customer-idp.js', 'CUSTOMER_READY', { OIDC_CLIENT_SECRET: 'oidc-secret-from-customer' });
  iamUrl = `http://127.0.0.1:${(await launch('identity/iam-mock.js', 'IAM_READY', {})).port}`;
  const dir = tempHome('wanwu-identity-');
  const config = {
    dataDir: '.',
    plugins: { '@wanwu/idsrc-ldap': join(lab, 'wanwu-plugins/packages/idsrc-ldap'), '@wanwu/idsrc-oidc': join(lab, 'wanwu-plugins/packages/idsrc-oidc') },
    tenants: [
      { key: 'yunchuan', rootName: '云川集团', sources: [
        { id: 'ldap', plugin: '@wanwu/idsrc-ldap', config: { url: `ldap://127.0.0.1:${customer.ldapPort}`, baseDN: Y, bindDN: `cn=svc-wanwu,${Y}`, bindPasswordEnv: 'YUNCHUAN_LDAP_PASSWORD',
          excludeOrgs: [`ou=groups,${Y}`], roleMap: { [`cn=editors,ou=groups,${Y}`]: '编辑', [`cn=factory-managers,ou=groups,${Y}`]: 'admin' } } },
        { id: 'sso', plugin: '@wanwu/idsrc-oidc', config: { issuer: customer.issuer, clientId: 'wanwu-platform', clientSecretEnv: 'YUNCHUAN_OIDC_SECRET', link: 'ldap' } },
      ] },
      { key: 'xinghai', rootName: '星海制造', sources: [
        { id: 'ad', plugin: '@wanwu/idsrc-ldap', config: { preset: 'ad', url: `ldap://127.0.0.1:${customer.ldapPort}`, baseDN: X, bindDN: `CN=svc-wanwu,OU=Service,${X}`, bindPasswordEnv: 'XINGHAI_AD_PASSWORD',
          excludeOrgs: [`OU=Groups,${X}`, `OU=Service,${X}`], roleMap: { [`CN=Wanwu Admins,OU=Groups,${X}`]: 'admin' } } },
      ] },
    ],
  };
  configText = JSON.stringify(config, null, 2);
  writeFileSync(join(dir, 'hub.json'), configText);
  hubUrl = `http://127.0.0.1:${(await launch('identity/hub.js', 'IDENTITY_READY', {
    HUB_CONFIG: join(dir, 'hub.json'), IDENTITY_KEY, IAM_URL: iamUrl,
    YUNCHUAN_LDAP_PASSWORD: 'svc-secret-y', YUNCHUAN_OIDC_SECRET: 'oidc-secret-from-customer', XINGHAI_AD_PASSWORD: 'svc-secret-x',
  })).port}`;
  enterpriseUrl = `http://127.0.0.1:${(await launch('enterprise/service.js', 'ENTERPRISE_READY', {
    ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin, DIRECTORY_IAM_URL: iamUrl })).port}`;
  gatewayUrl = `http://127.0.0.1:${(await launch('gateway/gateway.js', 'GATEWAY_READY', {
    GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl, ENTERPRISE_ADMIN_KEY: keys.admin,
    LAB_HOME: tempHome('wanwu-lab-'), HOST_FLAVOR: 'slim', IDENTITY_URL: hubUrl, IDENTITY_KEY })).port}`;
  await json(`${customer.issuer}/admin/client`, { method: 'POST', body: { redirectUri: `${gatewayUrl}/login/sso/callback` } });
});
after(async () => {
  for (const proc of procs.reverse()) await stop(proc.child);
  mkdirSync(join(lab, 'artifacts'), { recursive: true });
  writeFileSync(join(lab, 'artifacts', 'identity.json'), JSON.stringify(evidence, null, 2));
});

test('同步：客户 OU、人员、群组进入 IAM；两种目录风格；客户停用的账号同步为停用', async () => {
  const y = await hub('/tenants/yunchuan/sync', {});
  const x = await hub('/tenants/xinghai/sync', {});
  evidence.sync = [y.body, x.body];
  assert.deepEqual(y.body[0].orgs, { created: 3, updated: 0, disabled: 0 });
  assert.equal(y.body[0].users.created, 4);
  assert.deepEqual([x.body[0].orgs.created, x.body[0].users.created, x.body[0].users.disabled], [1, 2, 1]); // 服务账号所在 OU 被排除
  const state = await iamState();
  const byName = name => state.orgs.find(o => o.name === name);
  assert.equal(byName('一号产线').parentId, byName('一号工厂').orgId);
  assert.equal(byName('一号工厂').parentId, byName('云川集团').orgId);
  assert.equal(byName('云川集团').parentId, 0); // 租户 = 一级组织
  assert.ok(!state.orgs.some(o => o.name === 'groups' || o.name === 'Service'));
  // 再次同步没有变化
  const again = await hub('/tenants/yunchuan/sync', {});
  assert.deepEqual([again.body[0].orgs, again.body[0].users], [{ created: 0, updated: 0, disabled: 0 }, { created: 0, updated: 0, disabled: 0, moved: 0 }]);
});

test('登录：LDAP 账号密码与 OIDC 跳转，角色来自客户群组；未同步、停用、跨租户、错误密码都拒绝', async () => {
  const zs = await login('yunchuan', 'zhangsan', 'zs-pass');
  assert.equal(zs.status, 200);
  assert.equal((await login('yunchuan', 'zhangsan', 'wrong')).body.code, 'LOGIN_FAILED');
  assert.equal((await login('xinghai', 'zhangsan', 'zs-pass')).body.code, 'LOGIN_FAILED');
  assert.equal((await login('xinghai', 'qianqi', 'qq-pass')).body.code, 'ACCOUNT_DISABLED');
  assert.equal((await login('yunchuan', 'zhangsan', '')).status, 401); // 空密码不能变成匿名绑定
  const manager = await hub('/tenants/yunchuan/login/password', { username: 'zhaoliu', password: 'zl-pass' });
  assert.deepEqual(manager.body.memberships.map(m => `${m.orgName}:${m.role}`), ['一号工厂:org-admin']);
  const editor = await hub('/tenants/yunchuan/login/password', { username: 'zhangsan', password: 'zs-pass' });
  assert.deepEqual(editor.body.memberships.map(m => `${m.orgName}:${m.role}`), ['一号工厂:editor']);
  const ad = await hub('/tenants/xinghai/login/password', { username: 'zhouning', password: 'zn-pass' });
  assert.deepEqual(ad.body.memberships.map(m => `${m.orgName}:${m.role}`), ['装配车间:org-admin']);

  // OIDC：网关 → 客户授权页（login_hint 代替用户输入）→ 回调 → 会话
  const sso = async username => {
    const startRes = await fetch(`${gatewayUrl}/login/sso?tenant=yunchuan`, { redirect: 'manual' });
    const authorize = new URL(startRes.headers.get('location'));
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    authorize.searchParams.set('login_hint', username);
    const back = await fetch(authorize, { redirect: 'manual' });
    const callback = await fetch(back.headers.get('location'), { redirect: 'manual' });
    return { status: callback.status, cookie: callback.headers.get('set-cookie'), body: callback.status === 303 ? null : await callback.json() };
  };
  const lisi = await sso('lisi');
  assert.equal(lisi.status, 303);
  assert.match(lisi.cookie, /wanwu_session=/);
  const stranger = await sso('stranger'); // 客户 IdP 认识，但不在同步的组织架构中
  assert.equal(stranger.body.code, 'NOT_PROVISIONED');
  evidence.login = { manager: manager.body, ad: ad.body, stranger: stranger.body };
});

test('授权：资源按 IAM 组织判定；客户侧调岗同步后旧组织立即失效；离职同步后立即拒绝', async () => {
  const [root, f1, line1, f2, xh] = await Promise.all(['云川集团', '一号工厂', '一号产线', '二号工厂', '星海制造'].map(orgId));
  const resource = (id, org, scope, tenant = root) => ({ id, title: id, type: 'wanwu.knowledge', tenantId: tenant, orgId: org, ownerId: 'nobody', scope, content: `${id} 正文` });
  await json(`${enterpriseUrl}/admin/resources`, { method: 'POST', headers: { 'x-admin-key': keys.admin }, body: { resources: [
    resource('r-f1-org', f1, 'org'), resource('r-f1-tree', f1, 'org-tree'), resource('r-f2-org', f2, 'org'), resource('r-tenant', root, 'tenant'), resource('r-xh', xh, 'tenant', xh),
  ] } });
  const zs = (await login('yunchuan', 'zhangsan', 'zs-pass')).body.token;
  const ls = (await login('yunchuan', 'lisi', 'ls-pass')).body.token;
  const ww = (await login('yunchuan', 'wangwu', 'ww-pass')).body.token;
  const zn = (await login('xinghai', 'zhouning', 'zn-pass')).body.token;
  assert.deepEqual(await listIds(zs), ['r-f1-org', 'r-f1-tree', 'r-tenant']);
  assert.deepEqual(await listIds(ls), ['r-f1-tree', 'r-tenant']); // 一号产线在一号工厂的 org-tree 内
  assert.deepEqual(await listIds(ww), ['r-f2-org', 'r-tenant']);
  assert.deepEqual(await listIds(zn), ['r-xh']); // 租户边界
  // 写入：张三是编辑（客户 editors 群组），王五默认查看
  const write = (token, id) => api(token, '/api/invoke', { name: 'wanwu_write_resource', args: { id, content: 'x' } });
  assert.equal((await write(zs, 'r-f1-org')).body.result.isError, false);
  assert.equal((await write(ww, 'r-f2-org')).body.result.isError, true);

  // 客户把张三调到二号工厂
  assert.equal((await customerAdmin({ dn: `uid=zhangsan,ou=一号工厂,${Y}`, move: `uid=zhangsan,ou=二号工厂,${Y}` })).status, 200);
  const moved = await hub('/tenants/yunchuan/sync', {});
  assert.equal(moved.body[0].users.moved, 1);
  assert.match(JSON.stringify(await listIds(zs)), /error|NOT_A_MEMBER|不属于/); // 会话仍在一号工厂：企业服务按 IAM 实时拒绝
  assert.equal((await api(zs, '/api/switch-org', { orgId: f2 })).status, 200);
  assert.deepEqual(await listIds(zs), ['r-f2-org', 'r-tenant']);

  // 客户删除王五（离职）
  await customerAdmin({ dn: `uid=wangwu,ou=二号工厂,${Y}`, remove: true });
  const left = await hub('/tenants/yunchuan/sync', {});
  assert.equal(left.body[0].users.disabled, 1);
  assert.ok((await listIds(ww)).error); // 已有会话的下一次调用即被拒绝
  assert.equal((await login('yunchuan', 'wangwu', 'ww-pass')).status, 401);
  // 客户改组织名：就地更新，ID 不变
  await customerAdmin({ dn: `ou=二号工厂,${Y}`, set: { ou: ['二号工厂（新区）'] } });
  const renamed = await hub('/tenants/yunchuan/sync', {});
  assert.equal(renamed.body[0].orgs.updated, 1);
  assert.equal(await orgId('二号工厂（新区）'), f2);
  evidence.changes = { moved: moved.body, left: left.body, renamed: renamed.body };
});

test('密钥与暴露面：客户身份源密钥只在身份对接进程；配置与状态不含密钥；身份对接进程只接受网关', async () => {
  assert.doesNotMatch(configText, /svc-secret|oidc-secret-from-customer/);
  const status = await hub('/status');
  assert.deepEqual(status.body.inactive, []);
  assert.equal(status.body.sources.length, 3);
  assert.doesNotMatch(JSON.stringify(status.body), /svc-secret|oidc-secret/);
  assert.equal((await json(`${hubUrl}/status`)).status, 403);
  const audit = (await hub('/admin/audit')).body;
  assert.ok(audit.some(row => row.kind === 'login' && row.result === 'LOGIN_FAILED'));
  evidence.status = status.body;
  // 用户 Host 的环境中没有任何身份源密钥（网关只传白名单变量）
  const hostEnvSource = readFileSync(join(lab, 'gateway/host.js'), 'utf8');
  assert.doesNotMatch(hostEnvSource, /IDENTITY_KEY|LDAP_PASSWORD|OIDC_SECRET/);
});
