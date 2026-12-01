// 本机开发栈的私有仓库桩：只提供插件平台审核台所需的 packument 与搜索接口，
// 不存真实 tarball（交付包导出会失败，导出请用真实 Verdaccio）。
// 启动：node devstack/registry-stub.mjs（打印 STUB_REGISTRY_READY { port }）
import { createServer } from 'node:http';

const PACKAGES = {
  '@wanwu/kb': [
    { version: '1.0.0', wanwu: { category: 'knowledge', title: { zh: '知识库检索' }, description: { zh: '检索企业知识库' },
      publisher: { name: '万悟平台', type: 'platform' } }, readOnlyTools: ['wanwu_knowledge_search'] },
    { version: '1.1.0', wanwu: { category: 'knowledge', title: { zh: '知识库检索' }, description: { zh: '检索企业知识库（支持问答对）' },
      publisher: { name: '万悟平台', type: 'platform' } }, readOnlyTools: ['wanwu_knowledge_search', 'wanwu_knowledge_qa'],
      dependencies: { '@wanwu/cost': '0.1.0' } },
  ],
  '@wanwu/cost': [
    { version: '0.1.0', wanwu: { category: 'business', title: { zh: '造价查询' }, description: { zh: '读取造价台账' },
      publisher: { name: '万悟平台', type: 'platform' } }, readOnlyTools: ['wanwu_cost_projects'] },
  ],
  '@wanwu/device-run': [
    { version: '1.0.0', wanwu: { category: 'device', title: { zh: '设备运行数据' }, description: { zh: '读取设备台账与运行数据' },
      publisher: { name: '青空智能', type: 'third-party' } }, dependencies: { '@wanwu/kb': '1.0.0' } },
  ],
};

const packument = name => ({
  name,
  'dist-tags': { latest: PACKAGES[name].at(-1).version },
  versions: Object.fromEntries(PACKAGES[name].map(({ version, wanwu, readOnlyTools, dependencies }) => [version, {
    name, version, description: wanwu.description?.zh ?? '', dependencies: dependencies ?? {},
    dsh: { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' } },
    engines: { dsh: '>=0.2.2-rc.1 <0.3.0' },
    wanwu: { ...wanwu, readOnlyTools: readOnlyTools ?? [] },
    dist: { tarball: `http://127.0.0.1/registry/${name.replace('/', '-')}-${version}.tgz`, shasum: 'stub' },
  }])),
  time: Object.fromEntries(PACKAGES[name].map(({ version }) => [version, '2026-11-17T00:00:00.000Z'])),
});

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const send = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (url.pathname === '/-/v1/search') {
    return send({ objects: Object.keys(PACKAGES).map(name => ({ package: { name, version: PACKAGES[name].at(-1).version } })) });
  }
  const name = decodeURIComponent(url.pathname.slice(1));
  if (PACKAGES[name]) return send(packument(name));
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});
server.listen(Number(process.env.STUB_PORT || 0), '127.0.0.1', () => {
  console.log(`STUB_REGISTRY_READY ${JSON.stringify({ port: server.address().port })}`);
});
