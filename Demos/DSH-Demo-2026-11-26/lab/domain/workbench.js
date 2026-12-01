// 通用工作台业务域服务（A 切片）：为项目、招投标、设计、外贸、ET 等工作台提供记录与附件存储。
// 各工作台的数据形状由前端决定，这里只做「租户/组织边界 + 记录 CRUD + 附件」，不解析业务字段。
// 与造价那样有强类型模型的业务域并列；企业服务不代理这些业务判定。
//
// 环境变量：ENTERPRISE_SIGNING_KEY、ENTERPRISE_URL、WORKBENCH_DATA（可选落盘目录）、WORKBENCH_PORT。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Fault, demand } from '../enterprise/policy.js';
import { verify } from '../enterprise/credential.js';
import { announce, readJson, serve } from '../enterprise/http.js';

export const AUDIENCE = 'wanwu-enterprise';
const WORKBENCH_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const COLLECTION = /^[a-z][a-z0-9-]{0,30}$/;

const signingKey = process.env.ENTERPRISE_SIGNING_KEY;
if (!signingKey) throw new Error('缺少 ENTERPRISE_SIGNING_KEY');
const enterpriseUrl = process.env.ENTERPRISE_URL;
if (!enterpriseUrl) throw new Error('缺少 ENTERPRISE_URL');
const dataDir = process.env.WORKBENCH_DATA;
const manifest = dataDir ? join(dataDir, 'workbench.json') : null;
if (dataDir) mkdirSync(dataDir, { recursive: true });

