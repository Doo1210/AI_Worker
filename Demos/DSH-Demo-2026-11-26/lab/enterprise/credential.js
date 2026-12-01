// 网关签发、企业服务校验的短时调用凭证。形如 JWT 的 HS256 紧凑格式，但只实现本验证所需字段：
//   sub 用户、tid 租户、oid 当前组织、aud 受众、hid 签发给哪个用户 Host、exp 过期秒、jti 随机标识；
//   dlg 仅委托凭证带：{ task 任务 ID, scope 'read'|'write' }，表示用户离线时由平台代为执行；
//   scp 为 'read' 时凭证只读（子 Agent 的调用）。
// 生产中应改为万悟 IAM/BFF 签发或网关用非对称密钥签发；这里只验证"凭证跨进程传递"的约束。
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Fault } from './policy.js';

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const sign = (key, data) => createHmac('sha256', key).update(data).digest('base64url');
const HEADER = encode({ alg: 'HS256', typ: 'wanwu-call' });

export function issue(key, { sub, tid, oid, aud, hid, dlg, scp, ttlSeconds = 60 }) {
  const payload = encode({ sub, tid, oid, aud, hid, ...(dlg ? { dlg } : {}), ...(scp ? { scp } : {}), exp: Math.floor(Date.now() / 1000) + ttlSeconds, jti: randomUUID() });
  return `${HEADER}.${payload}.${sign(key, `${HEADER}.${payload}`)}`;
}

export function verify(key, token, audience) {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3 || parts[0] !== HEADER) throw new Fault(401, 'CREDENTIAL_MALFORMED', '调用凭证格式错误');
  const expected = Buffer.from(sign(key, `${parts[0]}.${parts[1]}`));
  const actual = Buffer.from(parts[2]);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Fault(401, 'CREDENTIAL_SIGNATURE', '调用凭证签名无效');
  }
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  if (claims.aud !== audience) throw new Fault(401, 'CREDENTIAL_AUDIENCE', '调用凭证受众不符');
  if (!(claims.exp > Date.now() / 1000)) throw new Fault(401, 'CREDENTIAL_EXPIRED', '调用凭证已过期');
  return claims;
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? '')), right = Buffer.from(String(b ?? ''));
  return left.length === right.length && timingSafeEqual(left, right);
}
