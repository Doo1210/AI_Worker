// 造价工作台的业务域服务（S3）：项目、楼栋、五类台账与附件。
// 按已定原则放在租户运行区之外、与治理服务分开的独立进程；每次调用先验签，再经企业服务 /v1/whoami
// 实时确认主体（停用、调岗下一次调用即生效），然后按组织与角色判定。
//
// 环境变量：ENTERPRISE_SIGNING_KEY（与网关共享）、ENTERPRISE_URL（主体确认）、COST_DATA（可选，JSON 落盘目录）、
//          COST_PORT（默认 0）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Fault, demand } from '../enterprise/policy.js';
import { verify } from '../enterprise/credential.js';
import { announce, readJson, serve } from '../enterprise/http.js';

export const AUDIENCE = 'wanwu-enterprise';
const LEDGERS = ['measure', 'change', 'output', 'contract', 'calculation'];
const STAGES = ['未设置', '投资估算', '设计概算', '招标控制', '施工实施', '竣工结算'];

const signingKey = process.env.ENTERPRISE_SIGNING_KEY;
if (!signingKey) throw new Error('缺少 ENTERPRISE_SIGNING_KEY');
const enterpriseUrl = process.env.ENTERPRISE_URL;
if (!enterpriseUrl) throw new Error('缺少 ENTERPRISE_URL');
const gatewayUrl = process.env.GATEWAY_URL;
const eventKey = process.env.ENTERPRISE_ADMIN_KEY;
const dataDir = process.env.COST_DATA;
const manifest = dataDir ? join(dataDir, 'cost.json') : null;
if (dataDir) mkdirSync(dataDir, { recursive: true });

