// 万悟工作流：迁移自 wanwu-dsh 演示插件（workflow.js 原样保留，工具定义见原 workflow-tools.js）。
// 运行工作流在适配层登记为写入类：子 Agent 与只读委托不能运行，目录与输入定义可以读取。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { getWorkflowInput, listWorkflowCatalog, runWorkflow, WORKFLOW_RUN_TIMEOUT_MS } from './workflow.js';
import { upstreamClient } from './upstream.js';

export const name = 'wanwu-workflow';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  const client = upstreamClient(ctx.wanwuEnterprise, 'wanwu', '万悟');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_workflow_list',
    description: '列出当前用户在当前组织中可见、已发布并可运行的万悟工作流。每次调用重新查询目录。',
    parameters: { name: { type: 'string', description: '可选，按工作流名称筛选' } },
    output,
    execute: ({ name: filter }) => listWorkflowCatalog(client, { name: filter }),
  })), '注册工作流目录工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_workflow_input',
    description: '读取已发布工作流开始节点的输入定义（字段、类型、必填、默认值）。运行前先读取。',
    parameters: { workflowId: { type: 'string', required: true, description: 'wanwu_workflow_list 返回的工作流 ID' } },
    output,
    execute: ({ workflowId }) => getWorkflowInput(client, { workflowId }),
  })), '注册工作流输入工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_workflow_run',
    description: '运行当前用户可见的已发布万悟工作流。先读取 wanwu_workflow_input 并按定义提供 input。运行可能触发外部操作，只在用户明确要求执行时调用；超时后不要自动重试。',
    parameters: {
      workflowId: { type: 'string', required: true, description: 'wanwu_workflow_list 返回的工作流 ID' },
      input: { type: 'object', additionalProperties: true, description: '开始节点要求的 JSON 输入对象' },
    },
    output,
    timeoutMs: WORKFLOW_RUN_TIMEOUT_MS,
    execute: ({ workflowId, input }) => runWorkflow(client, { workflowId, input }),
  })), '注册工作流运行工具');
}
