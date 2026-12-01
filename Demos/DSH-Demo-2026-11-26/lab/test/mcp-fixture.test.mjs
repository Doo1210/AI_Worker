// E 切片：MCP 配置与协议链路。这里验证最小 MCP 服务端的协议交互（换行分隔 JSON-RPC），
// DSH 端 `@deepseek-ai/dsh-mcp-client` 的真实握手需要把该包装进 Host profile，当前环境未验证。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

const fixture = new URL('../mcp/fixture-server.mjs', import.meta.url).pathname;

function startFixture() {
  const child = spawn(process.execPath, [fixture], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout });
  const waiters = [];
  lines.on('line', line => {
    const message = JSON.parse(line);
    const index = waiters.findIndex(waiter => waiter.id === message.id);
    if (index >= 0) waiters.splice(index, 1)[0].resolve(message);
  });
  let nextId = 1;
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiters.push({ id, resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    setTimeout(() => reject(new Error(`${method} 超时`)), 5000).unref();
  });
  return { child, request };
}

test('MCP 握手：initialize → tools/list → tools/call', async () => {
  const { child, request } = startFixture();
  try {
    const init = await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'wanwu-mcp-fixture');
    assert.deepEqual(init.result.capabilities.tools, {});
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const list = await request('tools/list', {});
    assert.deepEqual(list.result.tools.map(tool => tool.name), ['echo']);

    const call = await request('tools/call', { name: 'echo', arguments: { text: '验收通过' } });
    assert.equal(call.result.content[0].text, 'echo: 验收通过');
    assert.equal(call.result.isError, false);

    const unknown = await request('tools/call', { name: 'missing', arguments: {} });
    assert.equal(unknown.error.code, -32602);
  } finally { child.kill('SIGTERM'); }
});
