// 单元测试：Skill 目录与读取走适配层，业务错误原样抛出。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { apply, name } from '../lib/index.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const setup = upstream => {
  const tools = new Map();
  apply({ effect: fn => fn(), tools: { register: tool => { tools.set(tool.name, tool); return () => {}; } }, wanwuEnterprise: { upstream } }, {});
  return tools;
};

test('注册两个只读工具', () => {
  const tools = setup(async () => ({ code: 0, data: { list: [] } }));
  assert.deepEqual([...tools.keys()].sort(), ['wanwu_skill_list', 'wanwu_skill_read']);
  assert.deepEqual(manifest.wanwu.capabilities.tools.filter(tool => tool.access === 'read').map(tool => tool.name), ['wanwu_skill_list', 'wanwu_skill_read']);
  assert.equal(name, 'wanwu-skill');
});

test('目录与读取使用登记过的上游路径', async () => {
  const calls = [];
  const tools = setup(async (system, path) => {
    calls.push({ system, path });
    if (path.startsWith('/v1/skill/select')) return { code: 0, data: { list: [{ skillId: 'skill-summary', name: '会议纪要', description: '整理纪要', category: 'office' }] } };
    return { code: 0, data: { skillId: 'skill-summary', name: '会议纪要', content: '# 会议纪要' } };
  });
  const list = await tools.get('wanwu_skill_list').execute({});
  assert.equal(list.total, 1);
  assert.equal(calls[0].system, 'wanwu');
  assert.equal(calls[0].path, '/v1/skill/select');
  const detail = await tools.get('wanwu_skill_read').execute({ skillId: 'skill-summary' });
  assert.match(detail.content, /会议纪要/);
  assert.match(calls[1].path, /skill_id=skill-summary/);
});

test('上游业务错误抛给工具管线', async () => {
  const tools = setup(async () => ({ code: 7004, msg: 'Skill 不存在或无权限' }));
  await assert.rejects(() => tools.get('wanwu_skill_read').execute({ skillId: 'missing' }), /无权限/);
});
