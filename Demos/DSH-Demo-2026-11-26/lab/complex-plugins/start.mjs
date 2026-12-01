// 本机页面接入验证：真实 DSH + lab 企业服务，无模型调用、外部监听或业务写入。
import { fileURLToPath } from 'node:url';
import { startStack } from '../test/support.mjs';

const plugin = fileURLToPath(new URL('../plugins/resource-board/', import.meta.url));
const stack = await startStack({
  flavor: 'web', extraBundles: {
    '@wanwu/resource-board': plugin,
    '@wanwu/superagent-activity': fileURLToPath(new URL('../plugins/superagent-activity/', import.meta.url)),
  },
  enterpriseEnv: { SUPERAGENT_FIXTURE: '1' },
  gatewayEnv: { GATEWAY_PORT: process.env.GATEWAY_PORT || '17000' },
});
console.log(`COMPLEX_PLUGIN_READY ${JSON.stringify({ url: `${stack.gatewayUrl}/workbench/`, home: stack.labHome })}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await stack.close(); process.exit(0); });
