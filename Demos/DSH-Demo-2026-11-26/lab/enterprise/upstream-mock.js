// 模拟上游业务系统：万悟 /v1 用户接口与 DES（V11 续，包装现有服务）。生产中是真实的万悟 BFF 与 DES。
//   - 只接受平台适配层持有的服务凭据（Authorization: Bearer <UPSTREAM_TOKEN>），用户 Host 内的插件拿不到；
//   - 调用身份按万悟用户接口的约定由请求头给出（x-user-id、x-org-id、x-tenant-id），由适配层按已验证的平台凭证填写；
//   - 资源可见性由上游自己判定（这里用与平台相同的合成目录与 V1 策略近似万悟 IAM 的权限），平台不替上游做业务授权；
//   - 万悟接口路径与响应结构取自万悟 swagger（docs/v1）与 wanwu-dsh 演示插件；DES 路径为待对接的约定。
//
// 环境变量：UPSTREAM_TOKEN（服务凭据）、UPSTREAM_PORT（默认 0）。
import { createDirectory, decide, resolveActor } from './policy.js';
import { safeEqual } from './credential.js';
import { announce, readJson, send, serve } from './http.js';
import { directoryFixture } from './fixture.js';

const token = process.env.UPSTREAM_TOKEN;
if (!token) throw new Error('缺少 UPSTREAM_TOKEN');
const directory = createDirectory(directoryFixture());
const calls = [];

