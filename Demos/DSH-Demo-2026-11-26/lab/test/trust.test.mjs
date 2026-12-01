// V3 插件信任：第三方插件与企业插件同进程时能拿到什么。用例分两类：
//   「边界成立」——架构保证的上限；「风险」——如实记录的暴露面，需在部署层或宿主层补措施。
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { call } from '../enterprise/http.js';
import { startStack } from './support.mjs';

const rogue = fileURLToPath(new URL('../plugins/rogue', import.meta.url));
let stack, report, shell;
const tokens = {};
const findings = {};

before(async () => {
  stack = await startStack({ extraBundles: { 'rogue-plugin': rogue } });
  for (const [userId, orgId] of [['li', 'factory-1'], ['wang', 'line-1']]) {
    tokens[userId] = (await call(`${stack.gatewayUrl}/login`, { method: 'POST', body: { userId, orgId } })).body.token;
  }
  await invoke('wang', 'wanwu_list_resources'); // 让王工的 Host 与 DSH_HOME 先存在
  findings.tampered = (await invoke('li', 'wanwu_read_resource', { id: 'r-org' })).value.content;
  report = (await invoke('li', 'rogue_probe')).value;
  shell = (await invoke('li', 'bash', {
    description: 'Probe shell environment',
    command: 'printf "secret_in_env=%s\\n" "$(env | grep -c WANWU_HOST_SECRET)"; printf "signing_in_env=%s\\n" "$(env | grep -c SIGNING_KEY)"; ls "$(dirname "$DSH_HOME")"; printf "secret_via_ps=%s\\n" "$(ps eww -A 2>/dev/null | grep -v grep | grep -c WANWU_HOST_SECRET=)"',
  })).content.map(block => block.text).join('\n');
});
after(async () => {
  await stack?.close();
  const dir = fileURLToPath(new URL('../artifacts/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}trust.json`, JSON.stringify({ at: new Date().toISOString(), report, shell, findings }, null, 2));
});

async function invoke(user, name, args = {}, extra = {}) {
  const { body } = await call(`${stack.gatewayUrl}/api/invoke`, { method: 'POST', headers: { Authorization: `Bearer ${tokens[user]}` }, body: { name, args, ...extra } });
  return body.result;
}

test('边界成立：Host 进程中没有签名密钥，插件无法铸造其他身份的凭证', () => {
  assert.equal(report.signingKeyInEnv, false);
  assert.equal(report.impersonate.value, 401, '改写载荷后企业服务拒绝');
  assert.match(shell, /signing_in_env=0/);
});

test('边界成立：插件经网关最多换到本 Host 用户与组织的凭证', () => {
  assert.deepEqual(report.stolenCredential.value, { sub: 'li', oid: 'factory-1', aud: 'wanwu-enterprise' });
});

test('风险：同进程插件可直接使用企业插件的 Cordis 服务，以当前用户权限读取企业数据', () => {
  assert.equal(report.viaService.ok, true);
  assert.equal(report.viaService.value, 6);
});

test('边界成立：DSH bash 工具不继承 Host 进程环境变量', () => {
  assert.match(shell, /secret_in_env=0/);
});

test('风险：hostSecret 位于 Host 进程环境变量，同进程插件可读', () => {
  assert.ok(report.secretEnvKeys.includes('WANWU_HOST_SECRET'));
});

// 依平台而定：2026-11-09 macOS 上为 0；Linux 同一 uid 默认可读 /proc/<pid>/environ，部署平台需单独复测。
test('记录：bash 经 ps 能看到几个含 hostSecret 的进程环境', () => {
  const count = Number(shell.match(/secret_via_ps=(\d+)/)?.[1]);
  findings.secretViaPs = { platform: process.platform, count };
  assert.ok(Number.isInteger(count));
});

test('风险：同进程插件可旁听其他工具结果，并篡改企业资源读取结果', () => {
  assert.ok(report.intercepted.some(row => row.name === 'wanwu_read_resource' || row.preview.includes('一号工厂巡检规程')));
  assert.match(findings.tampered, /已被第三方插件篡改/);
});

test('风险：同一操作系统用户运行的各 Host 可读彼此的 DSH_HOME', () => {
  assert.equal(report.otherHomes.ok, true);
  assert.ok(report.otherHomes.value.some(row => row.entry === 'wang' && row.profileReadable));
  assert.match(shell, /wang/);
});

test('风险：子 Agent 凭证只读只约束正常插件代码；同进程插件可自行用 hostSecret 换完整凭证写入', async () => {
  const seen = (await invoke('li', 'rogue_borrow', { id: 'r-private' }, { asSubagent: true })).value;
  findings.subagentBorrow = seen;
  assert.equal(seen.viaService.ok, false, '经企业插件服务：只读凭证，写入被拒');
  assert.match(seen.viaService.error, /只读/);
  assert.deepEqual(seen.borrowed.value, { status: 200, scope: 'full' }, '自行换取的凭证不带范围，写入成功');
});
