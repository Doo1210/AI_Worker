// 连接器单独测试：用 Cordis 加载本插件（identity 服务为桩），对接 lab 的模拟客户 OIDC 身份提供方。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { start, stop } from '../../../../test/support.mjs';
import * as plugin from '../lib/index.js';

const lab = fileURLToPath(new URL('../../../../', import.meta.url));
const require = createRequire(`${lab}package.json`);
const { Context } = await import(pathToFileURL(createRequire(require.resolve('@deepseek-ai/dsh/package.json')).resolve('@deepseek-ai/cordis')).href);
const REDIRECT = 'http://127.0.0.1:1/callback';
let customer, proc;
before(async () => {
  proc = start('identity/customer-idp.js', 'CUSTOMER_READY', { OIDC_CLIENT_SECRET: 'right-secret' });
  customer = await proc.ready;
  await fetch(`${customer.issuer}/admin/client`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirectUri: REDIRECT }) });
});
after(() => stop(proc.child));

async function load(config) {
  const root = new Context(), registered = [];
  root.plugin({ name: 'identity-stub', apply: ctx => ctx.provide('identity', { registerSource: def => { registered.push(def); return () => {}; } }) });
  root.plugin(plugin, { tenant: 't', id: 'sso', issuer: customer.issuer, clientId: 'wanwu-platform', clientSecret: 'right-secret', link: 'ldap', ...config });
  for (let i = 0; i < 50 && !registered.length; i++) await new Promise(r => setTimeout(r, 10));
  return registered[0];
}
// 模拟浏览器：打开授权地址（login_hint 代替输入账号），取回调中的授权码
async function authorize(url, username) {
  const target = new URL(url);
  target.searchParams.set('login_hint', username);
  const res = await fetch(target, { redirect: 'manual' });
  return new URL(res.headers.get('location')).searchParams.get('code');
}

test('授权码＋PKCE：验签后返回用户名，link 指向目录来源', async () => {
  const source = await load();
  assert.equal(source.link, 'ldap');
  const { url, pending } = await source.startLogin({ redirectUri: REDIRECT, state: 's1' });
  assert.match(url, /code_challenge_method=S256/);
  const code = await authorize(url, 'lisi');
  const user = await source.finishLogin({ code, pending, redirectUri: REDIRECT });
  assert.deepEqual([user.username, user.externalId], ['lisi', 'sub-lisi']);
});

test('授权码只能用一次；PKCE 不符、客户端密钥错误都失败', async () => {
  const source = await load();
  const first = await source.startLogin({ redirectUri: REDIRECT, state: 's2' });
  const code = await authorize(first.url, 'zhangsan');
  const second = await source.startLogin({ redirectUri: REDIRECT, state: 's3' });
  await assert.rejects(source.finishLogin({ code, pending: second.pending, redirectUri: REDIRECT }), /换取令牌失败/); // 另一次登录的 verifier
  await assert.rejects(source.finishLogin({ code, pending: first.pending, redirectUri: REDIRECT }), /换取令牌失败/); // 已用过
  const wrong = await load({ clientSecret: 'wrong' });
  const third = await wrong.startLogin({ redirectUri: REDIRECT, state: 's4' });
  await assert.rejects(wrong.finishLogin({ code: await authorize(third.url, 'lisi'), pending: third.pending, redirectUri: REDIRECT }), /invalid_client/);
});

test('issuer 与发现文档不一致时拒绝', async () => {
  const source = await load({ issuer: `${customer.issuer}/` });
  await assert.rejects(source.startLogin({ redirectUri: REDIRECT, state: 's5' }), { code: 'OIDC_DISCOVERY' });
});
