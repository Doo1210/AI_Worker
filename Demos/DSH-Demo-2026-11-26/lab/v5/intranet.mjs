// 模拟客户内网服务（V8）：node v5/intranet.mjs <服务名> <端口...>，每个端口返回服务名与端口；
// mes 另提供 /work-orders（Agent 原型的 MES 连接器使用）。
import { createServer } from 'node:http';

const [, , service, ...ports] = process.argv;
const WORK_ORDERS = [
  { id: 'WO-24061', product: '空调面板 A2', deviceId: 'd-101', planned: 1200, done: 860, status: 'running', due: '2026-11-10' },
  { id: 'WO-24062', product: '空调面板 B1', deviceId: 'd-101', planned: 800, done: 0, status: 'planned', due: '2026-11-12' },
  { id: 'WO-24055', product: '压缩机支架', deviceId: 'd-201', planned: 500, done: 500, status: 'done', due: '2026-11-06' },
  { id: 'WO-24063', product: '冷却管组件', deviceId: 'd-102', planned: 300, done: 120, status: 'running', due: '2026-11-11' },
];
for (const port of ports) {
  createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    // Agent 原型：MES 的生产工单
    if (service === 'mes' && req.url.startsWith('/work-orders')) {
      const status = new URL(req.url, 'http://mes').searchParams.get('status');
      return res.end(JSON.stringify(WORK_ORDERS.filter(row => !status || row.status === status)));
    }
    res.end(JSON.stringify({ service, port: Number(port), path: req.url }));
  }).listen(Number(port), '0.0.0.0');
}
console.log(`INTRANET_READY ${JSON.stringify({ service, ports })}`);
