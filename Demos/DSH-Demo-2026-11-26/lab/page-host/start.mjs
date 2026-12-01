// 本机页面宿主验证：真实 DSH + lab 企业服务，无模型调用、外部监听或业务写入。
import { fileURLToPath } from 'node:url';
import { startStack } from '../test/support.mjs';

const plugin = fileURLToPath(new URL('../plugins/page-host/', import.meta.url));
const board = fileURLToPath(new URL('../plugins/resource-board/', import.meta.url));
const stack = await startStack({
  flavor: 'web',
  extraBundles: { '@wanwu/page-host': plugin, '@wanwu/resource-board': board },
  gatewayEnv: { GATEWAY_PORT: process.env.GATEWAY_PORT || '17111' },
});
console.log(`PAGE_HOST_READY ${JSON.stringify({ url: `${stack.gatewayUrl}/workbench/`, home: stack.labHome })}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await stack.close(); process.exit(0); });
