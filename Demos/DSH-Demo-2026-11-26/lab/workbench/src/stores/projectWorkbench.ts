import {
  deleteWorkbenchRecord, listWorkbenchRecords, saveWorkbenchRecord,
  type WorkbenchRecord,
} from '../workbenchApi'
import { newRecordId } from './workbenchIds'

export const PROJECT_WORKBENCH_ID = 'workbench-project'

export const projectStatuses = {
  todo: '待办', doing: '进行中', blocked: '受阻', done: '已完成',
} as const
export const ideaStatuses = {
  open: '待评估', accepted: '已采纳', parked: '暂缓',
} as const
export type ProjectStatus = keyof typeof projectStatuses
export type IdeaStatus = keyof typeof ideaStatuses
export type Priority = 'high' | 'normal' | 'low'

export interface ProjectTask {
  id: string
  title: string
  ownerId: string
  start: string
  due: string
  status: ProjectStatus
  previousStatus?: Exclude<ProjectStatus, 'done'>
  completedOn?: string
  priority: Priority
  milestone: boolean
  note: string
  blocker: string
  ideaId?: string
}

export interface ProjectIdea {
  id: string
  title: string
  note: string
  status: IdeaStatus
}

export interface ManagedProject {
  id: string
  name: string
  goal: string
  tasks: ProjectTask[]
  ideas: ProjectIdea[]
  reviews: Record<string, string>
}

const dayMs = 86400000
const calendarZone = 'Asia/Shanghai'
const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: calendarZone, year: 'numeric', month: '2-digit', day: '2-digit',
})
const rank: Record<Priority, number> = { high: 0, normal: 1, low: 2 }

export function projectToday(now = new Date()) {
  return localDate.format(now)
}

function midnight(date: string) {
  return Date.parse(date + 'T00:00:00Z')
}

export function shiftProjectDay(date: string, amount: number) {
  return new Date(midnight(date) + amount * dayMs).toISOString().slice(0, 10)
}

export function projectDayDistance(start: string, end: string) {
  return Math.round((midnight(end) - midnight(start)) / dayMs)
}

export function projectWeek(date: string) {
  const weekday = new Date(midnight(date)).getUTCDay()
  const start = shiftProjectDay(date, -((weekday + 6) % 7))
  return Array.from({ length: 7 }, (_, index) => shiftProjectDay(start, index))
}

