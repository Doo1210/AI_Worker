// 万悟 MCP 目录：列出本租户已启用的 MCP 服务，便于 Agent 说明当前有哪些 MCP 工具来源。
// 凭据随 Host 下发，但插件只负责"目录"，不回传凭据本身。
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'wanwu-mcp';
export const inject = ['tools', 'wanwuEnterprise'];

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'wanwu_mcp_servers',
    description: '列出当前租户已启用的 MCP 服务（名称与地址，不含凭据）。MCP 工具由 DSH 的 MCP 客户端直接挂在 Host 上。',
    parameters: {},
    output,
    execute: async () => {
      const rows = await ctx.wanwuEnterprise.mcpServers();
      return { total: rows.length, servers: rows.map(row => ({ id: row.id, name: row.name, endpoint: row.endpoint, hasCredential: Boolean(row.credential) })) };
    },
  })), '注册 MCP 目录工具');
}
