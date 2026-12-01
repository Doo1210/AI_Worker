import {
  deleteWorkbenchRecord, listWorkbenchRecords, saveWorkbenchRecord,
  type WorkbenchRecord,
} from '../workbenchApi'
import { newRecordId } from './workbenchIds'

export const TENDER_WORKBENCH_ID = 'workbench-tender'

export interface TenderOpportunity {
  id: string
  title: string
  type: '招标公告' | '拟建项目'
  region: string
  buyer: string
  published: string
  deadline?: string
  amount?: number
  scope: string
  requirement?: string
  /** 服务端记录 ID；只在本页展示的样例回退没有该字段。 */
  recordId?: string
}

/** 样例机会：空库时写入服务端的机会集合，只在本页只读回退时以样例展示。 */
export const opportunities: TenderOpportunity[] = [
  { id: 'ZB-26071', title: '高新区污水处理厂自控系统改造', type: '招标公告', region: '江苏', buyer: '示例高新区水务公司', published: '2026-11-10', deadline: '2026-11-24 09:30', amount: 386, scope: '更换 PLC 控制柜，升级监控平台，并完成系统联调与交付。', requirement: '公告摘要列有类似工业自控项目业绩要求。' },
  { id: 'ZB-26068', title: '工业园智慧能源管理平台建设', type: '招标公告', region: '浙江', buyer: '示例经开区产业服务中心', published: '2026-11-09', deadline: '2026-11-21 14:00', amount: 248, scope: '接入能耗计量设备，建设园区能源数据平台和用能分析看板。', requirement: '公告摘要要求提供现场实施和系统联调计划。' },
  { id: 'NJ-26023', title: '新能源零部件基地二期扩建', type: '拟建项目', region: '安徽', buyer: '示例新能源科技公司', published: '2026-11-08', amount: 3200, scope: '拟建设装配产线、仓储和公用工程配套。金额为项目披露的计划投资。' },
  { id: 'ZB-26065', title: '市政泵站远程监测设备采购', type: '招标公告', region: '江苏', buyer: '示例市排水管理中心', published: '2026-11-07', deadline: '2026-11-20 10:00', scope: '采购泵站监测终端及安装服务，示例摘要未披露采购预算。' },
  { id: 'ZB-26063', title: '数据中心机房设备年度维保', type: '招标公告', region: '浙江', buyer: '示例城市数据运营公司', published: '2026-11-06', deadline: '2026-11-19 10:00', amount: 152, scope: '机房空调、配电与环境监测设备年度维保。' },
  { id: 'ZB-26061', title: '开发区道路照明控制箱采购', type: '招标公告', region: '安徽', buyer: '示例开发区市政服务中心', published: '2026-11-05', deadline: '2026-11-18 09:00', amount: 58, scope: '采购道路照明控制箱及配套元器件。' },
  { id: 'NJ-26018', title: '临港产业园综合能源站新建', type: '拟建项目', region: '上海', buyer: '示例临港能源发展公司', published: '2026-11-04', amount: 4600, scope: '拟建设综合能源站和配套计量监测设施，披露金额为项目投资。' },
]

export const tenderCategories = ['纳入', '观察', '人工复核', '规则排除', '未匹配'] as const
export type TenderCategory = typeof tenderCategories[number]
export interface TenderQuery { keyword: string; type: string; region: string; from: string; to: string }
export interface TenderRules { minBudget: number; exclude: string }
export const tenderDecisions = ['保留跟进', '暂缓观察', '排除'] as const
export type TenderDecision = typeof tenderDecisions[number]
/** 人工复核意见：每条机会最多一条，保存即覆盖。 */
export interface TenderReview { decision: TenderDecision; note: string }

/** 招投标工作台的页面状态（查询、初筛规则、已分析机会、复核意见）。 */
export interface TenderWorkbenchState {
  query: TenderQuery
  rules?: TenderRules
  analyzed: string[]
  analysisAssistants: Record<string, string>
  reviews: Record<string, TenderReview>
}

/** 报告快照：交付时生成的表格，落库用于回看与再次下载。 */
export interface TenderReport {
  created: string
  pending: number
  reviewed: number
  headers: string[]
  rows: string[][]
}

const emptyQuery: TenderQuery = { keyword: '', type: '', region: '', from: '', to: '' }

export function emptyTenderState(): TenderWorkbenchState {
  return { query: { ...emptyQuery }, analyzed: [], analysisAssistants: {}, reviews: {} }
}

export function findOpportunities(items: TenderOpportunity[], query: TenderQuery) {
  const keyword = query.keyword.trim().toLowerCase()
  return items.filter(item =>
    (!query.type || item.type === query.type) && (!query.region || item.region === query.region)
    && (!query.from || item.published >= query.from) && (!query.to || item.published <= query.to)
    && [item.title, item.buyer, item.scope, item.id].some(value => value.toLowerCase().includes(keyword)),
  )
}

