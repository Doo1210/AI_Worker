// 最小 LDAP 客户端：ldap:// 与 ldaps://，一次连接内顺序执行 bind / search / unbind。
import { connect as tcp } from 'node:net';
import { connect as tls } from 'node:tls';
import { bindRequest, decodeMessage, message, searchRequest, split, unbindRequest } from './ber.js';

export class LdapError extends Error {
  constructor(code, diagnostic, operation) {
    super(`LDAP ${operation} 失败（resultCode ${code}${diagnostic ? `：${diagnostic}` : ''}）`);
    this.code = code;
  }
}
export const INVALID_CREDENTIALS = 49;

export async function openLdap(url, { timeoutMs = 10000, tlsOptions = {} } = {}) {
  const target = new URL(url);
  const secure = target.protocol === 'ldaps:';
  const port = Number(target.port || (secure ? 636 : 389));
  const socket = secure ? tls({ host: target.hostname, port, servername: target.hostname, ...tlsOptions }) : tcp({ host: target.hostname, port });
  socket.setTimeout(timeoutMs);
  await new Promise((resolve, reject) => {
    socket.once(secure ? 'secureConnect' : 'connect', resolve);
    socket.once('error', reject);
    socket.once('timeout', () => reject(new Error(`连接 ${url} 超时`)));
  });
  const state = { buffer: Buffer.alloc(0) };
  const waiting = new Map(); // messageId → { entries, resolve, reject }
  let nextId = 1, failure = null;
  socket.on('data', chunk => {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    for (const item of split(state)) {
      const msg = decodeMessage(item);
      const pending = waiting.get(msg.messageId);
      if (!pending) continue;
      if (msg.type === 'entry') pending.entries.push(msg);
      else { waiting.delete(msg.messageId); pending.resolve(msg); }
    }
  });
  const fail = error => { failure = error; for (const pending of waiting.values()) pending.reject(error); waiting.clear(); };
  socket.on('error', fail);
  socket.on('timeout', () => { fail(new Error('LDAP 响应超时')); socket.destroy(); });
  socket.on('close', () => fail(new Error('LDAP 连接已关闭')));

  const send = op => {
    if (failure) return Promise.reject(failure);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const entries = [];
      waiting.set(id, { entries, resolve: msg => resolve({ ...msg, entries }), reject });
      socket.write(message(id, op));
    });
  };
  return {
    async bind(dn, password) {
      // 空密码在 LDAP 中是"匿名绑定"，会被服务端当作成功；登录校验必须拒绝
      if (!password) throw new LdapError(INVALID_CREDENTIALS, '密码为空', 'bind');
      const res = await send(bindRequest(dn, password));
      if (res.code !== 0) throw new LdapError(res.code, res.diagnostic, 'bind');
    },
    // 返回 [{ dn, attributes: { 名称: Buffer[] } }]
    async search(options) {
      const res = await send(searchRequest(options));
      if (res.code !== 0) throw new LdapError(res.code, res.diagnostic, 'search');
      return res.entries.map(({ dn, attributes }) => ({ dn, attributes }));
    },
    close() {
      if (!socket.destroyed) { socket.write(message(nextId++, unbindRequest())); socket.end(); }
    },
  };
}
