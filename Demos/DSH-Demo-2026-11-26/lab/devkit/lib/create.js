// 从模板生成插件工程：替换占位符，放入 AI 开发指引（AGENTS.md、CLAUDE.md、skill）。
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const devkit = fileURLToPath(new URL('../', import.meta.url));
const SKILL = 'wanwu-plugin-development';

// name：@作用域/名称；publisher：{ name, type }；title：{ zh, en }
export function createPlugin(dir, { name, title = {}, publisher = { name: '万悟平台', type: 'platform' } }) {
  const match = /^@([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(name ?? '');
  if (!match) throw new Error(`包名应为 @作用域/名称（小写字母、数字、连字符），收到 ${name}`);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} 已存在且不为空`);
  const [, scope, base] = match;
  // 工具前缀：平台插件 wanwu_，第三方用作用域名
  const prefix = `${scope === 'wanwu' ? 'wanwu' : scope}_${base}`.replace(/-/g, '_');
  const devkitVersion = JSON.parse(readFileSync(join(devkit, 'package.json'), 'utf8')).version;
  const values = {
    name, id: `${scope}-${base}`, prefix, devkitVersion,
    titleZh: title.zh ?? base, titleEn: title.en ?? base,
    publisherName: publisher.name, publisherType: publisher.type,
  };
  mkdirSync(dir, { recursive: true });
  cpSync(join(devkit, 'template'), dir, { recursive: true });
  renameSync(join(dir, 'gitignore'), join(dir, '.gitignore')); // npm 发布会丢掉 .gitignore，模板里不带点
  const fill = path => {
    for (const entry of readdirSync(path)) {
      const full = join(path, entry);
      if (statSync(full).isDirectory()) fill(full);
      else writeFileSync(full, readFileSync(full, 'utf8').replace(/\{\{(\w+)\}\}/g, (all, key) => values[key] ?? all));
    }
  };
  fill(dir);
  // 同一份 skill：.agents/skills 供 DSH 与兼容 agents 约定的工具，.claude/skills 供 Claude Code
  for (const root of ['.agents', '.claude']) cpSync(join(devkit, 'skills', SKILL), join(dir, root, 'skills', SKILL), { recursive: true });
  return values;
}
