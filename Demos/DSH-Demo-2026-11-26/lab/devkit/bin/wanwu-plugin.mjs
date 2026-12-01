#!/usr/bin/env node
// 万悟插件开发套件命令行。用法见 help。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { checkPackage, connect, createPlugin, startDevHost } from '../lib/index.js';

const HELP = `wanwu-plugin <命令>

  create <目录> --name @作用域/名称 [--title-zh 标题] [--title-en Title] [--publisher 名称] [--third-party]
                                  从模板生成插件工程（含 AGENTS.md、CLAUDE.md 与 skill）
  check [目录] [--json]           平台依赖扫描规则＋本地包检查；有严重/高危时退出码为 1
  dev [目录]                      拉起常驻开发 Host（真实 DSH＋模拟企业服务），Ctrl-C 停止
  invoke <工具> [JSON 参数] [--subagent] [--as 用户@组织]
                                  经开发 Host 的 DSH 工具管线调用一次工具；--as 只对这一次切换身份（平台模式）
  as <用户>[@组织]                切换开发 Host 之后调用的默认身份（平台模式）
  users                           合成目录：租户、组织树、用户与各组织中的角色（平台模式的可选身份）
  calls [--reset]                 插件发出的企业服务请求记录
  audit                           平台模式：企业服务审计（授权结果、适配层转发）与上游收到的调用
  inspect [provider method [JSON 输入]] [--client]   查询 DSH 运行时 API（只读）
  pack [目录]                     check 通过后 npm pack
  submit --file <tgz> --url <网关地址> --user <账号> --org <组织>
                                  登录网关后把插件包提交到插件平台，打印提交 id 与状态
  docs                            打印 DSH 官方插件开发文档与 skill 的位置

开发配置：<插件目录>/wanwu-dev.json { with, fixtures, config, platform, identity }；开发 Host 的状态写在 .wanwu-dev/。
platform: true 时本机拉起真实企业服务与模拟上游（万悟、DES），走完整的凭证、组织与授权判定；接口见 docs/企业服务接口.md。`;

const [command, ...rest] = process.argv.slice(2);
const { values: opts, positionals } = parseArgs({
  args: rest, allowPositionals: true,
  options: {
    name: { type: 'string' }, 'title-zh': { type: 'string' }, 'title-en': { type: 'string' },
    publisher: { type: 'string' }, 'third-party': { type: 'boolean' },
    json: { type: 'boolean' }, subagent: { type: 'boolean' }, reset: { type: 'boolean' }, client: { type: 'boolean' }, as: { type: 'string' },
    file: { type: 'string' }, url: { type: 'string' }, user: { type: 'string' }, org: { type: 'string' },
  },
});
const print = value => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const stateFile = dir => join(dir, '.wanwu-dev', 'host.json');
const state = () => {
  const file = stateFile(process.cwd());
  if (!existsSync(file)) throw new Error('没有运行中的开发 Host：先在插件目录执行 wanwu-plugin dev');
  return JSON.parse(readFileSync(file, 'utf8'));
};
const running = () => connect(state());
const parseAs = text => { if (!text) return undefined; const [user, org] = text.split('@'); return { user, org: org || undefined }; };

function report(result) {
  const mark = { critical: '✖ 严重', high: '✖ 高危', medium: '! 中危', low: '· 低危' };
  for (const row of result.findings) console.log(`${mark[row.severity]}  [${row.rule}] ${row.detail}`);
  if (result.files?.length) console.log(`发布文件：${result.files.join(' ')}`);
  console.log(result.blocked ? '结论：有严重或高危问题，平台不能批准该版本。' : `结论：可以提交审核${result.findings.length ? '（中、低危会提示审核人）' : ''}。`);
}

