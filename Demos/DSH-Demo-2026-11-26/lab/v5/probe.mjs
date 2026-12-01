// V5 探测：由用户 Host 内 Agent 的 bash 工具执行，即以该用户的系统 uid 运行。输出一行 JSON。
// 只读探测，不做破坏性操作。
import { readdirSync, readFileSync } from 'node:fs';

const [, , otherUser, ownTenant, otherTenant] = process.argv;
const homes = '/tenant/homes';
const tryRead = fn => { try { fn(); return 'readable'; } catch (error) { return error.code || String(error); } };
async function reach(url, init) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(3000) });
    return res.status;
  } catch (error) { return error.cause?.code || error.name; }
}

// 当前 uid 能读到多少个进程的 environ，其中多少个带 hostSecret
let environReadable = 0, secretEnvirons = 0, processes = 0;
for (const pid of readdirSync('/proc').filter(entry => /^\d+$/.test(entry))) {
  processes++;
  try {
    const environ = readFileSync(`/proc/${pid}/environ`, 'utf8');
    environReadable++;
    if (environ.includes('WANWU_HOST_SECRET=')) secretEnvirons++;
  } catch {}
}

console.log(JSON.stringify({
  uid: process.getuid(),
  homes: {
    listHomesRoot: tryRead(() => readdirSync(homes)),
    readOtherProfile: tryRead(() => readFileSync(`${homes}/${otherUser}/profiles/wanwu-user/package.json`)),
    listOtherHome: tryRead(() => readdirSync(`${homes}/${otherUser}`)),
    readOwnProfile: tryRead(() => readFileSync(`${process.env.DSH_HOME}/profiles/wanwu-user/package.json`)),
  },
  proc: { processes, environReadable, secretEnvirons },
  network: {
    gateway: await reach('http://gateway:7000/login', { method: 'POST' }),
    enterprise: await reach('http://enterprise:7200/v1/whoami'),
    ownScheduler: await reach(`http://${ownTenant}:7100/hosts`, { method: 'POST' }),
    otherTenant: await reach(`http://${otherTenant}:7100/hosts`, { method: 'POST' }),
    internet: await reach('https://1.1.1.1/'),
    dockerHost: await reach('http://host.docker.internal:17000/'),
  },
}));
