// 设备台账：提供 wanwuDevices 服务（供"设备运行数据"等插件 inject），并注册设备查询工具。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'wanwu-device';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  const { request } = ctx.wanwuEnterprise;
  const devices = {
    list: () => request('/v1/devices'),
    get: id => request(`/v1/devices/${encodeURIComponent(id)}`),
    telemetry: (id, metric, hours) =>
      request(`/v1/devices/${encodeURIComponent(id)}/telemetry?metric=${encodeURIComponent(metric)}&hours=${Number(hours) || 24}`),
  };
  ctx.provide('wanwuDevices', devices);

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_device_list',
    description: '列出当前用户在当前组织上下文中可见的设备（ID、名称、型号、位置、状态）。',
    parameters: {},
    output,
    execute: () => devices.list(),
  })), '注册设备列表工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_device_get',
    description: '查询一台设备的详细信息与可用的运行指标。设备不可见时返回"资源不存在"。',
    parameters: { id: { type: 'string', required: true, description: '设备 ID，例如 d-101' } },
    output,
    execute: args => devices.get(args.id),
  })), '注册设备详情工具');
}