try {
  switch (command) {
    case 'create': {
      const dir = resolve(positionals[0] ?? '.');
      const values = createPlugin(dir, {
        name: opts.name,
        title: { zh: opts['title-zh'], en: opts['title-en'] },
        publisher: { name: opts.publisher ?? (opts['third-party'] ? '第三方' : '万悟平台'), type: opts['third-party'] ? 'third-party' : 'platform' },
      });
      print(`已生成 ${values.name}（${dir}）\n下一步：cd ${positionals[0] ?? '.'} && npm install && npm test`);
      break;
    }
    case 'check': {
      const result = checkPackage(resolve(positionals[0] ?? '.'));
      if (opts.json) print({ blocked: result.blocked, findings: result.findings, files: result.files });
      else report(result);
      process.exitCode = result.blocked ? 1 : 0;
      break;
    }
    case 'pack': {
      const dir = resolve(positionals[0] ?? '.');
      const result = checkPackage(dir);
      report(result);
      if (result.blocked) { process.exitCode = 1; break; }
      execFileSync('npm', ['pack', '--ignore-scripts'], { cwd: dir, stdio: 'inherit' });
      break;
    }
    case 'dev': {
      const dir = resolve(positionals[0] ?? '.');
      const host = await startDevHost({ dir, log: chunk => { if (process.env.WANWU_DEV_LOG) process.stderr.write(chunk); } });
      mkdirSync(dirname(stateFile(dir)), { recursive: true });
      writeFileSync(stateFile(dir), JSON.stringify({ port: host.port, token: host.token, pid: host.pid,
        ...(host.platform ? { platform: { enterpriseUrl: host.platform.enterpriseUrl, adminKey: host.platform.adminKey, upstreamUrl: host.platform.upstreamUrl } } : {}) }), { mode: 0o600 });
      print(`开发 Host 已启动（pid ${host.pid}），加载：${host.plugins.map(plugin => plugin.name).join('、')}`);
      if (host.platform) print(`平台模式：企业服务 ${host.platform.enterpriseUrl}，模拟上游 ${host.platform.upstreamUrl}；wanwu-plugin users 查看可用身份`);
      // 只列被测插件的工具：按作用域约定的工具前缀（@wanwu/ → wanwu_，其他作用域 → 作用域名_）
      const prefixes = host.plugins.map(plugin => `${plugin.name.slice(1).split('/')[0]}_`);
      for (const tool of (await host.tools()).filter(tool => prefixes.some(prefix => tool.name.startsWith(prefix)))) {
        console.log(`  ${tool.readOnly ? '只读' : '    '}  ${tool.name}`);
      }
      print('另开终端：wanwu-plugin invoke <工具> \'{"参数":"值"}\' [--subagent]；改代码后 Ctrl-C 再重新 dev。');
      const stop = async () => { rmSync(stateFile(dir), { force: true }); await host.stop(); process.exit(0); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
      host.child.once('exit', code => { rmSync(stateFile(dir), { force: true }); console.error(`开发 Host 已退出 code=${code}\n${host.output().slice(-2000)}`); process.exit(1); });
      break;
    }
    case 'invoke': {
      const [tool, args] = positionals;
      if (!tool) throw new Error('用法：wanwu-plugin invoke <工具> [JSON 参数] [--subagent]');
      const answer = await running().invoke(tool, args ? JSON.parse(args) : {}, { asSubagent: !!opts.subagent, as: parseAs(opts.as) });
      print(answer.guard ? { guard: true, message: answer.message } : answer.result);
      process.exitCode = answer.guard || answer.result?.isError ? 1 : 0;
      break;
    }
    case 'calls':
      print(await running().calls({ reset: !!opts.reset }));
      break;
    case 'as': {
      const as = parseAs(positionals[0]);
      if (!as?.user) throw new Error('用法：wanwu-plugin as <用户>[@组织]');
      print(await running().as(as.user, as.org));
      break;
    }
    case 'users': {
      const { directoryFixture } = await import('../../enterprise/fixture.js');
      const { orgs, users } = directoryFixture();
      const orgName = id => orgs.find(org => org.id === id)?.name ?? id;
      for (const tenant of [...new Set(orgs.map(org => org.tenantId))].filter(id => id !== 'platform')) {
        console.log(`租户 ${tenant}`);
        const tree = (parent, depth) => orgs.filter(org => org.tenantId === tenant && org.parentId === parent).forEach(org => {
          console.log(`  ${'  '.repeat(depth)}${org.id}（${org.name}）`); tree(org.id, depth + 1);
        });
        tree(null, 0);
        for (const user of users.filter(row => row.tenantId === tenant)) {
          console.log(`    ${user.id.padEnd(8)} ${user.name}${user.tenantAdmin ? '［租户管理员］' : ''}  ${user.memberships.map(m => `${m.orgId}（${orgName(m.orgId)}）:${m.role}`).join('、')}`);
        }
      }
      console.log('角色：viewer 查看、editor 编辑、org-admin 组织管理员；可见范围与判定规则见 docs/企业服务接口.md');
      break;
    }
    case 'audit': {
      const { platform } = state();
      if (!platform) throw new Error('只有平台模式（wanwu-dev.json 中 platform: true）有审计');
      print({
        enterprise: await fetch(`${platform.enterpriseUrl}/admin/audit`, { headers: { 'x-admin-key': platform.adminKey } }).then(res => res.json()),
        upstream: await fetch(`${platform.upstreamUrl}/admin/calls`).then(res => res.json()),
      });
      break;
    }
    case 'inspect': {
      const [provider, method, input] = positionals;
      const answer = await running().inspect(provider ? { platform: opts.client ? 'client' : 'host', provider, method, input: input ? JSON.parse(input) : {} } : {});
      print(provider ? answer : answer.providers.map(row => ({ platform: row.platform, provider: row.id, methods: row.methods.map(m => ({ name: m.name, description: m.description })) })));
      break;
    }
    case 'submit': {
      // 提交插件包到插件平台：先演示账号登录网关拿会话 Cookie，再上传 .tgz 的 base64。
      // 生产用 SSO token（见 docs/插件开发与发布指南.md「提交审核」），lab 用演示账号。
      if (!opts.file || !opts.url || !opts.user || !opts.org) {
        throw new Error('用法：wanwu-plugin submit --file <tgz> --url <网关地址> --user <账号> --org <组织>');
      }
      const file = resolve(opts.file);
      if (!existsSync(file)) throw new Error(`找不到插件包：${file}`);
      const bytes = readFileSync(file);
      if (bytes.length > 10 * 1024 * 1024) throw new Error('插件包超过 10MB 上限，无法提交');
      const base = String(opts.url).replace(/\/$/, '');
      const login = await fetch(`${base}/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: opts.user, orgId: opts.org }),
      });
      const loginBody = await login.json().catch(() => ({}));
      if (!login.ok) throw new Error(loginBody.message ?? `登录失败（${login.status}）`);
      const cookie = login.headers.getSetCookie?.()[0]?? login.headers.get('set-cookie') ?? '';
      const session = cookie.split(';')[0];
      const response = await fetch(`${base}/api/plugins/submissions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { Cookie: session } : {}) },
        body: JSON.stringify({ tarball: bytes.toString('base64') }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? `提交失败（${response.status}）`);
      const stateText = { pending: '待审核', approved: '已通过', rejected: '已驳回' }[body.state] ?? body.state;
      print(`提交成功：${body.name}@${body.version}\n提交 id：${body.id}\n状态：${stateText}\n扫描：${body.scan?.blocked ? '未通过（有严重/高危，平台不能批准）' : `通过${body.scan?.findings?.length ? `（${body.scan.findings.length} 项提示）` : ''}`}`);
      if (opts.json) print(body);
      break;
    }
    case 'docs': {
      const require = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)));
      const dsh = dirname(require.resolve('@deepseek-ai/dsh/package.json'));
      const find = name => { try { return dirname(createRequire(join(dsh, 'package.json')).resolve(`${name}/package.json`)); } catch { return null; } };
      const preset = find('@deepseek-ai/dsh-agent-preset');
      print({
        wanwuSkill: fileURLToPath(new URL('../skills/wanwu-plugin-development/SKILL.md', import.meta.url)),
        dshPluginSkill: preset && join(preset, 'skills', 'cordis-plugin-development', 'SKILL.md'),
        dshCompositionSkill: preset && join(preset, 'skills', 'cordis-composition-reference', 'SKILL.md'),
        dshTools: find('@deepseek-ai/dsh-tools') && join(find('@deepseek-ai/dsh-tools'), 'README.zh.md'),
        note: 'DSH 包随安装分发 README.zh.md、lib/types/**/*.d.ts；运行时 API 以 wanwu-plugin inspect 为准。',
      });
      break;
    }
    default:
      print(HELP);
      process.exitCode = command && command !== 'help' ? 1 : 0;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
