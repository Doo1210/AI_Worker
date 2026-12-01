// 万悟 Skill 目录：列出当前用户可见的 Skill，并按需读取说明文本。
// 可见性由万悟按转发的用户与组织判定（平台适配层只校验凭证与登记路由）。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'wanwu-skill';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
const unwrap = body => {
  if (body?.code !== 0) throw new Error(body?.msg || '万悟接口返回错误');
  return body.data;
};

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_skill_list',
    description: '列出当前用户在当前组织中可见的万悟 Skill（ID、名称、分类、说明）。',
    parameters: {},
    output,
    execute: async () => {
      const data = unwrap(await ctx.wanwuEnterprise.upstream('wanwu', '/v1/skill/select'));
      return { total: data.list.length, skills: data.list.map(({ skillId, name, description, category }) => ({ skillId, name, description, category })) };
    },
  })), '注册 Skill 目录工具');

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_skill_read',
    description: '读取一个万悟 Skill 的说明文本（Markdown），用于按该 Skill 执行任务。',
    parameters: { skillId: { type: 'string', required: true, description: 'Skill ID' } },
    output,
    execute: async ({ skillId }) => {
      const data = unwrap(await ctx.wanwuEnterprise.upstream('wanwu', `/v1/skill/export?skill_id=${encodeURIComponent(skillId)}`));
      return { skillId: data.skillId, name: data.name, content: data.content };
    },
  })), '注册 Skill 读取工具');
}
