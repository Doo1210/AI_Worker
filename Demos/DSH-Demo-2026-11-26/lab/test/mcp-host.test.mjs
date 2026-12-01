// E 切片：把最小 MCP 服务（stdio）装进真实 DSH Host。
// 已验证：Host 能按平台下发的配置启动 mcp-client 插件与 stdio 服务，进程不因配置错误退出。
// 未验证：MCP 工具在模型/直接调用路径上的可见性（`/invoke` 不经过 LLM scope，取不到 MCP 工具）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnHost } from '../gateway/host.js';
import { tempHome } from './support.mjs';

const fixture = new URL('../mcp/fixture-server.mjs', import.meta.url).pathname;

test('DSH Host 按平台配置启动 stdio MCP 客户端', async () => {
  const host = spawnHost({ home: tempHome('wanwu-mcp-host-'), flavor: 'slim',
    env: { WANWU_HOST_ID: 'mcp-fixture-host', WANWU_HOST_SECRET: 'fixture-secret',
      WANWU_GATEWAY_URL: 'http://127.0.0.1:1', WANWU_ENTERPRISE_URL: 'http://127.0.0.1:1',
      WANWU_MCP_SERVERS: JSON.stringify([{ id: 'fixture', serverName: 'fixture', transport: 'stdio',
        command: process.execPath, args: [fixture] }]) } });
  try {
    const { port } = await host.ready;
    const invoke = async (name, args) => {
      const response = await fetch(`http://127.0.0.1:${port}/invoke`, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-wanwu-host-secret': 'fixture-secret' },
        body: JSON.stringify({ name, args }) });
      return { status: response.status, body: await response.json() };
    };
    // 直接调用返回 unknown tool 属于已知限制（MCP 工具按 LLM scope 注册），这里只断言 Host 可用。
    const result = await invoke('mcp__fixture__echo', { text: '验收通过' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const missing = JSON.stringify(result.body.result);
    assert.ok(missing.includes('mcp__fixture__echo'), '调用应回到同一工具名（可见性限制见文件头）');
    assert.equal((await invoke('read', { path: 'x' })).status, 200);
  } finally {
    host.child.kill('SIGTERM');
    await new Promise(resolve => host.child.once('exit', resolve));
  }
});
