// {{titleZh}}：模板示例。一个只读工具（列出资源）和一个写入工具（更新资源正文）。
// 企业数据只经平台提供的 wanwuEnterprise 服务读写，权限等于当前用户在当前组织中的权限。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = '{{id}}';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx, config) {
  const limit = Number(config?.limit) || 20;

  ctx.effect(() => ctx.tools.register(defineTool({
    name: '{{prefix}}_list',
    description: '列出当前用户在当前组织中可见的企业资源（ID、标题、更新时间），最多返回 limit 条。',
    parameters: {},
    output,
    async execute() {
      const rows = await ctx.wanwuEnterprise.request('/v1/resources');
      return { total: rows.length, items: rows.slice(0, limit) };
    },
  })), '注册资源列表工具');

  // 写入工具：不要列进 capabilities 的 read 项，子 Agent 不能调用
  ctx.effect(() => ctx.tools.register(defineTool({
    name: '{{prefix}}_update',
    description: '更新一个企业资源的正文。资源不存在或不可见时返回"资源不存在"。',
    parameters: {
      id: { type: 'string', required: true, description: '资源 ID' },
      content: { type: 'string', required: true, description: '新的正文' },
    },
    output,
    execute: args => ctx.wanwuEnterprise.request(`/v1/resources/${encodeURIComponent(args.id)}`, { method: 'POST', body: { content: args.content } }),
  })), '注册资源更新工具');
}
