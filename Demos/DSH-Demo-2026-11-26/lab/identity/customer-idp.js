// 模拟的客户身份源（V12 测试用）：一个进程内提供
//   - LDAP 服务（TCP）：两套目录——云川（OpenLDAP 风格，dc=yunchuan,dc=com）与星海（AD 风格，dc=xinghai,dc=local）；
//   - OIDC 身份提供方（HTTP）：发现文档、授权（以 login_hint 代替用户在客户登录页输入账号）、令牌（PKCE、客户端认证）、JWKS；
//   - 管理接口 /admin/*：修改目录，模拟客户侧调岗、停用、改组织名。
// LDAP 编解码复用 @wanwu/idsrc-ldap 的 ber.js；与真实 OpenLDAP 的互通另见可选用例（LDAP_REAL=1）。
//
// 环境变量：CUSTOMER_LDAP_PORT、CUSTOMER_HTTP_PORT（默认 0）、OIDC_CLIENT_SECRET。客户端回调地址经 /admin/client 登记（相当于客户在 IdP 上登记应用）。
import { createServer } from 'node:net';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { announce, readJson, serve } from '../enterprise/http.js';
import { OP, decodeMessage, message, result, searchEntry, split } from '../wanwu-plugins/packages/idsrc-ldap/lib/ber.js';

const env = process.env;
const norm = dn => dn.split(',').map(p => p.trim()).join(',').toLowerCase();
const uuid = () => [8, 4, 4, 4, 12].map(n => randomBytes(n / 2).toString('hex')).join('-');
const guid = () => randomBytes(16);

// ---------- 目录数据 ----------
const entries = new Map(); // 规范化 DN → { dn, attrs }
const add = (dn, attrs) => entries.set(norm(dn), { dn, attrs: { entryUUID: [uuid()], ...attrs } });
// 云川集团：OpenLDAP 风格
const Y = 'dc=yunchuan,dc=com';
add(Y, { objectClass: ['dcObject', 'organization'], o: ['云川集团'] });
add(`cn=svc-wanwu,${Y}`, { objectClass: ['simpleSecurityObject', 'organizationalRole'], userPassword: ['svc-secret-y'] });
for (const [dn, ou] of [[`ou=一号工厂,${Y}`, '一号工厂'], [`ou=一号产线,ou=一号工厂,${Y}`, '一号产线'], [`ou=二号工厂,${Y}`, '二号工厂'], [`ou=groups,${Y}`, 'groups']]) {
  add(dn, { objectClass: ['organizationalUnit'], ou: [ou] });
}
const person = (uid, cn, parent, password) => add(`uid=${uid},${parent}`, { objectClass: ['inetOrgPerson'], uid: [uid], cn: [cn], displayName: [cn],
  mail: [`${uid}@yunchuan.com`], userPassword: [password] });
person('zhangsan', '张三', `ou=一号工厂,${Y}`, 'zs-pass');
person('lisi', '李四', `ou=一号产线,ou=一号工厂,${Y}`, 'ls-pass');
person('wangwu', '王五', `ou=二号工厂,${Y}`, 'ww-pass');
person('zhaoliu', '赵六', `ou=一号工厂,${Y}`, 'zl-pass');
add(`cn=editors,ou=groups,${Y}`, { objectClass: ['groupOfNames'], cn: ['editors'], member: [`uid=zhangsan,ou=一号工厂,${Y}`, `uid=lisi,ou=一号产线,ou=一号工厂,${Y}`] });
add(`cn=factory-managers,ou=groups,${Y}`, { objectClass: ['groupOfNames'], cn: ['factory-managers'], member: [`uid=zhaoliu,ou=一号工厂,${Y}`] });
// 星海制造：AD 风格（objectGUID 二进制、sAMAccountName、userAccountControl）
const X = 'DC=xinghai,DC=local';
add(X, { objectClass: ['domain'], objectGUID: [guid()] });
add(`CN=svc-wanwu,OU=Service,${X}`, { objectClass: ['user'], objectCategory: ['person'], sAMAccountName: ['svc-wanwu'], userPassword: ['svc-secret-x'], userAccountControl: ['66048'], objectGUID: [guid()] });
for (const [dn, ou] of [[`OU=Service,${X}`, 'Service'], [`OU=装配车间,${X}`, '装配车间'], [`OU=Groups,${X}`, 'Groups']]) add(dn, { objectClass: ['organizationalUnit'], ou: [ou], objectGUID: [guid()] });
const adUser = (sam, cn, parent, password, uac = '512') => add(`CN=${cn},${parent}`, { objectClass: ['user'], objectCategory: ['person'], sAMAccountName: [sam],
  cn: [cn], displayName: [cn], mail: [`${sam}@xinghai.local`], userPassword: [password], userAccountControl: [uac], objectGUID: [guid()] });
adUser('zhouning', '周宁', `OU=装配车间,${X}`, 'zn-pass');
adUser('qianqi', '钱七', `OU=装配车间,${X}`, 'qq-pass', '514'); // 已停用
add(`CN=Wanwu Admins,OU=Groups,${X}`, { objectClass: ['group'], cn: ['Wanwu Admins'], member: [`CN=周宁,OU=装配车间,${X}`], objectGUID: [guid()] });

