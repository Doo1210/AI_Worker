// 对 packages/ 下的插件逐个执行检查与测试（CI 与本地共用）。
//   node scripts/each.mjs check test              全部插件
//   node scripts/each.mjs check test --changed origin/main   只跑相对某个提交有改动的插件
// 任何插件检查有严重/高危或测试失败时退出码为 1。
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackage } from '@wanwu/plugin-devkit';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const since = args.includes('--changed') ? args[args.indexOf('--changed') + 1] : null;
const steps = args.filter((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--changed');
let packages = readdirSync(join(root, 'packages')).sort();
if (since) {
  const changed = execFileSync('git', ['diff', '--name-only', since, '--', 'packages'], { cwd: root, encoding: 'utf8' });
  packages = packages.filter(name => changed.split('\n').some(path => path.startsWith(`packages/${name}/`)));
}
let failed = 0;
for (const name of packages) {
  const dir = join(root, 'packages', name);
  if (steps.includes('check')) {
    const result = checkPackage(dir);
    const blocking = result.findings.filter(row => ['critical', 'high'].includes(row.severity));
    console.log(`${result.blocked ? '✖' : '✔'} check ${result.manifest?.name ?? name}${result.findings.length ? `（${result.findings.map(row => `${row.severity}:${row.rule}`).join(' ')}）` : ''}`);
    for (const row of blocking) console.log(`    ${row.detail}`);
    if (result.blocked) failed++;
  }
  if (steps.includes('test')) {
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', 'test/*.test.mjs'], { cwd: dir, env, encoding: 'utf8' });
    const summary = (run.stdout.match(/ℹ (pass|fail) \d+/g) ?? []).join(' ');
    console.log(`${run.status === 0 ? '✔' : '✖'} test  ${name}  ${summary}`);
    if (run.status !== 0) { failed++; console.log(run.stdout.split('\n').filter(line => /✖|Error|expected|actual/.test(line)).slice(0, 20).join('\n')); }
  }
}
console.log(packages.length ? `${packages.length} 个插件，${failed ? `${failed} 项失败` : '全部通过'}` : '没有需要检查的插件');
process.exitCode = failed ? 1 : 0;
