// 用户 Host 的拉起方式。网关只依赖这三个动作：
//   start(record, hostEnv) → { ready, kill(signal) → 进程退出后完成, onExit(callback) }
//     record.homeName：DSH_HOME 目录名，默认用户 ID；离线任务用独立目录。
//   request(record, path, body) → { status, body }
//   webTarget(record, path) → 转发目标（agent 档位的 DSH Web）；run(record, prompt) → headless Agent 一次运行的结果
// local ：网关本机直接拉起（V2/V3）；
// remote：按租户交给租户容器内的调度器，Host 以独立系统 uid 运行（V5）。
import { join } from 'node:path';
import { Fault } from '../enterprise/policy.js';
import { call } from '../enterprise/http.js';
import { spawnHost } from './host.js';

export function localProvider({ labHome, flavor, extraBundles }) {
  const children = new Set();
  return {
    start(record, hostEnv) {
      const { child, ready } = spawnHost({ home: join(labHome, record.homeName ?? record.userId), flavor, extraBundles, env: hostEnv });
      children.add(child);
      child.once('exit', () => children.delete(child));
      const exited = new Promise(resolve => child.once('exit', resolve));
      // kill 在进程真正退出后才完成，远程实现同样如此。
      const kill = signal => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); return exited; };
      return { ready, kill, onExit: callback => child.once('exit', callback) };
    },
    request(record, path, body) {
      return call(`http://127.0.0.1:${record.port}${path}`, {
        method: body ? 'POST' : 'GET', headers: { 'x-wanwu-host-secret': record.secret }, body,
      });
    },
    webTarget(record, path) {
      if (!record.webPort) throw new Fault(503, 'NO_WEB_HOST', '当前 Host 未启用 Web 页面');
      return { host: '127.0.0.1', port: record.webPort, path };
    },
    async shutdown() {
      await Promise.all([...children].map(child => new Promise(resolve => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 5000).unref();
      })));
    },
  };
}

// schedulers：{ 租户ID: 调度器 URL }；key：网关与各调度器共享的管理密钥。
export function remoteProvider({ schedulers, key }) {
  const urlOf = record => {
    const url = schedulers[record.session.tenantId];
    if (!url) throw new Fault(503, 'TENANT_RUNTIME_MISSING', '该租户没有运行区');
    return url;
  };
  const exits = new Map();
  const post = (record, path, body) => call(`${urlOf(record)}${path}`, { method: 'POST', headers: { 'x-scheduler-key': key }, body });
  return {
    start(record, hostEnv) {
      const ready = post(record, '/hosts', { userId: record.userId, homeName: record.homeName, hostId: record.hostId, env: hostEnv }).then(({ status, body }) => {
        // 429：租户运行区已满，原样告知调用方稍后重试；其余失败按运行区不可用处理。
        if (status !== 200) throw new Fault(status === 429 ? 429 : 503, body.code || 'HOST_START_FAILED', body.message || '租户运行区拉起 Host 失败');
        return body;
      });
      return {
        ready,
        kill: signal => post(record, `/hosts/${record.hostId}/kill`, { signal }).catch(() => {}),
        onExit: callback => exits.set(record.hostId, callback),
      };
    },
    async request(record, path, body) {
      const result = await post(record, `/hosts/${record.hostId}/request`, { path, body });
      // 调度器发现 Host 已退出时返回 410，网关按退出处理并在下次请求重新拉起。
      if (result.status === 410) {
        exits.get(record.hostId)?.(); exits.delete(record.hostId);
        throw new Fault(503, 'HOST_GONE', '用户 Host 已退出，请重试');
      }
      return result;
    },
    // 网关 → 调度器 /hosts/:id/web/* → 该 Host 的 DSH Web
    webTarget(record, path) {
      const url = new URL(urlOf(record));
      return { host: url.hostname, port: Number(url.port), path: `/hosts/${record.hostId}/web${path}`, headers: { 'x-scheduler-key': key } };
    },
    async run(record, prompt, timeoutMs) {
      const { status, body } = await post(record, `/hosts/${record.hostId}/run`, { prompt, timeoutMs });
      if (status !== 200) throw new Fault(status === 410 ? 503 : status, body.code || 'AGENT_RUN_FAILED', body.message || 'Agent 运行失败');
      return body;
    },
    async shutdown() {},
  };
}
