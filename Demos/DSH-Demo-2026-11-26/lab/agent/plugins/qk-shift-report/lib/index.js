// 第三方插件（晴空科技）：交接班报告。通过 inject 使用平台“设备台账”插件提供的 wanwuDevices 服务，
// 不直接持有任何凭证；数据可见范围仍由企业服务按当前用户判定。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'qingkong-shift-report';
export const inject = ['tools', 'wanwuDevices'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'qingkong_shift_report',
    description: '生成交接班报告：列出当前可见设备的状态，以及最近 8 小时温度、振动、产量的统计与超阈值情况。',
    parameters: {},
    output,
    async execute() {
      const devices = await ctx.wanwuDevices.list();
      const rows = [];
      for (const device of devices) {
        const metrics = {};
        for (const metric of ['temperature', 'vibration', 'output']) {
          const { stats, unit } = await ctx.wanwuDevices.telemetry(device.id, metric, 8);
          metrics[metric] = { ...stats, unit };
        }
        rows.push({ id: device.id, title: device.title, status: device.status, metrics });
      }
      return { generatedAt: new Date().toISOString(), hours: 8, devices: rows };
    },
  })), '注册交接班报告工具');
}
