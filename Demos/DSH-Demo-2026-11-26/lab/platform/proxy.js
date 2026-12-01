// 流式反向代理：HTTP 请求与 WebSocket 升级原样转发（不缓冲正文），供网关→租户调度器→用户 DSH Web 使用。
// target：{ host, port, path, headers }；headers 覆盖或删除（值为 undefined）原请求头。
import { request } from 'node:http';
import { connect } from 'node:net';

const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer'];

function headersFor(req, override = {}) {
  const headers = { ...req.headers };
  for (const name of HOP_BY_HOP) delete headers[name];
  for (const [name, value] of Object.entries(override)) {
    if (value === undefined) delete headers[name]; else headers[name] = value;
  }
  return headers;
}

export function forward(req, res, { host = '127.0.0.1', port, path, headers }) {
  const upstream = request({ host, port, method: req.method, path, headers: headersFor(req, headers) }, answer => {
    const out = { ...answer.headers };
    for (const name of HOP_BY_HOP) delete out[name];
    res.writeHead(answer.statusCode, out);
    answer.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{"code":"UPSTREAM_UNAVAILABLE"}'); }
    else res.destroy();
  });
  req.pipe(upstream);
}

// WebSocket：把升级请求按原文重写后写给上游，再双向透传字节。
export function forwardUpgrade(req, socket, head, { host = '127.0.0.1', port, path, headers }) {
  const upstream = connect(port, host, () => {
    const merged = { ...req.headers, ...headers };
    for (const [name, value] of Object.entries(headers ?? {})) if (value === undefined) delete merged[name];
    const lines = [`${req.method} ${path} HTTP/1.1`, ...Object.entries(merged).map(([name, value]) => `${name}: ${value}`)];
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => { socket.destroy(); upstream.destroy(); };
  upstream.on('error', close);
  socket.on('error', close);
}