export function screenOpportunity(item: TenderOpportunity, rules: TenderRules): { category: TenderCategory; reason: string } {
  const excluded = rules.exclude.split(/[、，,；;\s]+/).find(term => term && item.title.toLowerCase().includes(term.toLowerCase()))
  if (excluded) return { category: '规则排除', reason: `标题命中排除词「${excluded}」。` }
  if (item.type === '拟建项目') return { category: '观察', reason: '当前为拟建阶段，后续可关注正式采购公告。' }
  if (item.amount === undefined || !item.deadline) return { category: '人工复核', reason: '示例来源缺少预算或投标截止时间。' }
  if (item.amount < rules.minBudget) return { category: '未匹配', reason: `公告预算低于 ${rules.minBudget} 万元门槛。` }
  return { category: '纳入', reason: '公告预算达到门槛，且提供投标截止时间。' }
}

export function tenderAnalysis(item: TenderOpportunity) {
  if (item.type === '拟建项目') return '当前材料为拟建项目信息。建议核对建设进展、正式采购公告和预计采购时间。'
  const gaps = [
    item.amount === undefined && '核对原公告中的采购预算',
    !item.deadline && '确认报名及递交截止时间',
    !item.requirement && '查阅正式文件确认资格条件',
  ].filter(Boolean)
  return [item.requirement, gaps.length ? '待核实：' + gaps.join('、') + '。' : '', '结合采购范围核对类似项目业绩及可交付能力。'].filter(Boolean).join('\n')
}

// ---------------------------------------------------------------------------
// 数据源：通用工作台业务域 /api/workbench/records（workbenchId = workbench-tender）。
// 机会查询、初筛规则、评分、报告表格组装仍是上面的纯函数；持久化分四个集合：
//   opportunities  机会（样例在空库时写入）
//   settings       当前查询、初筛规则、已分析机会（单条记录）
//   reviews        人工复核意见（每条机会一条）
//   reports        报告快照（每次生成一条，留痕）
// 页面不再读写 localStorage，进入时加载，写入失败提示后端 message。
// ---------------------------------------------------------------------------

export const tenderCollections = {
  opportunities: 'opportunities',
  settings: 'settings',
  reviews: 'reviews',
  reports: 'reports',
} as const

// 本页会话内记住服务端分配的记录 ID：settings 与复核记录都是「有则改、无则建」。
// 刷新页面会从 GET 结果重新发现；跨标签页并发可能留下多条 settings，读取时取最新一条。
let settingsRecordId: string | undefined
const reviewRecordIds = new Map<string, string>()

