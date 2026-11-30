import { makeId } from './platform'

export const aoOperationKinds = ['准备', '装配', '检验', '交接'] as const
export type AoOperationKind = typeof aoOperationKinds[number]
export type AoAuditMode = 'conformity' | 'drawing'

export interface AoOperation {
  id: string
  name: string
  kind: AoOperationKind
  location: string
  referenceId: string
  notes: string
  content: string
  confirmed: boolean
}

export interface AoFinding {
  id: string
  operationId: string
  severity: '重点' | '一般'
  title: string
  suggestion: string
}

export interface AoAudit {
  mode: AoAuditMode
  at: string
  checkedCount: number
  findings: AoFinding[]
}

export interface AoDocument {
  id: string
  title: string
  drawing: string
  revision: string
  updatedAt: string
  planConfirmed: boolean
  operations: AoOperation[]
  audit?: AoAudit
  audits?: Partial<Record<AoAuditMode, AoAudit>>
}

export interface AoReference {
  id: string
  kind: string
  title: string
  section: string
  excerpt: string
}

const instructions: Record<AoOperationKind, string> = {
  准备: '核对工单、图样版本及物料清单，确认待装零件与任务一致。登记准备结果。',
  装配: '按图样确认零件标识、装配位置和方向。完成后记录装配状态及需要复核的差异。',
  检验: '依据检验记录模板核对位置、外观及零件标识，登记每项结果和异常。',
  交接: '归集工艺指令、图样和检验记录，核对编号与版本后交接。',
}

export function makeAoOperation(name: string, kind: AoOperationKind, id = makeId('operation')): AoOperation {
  return { id, name, kind, location: '', referenceId: '', notes: '', content: '', confirmed: false }
}

export function recommendAoOperations(title: string): Pick<AoOperation, 'name' | 'kind'>[] {
  const assembly = /盖板|面板/.test(title) ? '盖板定位与装配' : /夹具|定位/.test(title) ? '定位组件装配' : '零件定位与装配'
  const operations: Pick<AoOperation, 'name' | 'kind'>[] = [
    { name: '核对图样与物料', kind: '准备' },
    { name: assembly, kind: '装配' },
    { name: '装配质量检查', kind: '检验' },
    { name: '记录与交接', kind: '交接' },
  ]
  if (/夹具|定位/.test(title)) operations.splice(1, 0, { name: '确认工装与定位基准', kind: '准备' })
  return operations
}

export function aoReferences(drawing: string): AoReference[] {
  const references: AoReference[] = [
    { id: 'DEMO-WI-04', kind: '作业指导书', title: '装配工序编写指南', section: '第 2 节 · 工序内容结构', excerpt: '工序应注明对象和操作部位，列明采用的图样或作业依据，交代操作要求，并说明本工序应留下的记录。缺少输入时应标记待补，便于复核。' },
    { id: 'DEMO-QC-02', kind: '检验模板', title: '装配质量检查记录', section: '第 1 节 · 检验记录字段', excerpt: '检查记录包含工序号、图样版本、检查项、结果、异常说明和确认人。出现异常时，登记问题并转交复核后办理交接。' },
  ]
  if (drawing && !references.some(item => item.id === drawing)) references.unshift({ id: drawing, kind: '工程图样', title: '组件装配图', section: '第 1 页 · 标识与装配位置', excerpt: '图样记录组件名称、零件标识和装配位置。编制时应将当前图号写入适用工序的依据，并由编制人员复核操作部位。' })
  return references
}

export function generateAoContent(operation: AoOperation, document: AoDocument, template: 'standard' | 'checklist' = 'standard') {
  const reference = operation.referenceId || '【待补充工艺依据】'
  const location = operation.location.trim() || '【待补充操作部位】'
  return [
    `一、作业对象\n${document.title} · ${operation.name}\n操作部位：${location}`,
    `二、工艺依据\n${reference}`,
    `三、作业要求\n${instructions[operation.kind]}${operation.notes.trim() ? `\n补充要求：${operation.notes.trim()}` : ''}`,
    template === 'checklist'
      ? '四、检查与记录\n□ 核对作业对象和操作部位。\n□ 核对图样或作业依据。\n□ 填写检查结果、复核人及待处理事项。'
      : '四、检查与记录\n记录本工序的完成情况、复核人及未闭环事项。',
  ].join('\n\n')
}