const now = () => new Date().toISOString();
const state = { records: [], files: [] };
if (manifest && existsSync(manifest)) Object.assign(state, JSON.parse(readFileSync(manifest, 'utf8')));
const save = () => {
  if (!manifest) return;
  writeFileSync(`${manifest}.tmp`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${manifest}.tmp`, manifest);
};

async function principalOf(req) {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  const claims = verify(signingKey, token, AUDIENCE);
  // 主体以企业服务的实时目录为准（停用、调岗下一次调用即生效）。
  const response = await fetch(`${enterpriseUrl}/v1/whoami`, { headers: { authorization: `Bearer ${token}` } });
  const actor = await response.json();
  demand(response.ok, response.status, actor.code ?? 'ACTOR_INACTIVE', actor.message ?? '主体无效');
  return { userId: claims.sub, tenantId: claims.tid, orgId: claims.oid, role: actor.role, tenantAdmin: Boolean(actor.tenantAdmin),
    delegation: claims.dlg, scope: claims.scp };
}

const readOnly = principal => principal.delegation?.scope === 'read' || principal.scope === 'read';
const canWrite = principal => !readOnly(principal) && ['editor', 'org-admin'].includes(principal.role);
const canSee = (principal, row) => row.tenantId === principal.tenantId
  && (principal.tenantAdmin || row.orgId === principal.orgId);

function demandWrite(principal) {
  demand(canWrite(principal), 403, 'WORKBENCH_READ_ONLY', readOnly(principal) ? '当前凭证只读' : '没有该组织的工作台写权限');
}

function recordOf(principal, id) {
  const row = state.records.find(item => item.id === id);
  demand(row && canSee(principal, row), 404, 'RECORD_NOT_FOUND', '记录不存在或不可见');
  return row;
}

function checkData(data) {
  demand(data && typeof data === 'object' && !Array.isArray(data), 400, 'INVALID_DATA', '记录内容必须是 JSON 对象');
  const size = Buffer.byteLength(JSON.stringify(data));
  demand(size <= 64 * 1024, 413, 'RECORD_TOO_LARGE', '单条记录不能超过 64 KB');
}

function upsertRecord(principal, body) {
  demandWrite(principal);
  demand(typeof body.workbenchId === 'string' && WORKBENCH_ID.test(body.workbenchId), 400, 'INVALID_WORKBENCH', '工作台 ID 无效');
  demand(typeof body.collection === 'string' && COLLECTION.test(body.collection), 400, 'INVALID_COLLECTION', '集合名无效');
  checkData(body.data);
  const existing = body.id ? state.records.find(item => item.id === body.id) : null;
  if (existing) {
    demand(canSee(principal, existing), 404, 'RECORD_NOT_FOUND', '记录不存在或不可见');
    Object.assign(existing, { data: body.data, updatedAt: now(), updatedById: principal.userId });
    save();
    return existing;
  }
  const row = { id: body.id ?? `rec-${state.records.length + 1}-${Date.now().toString(36)}`, tenantId: principal.tenantId,
    orgId: principal.orgId, workbenchId: body.workbenchId, collection: body.collection, data: body.data,
    createdById: principal.userId, createdAt: now(), updatedAt: now() };
  state.records.push(row);
  save();
  return row;
}

function removeRecord(principal, id) {
  const row = recordOf(principal, id);
  demandWrite(principal);
  state.records = state.records.filter(item => item.id !== id);
  save();
  return { ok: true };
}

function listRecords(principal, url) {
  demand(url.searchParams.get('workbenchId'), 400, 'INVALID_WORKBENCH', '缺少工作台 ID');
  const workbenchId = url.searchParams.get('workbenchId');
  const collection = url.searchParams.get('collection');
  return state.records.filter(row => canSee(principal, row) && row.workbenchId === workbenchId
    && (!collection || row.collection === collection)).map(({ tenantId, orgId, ...rest }) => rest);
}

function addFile(principal, body) {
  demandWrite(principal);
  demand(typeof body.workbenchId === 'string' && WORKBENCH_ID.test(body.workbenchId), 400, 'INVALID_WORKBENCH', '工作台 ID 无效');
  const name = String(body.name ?? '').trim();
  demand(name && name.length <= 120, 400, 'INVALID_NAME', '附件名称无效');
  const data = typeof body.data === 'string' ? body.data : '';
  demand(data.length <= 1024 * 1024, 413, 'FILE_TOO_LARGE', '单个附件不能超过 1 MB');
  const row = { id: `wbfile-${state.files.length + 1}`, tenantId: principal.tenantId, orgId: principal.orgId,
    workbenchId: body.workbenchId, name, size: Number(body.size) || data.length, data,
    uploadedById: principal.userId, uploadedAt: now() };
  state.files.push(row);
  save();
  return { ...row, data: undefined, hasData: true };
}

function fileOf(principal, id) {
  const row = state.files.find(item => item.id === id);
  demand(row && canSee(principal, row), 404, 'FILE_NOT_FOUND', '附件不存在或不可见');
  return row;
}

function listFiles(principal, url) {
  const workbenchId = url.searchParams.get('workbenchId');
  demand(workbenchId, 400, 'INVALID_WORKBENCH', '缺少工作台 ID');
  return state.files.filter(row => canSee(principal, row) && row.workbenchId === workbenchId).map(({ data, tenantId, orgId, ...rest }) => rest);
}

const server = await serve('workbench-domain', async (req, url) => {
  const principal = await principalOf(req);
  const path = url.pathname;
  if (path === '/v1/workbench/records' && req.method === 'GET') return [200, listRecords(principal, url)];
  if (path === '/v1/workbench/records' && req.method === 'POST') return [200, upsertRecord(principal, await readJson(req, 256 * 1024))];
  const recordMatch = path.match(/^\/v1\/workbench\/records\/([^/]+)$/);
  if (recordMatch && req.method === 'DELETE') return [200, removeRecord(principal, recordMatch[1])];
  if (path === '/v1/workbench/files' && req.method === 'GET') return [200, listFiles(principal, url)];
  if (path === '/v1/workbench/files' && req.method === 'POST') return [200, addFile(principal, await readJson(req, 2 * 1024 * 1024))];
  const fileMatch = path.match(/^\/v1\/workbench\/files\/([^/]+)$/);
  if (fileMatch && req.method === 'GET') {
    const row = fileOf(principal, fileMatch[1]);
    return [200, { id: row.id, name: row.name, size: row.size, data: row.data, uploadedAt: row.uploadedAt }];
  }
  if (path === '/health' && req.method === 'GET') return [200, { ok: true }];
  throw new Fault(404, 'NOT_FOUND', '接口不存在');
}, { port: Number(process.env.WORKBENCH_PORT || 0), host: process.env.BIND_HOST || '127.0.0.1' });

announce('WORKBENCH_READY', { port: server.address().port, pid: process.pid });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