export interface TenderWorkbenchLoad {
  opportunities: TenderOpportunity[]
  state: TenderWorkbenchState
  /** 最近一次生成的报告快照（重新加载后可继续下载/打印）。 */
  report?: TenderReport
  /** server：机会来自工作台服务端；sample：只读凭证下退回本页样例，尚未落库。 */
  source: 'server' | 'sample'
  /** source 为 sample 时的后端提示。 */
  note?: string
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function byCreated(a: WorkbenchRecord<Record<string, unknown>>, b: WorkbenchRecord<Record<string, unknown>>) {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
}

function readOpportunity(row: WorkbenchRecord<Record<string, unknown>>): TenderOpportunity | undefined {
  const { id, title, type, region, buyer, published, deadline, amount, scope, requirement } = row.data
  if (typeof id !== 'string' || typeof title !== 'string') return
  if (type !== '招标公告' && type !== '拟建项目') return
  if (typeof region !== 'string' || typeof buyer !== 'string' || typeof published !== 'string' || typeof scope !== 'string') return
  return {
    recordId: row.id, id, title, type, region, buyer, published, scope,
    deadline: typeof deadline === 'string' ? deadline : undefined,
    amount: typeof amount === 'number' && Number.isFinite(amount) ? amount : undefined,
    requirement: typeof requirement === 'string' ? requirement : undefined,
  }
}

function readQuery(value: unknown): TenderQuery | undefined {
  if (!isObject(value)) return
  const { keyword, type, region, from, to } = value
  if ([keyword, type, region, from, to].some(field => typeof field !== 'string')) return
  return { keyword: keyword as string, type: type as string, region: region as string, from: from as string, to: to as string }
}

function readRules(value: unknown): TenderRules | undefined {
  if (!isObject(value)) return
  const { minBudget, exclude } = value
  if (typeof minBudget !== 'number' || !Number.isFinite(minBudget) || typeof exclude !== 'string') return
  return { minBudget, exclude }
}

function readReview(value: unknown): TenderReview | undefined {
  if (!isObject(value)) return
  const { decision, note } = value
  if (!tenderDecisions.includes(decision as TenderDecision) || typeof note !== 'string') return
  return { decision: decision as TenderDecision, note }
}

function readReport(row: WorkbenchRecord<Record<string, unknown>>): TenderReport | undefined {
  const { created, pending, reviewed, headers, rows } = row.data
  if (typeof created !== 'string' || typeof pending !== 'number' || typeof reviewed !== 'number') return
  if (!Array.isArray(headers) || !headers.every(item => typeof item === 'string')) return
  if (!Array.isArray(rows) || !rows.every(row => Array.isArray(row) && row.every(cell => typeof cell === 'string'))) return
  return { created, pending, reviewed, headers: headers as string[], rows: rows as string[][] }
}

function readSettingsData(data: Record<string, unknown>): Partial<TenderWorkbenchState> {
  const result: Partial<TenderWorkbenchState> = {}
  const query = readQuery(data.query)
  if (query) result.query = query
  const rules = readRules(data.rules)
  if (rules) result.rules = rules
  if (Array.isArray(data.analyzed)) result.analyzed = data.analyzed.filter((id): id is string => typeof id === 'string')
  if (isObject(data.analysisAssistants)) {
    result.analysisAssistants = Object.fromEntries(
      Object.entries(data.analysisAssistants).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )
  }
  return result
}

function opportunityData(item: TenderOpportunity) {
  const { recordId: _recordId, ...data } = item
  return { ...data }
}

/** 空库时把样例机会写入服务端，并记住每条机会的记录 ID 供复核记录使用。 */
async function seedOpportunities() {
  const prepared = opportunities.map(item => ({ recordId: newRecordId('opportunity'), data: opportunityData(item) }))
  await Promise.all(prepared.map(({ recordId, data }) =>
    saveWorkbenchRecord(TENDER_WORKBENCH_ID, tenderCollections.opportunities, data, recordId)))
  return prepared.map(({ recordId, data }) => ({ ...data, recordId }))
}

/** 进入页面时加载机会、查询状态、复核意见与最近一次报告。 */
export async function loadTenderWorkbench(): Promise<TenderWorkbenchLoad> {
  // 四类记录分别按集合读取，再在下面按集合解析。
  const groups = await Promise.all(Object.values(tenderCollections).map(collection =>
    listWorkbenchRecords<Record<string, unknown>>(TENDER_WORKBENCH_ID, collection)))
  const rows = groups.flat().sort(byCreated)
  const state = emptyTenderState()
  let report: TenderReport | undefined
  settingsRecordId = undefined
  reviewRecordIds.clear()
  for (const row of rows) {
    if (row.collection === tenderCollections.settings) {
      Object.assign(state, readSettingsData(row.data))
      settingsRecordId = row.id
    } else if (row.collection === tenderCollections.reviews) {
      const { opportunityId } = row.data
      const review = readReview(row.data)
      if (typeof opportunityId === 'string' && review) {
        state.reviews[opportunityId] = review
        reviewRecordIds.set(opportunityId, row.id)
      }
    } else if (row.collection === tenderCollections.reports) {
      report = readReport(row) ?? report
    }
  }
  const loaded = rows.filter(row => row.collection === tenderCollections.opportunities)
    .map(readOpportunity).filter((item): item is TenderOpportunity => Boolean(item))
    .sort((a, b) => b.published.localeCompare(a.published) || a.id.localeCompare(b.id))
  if (loaded.length) return { opportunities: loaded, state, report, source: 'server' }
  try {
    return { opportunities: await seedOpportunities(), state, report, source: 'server' }
  } catch (reason) {
    return {
      opportunities: opportunities.map(item => ({ ...item })),
      state, report, source: 'sample',
      note: reason instanceof Error && reason.message ? reason.message : '样例机会写入失败',
    }
  }
}

/** 保存查询、初筛规则、分析标记：单条 settings 记录，首次写入由服务端分配 ID。 */
export async function saveTenderSettings(state: TenderWorkbenchState) {
  const record = await saveWorkbenchRecord(TENDER_WORKBENCH_ID, tenderCollections.settings, {
    query: state.query,
    rules: state.rules,
    analyzed: state.analyzed,
    analysisAssistants: state.analysisAssistants,
  }, settingsRecordId)
  settingsRecordId = record.id
}

/** 保存人工复核意见：同一机会覆盖同一条记录。 */
export async function saveTenderReview(opportunityId: string, review: TenderReview) {
  const record = await saveWorkbenchRecord(TENDER_WORKBENCH_ID, tenderCollections.reviews, {
    opportunityId,
    decision: review.decision,
    note: review.note,
  }, reviewRecordIds.get(opportunityId))
  reviewRecordIds.set(opportunityId, record.id)
}

/** 撤销复核：删除该机会的复核记录。 */
export async function removeTenderReview(opportunityId: string) {
  const id = reviewRecordIds.get(opportunityId)
  if (!id) return
  await deleteWorkbenchRecord(id)
  reviewRecordIds.delete(opportunityId)
}

/** 报告快照落库：每次生成追加一条，保留交付留痕。 */
export async function saveTenderReport(report: TenderReport) {
  await saveWorkbenchRecord(TENDER_WORKBENCH_ID, tenderCollections.reports, { ...report })
}
