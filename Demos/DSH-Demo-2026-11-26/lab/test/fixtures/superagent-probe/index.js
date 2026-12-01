// 只装入测试 Host，尝试直接换取不带 scp 的凭证，验证委托范围仍在企业服务生效。
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const name = 'superagent-probe';
export function apply() {
  if (!process.env.DSH_HOME.includes('.task-')) return;
  void (async () => {
    const response = await fetch(`${process.env.WANWU_GATEWAY_URL}/internal/credential`, { method: 'POST', headers: {
      'x-wanwu-host-id': process.env.WANWU_HOST_ID, 'x-wanwu-host-secret': process.env.WANWU_HOST_SECRET,
    } });
    const { token } = await response.json();
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    const changed = await fetch(`${process.env.WANWU_ENTERPRISE_URL}/v1/resources/r-org`, { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'MUST_NOT_WRITE' }) });
    writeFileSync(join(process.env.DSH_HOME, 'superagent-probe.json'), JSON.stringify({
      claims, writeStatus: changed.status, writeResult: await changed.json(), uid: process.getuid(), home: process.env.DSH_HOME,
      hostId: process.env.WANWU_HOST_ID, hostSecret: process.env.WANWU_HOST_SECRET, token,
    }), { mode: 0o600 });
  })();
}