// ---------- 合成业务数据（归属组织＋可见范围，与平台资源同一套口径） ----------
const owned = (orgId, scope, tenantId = 'tenant-a') => ({ tenantId, orgId, scope, ownerId: 'sun' });
const KNOWLEDGE = [
  { knowledgeId: 'kb-manual', name: '设备操作手册', category: 0, docCount: 3, orgName: '一号工厂', description: '注塑机、空压机操作与点检', ...owned('factory-1', 'org-tree'),
    chunks: [
      { title: '注塑机开机步骤', snippet: '开机前确认液压油温在 30–50 ℃，先启动油泵再加热料筒。', file: '注塑机操作规程.pdf', page: 4 },
      { title: '空压机日常点检', snippet: '每班检查排气温度不超过 95 ℃，每周排放储气罐冷凝水。', file: '空压站点检表.xlsx', page: 1 },
      { title: '注塑机温度报警', snippet: '料筒温度超过设定值 15 ℃ 时报警，应检查加热圈与热电偶。', file: '注塑机操作规程.pdf', page: 12 },
    ] },
  { knowledgeId: 'kb-qa', name: '设备故障问答库', category: 1, docCount: 2, orgName: '云川集团', description: '常见故障问答', ...owned('group', 'tenant'),
    pairs: [
      { qaPairId: 'qa-1', question: '注塑机温度过高怎么办？', answer: '先降低料筒设定温度，检查冷却水流量与热电偶。' },
      { qaPairId: 'qa-2', question: '空压机频繁启停的原因？', answer: '多为压力开关设定区间过窄或管路泄漏。' },
    ] },
  { knowledgeId: 'kb-f2', name: '二号工厂工艺文件', category: 0, docCount: 1, orgName: '二号工厂', description: '数控车削工艺', ...owned('factory-2', 'org'),
    chunks: [{ title: '车削参数', snippet: '45 钢粗车线速度 120 m/min，进给 0.3 mm/r。', file: '车削工艺卡.pdf', page: 2 }] },
  { knowledgeId: 'kb-b', name: '星海装配作业指导', category: 0, docCount: 1, orgName: '星海装配厂', description: '', ...owned('plant-b', 'tenant', 'tenant-b'),
    chunks: [{ title: '拧紧力矩', snippet: 'M8 螺栓力矩 25 N·m。', file: '装配指导书.pdf', page: 3 }] },
];
const APPS = [
  { appId: 'wf-spare', appType: 'workflow', name: '备件库存查询', desc: '按备件编码查询各仓库存', version: 'v1.2.0', publishType: 'public', ...owned('group', 'tenant'),
    start: [{ name: 'partCode', type: 'string', required: true, description: '备件编码' }],
    run: input => ({ partCode: input.partCode, stock: [{ warehouse: '一号工厂备件库', qty: 12 }, { warehouse: '集团中心库', qty: 40 }] }) },
  { appId: 'wf-repair', appType: 'workflow', name: '维修工单创建', desc: '为设备创建维修工单（会写入工单系统）', version: 'v1.0.3', publishType: 'organization', ...owned('factory-1', 'org-tree'),
    start: [{ name: 'deviceId', type: 'string', required: true }, { name: 'fault', type: 'string', required: true }, { name: 'urgent', type: 'boolean', required: false }],
    run: input => ({ workOrderId: `WO-${input.deviceId}-001`, status: 'created', urgent: Boolean(input.urgent) }) },
  { appId: 'as-device', appType: 'agent', name: '设备问答助手', desc: '基于设备知识库回答操作与故障问题', version: 'v2.0.0', publishType: 'organization', ...owned('factory-1', 'org-tree'),
    reply: query => `关于"${query}"：请先查阅《注塑机操作规程》第 12 页，必要时联系设备科。` },
  { appId: 'as-b', appType: 'agent', name: '星海装配助手', desc: '', version: 'v1.0.0', publishType: 'public', ...owned('plant-b', 'tenant', 'tenant-b'), reply: () => '星海' },
];
const EXPERTS = [
  { id: 'ex-molding', name: '注塑工艺专家', description: '注塑缺陷分析与参数优化', ...owned('factory-1', 'org-tree') },
  { id: 'ex-cnc', name: '数控加工专家', description: '车铣加工工艺', ...owned('factory-2', 'org') },
];
const PROJECTS = [
  { id: 'pj-energy', name: '一号产线节能改造', status: 'running', ...owned('line-1', 'org-tree'),
    tasks: [{ id: 't-1', title: '采集空压站能耗基线', status: 'done', assignee: '王工' }, { id: 't-2', title: '评估变频改造方案', status: 'running', assignee: '注塑工艺专家' }] },
  { id: 'pj-b', name: '星海产能爬坡', status: 'running', ...owned('plant-b', 'tenant', 'tenant-b'), tasks: [] },
];
// Skill 目录（原型）：万悟的 Skill 目前只有清单与说明文本，下载 ZIP 的接口不在本模拟范围内。
const SKILLS = [
  { skillId: 'skill-summary', name: '会议纪要', description: '把会话整理成纪要、待办与负责人。', category: 'office', orgName: '云川集团',
    content: '# 会议纪要\n1. 记录议题与结论\n2. 列出待办、负责人与截止时间\n3. 标出待确认事项', ...owned('group', 'tenant') },
  { skillId: 'skill-tender', name: '招投标初筛', description: '按预算、地区与排除词筛选机会。', category: 'business', orgName: '一号工厂',
    content: '# 招投标初筛\n- 预算低于门槛的直接排除\n- 含排除词的人工复核\n- 其余进入分析', ...owned('factory-1', 'org-tree') },
];
const conversations = [];

// ---------- 身份与可见性 ----------
function actorOf(req) {
  const principal = { userId: req.headers['x-user-id'], orgId: req.headers['x-org-id'], tenantId: req.headers['x-tenant-id'] };
  return { principal, actor: resolveActor(directory, principal) };
}
const canSee = (principal, row) => decide(directory, principal, 'read', { id: row.id ?? row.knowledgeId ?? row.appId, ...row }).allow;
const ok = data => [200, { code: 0, msg: '', data }];
const fail = (code, msg) => [200, { code, msg }]; // 万悟业务错误：HTTP 200，code 非 0
const strip = ({ tenantId, orgId, scope, ownerId, chunks, pairs, start, run, reply, tasks, ...rest }) => rest;

