// 平台适配层的上游白名单（V11 续，包装现有服务）。插件经 wanwuEnterprise 调用 /v1/upstream/<系统><路径>，
// 适配层只转发这里登记过的"方法＋路径"，并据登记的读写类别执行平台规则：
//   kind: 'read'  只读，子 Agent 与只读委托也可调用；
//   kind: 'write' 改变上游状态或产生成本（运行工作流、发起对话、创建工单），只读凭证与只读委托一律拒绝；
//   sse:  上游为流式响应，适配层收齐后以 { events } 返回（原型；未做逐段转发）；
//   redact: 从响应中删除的字段名（如带签名的下载地址），插件拿不到。
// 资源可见性由上游按转发的用户与组织自行判定；平台不复制上游的业务授权。
// 每包装一个现有能力，就在这里登记它用到的接口；生产中由 Go 适配层承担，登记表随插件审核一并审查。
export const UPSTREAMS = {
  wanwu: {
    env: { url: 'UPSTREAM_WANWU_URL', token: 'UPSTREAM_WANWU_TOKEN' },
    routes: [
      { method: 'POST', path: /^\/v1\/knowledge\/select$/, kind: 'read' },
      { method: 'POST', path: /^\/v1\/knowledge\/hit$/, kind: 'read', redact: ['download_link'] },
      { method: 'POST', path: /^\/v1\/knowledge\/qa\/hit$/, kind: 'read' },
      { method: 'GET', path: /^\/v1\/exploration\/app\/list$/, kind: 'read' },
      { method: 'GET', path: /^\/v1\/appspace\/workflow\/export$/, kind: 'read' },
      { method: 'POST', path: /^\/v1\/workflow\/run$/, kind: 'write' },
      { method: 'POST', path: /^\/v1\/assistant\/stream$/, kind: 'write', sse: true },
      { method: 'GET', path: /^\/v1\/skill\/select$/, kind: 'read' },
      { method: 'GET', path: /^\/v1\/skill\/export$/, kind: 'read' },
    ],
  },
  des: {
    env: { url: 'UPSTREAM_DES_URL', token: 'UPSTREAM_DES_TOKEN' },
    routes: [
      { method: 'GET', path: /^\/des\/v1\/experts$/, kind: 'read' },
      { method: 'POST', path: /^\/des\/v1\/experts\/[\w-]+\/conversations$/, kind: 'write' },
      { method: 'GET', path: /^\/des\/v1\/projects$/, kind: 'read' },
      { method: 'GET', path: /^\/des\/v1\/projects\/[\w-]+\/tasks$/, kind: 'read' },
    ],
  },
};

export function findRoute(system, method, path) {
  return UPSTREAMS[system]?.routes.find(route => route.method === method && route.path.test(path));
}

export function redact(value, keys) {
  if (!keys?.length || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => redact(item, keys));
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)).map(([key, item]) => [key, redact(item, keys)]));
}

// text/event-stream → 事件数组（data 行按 JSON 解析，解析失败保留原文）
export function parseSse(text) {
  return text.split(/\n\n+/).map(block => block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n'))
    .filter(Boolean).map(data => { try { return JSON.parse(data); } catch { return data; } });
}
