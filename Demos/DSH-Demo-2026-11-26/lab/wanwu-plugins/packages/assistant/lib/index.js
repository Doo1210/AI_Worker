// 万悟智能体：把应用广场中已发布的智能体包装成工具（新写，演示插件未覆盖）。
//   目录：GET /v1/exploration/app/list?appType=agent（万悟按用户与组织判定可见性）；
//   提问：POST /v1/assistant/stream（SSE）。适配层登记为写入类（产生对话与模型用量），并在原型中收齐流后以 { events } 返回。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { upstreamClient } from './upstream.js';

export const name = 'wanwu-assistant';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  const client = upstreamClient(ctx.wanwuEnterprise, 'wanwu', '万悟');
  const list = async filter => {
    const query = new URLSearchParams({ appType: 'agent', searchType: 'all', ...(filter ? { name: filter } : {}) });
    const data = await client.getJSON(`/v1/exploration/app/list?${query}`);
    return (data?.list ?? []).filter(app => app.appType === 'agent' && app.publishType)
      .map(app => ({ id: app.appId, name: app.name, description: app.desc ?? '', version: app.version ?? '' }));
  };
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_assistant_list',
    description: '列出当前用户在当前组织中可见的已发布万悟智能体（ID、名称、说明）。',
    parameters: { name: { type: 'string', description: '可选，按名称筛选' } },
    output,
    execute: ({ name: filter }) => list(filter),
  })), '注册智能体目录工具');
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_assistant_chat',
    description: '向一个已发布的万悟智能体提问并返回完整回答。会在万悟中创建或续写对话、产生模型用量；同一话题可传回 conversationId 继续。',
    parameters: {
      assistantId: { type: 'string', required: true, description: 'wanwu_assistant_list 返回的智能体 ID' },
      prompt: { type: 'string', required: true, description: '问题' },
      conversationId: { type: 'string', description: '可选，继续之前的对话' },
    },
    output,
    async execute({ assistantId, prompt, conversationId }) {
      const answer = await client.raw('/v1/assistant/stream', { method: 'POST', body: { assistantId, prompt, ...(conversationId ? { conversationId } : {}) } });
      if (answer?.code && answer.code !== 0) throw new Error(`万悟智能体错误 ${answer.code}: ${answer.msg ?? ''}`);
      const events = answer?.events ?? [];
      const failed = events.find(event => event?.code && event.code !== 0);
      if (failed) throw new Error(`万悟智能体错误 ${failed.code}: ${failed.message ?? failed.msg ?? ''}`);
      return { assistantId, conversationId: events.find(event => event?.conversation_id)?.conversation_id ?? conversationId ?? '',
        answer: events.map(event => event?.response ?? '').join(''), finished: events.some(event => event?.finish === 1) };
    },
  })), '注册智能体提问工具');
}
