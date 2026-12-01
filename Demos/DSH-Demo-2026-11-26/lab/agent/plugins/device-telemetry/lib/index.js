// 设备运行数据：依赖"设备台账"提供的 wanwuDevices 服务。该服务不存在（未安装或已停用设备台账）时，
// Cordis 不激活本插件，工具也不会出现；服务恢复后自动激活。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'wanwu-device-telemetry';
export const inject = ['tools', 'wanwuDevices'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_device_telemetry',
    description: '查询设备某项运行指标最近若干小时的数据与统计（平均、最大、最小、超阈值次数）。指标：temperature（温度 ℃）、vibration（振动 mm/s）、output（产量 件/小时）。',
    parameters: {
      deviceId: { type: 'string', required: true, description: '设备 ID' },
      metric: { type: 'string', required: true, description: 'temperature | vibration | output' },
      hours: { type: 'number', description: '最近多少小时，默认 24，最多 168' },
    },
    output,
    async execute(args) {
      const data = await ctx.wanwuDevices.telemetry(args.deviceId, args.metric, Math.min(Number(args.hours) || 24, 168));
      // 只把统计与最近 6 个点交给模型，控制上下文长度
      return { ...data, points: data.points.slice(-6), pointCount: data.points.length };
    },
  })), '注册设备运行数据工具');
}