const now = () => new Date().toISOString();
const state = { projects: [] };
if (manifest && existsSync(manifest)) Object.assign(state, JSON.parse(readFileSync(manifest, 'utf8')));
const save = () => {
  if (!manifest) return;
  writeFileSync(`${manifest}.tmp`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${manifest}.tmp`, manifest);
};

async function principalOf(req) {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  const claims = verify(signingKey, token, AUDIENCE);
  // 主体以企业服务的实时目录为准：这里不信任凭证里的角色与管理员标记。
  const response = await fetch(`${enterpriseUrl}/v1/whoami`, { headers: { authorization: `Bearer ${token}` } });
  const actor = await response.json();
  demand(response.ok, response.status, actor.code ?? 'ACTOR_INACTIVE', actor.message ?? '主体无效');
  return { ...claims, userId: claims.sub, tenantId: claims.tid, orgId: claims.oid,
    role: actor.role, tenantAdmin: Boolean(actor.tenantAdmin), delegation: claims.dlg, scope: claims.scp };
}

// 记录变更事件推给网关，供自主任务的「记录变更」规则匹配；未配置时静默跳过。
function emitEvent(principal, text) {
  if (!gatewayUrl || !eventKey) return;
  void fetch(`${gatewayUrl}/internal/domain-event`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-key': eventKey },
    body: JSON.stringify({ tenantId: principal.tenantId, orgId: principal.orgId, text }) }).catch(() => {});
}

const readOnly = principal => principal.delegation?.scope === 'read' || principal.scope === 'read';
const canWrite = principal => !readOnly(principal) && ['editor', 'org-admin'].includes(principal.role);
const canSee = (principal, project) => project.tenantId === principal.tenantId
  && (principal.tenantAdmin || project.orgId === principal.orgId || project.grants?.some(row => row.userId === principal.userId));

function projectOf(principal, id) {
  const project = state.projects.find(row => row.id === id);
  demand(project && canSee(principal, project), 404, 'PROJECT_NOT_FOUND', '项目不存在或不可见');
  return project;
}

function createProject(principal, body) {
  demand(canWrite(principal), 403, 'WORKBENCH_READ_ONLY', readOnly(principal) ? '当前凭证只读' : '没有该项目组织的工作台写权限');
  const name = String(body.name ?? '').trim();
  demand(name && name.length <= 60, 400, 'INVALID_NAME', '项目名称不能为空且不超过 60 字');
  const project = { id: `cost-${state.projects.length + 1}-${Date.now().toString(36)}`, tenantId: principal.tenantId,
    orgId: principal.orgId, name, stage: STAGES[0], contractAmount: 0, ownerId: principal.userId,
    buildings: [], entries: [], attachments: [], grants: [], createdAt: now(), updatedAt: now() };
  state.projects.push(project);
  save();
  return project;
}

function updateProject(principal, id, body) {
  const project = projectOf(principal, id);
  demand(canWrite(principal), 403, 'WORKBENCH_READ_ONLY', readOnly(principal) ? '当前凭证只读' : '没有写权限');
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    demand(name && name.length <= 60, 400, 'INVALID_NAME', '项目名称不能为空且不超过 60 字');
    project.name = name;
  }
  if (body.stage !== undefined) {
    demand(STAGES.includes(body.stage), 400, 'INVALID_STAGE', '阶段无效');
    project.stage = body.stage;
  }
  if (body.contractAmount !== undefined) {
    demand(Number.isFinite(Number(body.contractAmount)) && Number(body.contractAmount) >= 0, 400, 'INVALID_AMOUNT', '合同金额无效');
    project.contractAmount = Number(body.contractAmount);
  }
  if (body.building !== undefined) {
    const name = String(body.building.name ?? '').trim();
    const floors = Number(body.building.floors ?? 0), area = Number(body.building.area ?? 0);
    demand(name && name.length <= 40, 400, 'INVALID_NAME', '楼栋名称不能为空');
    demand(Number.isInteger(floors) && floors >= 0 && floors <= 200, 400, 'INVALID_FLOORS', '层数无效');
    demand(Number.isFinite(area) && area >= 0, 400, 'INVALID_AREA', '面积无效');
    project.buildings.push({ id: `building-${project.buildings.length + 1}`, name, floors, area });
  }
  project.updatedAt = now();
  save();
  emitEvent(principal, `造价项目更新：${project.name}`);
  return project;
}

function addEntry(principal, id, body) {
  const project = projectOf(principal, id);
  demand(canWrite(principal), 403, 'WORKBENCH_READ_ONLY', readOnly(principal) ? '当前凭证只读' : '没有写权限');
  demand(LEDGERS.includes(body.kind), 400, 'INVALID_LEDGER', '台账类型无效');
  const title = String(body.title ?? '').trim();
  demand(title && title.length <= 80, 400, 'INVALID_TITLE', '条目名称不能为空且不超过 80 字');
  const quantity = Number(body.quantity ?? 0), unitPrice = Number(body.unitPrice ?? 0);
  demand(Number.isFinite(quantity) && Number.isFinite(unitPrice), 400, 'INVALID_AMOUNT', '数量或单价无效');
  const entry = { id: `entry-${project.entries.length + 1}`, kind: body.kind, title, quantity, unit: String(body.unit ?? '').slice(0, 10),
    unitPrice, date: String(body.date ?? now().slice(0, 10)).slice(0, 10), createdById: principal.userId, createdAt: now() };
  project.entries.push(entry);
  project.updatedAt = now();
  save();
  emitEvent(principal, `造价记录更新：${project.name} · ${title}`);
  return entry;
}

function addAttachment(principal, id, body) {
  const project = projectOf(principal, id);
  demand(canWrite(principal), 403, 'WORKBENCH_READ_ONLY', readOnly(principal) ? '当前凭证只读' : '没有写权限');
  const name = String(body.name ?? '').trim();
  demand(name && name.length <= 120, 400, 'INVALID_NAME', '附件名称无效');
  const data = typeof body.data === 'string' ? body.data : '';
  demand(data.length <= 1024 * 1024, 413, 'FILE_TOO_LARGE', '单个附件不能超过 1 MB');
  const attachment = { id: `cost-file-${project.attachments.length + 1}`, name, size: Number(body.size) || data.length,
    data, uploadedById: principal.userId, uploadedAt: now() };
  project.attachments.push(attachment);
  project.updatedAt = now();
  save();
  return attachment;
}

// 已有楼栋与台账的修改（S3 收尾）：只允许改字段，不改变归属与创建人。
function updateBuilding(principal, id, buildingId, body) {
  const project = projectOf(principal, id);
  demand(canWrite(principal), 403, 'WORKBENCH_READ_ONLY', readOnly(principal) ? '当前凭证只读' : '没有写权限');
  const building = project.buildings.find(row => row.id === buildingId);
  demand(building, 404, 'BUILDING_NOT_FOUND', '楼栋不存在');
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    demand(name && name.length <= 40, 400, 'INVALID_NAME', '楼栋名称不能为空');
    building.name = name;
  }
  if (body.floors !== undefined) {
    const floors = Number(body.floors);
    demand(Number.isInteger(floors) && floors >= 0 && floors <= 200, 400, 'INVALID_FLOORS', '层数无效');
    building.floors = floors;
  }
  if (body.area !== undefined) {
    const area = Number(body.area);
    demand(Number.isFinite(area) && area >= 0, 400, 'INVALID_AREA', '面积无效');
    building.area = area;
  }
  project.updatedAt = now();
  save();
  emitEvent(principal, `造价楼栋更新：${project.name} · ${building.name}`);
  return project;
}

function updateEntry(principal, id, entryId, body) {
  const project = projectOf(principal, id);
  demand(canWrite(principal), 403, 'WORKBENCH_READ_ONLY', readOnly(principal) ? '当前凭证只读' : '没有写权限');
  const entry = project.entries.find(row => row.id === entryId);
  demand(entry, 404, 'ENTRY_NOT_FOUND', '台账记录不存在');
  if (body.title !== undefined) {
    const title = String(body.title).trim();
    demand(title && title.length <= 80, 400, 'INVALID_TITLE', '条目名称不能为空且不超过 80 字');
    entry.title = title;
  }
  for (const key of ['quantity', 'unitPrice']) {
    if (body[key] !== undefined) {
      const value = Number(body[key]);
      demand(Number.isFinite(value), 400, 'INVALID_AMOUNT', '数量或单价无效');
      entry[key] = value;
    }
  }
  if (body.unit !== undefined) entry.unit = String(body.unit).slice(0, 10);
  if (body.date !== undefined) entry.date = String(body.date).slice(0, 10);
  project.updatedAt = now();
  save();
  emitEvent(principal, `造价记录更新：${project.name} · ${entry.title}`);
  return project;
}

const summary = project => ({ ...project, attachments: project.attachments.map(({ data, ...rest }) => rest) });

const server = await serve('cost', async (req, url) => {
  const principal = await principalOf(req);
  const path = url.pathname;
  if (path === '/v1/cost/projects' && req.method === 'GET') {
    return [200, state.projects.filter(row => canSee(principal, row)).map(summary)];
  }
  if (path === '/v1/cost/projects' && req.method === 'POST') return [200, summary(createProject(principal, await readJson(req)))];
  const projectMatch = path.match(/^\/v1\/cost\/projects\/([^/]+)$/);
  if (projectMatch && req.method === 'GET') return [200, summary(projectOf(principal, projectMatch[1]))];
  if (projectMatch && req.method === 'POST') return [200, summary(updateProject(principal, projectMatch[1], await readJson(req)))];
  const entryMatch = path.match(/^\/v1\/cost\/projects\/([^/]+)\/entries$/);
  if (entryMatch && req.method === 'POST') {
    const project = projectOf(principal, entryMatch[1]);
    const entry = addEntry(principal, entryMatch[1], await readJson(req));
    return [200, { entry, project: summary(project) }];
  }
  const buildingMatch = path.match(/^\/v1\/cost\/projects\/([^/]+)\/buildings\/([^/]+)$/);
  if (buildingMatch && req.method === 'POST') return [200, summary(updateBuilding(principal, buildingMatch[1], buildingMatch[2], await readJson(req)))];
  const entryUpdateMatch = path.match(/^\/v1\/cost\/projects\/([^/]+)\/entries\/([^/]+)$/);
  if (entryUpdateMatch && req.method === 'POST') return [200, summary(updateEntry(principal, entryUpdateMatch[1], entryUpdateMatch[2], await readJson(req)))];
  const attachmentReadMatch = path.match(/^\/v1\/cost\/projects\/([^/]+)\/attachments\/([^/]+)$/);
  if (attachmentReadMatch && req.method === 'GET') {
    const project = projectOf(principal, attachmentReadMatch[1]);
    const attachment = project.attachments.find(row => row.id === attachmentReadMatch[2]);
    demand(attachment, 404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
    return [200, attachment];
  }
  const attachmentMatch = path.match(/^\/v1\/cost\/projects\/([^/]+)\/attachments$/);
  if (attachmentMatch && req.method === 'POST') {
    const project = projectOf(principal, attachmentMatch[1]);
    const attachment = addAttachment(principal, attachmentMatch[1], await readJson(req, 2 * 1024 * 1024));
    return [200, { attachment: { ...attachment, data: undefined }, project: summary(project) }];
  }
  if (path === '/health' && req.method === 'GET') return [200, { ok: true }];
  throw new Fault(404, 'NOT_FOUND', '接口不存在');
}, { port: Number(process.env.COST_PORT || 0), host: process.env.BIND_HOST || '127.0.0.1' });

announce('COST_READY', { port: server.address().port, pid: process.pid });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