export function aoAuditOperations(document: AoDocument, mode: AoAuditMode) {
  return mode === 'drawing'
    ? document.operations.filter(operation => operation.kind === '装配' || operation.kind === '检验')
    : document.operations
}

export function auditAoDocument(document: AoDocument, mode: AoAuditMode): AoAudit {
  const operations = aoAuditOperations(document, mode)
  const findings: AoFinding[] = []
  for (const operation of operations) {
    const add = (key: string, severity: AoFinding['severity'], title: string, suggestion: string) => {
      findings.push({ id: `${operation.id}-${key}`, operationId: operation.id, severity, title, suggestion })
    }
    if (!operation.content.trim()) {
      add('missing', '重点', '工序正文为空', '补充操作部位、工艺依据和检查记录，再确认工序。')
      continue
    }
    if (mode === 'drawing') {
      if (!operation.content.includes(document.drawing)) add('drawing', '重点', '正文缺少关联图号', `核对操作依据，将 ${document.drawing} 写入适用工序。`)
      continue
    }
    if (!operation.location.trim() || !operation.content.includes(operation.location.trim()) || operation.content.includes('【待补充操作部位】')) add('location', '重点', '操作部位待补充', '填写具体操作部位并补充到正文。')
    if (!operation.referenceId || !operation.content.includes(operation.referenceId) || operation.content.includes('【待补充工艺依据】')) add('reference', '一般', '工艺依据待核对', '选择适用文件，并确认正文包含该文件编号。')
    if (!operation.confirmed) add('confirm', '一般', '工序尚未确认', '完成正文复核后确认工序。')
  }
  return { mode, at: new Date().toISOString(), checkedCount: operations.length, findings }
}

export function aoDocumentStatus(document: AoDocument) {
  const conformity = aoAuditResult(document, 'conformity')
  const drawing = aoAuditResult(document, 'drawing')
  if (conformity?.findings.length || drawing?.findings.length) return '待修订'
  if (!document.planConfirmed) return '策划中'
  if (!document.operations.every(operation => operation.confirmed)) return '编写中'
  if (conformity) return '审核完成'
  return '待审核'
}

export function aoAuditResult(document: AoDocument, mode: AoAuditMode) {
  return document.audits?.[mode] ?? (document.audit?.mode === mode ? document.audit : undefined)
}

export function makeSampleAoDocuments(): AoDocument[] {
  const fixture: AoDocument = {
    id: 'AO-DEMO-017', title: '检验夹具定位组件装配工艺指令', drawing: 'DEMO-DWG-017', revision: 'A.1',
    updatedAt: '2026-11-27T08:40:00+08:00', planConfirmed: true,
    operations: recommendAoOperations('检验夹具定位组件').map((operation, index) => makeAoOperation(operation.name, operation.kind, `fixture-${index + 1}`)),
  }
  const first = fixture.operations[0]!
  Object.assign(first, { location: '定位组件备料区', referenceId: 'DEMO-WI-04' })
  first.content = generateAoContent(first, fixture)
  first.confirmed = true
  const second = fixture.operations[1]!
  Object.assign(second, { location: '夹具底座及定位板', referenceId: fixture.drawing })
  second.content = generateAoContent(second, fixture)
  const assembly = fixture.operations[2]!
  assembly.content = generateAoContent(assembly, fixture)

  return [fixture, {
    id: 'AO-DEMO-021', title: '演示设备检修盖板装配工艺指令', drawing: 'DEMO-DWG-021', revision: 'A.1',
    updatedAt: '2026-11-26T15:20:00+08:00', planConfirmed: false,
    operations: recommendAoOperations('检修盖板').map((operation, index) => makeAoOperation(operation.name, operation.kind, `cover-${index + 1}`)),
  }]
}