// ---------- LDAP 服务 ----------
const lower = attrs => Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), v]));
function matches(filter, attrs) {
  const a = lower(attrs);
  switch (filter.op) {
    case '&': return filter.items.every(f => matches(f, attrs));
    case '|': return filter.items.some(f => matches(f, attrs));
    case '!': return !matches(filter.item, attrs);
    case 'present': return filter.attr.toLowerCase() === 'objectclass' || Boolean(a[filter.attr.toLowerCase()]);
    default: return (a[filter.attr.toLowerCase()] ?? []).some(v => !Buffer.isBuffer(v) && String(v).toLowerCase() === filter.value.toLowerCase());
  }
}
function inScope(dn, base, scope) {
  const d = norm(dn), b = norm(base);
  if (scope === 0) return d === b;
  if (!d.endsWith(`,${b}`)) return scope === 2 && d === b;
  return scope === 2 || d.split(',').length === b.split(',').length + 1;
}
const ldap = createServer(socket => {
  const state = { buffer: Buffer.alloc(0) };
  let bound = null;
  socket.on('error', () => {});
  socket.on('data', chunk => {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    for (const item of split(state)) {
      const req = decodeMessage(item);
      if (req.type === 'bind') {
        const entry = entries.get(norm(req.dn));
        const ok = entry && (entry.attrs.userPassword ?? []).includes(req.password);
        bound = ok ? norm(req.dn) : null;
        socket.write(message(req.messageId, result(OP.bindResponse, ok ? 0 : 49, ok ? '' : 'invalid credentials')));
      } else if (req.type === 'search') {
        if (!bound) { socket.write(message(req.messageId, result(OP.done, 50, 'bind required'))); continue; }
        const want = req.attributes.map(x => x.toLowerCase());
        for (const { dn, attrs } of entries.values()) {
          if (!inScope(dn, req.base, req.scope) || !matches(req.filter, attrs)) continue;
          const out = Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== 'userPassword' && (!want.length || want.includes(k.toLowerCase()))));
          socket.write(message(req.messageId, searchEntry(dn, out)));
        }
        socket.write(message(req.messageId, result(OP.done, 0)));
      } else if (req.type === 'unbind') socket.end();
    }
  });
});
await new Promise(resolve => ldap.listen(Number(env.CUSTOMER_LDAP_PORT || 0), '127.0.0.1', resolve));

// ---------- OIDC 身份提供方 ----------
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = randomBytes(4).toString('hex');
const oidcUsers = { zhangsan: { name: '张三' }, lisi: { name: '李四' }, stranger: { name: '外部访客' } };
const codes = new Map();
let issuer, redirectUri = null;
const jwt = claims => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
};
const http = await serve('customer', async (req, url) => {
  const path = url.pathname;
  if (path === '/.well-known/openid-configuration') return [200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
    response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] }];
  if (path === '/jwks') return [200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] }];
  if (path === '/admin/client' && req.method === 'POST') { redirectUri = (await readJson(req)).redirectUri; return [200, { ok: true }]; }
  if (path === '/admin/ldap' && req.method === 'POST') {
    // { dn, set?: { 属性: [值] }, move?: 新 DN, remove?: true }
    const { dn, set, move, remove } = await readJson(req);
    const entry = entries.get(norm(dn));
    if (!entry) return [404, { message: 'no such entry' }];
    if (remove) { entries.delete(norm(dn)); return [200, { ok: true }]; }
    if (set) Object.assign(entry.attrs, set);
    if (move) {
      entries.delete(norm(dn)); entry.dn = move; entries.set(norm(move), entry);
      for (const other of entries.values()) if (other.attrs.member) other.attrs.member = other.attrs.member.map(m => (norm(m) === norm(dn) ? move : m));
    }
    return [200, { ok: true }];
  }
  return [404, { message: 'not found' }];
}, {
  port: Number(env.CUSTOMER_HTTP_PORT || 0),
  // 授权与令牌端点需要重定向与表单，自行处理
  raw: async (req, res, url) => {
    if (url.pathname === '/authorize') {
      const q = url.searchParams;
      const user = oidcUsers[q.get('login_hint')];
      if (q.get('client_id') !== 'wanwu-platform' || q.get('redirect_uri') !== redirectUri || q.get('code_challenge_method') !== 'S256' || !user) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('invalid authorization request'); return true;
      }
      const code = randomBytes(16).toString('hex');
      codes.set(code, { username: q.get('login_hint'), nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirectUri: q.get('redirect_uri') });
      res.writeHead(302, { Location: `${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state') })}` }); res.end();
      return true;
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw);
      const [id, secret] = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':').map(decodeURIComponent);
      const grant = codes.get(form.get('code')); codes.delete(form.get('code'));
      const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (id !== 'wanwu-platform' || secret !== env.OIDC_CLIENT_SECRET) return reply(401, { error: 'invalid_client' }), true;
      if (!grant || grant.redirectUri !== form.get('redirect_uri')) return reply(400, { error: 'invalid_grant' }), true;
      if (createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== grant.challenge) return reply(400, { error: 'invalid_grant', error_description: 'PKCE' }), true;
      const now = Math.floor(Date.now() / 1000);
      return reply(200, { token_type: 'Bearer', access_token: randomBytes(16).toString('hex'), expires_in: 300,
        id_token: jwt({ iss: issuer, aud: 'wanwu-platform', sub: `sub-${grant.username}`, preferred_username: grant.username,
          name: oidcUsers[grant.username].name, email: `${grant.username}@yunchuan.com`, nonce: grant.nonce, iat: now, exp: now + 300 }) }), true;
    }
    return false;
  },
});
issuer = `http://127.0.0.1:${http.address().port}`;
announce('CUSTOMER_READY', { ldapPort: ldap.address().port, httpPort: http.address().port, issuer, pid: process.pid });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { ldap.close(); http.close(() => process.exit(0)); });
