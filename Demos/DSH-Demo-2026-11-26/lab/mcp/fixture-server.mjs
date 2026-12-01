// 验收用的最小 MCP 服务（stdio，换行分隔 JSON-RPC）。只实现 initialize / tools/list / tools/call，
// 用于验证平台的 MCP 配置能被客户端接上；真实 MCP 服务由第三方提供。
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

const tools = [{
  name: 'echo',
  description: '回显输入文本，用于验收 MCP 工具调用链路。',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
}];

createInterface({ input: process.stdin }).on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try { message = JSON.parse(trimmed); } catch { return; }
  if (message.method === 'initialize') {
    return reply(message.id, { protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} }, serverInfo: { name: 'wanwu-mcp-fixture', version: '0.1.0' } });
  }
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'tools/list') return reply(message.id, { tools });
  if (message.method === 'tools/call') {
    const { name, arguments: args } = message.params ?? {};
    if (name !== 'echo') return fail(message.id, -32602, `未知工具 ${name}`);
    return reply(message.id, { content: [{ type: 'text', text: `echo: ${String(args?.text ?? '')}` }], isError: false });
  }
  if (message.method === 'ping') return reply(message.id, {});
  return fail(message.id, -32601, `未知方法 ${message.method}`);
});
