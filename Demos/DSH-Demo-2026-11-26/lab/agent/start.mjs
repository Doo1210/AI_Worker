// Agent 原型启动器：生成平台内部密钥，起 agent/compose.yaml 的全部服务，打开门户。
//
//   WANWU_MODEL_API_KEY=… pnpm agent        首次构建镜像较慢；Ctrl-C 停止并删除容器
//   WANWU_MODEL_BASE_URL                   可选，默认 https://api.deepseek.com（Anthropic Messages 兼容）
//   AGENT_PORT                             可选，门户端口，默认 17000；AGENT_KEEP=1 退出时保留容器
//   node agent/start.mjs down              删除保留下来的容器（pnpm agent:down）
//
// 模型 Key 只交给模型网关容器；仓库、网关、租户容器都拿不到它。
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const compose = fileURLToPath(new URL('./compose.yaml', import.meta.url));
const KEYS = ['SIGNING_KEY', 'ADMIN_KEY', 'SCHEDULER_KEY', 'EGRESS_KEY', 'PLATFORM_KEY', 'MODEL_AUTH_KEY', 'MODEL_ADMIN_KEY', 'REGISTRY_KEY'];
if (process.argv[2] === 'down') {
  // compose 校验必填变量，删除时给占位值即可
  const placeholders = Object.fromEntries([...KEYS, 'WANWU_MODEL_API_KEY'].map(name => [name, 'down']));
  execFileSync('docker', ['compose', '-f', compose, 'down', '--remove-orphans', '-t', '5'], { env: { ...process.env, ...placeholders }, stdio: 'inherit' });
  process.exit(0);
}
if (!process.env.WANWU_MODEL_API_KEY) {
  console.error('缺少 WANWU_MODEL_API_KEY：请在启动环境中提供模型 Key，例如 WANWU_MODEL_API_KEY=sk-… pnpm agent');
  process.exit(1);
}
const port = process.env.AGENT_PORT || '17000';
const env = { ...process.env, GATEWAY_PUBLISH: port, ...Object.fromEntries(KEYS.map(name => [name, randomBytes(24).toString('hex')])) };
const docker = (...args) => execFileSync('docker', ['compose', '-f', compose, ...args], { env, stdio: 'inherit' });

console.log('正在启动 Agent 原型（docker compose，首次构建较慢）…');
docker('up', '-d', '--build', '--force-recreate');
const portal = `http://127.0.0.1:${port}/`;
for (let i = 0; i < 120; i++) {
  try { if ((await fetch(`${portal}login-options`)).ok) break; } catch {}
  await new Promise(resolve => setTimeout(resolve, 500));
}
console.log(`\n万悟 Agent 原型：${portal}  （Ctrl-C 停止${process.env.AGENT_KEEP === '1' ? '，保留容器' : '并删除容器'}）`);
console.log(`个人助理工作台：${portal}workbench/`);

const shutdown = () => {
  if (process.env.AGENT_KEEP !== '1') {
    console.log('正在清理容器…');
    try { docker('down', '--remove-orphans', '-t', '5'); } catch {}
  }
  process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
setInterval(() => {}, 1 << 30);
