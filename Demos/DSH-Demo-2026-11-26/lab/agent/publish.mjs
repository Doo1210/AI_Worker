// 发布作业：把 agent/plugins 下的各插件包发布到私有仓库，代替"插件开发者提交新版本"。
// 已存在的版本跳过。发布后每个版本在插件平台中默认为"待审核"。
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const registry = process.env.REGISTRY_URL || 'http://registry:4873';
const root = fileURLToPath(new URL('./plugins/', import.meta.url));
const auth = `--${registry.replace(/^https?:/, '')}/:_authToken=lab`;
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${registry}/-/ping`)).ok) break; } catch {}
  await new Promise(resolve => setTimeout(resolve, 500));
}
// 按目录名排序发布（knowledge-1.0.0 先于 knowledge-1.1.0）
for (const dir of readdirSync(root).sort()) {
  const { name, version } = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
  const doc = await fetch(`${registry}/${name.replace('/', '%2f')}`).then(res => (res.ok ? res.json() : null));
  if (doc?.versions?.[version]) { console.log(`跳过 ${name}@${version}（已存在）`); continue; }
  execFileSync('npm', ['publish', '--registry', registry, auth], { cwd: join(root, dir), stdio: 'inherit' });
  console.log(`已发布 ${name}@${version}`);
}
console.log('PUBLISH_DONE');
