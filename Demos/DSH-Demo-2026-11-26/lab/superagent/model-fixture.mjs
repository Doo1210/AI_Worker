import { createServer } from 'node:http';

// 仅替代模型协议；会话、工具执行、企业授权、任务持久化均走实际 DSH/V14。
export async function modelFixture({ host = '127.0.0.1', slowMs = 1500 } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests.push(body);
    const content = body.messages.at(-1)?.content ?? [];
    const prompt = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const results = Array.isArray(content) && content.some(part => part.type === 'tool_result');
    let block = { type: 'text', text: results ? `实际工具结果：${JSON.stringify(content)}` : '固定 Ticket 已核对完成。' };
    if (!results) {
      const added = prompt.split('本次追加要求：').at(-1);
      if (added.includes('SA-FAIL') && !added.includes('重试')) block.text = '';
      else if (added.includes('SA-WAIT')) block = { type: 'tool_use', name: 'employee_request_input', input: { question: '请补充需要核对的资源编号。' } };
      else if (added.includes('SA-FORBIDDEN')) block = { type: 'tool_use', name: 'bash', input: { command: 'echo SHOULD_NOT_EXECUTE' } };
      else if (added.includes('SA-OUTBOUND')) block = { type: 'tool_use', name: 'web_fetch', input: { url: 'https://outbound.invalid/should-not-send' } };
      else if (/SA-READ:([\w-]+)/.test(added)) block = { type: 'tool_use', name: 'employee_read_resource', input: { id: added.match(/SA-READ:([\w-]+)/)[1] } };
      else if (added.includes('SA-LIST')) block = { type: 'tool_use', name: 'employee_list_resources', input: {} };
      if (prompt.includes('SA-SLOW')) await new Promise(resolve => setTimeout(resolve, slowMs));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message: { id: `msg-${requests.length}`, type: 'message', role: 'assistant', model: body.model,
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    event('content_block_start', { index: 0, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, id: `call-${requests.length}`, input: {} } });
    event('content_block_delta', { index: 0, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
    event('message_stop', {}); res.end();
  });
  await new Promise(resolve => server.listen(0, host, resolve));
  return { server, requests, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}
