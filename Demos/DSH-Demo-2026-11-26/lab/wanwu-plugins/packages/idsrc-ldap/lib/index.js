// LDAP / AD 身份连接器（平台控制面插件，运行在身份对接进程）：
//   目录同步：组织单元（OU）→ 组织，人员所在 OU → 所属组织，群组成员 → 平台角色（roleMap）；
//   账号密码登录：服务账号查出用户 DN，再以用户 DN 与密码 bind 校验。
// 连接参数与服务账号密码由身份对接进程从部署配置传入（密码来自进程环境，不写入配置文件）；本插件不读环境变量。
import { escapeValue } from './ber.js';
import { INVALID_CREDENTIALS, LdapError, openLdap } from './ldap.js';

export const name = 'wanwu-idsrc-ldap';
export const inject = ['identity'];

const text = values => (values?.[0] ? values[0].toString('utf8') : '');
// AD objectGUID：16 字节，前三段小端
function guid(buffer) {
  if (!buffer || buffer.length !== 16) return text([buffer]);
  const hex = [...buffer].map(b => b.toString(16).padStart(2, '0'));
  return [[3, 2, 1, 0], [5, 4], [7, 6], [8, 9], [10, 11, 12, 13, 14, 15]].map(group => group.map(i => hex[i]).join('')).join('-');
}
export const PRESETS = {
  openldap: {
    id: a => text(a.entryUUID), username: a => text(a.uid), name: a => text(a.displayName) || text(a.cn), email: a => text(a.mail), phone: a => text(a.telephoneNumber),
    active: a => !a.pwdAccountLockedTime, userFilter: '(objectClass=inetOrgPerson)', orgFilter: '(objectClass=organizationalUnit)',
    groupFilter: '(objectClass=groupOfNames)', usernameAttr: 'uid', orgName: a => text(a.ou),
    attributes: ['entryUUID', 'uid', 'cn', 'displayName', 'mail', 'telephoneNumber', 'ou', 'member', 'pwdAccountLockedTime'],
  },
  ad: {
    id: a => guid(a.objectGUID?.[0]), username: a => text(a.sAMAccountName), name: a => text(a.displayName) || text(a.cn), email: a => text(a.mail), phone: a => text(a.telephoneNumber),
    // userAccountControl 第 2 位（ACCOUNTDISABLE）
    active: a => !(Number(text(a.userAccountControl)) & 2), userFilter: '(&(objectCategory=person)(objectClass=user))', orgFilter: '(objectClass=organizationalUnit)',
    groupFilter: '(objectClass=group)', usernameAttr: 'sAMAccountName', orgName: a => text(a.ou),
    attributes: ['objectGUID', 'sAMAccountName', 'cn', 'displayName', 'mail', 'telephoneNumber', 'ou', 'member', 'userAccountControl'],
  },
};
// DN 规范化：去掉 RDN 之间的空格、按小写比较
export const normalize = dn => dn.split(',').map(part => part.trim()).join(',').toLowerCase();
const parentOf = dn => normalize(dn).split(',').slice(1).join(',');

export function apply(ctx, config) {
  for (const key of ['tenant', 'id', 'url', 'baseDN', 'bindDN', 'bindPassword']) if (!config?.[key]) throw new Error(`LDAP 连接器缺少配置 ${key}`);
  const preset = { ...PRESETS[config.preset ?? 'openldap'], ...(config.filters ?? {}) };
  const excluded = (config.excludeOrgs ?? []).map(normalize);
  const roleMap = Object.fromEntries(Object.entries(config.roleMap ?? {}).map(([dn, role]) => [normalize(dn), role]));
  const options = { timeoutMs: config.timeoutMs ?? 10000, tlsOptions: config.tls ?? {} };

  async function withService(fn) {
    const conn = await openLdap(config.url, options);
    try { await conn.bind(config.bindDN, config.bindPassword); return await fn(conn); } finally { conn.close(); }
  }
  const search = (conn, filter) => conn.search({ base: config.baseDN, scope: 'sub', filter, attributes: preset.attributes, sizeLimit: config.sizeLimit ?? 0 });

  async function pullDirectory() {
    return withService(async conn => {
      // 排除的组织单元（群组、服务账号所在的 OU 等）及其下的条目都不同步
      const isExcluded = entryDn => excluded.some(dn => normalize(entryDn) === dn || normalize(entryDn).endsWith(`,${dn}`));
      const ouEntries = (await search(conn, config.orgFilter ?? preset.orgFilter)).filter(e => !isExcluded(e.dn));
      const orgIdByDn = new Map(ouEntries.map(e => [normalize(e.dn), preset.id(e.attributes) || normalize(e.dn)]));
      const orgs = ouEntries.map(e => ({ externalId: orgIdByDn.get(normalize(e.dn)), name: preset.orgName(e.attributes) || e.dn.split(',')[0].split('=')[1],
        parentExternalId: orgIdByDn.get(parentOf(e.dn)) ?? null }));
      // 群组 → 成员 DN 的角色
      const rolesByDn = new Map();
      for (const group of await search(conn, config.groupFilter ?? preset.groupFilter)) {
        const role = roleMap[normalize(group.dn)];
        if (!role) continue;
        for (const member of group.attributes.member ?? []) {
          const dn = normalize(member.toString('utf8'));
          rolesByDn.set(dn, [...new Set([...(rolesByDn.get(dn) ?? []), role])]);
        }
      }
      const users = (await search(conn, config.userFilter ?? preset.userFilter)).filter(e => !isExcluded(e.dn)).map(e => ({
        externalId: preset.id(e.attributes) || normalize(e.dn), username: preset.username(e.attributes), name: preset.name(e.attributes),
        email: preset.email(e.attributes), phone: preset.phone(e.attributes), active: preset.active(e.attributes),
        orgExternalIds: orgIdByDn.has(parentOf(e.dn)) ? [orgIdByDn.get(parentOf(e.dn))] : [], roles: rolesByDn.get(normalize(e.dn)) ?? [],
      })).filter(u => u.username);
      return { orgs, users };
    });
  }

  async function authenticatePassword(username, password) {
    const entry = await withService(async conn => {
      const found = await search(conn, `(&${config.userFilter ?? preset.userFilter}(${preset.usernameAttr}=${escapeValue(username)}))`);
      if (found.length !== 1) throw Object.assign(new Error('账号或密码错误'), { status: 401, code: 'LOGIN_FAILED' });
      return found[0];
    });
    if (!preset.active(entry.attributes)) throw Object.assign(new Error('账号已在企业目录中停用'), { status: 403, code: 'ACCOUNT_DISABLED' });
    const conn = await openLdap(config.url, options);
    try { await conn.bind(entry.dn, password); }
    catch (error) {
      if (error instanceof LdapError && error.code === INVALID_CREDENTIALS) throw Object.assign(new Error('账号或密码错误'), { status: 401, code: 'LOGIN_FAILED' });
      throw error;
    } finally { conn.close(); }
    return { externalId: preset.id(entry.attributes) || normalize(entry.dn), username: preset.username(entry.attributes) };
  }

  ctx.effect(() => ctx.identity.registerSource({
    tenant: config.tenant, id: config.id, kinds: ['directory', 'password'], pullDirectory, authenticatePassword,
    describe: () => ({ type: 'ldap', preset: config.preset ?? 'openldap', url: config.url, baseDN: config.baseDN }),
  }), `身份来源 ${config.tenant}/${config.id}`);
}