async function handle(req, url) {
  if (url.pathname === '/admin/calls') return [200, calls];
  if (!safeEqual(req.headers.authorization?.replace(/^Bearer /, ''), token)) return [401, { code: 401, msg: '服务凭据无效' }];
  let principal;
  try { ({ principal } = actorOf(req)); } catch (error) { return [401, { code: 401, msg: error.message }]; }
  const body = req.method === 'POST' ? await readJson(req) : {};
  const path = url.pathname;
  calls.push({ at: new Date().toISOString(), method: req.method, path, user: principal.userId, org: principal.orgId, tenant: principal.tenantId });

  // ----- 万悟：知识库 -----
  if (path === '/v1/knowledge/select' && req.method === 'POST') {
    const name = String(body.name ?? '').trim();
    return ok({ knowledgeList: KNOWLEDGE.filter(kb => canSee(principal, kb) && (!name || kb.name.includes(name))
      && (body.category === undefined || body.category === -1 || kb.category === body.category)).map(strip) });
  }
  if ((path === '/v1/knowledge/hit' || path === '/v1/knowledge/qa/hit') && req.method === 'POST') {
    const ids = (body.knowledgeList ?? []).map(row => row.id);
    const selected = ids.map(id => KNOWLEDGE.find(kb => kb.knowledgeId === id));
    if (!ids.length || selected.some(kb => !kb || !canSee(principal, kb))) return fail(7001, '知识库不存在或无权限');
    const terms = [...String(body.question ?? '')].filter(ch => /\p{Script=Han}|\w/u.test(ch));
    const score = text => terms.filter(ch => text.includes(ch)).length / Math.max(terms.length, 1);
    const topK = body.knowledgeMatchParams?.topK ?? 5;
    if (path === '/v1/knowledge/qa/hit') {
      const hits = selected.flatMap(kb => kb.pairs ?? []).map(pair => ({ ...pair, contentType: 'qa', qaBase: selected[0].name, s: score(pair.question + pair.answer) }))
        .sort((a, b) => b.s - a.s).slice(0, topK);
      return ok({ searchList: hits.map(({ s, ...hit }) => hit), score: hits.map(hit => Math.round(hit.s * 100) / 100) });
    }
    const hits = selected.flatMap(kb => (kb.chunks ?? []).map(chunk => ({ kb, chunk, s: score(chunk.title + chunk.snippet) })))
      .sort((a, b) => b.s - a.s).slice(0, topK);
    return ok({ searchList: hits.map(({ kb, chunk, s }) => ({ title: chunk.title, snippet: chunk.snippet, knowledgeName: kb.name, score: Math.round(s * 100) / 100,
      contentType: 'text', metaData: { knowledge_id: kb.knowledgeId, file_name: chunk.file, page_num: chunk.page, doc_id: `doc-${chunk.file}`,
        download_link: `https://wanwu.example/files/${encodeURIComponent(chunk.file)}?sign=secret` } })), score: hits.map(hit => hit.s) });
  }

  // ----- 万悟：应用广场（工作流、智能体） -----
  if (path === '/v1/exploration/app/list' && req.method === 'GET') {
    const type = url.searchParams.get('appType'), name = url.searchParams.get('name') ?? '';
    return ok({ list: APPS.filter(app => canSee(principal, app) && (!type || app.appType === type) && (!name || app.name.includes(name))).map(strip) });
  }
  if (path === '/v1/appspace/workflow/export' && req.method === 'GET') {
    const app = APPS.find(row => row.appId === url.searchParams.get('workflow_id') && row.appType === 'workflow');
    if (!app || !canSee(principal, app)) return fail(7002, '工作流不存在或无权限');
    return [200, { schema: JSON.stringify({ nodes: [{ id: '100001', type: '1', data: { outputs: app.start } }, { id: '900001', type: '2', data: {} }] }) }];
  }
  if (path === '/v1/workflow/run' && req.method === 'POST') {
    const app = APPS.find(row => row.appId === body.workflow_id && row.appType === 'workflow');
    if (!app || !canSee(principal, app)) return fail(7002, '工作流不存在或无权限');
    return ok({ output: JSON.stringify(app.run(body.input ?? {})), nodeStatus: 2, nodeId: '900001', nodeName: '结束' });
  }
  if (path === '/v1/assistant/stream' && req.method === 'POST') {
    const app = APPS.find(row => row.appId === body.assistantId && row.appType === 'agent');
    if (!app || !canSee(principal, app)) return fail(7003, '智能体不存在或无权限');
    const text = app.reply(String(body.prompt ?? ''));
    const conversationId = body.conversationId || `conv-${conversations.length + 1}`;
    conversations.push({ conversationId, appId: app.appId, user: principal.userId });
    // 流式：按万悟 SSE 约定逐段返回，finish 为 1 表示结束
    const parts = text.match(/.{1,12}/gu);
    return { sse: parts.map((part, i) => `data: ${JSON.stringify({ code: 0, conversation_id: conversationId, response: part, finish: i === parts.length - 1 ? 1 : 0 })}\n\n`).join('') };
  }

  // ----- 万悟：Skill 目录与说明（原型；下载 ZIP 未纳入模拟） -----
  if (path === '/v1/skill/select' && req.method === 'GET') {
    return ok({ list: SKILLS.filter(row => canSee(principal, row)).map(({ content, ...rest }) => strip(rest)) });
  }
  if (path === '/v1/skill/export' && req.method === 'GET') {
    const skill = SKILLS.find(row => row.skillId === url.searchParams.get('skill_id'));
    if (!skill || !canSee(principal, skill)) return fail(7004, 'Skill 不存在或无权限');
    return ok({ skillId: skill.skillId, name: skill.name, content: skill.content });
  }

  // ----- DES：专家与项目（路径为待对接约定） -----
  if (path === '/des/v1/experts' && req.method === 'GET') return ok({ list: EXPERTS.filter(row => canSee(principal, row)).map(strip) });
  const ask = path.match(/^\/des\/v1\/experts\/([^/]+)\/conversations$/);
  if (ask && req.method === 'POST') {
    const expert = EXPERTS.find(row => row.id === ask[1]);
    if (!expert || !canSee(principal, expert)) return fail(404, '专家不存在或无权限');
    const conversation = { conversationId: `des-conv-${conversations.length + 1}`, expertId: expert.id, status: 'completed',
      answer: `${expert.name}：针对"${body.question}"，建议先复核工艺参数并记录 3 个班次的数据后再调整。` };
    conversations.push({ ...conversation, user: principal.userId });
    return ok(conversation);
  }
  if (path === '/des/v1/projects' && req.method === 'GET') return ok({ list: PROJECTS.filter(row => canSee(principal, row)).map(strip) });
  const tasks = path.match(/^\/des\/v1\/projects\/([^/]+)\/tasks$/);
  if (tasks && req.method === 'GET') {
    const project = PROJECTS.find(row => row.id === tasks[1]);
    if (!project || !canSee(principal, project)) return fail(404, '项目不存在或无权限');
    return ok({ list: project.tasks });
  }
  return [404, { code: 404, msg: '接口不存在' }];
}

// 普通接口返回 JSON；流式接口（{ sse }）按 text/event-stream 原样写出
const server = await serve('upstream', handle, {
  port: Number(process.env.UPSTREAM_PORT || 0), host: process.env.BIND_HOST || '127.0.0.1',
  raw: async (req, res, url) => {
    const result = await handle(req, url);
    if (result.sse !== undefined) { res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' }); res.end(result.sse); }
    else send(res, result[0], result[1], result[2]);
    return true;
  },
});

announce('UPSTREAM_READY', { port: server.address().port, pid: process.pid });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
