// 本机开发栈的模型协议替身：把最后一条用户消息回显成一段文本，按 Anthropic Messages 的 SSE 返回。
// 用途：没有模型 Key 时也能验证对话、员工交办、用量统计与模型网关链路。
// 启动：node devstack/model-stub.mjs（打印 STUB_MODEL_READY { port }）
import { createServer } from 'node:http';

const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = {};
  try { body = JSON.parse(raw); } catch {}
  const content = body.messages?.at(-1)?.content ?? [];
  const prompt = typeof content === 'string' ? content
    : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  event('message_start', { message: { id: `msg-${Date.now()}`, type: 'message', role: 'assistant', model: body.model ?? 'stub',
    content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 0 } } });
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `开发栈替身回复：已收到「${prompt.slice(0, 60)}」` } });
  event('content_block_stop', { index: 0 });
  event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
  event('message_stop', {});
  res.end();
});
server.listen(Number(process.env.STUB_PORT || 0), '127.0.0.1', () => {
  console.log(`STUB_MODEL_READY ${JSON.stringify({ port: server.address().port })}`);
});