export function isProjectDate(value: string) {
  const time = midnight(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

export function isOverdue(task: ProjectTask, today: string) {
  return task.status !== 'done' && task.due < today
}

export function sortProjectTasks(tasks: ProjectTask[]) {
  return [...tasks].sort((a, b) => rank[a.priority] - rank[b.priority] || a.due.localeCompare(b.due) || a.title.localeCompare(b.title, 'zh-CN'))
}

export function projectTodayGroups(tasks: ProjectTask[], today: string) {
  return {
    active: sortProjectTasks(tasks.filter(task => task.status !== 'done' && task.start <= today && task.due >= today)),
    overdue: sortProjectTasks(tasks.filter(task => isOverdue(task, today))),
    completed: tasks.filter(task => task.status === 'done' && task.completedOn === today),
  }
}

export function projectTimeline(tasks: ProjectTask[], dates: string[]) {
  const start = dates[0]
  const end = dates[dates.length - 1]
  return tasks.filter(task => task.start <= end && task.due >= start)
    .sort((a, b) => a.start.localeCompare(b.start) || rank[a.priority] - rank[b.priority] || a.due.localeCompare(b.due))
    .map(task => ({
      task,
      from: Math.max(0, projectDayDistance(start, task.start)),
      to: Math.min(dates.length - 1, projectDayDistance(start, task.due)),
    }))
}

export function projectStatusChange(task: ProjectTask, status: ProjectStatus, today: string) {
  if (task.status === status) return
  if (status === 'done') {
    if (task.status !== 'done') task.previousStatus = task.status
    task.completedOn = today
  } else {
    task.completedOn = undefined
    task.previousStatus = undefined
  }
  task.status = status
}

export function sampleProjects(today: string): ManagedProject[] {
  const task = (id: string, title: string, ownerId: string, start: number, due: number, extra: Partial<ProjectTask> = {}): ProjectTask => ({
    id, title, ownerId, start: shiftProjectDay(today, start), due: shiftProjectDay(today, due),
    status: 'todo', priority: 'normal', milestone: false, note: '', blocker: '', ...extra,
  })
  return [
    {
      id: 'project-delivery', name: '设备交付试点', goal: '完成试点设备安装准备、联调和客户验收。',
      tasks: [
        task('survey', '确认现场电源与网络点位', 'zhou', -3, -1, { status: 'blocked', priority: 'high', blocker: '现场电气图尚未收到，无法确认点位。' }),
        task('drawings', '复核安装图和物料清单', 'lin', -1, 1, { status: 'doing', priority: 'high', note: '对照最新图纸核对线缆、紧固件和标签。' }),
        task('shipping', '核对发货与到场时间', 'zhou', 0, 0, { note: '确认承运方到场时间及卸货联系人。' }),
        task('handover', '更新验收检查清单', 'lin', 0, 0, { status: 'done', completedOn: today, previousStatus: 'doing' }),
        task('test', '执行设备联调与记录', 'song', 1, 3, { status: 'todo', priority: 'normal' }),
        task('acceptance', '客户现场验收', 'lin', 4, 4, { milestone: true, priority: 'high', note: '交付验收记录和遗留事项清单。' }),
      ],
      ideas: [
        { id: 'qr', title: '在设备标签上加入维护二维码', note: '扫码打开备件信息、设备手册和故障反馈入口。', status: 'open' },
        { id: 'template', title: '把验收步骤整理成通用模板', note: '把本次核对项沉淀成下次可以直接复用的清单。', status: 'accepted' },
      ],
      reviews: {},
    },
    {
      id: 'project-renewal', name: '售后流程优化', goal: '梳理高频售后问题，验证工单处理方式。',
      tasks: [
        task('cases', '归纳高频服务工单', 'zhou', -1, 1, { status: 'doing', priority: 'high' }),
        task('check-in', '确认改版试用范围', 'song', 2, 2, { milestone: true }),
      ],
      ideas: [{ id: 'group', title: '给重复问题增加关联入口', note: '把相同设备和故障现象的工单关联在一起。', status: 'open' }],
      reviews: {},
    },
  ]
}

// ---------------------------------------------------------------------------
// 数据源：通用工作台业务域 /api/workbench/records（workbenchId = workbench-project）。
// 一个项目拆成四类记录，靠 data.projectId 关联；日历、排序、状态流转仍是本文件的纯函数，
// 页面不再读写 localStorage，所有实体变更都写回服务端。
// ---------------------------------------------------------------------------

/** 服务端集合名。 */
export const projectCollections = {
  projects: 'projects',
  tasks: 'tasks',
  ideas: 'ideas',
  reviews: 'reviews',
} as const

/** projects 集合的 data。 */
interface ProjectData {
  name: string
  goal: string
}

/** tasks 集合的 data。 */
interface TaskData extends Omit<ProjectTask, 'id'> {
  projectId: string
}

/** ideas 集合的 data。 */
interface IdeaData extends Omit<ProjectIdea, 'id'> {
  projectId: string
}

/** reviews 集合的 data：一个项目的一个复盘周期一条记录。 */
interface ReviewData {
  projectId: string
  periodKey: string
  text: string
}

export interface ProjectWorkbenchLoad {
  projects: ManagedProject[]
  /** server：记录来自工作台服务端；sample：只读凭证下退回本页样例，尚未落库。 */
  source: 'server' | 'sample'
  /** source 为 sample 时的后端提示。 */
  note?: string
}

function isProjectStatus(value: unknown): value is ProjectStatus {
  return typeof value === 'string' && Object.hasOwn(projectStatuses, value)
}

function isIdeaStatus(value: unknown): value is IdeaStatus {
  return typeof value === 'string' && Object.hasOwn(ideaStatuses, value)
}

function isPriority(value: unknown): value is Priority {
  return value === 'high' || value === 'normal' || value === 'low'
}

/** 记录按创建时间排序，列表顺序在多次加载间保持稳定。 */
function byCreated(a: WorkbenchRecord<Record<string, unknown>>, b: WorkbenchRecord<Record<string, unknown>>) {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
}

/** 校验并读出项目字段；不认识的记录跳过，避免一条脏数据挡住整个工作台。 */
function readProjectData(data: Record<string, unknown>): ProjectData | undefined {
  const { name, goal } = data
  if (typeof name !== 'string' || typeof goal !== 'string') return
  return { name, goal }
}

function readTaskData(data: Record<string, unknown>): TaskData | undefined {
  const { projectId, title, ownerId, start, due, status, priority, milestone, note, blocker, previousStatus, completedOn, ideaId } = data
  if (typeof projectId !== 'string' || typeof title !== 'string' || typeof ownerId !== 'string') return
  if (typeof start !== 'string' || !isProjectDate(start) || typeof due !== 'string' || !isProjectDate(due)) return
  if (!isProjectStatus(status) || !isPriority(priority) || typeof milestone !== 'boolean') return
  if (typeof note !== 'string' || typeof blocker !== 'string') return
  return {
    projectId, title, ownerId, start, due, status, priority, milestone, note, blocker,
    previousStatus: isProjectStatus(previousStatus) && previousStatus !== 'done' ? previousStatus : undefined,
    completedOn: typeof completedOn === 'string' && isProjectDate(completedOn) ? completedOn : undefined,
    ideaId: typeof ideaId === 'string' ? ideaId : undefined,
  }
}

function readIdeaData(data: Record<string, unknown>): IdeaData | undefined {
  const { projectId, title, note, status } = data
  if (typeof projectId !== 'string' || typeof title !== 'string' || typeof note !== 'string') return
  if (!isIdeaStatus(status)) return
  return { projectId, title, note, status }
}

function readReviewData(data: Record<string, unknown>): ReviewData | undefined {
  const { projectId, periodKey, text } = data
  if (typeof projectId !== 'string' || typeof periodKey !== 'string' || typeof text !== 'string') return
  return { projectId, periodKey, text }
}

/** 把记录映射回页面用的项目结构；找不到所属项目的任务、想法、复盘忽略（项目可能已被删除）。 */
function mapProjectRecords(rows: WorkbenchRecord<Record<string, unknown>>[]): ManagedProject[] {
  const ordered = [...rows].sort(byCreated)
  const projects = new Map<string, ManagedProject>()
  for (const row of ordered) {
    if (row.collection !== projectCollections.projects) continue
    const data = readProjectData(row.data)
    if (!data) continue
    projects.set(row.id, { id: row.id, name: data.name, goal: data.goal, tasks: [], ideas: [], reviews: {} })
  }
  for (const row of ordered) {
    if (row.collection === projectCollections.tasks) {
      const data = readTaskData(row.data)
      const project = data && projects.get(data.projectId)
      if (data && project) {
        const { projectId: _projectId, ...fields } = data
        project.tasks.push({ id: row.id, ...fields })
      }
    } else if (row.collection === projectCollections.ideas) {
      const data = readIdeaData(row.data)
      const project = data && projects.get(data.projectId)
      if (data && project) project.ideas.push({ id: row.id, title: data.title, note: data.note, status: data.status })
    } else if (row.collection === projectCollections.reviews) {
      const data = readReviewData(row.data)
      const project = data && projects.get(data.projectId)
      if (data && project && data.text) project.reviews[data.periodKey] = data.text
    }
  }
  return [...projects.values()]
}

function taskData(projectId: string, task: ProjectTask): TaskData {
  return {
    projectId, title: task.title, ownerId: task.ownerId, start: task.start, due: task.due, status: task.status,
    previousStatus: task.previousStatus, completedOn: task.completedOn, priority: task.priority,
    milestone: task.milestone, note: task.note, blocker: task.blocker, ideaId: task.ideaId,
  }
}

/** 复盘记录 ID 由项目与周期推出（项目 ID 由客户端生成且唯一），清空复盘时可直接 DELETE。 */
function reviewRecordId(projectId: string, periodKey: string) {
  return `review-${projectId}-${periodKey.replace(/[^0-9a-zA-Z]+/g, '-')}`
}

/** 新建项目（只写 projects 集合）。 */
export async function saveProject(project: ManagedProject) {
  const data: ProjectData = { name: project.name, goal: project.goal }
  await saveWorkbenchRecord(PROJECT_WORKBENCH_ID, projectCollections.projects, data, project.id)
}

/** 新建或修改任务（状态流转也走这里，整份 data 覆盖）。 */
export async function saveProjectTask(projectId: string, task: ProjectTask) {
  await saveWorkbenchRecord(PROJECT_WORKBENCH_ID, projectCollections.tasks, taskData(projectId, task), task.id)
}

/** 新建或修改想法。 */
export async function saveProjectIdea(projectId: string, idea: ProjectIdea) {
  const data: IdeaData = { projectId, title: idea.title, note: idea.note, status: idea.status }
  await saveWorkbenchRecord(PROJECT_WORKBENCH_ID, projectCollections.ideas, data, idea.id)
}

/** 保存复盘正文（同一项目同一周期重复保存即更新）。 */
export async function saveProjectReview(projectId: string, periodKey: string, text: string) {
  const data: ReviewData = { projectId, periodKey, text }
  await saveWorkbenchRecord(PROJECT_WORKBENCH_ID, projectCollections.reviews, data, reviewRecordId(projectId, periodKey))
}

/** 清空复盘：删除该周期的复盘记录。 */
export async function removeProjectReview(projectId: string, periodKey: string) {
  await deleteWorkbenchRecord(reviewRecordId(projectId, periodKey))
}

/** 给样例换一批新 ID：样例 ID 是固定值，直接落库会在不同组织之间撞到同一条记录。 */
function withFreshIds(project: ManagedProject): ManagedProject {
  const ideas = project.ideas.map(idea => ({ ...idea, id: newRecordId('idea') }))
  const ideaIds = new Map(project.ideas.map((idea, index) => [idea.id, ideas[index].id]))
  const tasks = project.tasks.map(task => ({
    ...task,
    id: newRecordId('task'),
    ideaId: task.ideaId ? ideaIds.get(task.ideaId) : undefined,
  }))
  return { id: newRecordId('project'), name: project.name, goal: project.goal, tasks, ideas, reviews: {} }
}

/** 空库时把样例写入服务端，第一次进入的工作台就有可操作内容。 */
async function seedProjects(samples: ManagedProject[]) {
  const prepared = samples.map(withFreshIds)
  const writes: Promise<unknown>[] = []
  for (const project of prepared) {
    writes.push(saveProject(project))
    for (const task of project.tasks) writes.push(saveProjectTask(project.id, task))
    for (const idea of project.ideas) writes.push(saveProjectIdea(project.id, idea))
  }
  await Promise.all(writes)
  return prepared
}

/**
 * 进入页面时加载项目数据。空库先用样例填充（写回服务端）；
 * 查看者/只读凭证写不进去时退回本页样例，只做展示，不写 localStorage。
 */
export async function loadProjectWorkbench(): Promise<ProjectWorkbenchLoad> {
  // 四类记录分别按集合读取，再在映射里按 data.projectId 关联。
  const groups = await Promise.all(Object.values(projectCollections).map(collection =>
    listWorkbenchRecords<Record<string, unknown>>(PROJECT_WORKBENCH_ID, collection)))
  const projects = mapProjectRecords(groups.flat())
  if (projects.length) return { projects, source: 'server' }
  const samples = sampleProjects(projectToday())
  try {
    return { projects: await seedProjects(samples), source: 'server' }
  } catch (reason) {
    return {
      projects: samples,
      source: 'sample',
      note: reason instanceof Error && reason.message ? reason.message : '样例数据写入失败',
    }
  }
}
