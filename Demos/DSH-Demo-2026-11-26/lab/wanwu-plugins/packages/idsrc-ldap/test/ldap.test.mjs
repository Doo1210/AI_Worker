// 连接器单独测试：用 Cordis 加载本插件，identity 服务以桩代替，对接 lab 的模拟客户 LDAP（两套目录风格）。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { start, stop } from '../../../../test/support.mjs';
import * as plugin from '../lib/index.js';
import { parseFilter, encodeFilter, decodeFilter, read } from '../lib/ber.js';

const lab = fileURLToPath(new URL('../../../../', import.meta.url));
const require = createRequire(`${lab}package.json`);
const { Context } = await import(pathToFileURL(createRequire(require.resolve('@deepseek-ai/dsh/package.json')).resolve('@deepseek-ai/cordis')).href);
let customer, proc;
before(async () => { proc = start('identity/customer-idp.js', 'CUSTOMER_READY', { OIDC_CLIENT_SECRET: 'x' }); customer = await proc.ready; });
after(() => stop(proc.child));

async function load(config) {
  const root = new Context(), registered = [];
  root.plugin({ name: 'identity-stub', apply: ctx => ctx.provide('identity', { registerSource: def => { registered.push(def); return () => {}; } }) });
  root.plugin(plugin, { tenant: 't', id: 's', url: `ldap://127.0.0.1:${customer.ldapPort}`, ...config });
  for (let i = 0; i < 50 && !registered.length; i++) await new Promise(r => setTimeout(r, 10));
  return registered[0];
}
const Y = 'dc=yunchuan,dc=com', X = 'DC=xinghai,DC=local';

test('过滤器编解码往返；值中的特殊字符按 RFC 4515 转义', () => {
  const f = parseFilter('(&(objectClass=inetOrgPerson)(|(uid=a\\2ab)(!(cn=*))))');
  assert.deepEqual(decodeFilter(read(encodeFilter(f))), f);
  assert.equal(f.items[1].items[0].value, 'a*b');
  assert.throws(() => parseFilter('(uid=a'));
});

test('OpenLDAP 风格：OU 层级、所属组织、群组角色；登录校验', async () => {
  const source = await load({ baseDN: Y, bindDN: `cn=svc-wanwu,${Y}`, bindPassword: 'svc-secret-y', excludeOrgs: [`ou=groups,${Y}`],
    roleMap: { [`cn=editors,ou=groups,${Y}`]: '编辑' } });
  const { orgs, users } = await source.pullDirectory();
  const org = name => orgs.find(o => o.name === name);
  assert.deepEqual(orgs.map(o => o.name).sort(), ['一号产线', '一号工厂', '二号工厂']);
  assert.equal(org('一号产线').parentExternalId, org('一号工厂').externalId);
  const lisi = users.find(u => u.username === 'lisi');
  assert.deepEqual([lisi.orgExternalIds, lisi.roles], [[org('一号产线').externalId], ['编辑']]);
  assert.equal((await source.authenticatePassword('lisi', 'ls-pass')).externalId, lisi.externalId);
  await assert.rejects(source.authenticatePassword('lisi', 'bad'), { code: 'LOGIN_FAILED' });
  await assert.rejects(source.authenticatePassword('lisi', ''), { code: 'LOGIN_FAILED' }); // 空密码不能变成匿名绑定
  await assert.rejects(source.authenticatePassword('*', 'x'), { code: 'LOGIN_FAILED' }); // 通配符被转义，不能匹配多个账号
});

test('AD 风格：objectGUID 为稳定 ID，userAccountControl 判断停用，服务账号所在 OU 被排除', async () => {
  const source = await load({ preset: 'ad', baseDN: X, bindDN: `CN=svc-wanwu,OU=Service,${X}`, bindPassword: 'svc-secret-x', excludeOrgs: [`OU=Groups,${X}`, `OU=Service,${X}`],
    roleMap: { [`CN=Wanwu Admins,OU=Groups,${X}`]: 'admin' } });
  const { orgs, users } = await source.pullDirectory();
  assert.deepEqual(orgs.map(o => o.name), ['装配车间']);
  assert.match(orgs[0].externalId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepEqual(users.map(u => `${u.username}:${u.active}:${u.roles}`).sort(), ['qianqi:false:', 'zhouning:true:admin']);
  await assert.rejects(source.authenticatePassword('qianqi', 'qq-pass'), { code: 'ACCOUNT_DISABLED' });
});

test('服务账号密码错误时同步失败（不当作空目录）', async () => {
  const source = await load({ baseDN: Y, bindDN: `cn=svc-wanwu,${Y}`, bindPassword: 'wrong' });
  await assert.rejects(source.pullDirectory(), { code: 49 });
});
