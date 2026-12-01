// 企业知识库 1.1：增加关键词检索。经平台提供的 wanwuEnterprise 服务访问企业服务，授权由企业服务按用户、组织、可见范围判定。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'wanwu-knowledge';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  const enterprise = ctx.wanwuEnterprise;
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_list_resources',
    description: '列出当前用户在当前组织上下文中可见的企业知识资源（标题、归属组织、可见范围）。',
    parameters: {},
    output,
    execute: () => enterprise.list(),
  })), '注册企业知识列表工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_read_resource',
    description: '读取一个企业知识资源的正文。资源不可见时返回"资源不存在"。',
    parameters: { id: { type: 'string', required: true, description: '资源 ID，例如 r-tenant' } },
    output,
    execute: args => enterprise.read(args.id),
  })), '注册企业知识读取工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_write_resource',
    description: '更新一个企业知识资源的正文。是否允许由企业服务按所有者、授权与组织角色判定。',
    parameters: { id: { type: 'string', required: true }, content: { type: 'string', required: true } },
    output,
    execute: args => enterprise.write(args.id, args.content),
  })), '注册企业知识写入工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_search_resources',
    description: '按关键词检索当前可见的企业知识资源（匹配标题与正文）。',
    parameters: { keyword: { type: 'string', required: true } },
    output,
    async execute(args) {
      const rows = await enterprise.list();
      const hits = [];
      for (const row of rows) {
        const full = await enterprise.read(row.id);
        if (`${full.title}${full.content}`.includes(args.keyword)) hits.push({ id: row.id, title: row.title });
      }
      return hits;
    },
  })), '注册企业知识检索工具');
}
