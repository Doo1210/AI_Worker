// 万悟知识库检索：迁移自 wanwu-dsh 演示插件（knowledge.js 原样保留，工具定义见原 knowledge-tools.js）。
// 变化只在身份与传输：原插件在 Host 内登录并持有用户 JWT；现在经平台适配层代当前用户调用万悟 /v1，
// 可见性仍由万悟按用户与当前组织判定，命中元信息中的下载链接由适配层隐去。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { listKnowledgeCatalog, searchKnowledge } from './knowledge.js';
import { upstreamClient } from './upstream.js';

export const name = 'wanwu-kb';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  const client = upstreamClient(ctx.wanwuEnterprise, 'wanwu', '万悟');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_knowledge_list',
    description: '列出当前用户在当前组织中有查看权限的万悟知识库及其 ID、类型；检索前先用此工具选择知识库。每次调用重新查询目录。',
    parameters: { name: { type: 'string', description: '可选，按知识库名称筛选' } },
    output,
    execute: ({ name: filter }) => listKnowledgeCatalog(client, { name: filter }),
  })), '注册知识库目录工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_knowledge_search',
    description: '在当前用户可见的万悟知识库中检索。传一个 knowledgeId 或同类型的 knowledgeIds；返回命中片段、引用编号和来源。问答库与文档库需分别检索。',
    parameters: {
      knowledgeId: { type: 'string', description: '单个知识库 ID；与 knowledgeIds 二选一' },
      knowledgeIds: { type: 'array', items: { type: 'string' }, description: '1 到 10 个同类型知识库 ID；与 knowledgeId 二选一' },
      question: { type: 'string', required: true, description: '要检索的问题或关键词' },
      topK: { type: 'number', description: '返回前 1 到 20 条，默认 5 条' },
      matchType: { type: 'string', description: 'mix、vector 或 text，默认 mix' },
      threshold: { type: 'number', description: '0 到 1 的最低得分，默认 0.4' },
    },
    output,
    execute: args => searchKnowledge(client, args),
  })), '注册知识库检索工具');
}
