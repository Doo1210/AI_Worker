// DES 专家与项目（新写，对应整体复核 N06 的首个工具化增量）。
// DES 接口路径为待对接约定（/des/v1/...，见 docs/企业服务接口.md），对接真实 DES 时只改本文件的路径与字段映射；
// 专家提问在适配层登记为写入类（在 DES 中创建对话与执行），子 Agent 与只读委托不能调用。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { upstreamClient } from './upstream.js';

export const name = 'wanwu-des-expert';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  const des = upstreamClient(ctx.wanwuEnterprise, 'des', 'DES');
  const register = (definition, label) => ctx.effect(() => ctx.tools.register(defineTool({ output, ...definition })), label);
  register({
    name: 'wanwu_expert_list',
    description: '列出当前用户在当前组织中可见的 DES 专家（ID、名称、擅长领域）。',
    parameters: {},
    execute: async () => (await des.getJSON('/des/v1/experts')).list,
  }, '注册专家目录工具');
  register({
    name: 'wanwu_expert_ask',
    description: '向一位 DES 专家提问并返回回答。会在 DES 中创建对话并执行，只在用户明确要求咨询专家时调用。',
    parameters: {
      expertId: { type: 'string', required: true, description: 'wanwu_expert_list 返回的专家 ID' },
      question: { type: 'string', required: true, description: '问题，写清设备、现象与已做的排查' },
    },
    execute: ({ expertId, question }) => des.postJSON(`/des/v1/experts/${encodeURIComponent(expertId)}/conversations`, { question }),
  }, '注册专家提问工具');
  register({
    name: 'wanwu_project_list',
    description: '列出当前用户在当前组织中可见的 DES 项目（ID、名称、状态）。',
    parameters: {},
    execute: async () => (await des.getJSON('/des/v1/projects')).list,
  }, '注册项目目录工具');
  register({
    name: 'wanwu_project_tasks',
    description: '列出一个 DES 项目的任务（标题、状态、负责人）。项目不可见时返回"不存在或无权限"。',
    parameters: { projectId: { type: 'string', required: true, description: 'wanwu_project_list 返回的项目 ID' } },
    execute: async ({ projectId }) => (await des.getJSON(`/des/v1/projects/${encodeURIComponent(projectId)}/tasks`)).list,
  }, '注册项目任务工具');
}
