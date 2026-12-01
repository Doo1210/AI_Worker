// MES 工单连接器：直接访问客户内网 MES。进程内 fetch 由 DSH 按 HTTP(S)_PROXY 路由到租户出口代理，
// 是否放行由租户管理员维护的内网白名单决定，访问按平台用户审计。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'wanwu-mes-connector';
export const inject = ['tools'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx, config) {
  const base = (config?.mesUrl || 'http://mes.corp.local:8080').replace(/\/$/, '');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_mes_work_orders',
    description: '读取客户 MES 系统的生产工单（工单号、产品、设备、计划量、完成量、状态）。可按状态过滤：planned、running、done。',
    parameters: { status: { type: 'string', description: '可选：planned | running | done' } },
    output,
    async execute(args, exec) {
      const url = `${base}/work-orders${args.status ? `?status=${encodeURIComponent(args.status)}` : ''}`;
      let res;
      try {
        res = await fetch(url, { signal: exec?.signal });
      } catch (error) {
        throw new Error(`无法连接 MES（${base}）：${error.cause?.code || error.message}。可能未在租户内网白名单中放行。`);
      }
      if (res.status === 403) throw new Error(`出口代理拒绝访问 ${base}：该地址不在租户内网白名单中，请联系租户管理员。`);
      if (!res.ok) throw new Error(`MES 返回 ${res.status}`);
      return res.json();
    },
  })), '注册 MES 工单工具');
}
