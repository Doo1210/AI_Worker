// 造价工作台：读取项目与台账、登记台账记录。
// 数据在独立业务域服务，Host 内只经平台提供的 wanwuEnterprise.cost 调用；权限等于当前用户在当前组织中的权限，
// 业务域每次调用都会经企业服务确认主体并判定读写范围。写入工具的 access=write，子 Agent 不能调用。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'wanwu-cost';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
const ledgers = ['measure', 'change', 'output', 'contract', 'calculation'];

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_cost_projects',
    description: '列出当前用户在当前组织中可见的造价项目（ID、名称、阶段、合同金额、楼栋与台账条数）。登记台账前先用它选择项目。',
    parameters: {},
    output,
    execute: async () => {
      const projects = await ctx.wanwuEnterprise.cost('/projects');
      return { total: projects.length, projects: projects.map(({ attachments, ...row }) => ({
        ...row, attachmentCount: attachments.length })) };
    },
  })), '注册造价项目列表工具');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_cost_entries',
    description: '读取一个造价项目的楼栋与台账记录（收方、签证变更、产值、合同、计算）。',
    parameters: { projectId: { type: 'string', required: true, description: '造价项目 ID' } },
    output,
    execute: async ({ projectId }) => {
      const project = await ctx.wanwuEnterprise.cost(`/projects/${encodeURIComponent(projectId)}`);
      return { id: project.id, name: project.name, stage: project.stage, contractAmount: project.contractAmount,
        buildings: project.buildings, entries: project.entries };
    },
  })), '注册造价台账读取工具');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_cost_add_entry',
    description: '在一个造价项目里登记一条台账记录（需要该组织编辑及以上权限；只读角色与子 Agent 会被拒绝）。',
    parameters: {
      projectId: { type: 'string', required: true, description: '造价项目 ID' },
      kind: { type: 'string', required: true, description: `台账类型：${ledgers.join('、')}` },
      title: { type: 'string', required: true, description: '条目名称，不超过 80 字' },
      quantity: { type: 'number', description: '工程量' },
      unit: { type: 'string', description: '单位，如 m2、项' },
      unitPrice: { type: 'number', description: '单价' },
      date: { type: 'string', description: '日期 YYYY-MM-DD，默认当天' },
    },
    output,
    execute: args => ctx.wanwuEnterprise.cost(`/projects/${encodeURIComponent(args.projectId)}/entries`, { method: 'POST', body: args }),
  })), '注册造价台账登记工具');
}
