// 各进程共用的最小 HTTP 工具：JSON 读写、统一错误格式、就绪行。
import { createServer } from 'node:http';
import { Fault } from './policy.js';

export async function readJson(req, limit = 32768) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > limit) throw new Fault(413, 'BODY_LIMIT', '请求过大');
  }
  if (!raw) return {};
  try {
    const body = JSON.parse(raw);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new Fault(400, 'INVALID_JSON', '请求必须是 JSON 对象');
}

export function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

// route(req, url) 返回 [status, body, headers?]；抛出 Fault 转成错误响应，其他异常记日志并返回 500。
// raw(req, res, url)：可选，先于 route 调用，返回 true 表示已自行处理（流式转发、静态页面等）。
export function serve(name, route, { port = 0, host = '127.0.0.1', raw } = {}) {
  const server = createServer(async (req, res) => {
    try {
      if (raw && await raw(req, res, new URL(req.url, 'http://local'))) return;
      const [status, body, headers] = await route(req, new URL(req.url, 'http://local'));
      send(res, status, body, headers);
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof Fault) { send(res, error.status, { code: error.code, message: error.message }); return; }
      console.error(`[${name}]`, error);
      send(res, 500, { code: 'INTERNAL_ERROR', message: '服务内部错误' });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

// 子进程以单行 JSON 报告就绪，父进程据此取得端口。
export function announce(tag, info) {
  process.stdout.write(`${tag} ${JSON.stringify(info)}\n`);
}

export async function call(url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, body: json };
}
