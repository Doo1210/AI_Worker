// 平台页面宿主：只注册 main 槽位，第三方页面在 sandbox iframe 内运行。
// 这里验证真实 DSH 启动、准入检查、客户端脚本和 iframe 沙箱契约；不做浏览器 DOM 断言。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { call } from '../enterprise/http.js';
import { scanManifest } from '../devkit/lib/scan.js';
import { startStack } from './support.mjs';

const hostDir = fileURLToPath(new URL('../plugins/page-host/', import.meta.url));
const boardDir = fileURLToPath(new URL('../plugins/resource-board/', import.meta.url));
let stack;

before(async () => {
  stack = await startStack({
    flavor: 'web',
    extraBundles: { '@wanwu/page-host': hostDir, '@wanwu/resource-board': boardDir },
  });
});
after(async () => { await stack?.close(); });

test('页面宿主包通过扫描，真实 DSH 能加载其客户端入口', async () => {
  const manifest = JSON.parse(readFileSync(join(hostDir, 'package.json'), 'utf8'));
  const scan = scanManifest(manifest);
  assert.equal(scan.blocked, false, JSON.stringify(scan.findings));

  const login = await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId: 'li', orgId: 'factory-1' } });
  assert.equal(login.status, 200);
  const cookie = `wanwu_session=${login.body.token}`;
  const entry = await fetch(`${stack.gatewayUrl}/agent`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(entry.status, 303);
  const handoff = await fetch(`${stack.gatewayUrl}${entry.headers.get('location')}`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(handoff.status, 303);
  const dshCookie = handoff.headers.get('set-cookie').split(';')[0];

  const page = await fetch(`${stack.gatewayUrl}/dsh/`, { headers: { cookie: `${cookie}; ${dshCookie}` } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /@wanwu\/page-host/);
  assert.match(html, /@wanwu\/resource-board/);
  const graphUrl = html.match(/"url":"([^"]*@wanwu\/page-host\/client\.js[^"]*)"/)?.[1];
  assert.ok(graphUrl, '启动图里应该有 page-host 的客户端条目');
  const hostScript = new URL(graphUrl.replaceAll('&amp;', '&'), `${stack.gatewayUrl}/dsh/`);
  assert.equal((await fetch(hostScript, { headers: { cookie: `${cookie}; ${dshCookie}` } })).status, 200);
});

test('宿主只注册 main，子页面在 sandbox 中且只通过 postMessage 取数', async () => {
  const source = readFileSync(join(hostDir, 'lib', 'client.js'), 'utf8');
  assert.match(source, /sandbox:\s*'allow-scripts'/);
  assert.doesNotMatch(source, /sandbox:\s*'[^']*allow-same-origin/);
  assert.match(source, /srcDoc:\s*HOSTED_APP/);
  assert.match(source, /window\.parent\.document/);
  assert.match(source, /window\.parent\.postMessage/);
  assert.match(source, /ctx\.slots\.register\(\{[\s\S]*name:\s*'main'/);
  assert.doesNotMatch(source, /ctx\.slots\.register\(\{[\s\S]*name:\s*'sidebar/);
  assert.match(source, /api\/wanwu\/resource-board/);
  assert.match(source, /event\.source\s*!==\s*target\(\)/);
});
