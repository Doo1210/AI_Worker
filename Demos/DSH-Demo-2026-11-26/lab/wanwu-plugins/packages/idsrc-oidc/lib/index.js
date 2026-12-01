// OIDC / OAuth2 登录连接器（平台控制面插件，运行在身份对接进程）：授权码流程＋PKCE，校验 ID Token（RS256，JWKS）。
// 只负责"你是谁"；组织与人员由目录来源（如 LDAP 连接器）同步，登录结果按用户名关联到 link 指定的目录来源。
// 客户端密钥由身份对接进程从部署配置传入（来自进程环境）；本插件不读环境变量。
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';

export const name = 'wanwu-idsrc-oidc';
export const inject = ['identity'];

const b64url = buffer => Buffer.from(buffer).toString('base64url');
const fail = (message, code = 'OIDC_FAILED', status = 401) => Object.assign(new Error(message), { code, status });

export function apply(ctx, config) {
  for (const key of ['tenant', 'id', 'issuer', 'clientId', 'clientSecret']) if (!config?.[key]) throw new Error(`OIDC 连接器缺少配置 ${key}`);
  const usernameClaim = config.usernameClaim ?? 'preferred_username';
  const scope = config.scope ?? 'openid profile email';
  const timeout = () => AbortSignal.timeout(config.timeoutMs ?? 10000);
  let discovery = null, jwks = { at: 0, keys: [] };

  async function meta() {
    if (discovery) return discovery;
    const res = await fetch(`${config.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, { signal: timeout() });
    if (!res.ok) throw fail(`读取 OIDC 发现文档失败：HTTP ${res.status}`, 'OIDC_DISCOVERY', 502);
    const doc = await res.json();
    if (doc.issuer !== config.issuer) throw fail(`发现文档的 issuer 与配置不一致：${doc.issuer}`, 'OIDC_DISCOVERY', 502);
    return (discovery = doc);
  }
  async function keyFor(kid) {
    const load = async () => {
      const res = await fetch((await meta()).jwks_uri, { signal: timeout() });
      jwks = { at: Date.now(), keys: (await res.json()).keys ?? [] };
    };
    if (!jwks.keys.length || Date.now() - jwks.at > 3600000) await load();
    let jwk = jwks.keys.find(k => k.kid === kid);
    if (!jwk && Date.now() - jwks.at > 60000) { await load(); jwk = jwks.keys.find(k => k.kid === kid); } // 密钥轮换
    if (!jwk) throw fail(`ID Token 的签名密钥 ${kid} 不在 JWKS 中`);
    return createPublicKey({ key: jwk, format: 'jwk' });
  }
  async function verifyIdToken(token, nonce) {
    const [h, p, s] = String(token).split('.');
    if (!s) throw fail('ID Token 格式错误');
    const header = JSON.parse(Buffer.from(h, 'base64url'));
    if (header.alg !== 'RS256') throw fail(`不接受的签名算法 ${header.alg}`);
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), await keyFor(header.kid), Buffer.from(s, 'base64url'))) throw fail('ID Token 签名无效');
    const claims = JSON.parse(Buffer.from(p, 'base64url'));
    const now = Date.now() / 1000, skew = 60;
    if (claims.iss !== config.issuer) throw fail('ID Token 签发方不符');
    if (![].concat(claims.aud).includes(config.clientId)) throw fail('ID Token 受众不符');
    if (!(claims.exp > now - skew)) throw fail('ID Token 已过期');
    if (claims.nonce !== nonce) throw fail('ID Token nonce 不符');
    return claims;
  }

  ctx.effect(() => ctx.identity.registerSource({
    tenant: config.tenant, id: config.id, kinds: ['redirect'], link: config.link,
    describe: () => ({ type: 'oidc', issuer: config.issuer, clientId: config.clientId, link: config.link ?? null }),
    async startLogin({ redirectUri, state }) {
      const verifier = b64url(randomBytes(32)), nonce = b64url(randomBytes(16));
      const url = new URL((await meta()).authorization_endpoint);
      url.search = new URLSearchParams({ response_type: 'code', client_id: config.clientId, redirect_uri: redirectUri, scope, state, nonce,
        code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' });
      return { url: url.href, pending: { verifier, nonce } };
    },
    async finishLogin({ code, pending, redirectUri }) {
      if (!code) throw fail('缺少授权码');
      const res = await fetch((await meta()).token_endpoint, {
        method: 'POST', signal: timeout(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`).toString('base64')}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: pending.verifier }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.id_token) throw fail(`换取令牌失败：${body.error ?? res.status}`);
      const claims = await verifyIdToken(body.id_token, pending.nonce);
      const username = claims[usernameClaim];
      if (!username) throw fail(`ID Token 中没有 ${usernameClaim}`);
      return { externalId: claims.sub, username, email: claims.email };
    },
  }), `身份来源 ${config.tenant}/${config.id}`);
}
