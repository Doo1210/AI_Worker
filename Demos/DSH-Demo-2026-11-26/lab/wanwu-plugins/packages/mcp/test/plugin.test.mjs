// 单元测试：MCP 目录工具只回传名称与地址，不回传凭据。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { apply, name } from '../lib/index.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const setup = service => {
  const tools = new Map();
  apply({ effect: fn => fn(), tools: { register: tool => { tools.set(tool.name, tool); return () => {}; } }, wanwuEnterprise: { mcpServers: service } }, {});
  return tools;
};

test('注册只读目录工具，声明与清单一致', () => {
  const tools = setup(async () => []);
  assert.deepEqual([...tools.keys()], ['wanwu_mcp_servers']);
  assert.deepEqual(manifest.wanwu.capabilities.tools.filter(tool => tool.access === 'read').map(tool => tool.name), ['wanwu_mcp_servers']);
  assert.equal(name, 'wanwu-mcp');
});

test('只返回名称与地址，不泄露凭据', async () => {
  const tools = setup(async () => [{ id: 'conn-mcp', name: '文件 MCP', endpoint: 'https://mcp.example', credential: 'secret-token' }]);
  const result = await tools.get('wanwu_mcp_servers').execute({});
  assert.equal(result.total, 1);
  assert.equal(result.servers[0].hasCredential, true);
  assert.equal('credential' in result.servers[0], false);
  assert.doesNotMatch(JSON.stringify(result), /secret-token/);
});
