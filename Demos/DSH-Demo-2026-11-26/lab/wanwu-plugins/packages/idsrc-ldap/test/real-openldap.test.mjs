// 与真实 OpenLDAP 互通（可选：LDAP_REAL=1，需要 Docker 与 osixia/openldap:1.5.0 镜像）。
// 自带的最小 LDAP 编解码与模拟服务同源，这里用真实 slapd 验证 bind、search、过滤器转义、中文 RDN、entryUUID。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as plugin from '../lib/index.js';

const enabled = process.env.LDAP_REAL === '1';
const IMAGE = 'osixia/openldap:1.5.0';
const NAME = `wanwu-ldap-real-${process.pid}`;
const B = 'dc=yunchuan,dc=com';
const b64 = text => Buffer.from(text, 'utf8').toString('base64');
let port;

before(async () => {
  if (!enabled) return;
  execFileSync('docker', ['run', '-d', '--rm', '--name', NAME, '-p', '127.0.0.1::389', '-e', 'LDAP_ORGANISATION=云川集团', '-e', 'LDAP_DOMAIN=yunchuan.com',
    '-e', 'LDAP_ADMIN_PASSWORD=admin-pass', IMAGE], { stdio: 'pipe' });
  port = Number(execFileSync('docker', ['port', NAME, '389/tcp'], { encoding: 'utf8' }).trim().split(':').pop());
  const ldif = [
    `dn:: ${b64(`ou=一号工厂,${B}`)}\nobjectClass: organizationalUnit\nou:: ${b64('一号工厂')}`,
    `dn:: ${b64(`ou=一号产线,ou=一号工厂,${B}`)}\nobjectClass: organizationalUnit\nou:: ${b64('一号产线')}`,
    `dn: ou=groups,${B}\nobjectClass: organizationalUnit\nou: groups`,
    `dn:: ${b64(`uid=lisi,ou=一号产线,ou=一号工厂,${B}`)}\nobjectClass: inetOrgPerson\nuid: lisi\ncn:: ${b64('李四')}\nsn:: ${b64('李')}\nmail: lisi@yunchuan.com\nuserPassword: ls-pass`,
    `dn: uid=a*b,${B}\nobjectClass: inetOrgPerson\nuid: a*b\ncn: star\nsn: star\nuserPassword: star-pass`,
    `dn: cn=editors,ou=groups,${B}\nobjectClass: groupOfNames\ncn: editors\nmember:: ${b64(`uid=lisi,ou=一号产线,ou=一号工厂,${B}`)}`,
  ].join('\n\n') + '\n';
  // slapd 启动需要几秒；就绪后用容器内的 ldapadd 导入
  for (let i = 0; i < 60; i++) {
    try { execFileSync('docker', ['exec', '-i', NAME, 'ldapadd', '-x', '-H', 'ldap://localhost', '-D', `cn=admin,${B}`, '-w', 'admin-pass'], { input: ldif, stdio: 'pipe' }); return; }
    catch (error) { if (i === 59) throw new Error(String(error.stderr)); await new Promise(r => setTimeout(r, 1000)); }
  }
});
after(() => { if (enabled) execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' }); });

async function load(config) {
  const lab = fileURLToPath(new URL('../../../../', import.meta.url));
  const require = createRequire(`${lab}package.json`);
  const { Context } = await import(pathToFileURL(createRequire(require.resolve('@deepseek-ai/dsh/package.json')).resolve('@deepseek-ai/cordis')).href);
  const root = new Context(), registered = [];
  root.plugin({ name: 'identity-stub', apply: ctx => ctx.provide('identity', { registerSource: def => { registered.push(def); return () => {}; } }) });
  root.plugin(plugin, { tenant: 't', id: 's', url: `ldap://127.0.0.1:${port}`, baseDN: B, bindDN: `cn=admin,${B}`, bindPassword: 'admin-pass', ...config });
  for (let i = 0; i < 50 && !registered.length; i++) await new Promise(r => setTimeout(r, 10));
  return registered[0];
}

test('真实 OpenLDAP：中文 OU 层级、entryUUID、群组角色、登录与通配符转义', { skip: !enabled && '设置 LDAP_REAL=1 运行' }, async () => {
  const source = await load({ excludeOrgs: [`ou=groups,${B}`], roleMap: { [`cn=editors,ou=groups,${B}`]: '编辑' } });
  const { orgs, users } = await source.pullDirectory();
  const org = name => orgs.find(o => o.name === name);
  assert.deepEqual(orgs.map(o => o.name).sort(), ['一号产线', '一号工厂']);
  assert.match(org('一号工厂').externalId, /^[0-9a-f-]{36}$/); // slapd 生成的 entryUUID
  assert.equal(org('一号产线').parentExternalId, org('一号工厂').externalId);
  const lisi = users.find(u => u.username === 'lisi');
  assert.deepEqual([lisi.name, lisi.orgExternalIds, lisi.roles], ['李四', [org('一号产线').externalId], ['编辑']]);
  assert.equal((await source.authenticatePassword('lisi', 'ls-pass')).username, 'lisi');
  await assert.rejects(source.authenticatePassword('lisi', 'bad'), { code: 'LOGIN_FAILED' });
  // 用户名含 * 时按字面匹配，不会变成通配
  assert.equal((await source.authenticatePassword('a*b', 'star-pass')).username, 'a*b');
  await assert.rejects(source.authenticatePassword('l*', 'ls-pass'), { code: 'LOGIN_FAILED' });
});
