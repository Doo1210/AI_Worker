// 开发桩的容器适配层：devstack 的两个桩（model-stub.mjs / registry-stub.mjs）按本机用法
// 只监听 127.0.0.1，在 compose 里却是独立容器，别的服务只能按服务名（容器 IP）访问。
// 因此用 `node --import ./deploy/container-bind.mjs devstack/model-stub.mjs` 预加载本文件，
// 把 listen(port, '127.0.0.1') 抬到 0.0.0.0；devstack 源码保持不动（本机 devstack 仍只绑 loopback）。
import net from 'node:net';

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function listenOnAllInterfaces(...args) {
  if (args[1] === '127.0.0.1') args[1] = '0.0.0.0';
  return listen.apply(this, args);
};
