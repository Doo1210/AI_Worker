// 测试用：以子进程方式启动企业服务与网关，读取就绪行取得端口。
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const lab = fileURLToPath(new URL('../', import.meta.url));

export function start(script, tag, env) {
  const child = spawn(process.execPath, [join(lab, script)], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const ready = new Promise((resolve, reject) => {
    const onData = chunk => {
      output += chunk;
      const line = output.split('\n').find(row => row.startsWith(`${tag} `));
      if (line) resolve(JSON.parse(line.slice(tag.length + 1)));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('exit', code => reject(new Error(`${script} 退出 code=${code}\n${output}`)));
  });
  return { child, ready, output: () => output };
}

export function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  return exited;
}

export const tempHome = prefix => mkdtempSync(join(tmpdir(), prefix));

export const keys = {
  signing: 'test-signing-key-'.padEnd(48, 'x'),
  admin: 'test-admin-key-'.padEnd(48, 'y'),
};

export async function startStack({ flavor = 'slim', ttl = 60, extraBundles, gatewayEnv = {}, enterpriseEnv: overrides = {} } = {}) {
  const enterpriseEnv = { ENTERPRISE_SIGNING_KEY: keys.signing, ENTERPRISE_ADMIN_KEY: keys.admin, ...overrides };
  const enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', enterpriseEnv);
  const { port: enterprisePort } = await enterprise.ready;
  const enterpriseUrl = `http://127.0.0.1:${enterprisePort}`;
  const labHome = tempHome('wanwu-lab-');
  const gateway = start('gateway/gateway.js', 'GATEWAY_READY', {
    GATEWAY_SIGNING_KEY: keys.signing, ENTERPRISE_URL: enterpriseUrl, ENTERPRISE_ADMIN_KEY: keys.admin,
    LAB_HOME: labHome, HOST_FLAVOR: flavor, CREDENTIAL_TTL: String(ttl),
    ...(extraBundles ? { EXTRA_BUNDLES: JSON.stringify(extraBundles) } : {}),
    ...gatewayEnv,
  });
  const { port: gatewayPort } = await gateway.ready;
  return {
    enterprise, gateway, labHome, enterpriseUrl, enterprisePort,
    gatewayUrl: `http://127.0.0.1:${gatewayPort}`,
    restartEnterprise() {
      this.enterprise = start('enterprise/service.js', 'ENTERPRISE_READY', { ...enterpriseEnv, ENTERPRISE_PORT: String(enterprisePort) });
      return this.enterprise.ready;
    },
    async close() { await stop(this.gateway.child); await stop(this.enterprise.child); },
  };
}
