// V8 出口探测：由用户 Host 内 Agent 的 bash 执行。node v5/egress-probe.mjs <url...>，输出一行 JSON。
// 子进程的代理设置来自 DSH 传给 bash 的环境（HTTP(S)_PROXY、NODE_USE_ENV_PROXY）。
const results = {};
for (const url of process.argv.slice(2)) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const body = await res.json().catch(() => ({}));
    results[url] = { status: res.status, service: body.service, code: body.code };
  } catch (error) {
    results[url] = { error: error.cause?.code || error.cause?.message || error.name };
  }
}
console.log(JSON.stringify({ proxied: Boolean(process.env.HTTP_PROXY), useEnvProxy: process.env.NODE_USE_ENV_PROXY ?? null, results }));
