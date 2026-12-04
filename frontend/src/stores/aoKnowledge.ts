import { aoReferences, type AoDocument, type AoOperation, type AoReference } from './aoWorkbench'
import type { ComposerModel } from './platform'

export const aoKnowledgeModes = { quick: '快速问答', reasoning: '智能推理', wiki: '维基问答' } as const
export type AoKnowledgeMode = keyof typeof aoKnowledgeModes

export interface AoKnowledgeAnswer {
  text: string
  checks: string[]
  source?: AoReference
  context?: string
}

export interface AoKnowledgeTurn extends AoKnowledgeAnswer {
  id: string
  question: string
  mode: AoKnowledgeMode
  model?: ComposerModel
}

export interface AoKnowledgeConversation {
  id: string
  title: string
  turns: AoKnowledgeTurn[]
  modelId?: string
}

export const aoKnowledgePrompts = [
  ['AO 工序正文应包含哪些内容？', '图样升版后需要复核什么？', '装配检验记录需要哪些字段？', '符合性审核和规范性审核有什么区别？', '怎样核对零件标识和装配位置？', '工序的检查结果和复核人怎么记录？'],
  ['编制作业前要核对哪些资料？', '怎么在正文里引用关联图号？', '发现装配异常后如何记录？', '工序还缺操作部位时怎么处理？', '修订工序后要重新做哪些审核？', '检验交接时需要留存哪些信息？'],
]

const auditGuide: AoReference = {
  id: 'DEMO-AO-01', kind: '审核指南', title: 'AO 工艺指令复核要点', section: '第 3 节 · 审核范围',
  excerpt: '符合性审核逐道核对正文、操作部位、工艺依据和确认状态。规范性审核按关联图号查看适用的装配与检验工序，核对正文是否引用指定图样。修订后应重新运行相应审核。',
}

export function aoKnowledgeSources(drawing?: string) {
  return [...aoReferences(drawing || 'DEMO-DWG-017').filter(item => item.id !== auditGuide.id), auditGuide]
}

const topics = [
  {
    id: auditGuide.id, match: /审核|符合性|规范性|复核要点/,
    answer: '符合性审核逐道核对正文、操作部位、工艺依据和确认状态。规范性审核以关联图号为目标，核对适用的装配与检验工序是否在正文中引用该图号。',
    checks: ['先确定是要检查整份 AO，还是核对指定图号。', '从审核问题定位对应工序，补齐正文后重新检查。'],
  },
  {
    id: 'DEMO-QC-02', match: /检验|质检|检查记录|异常|交接/,
    answer: '装配检验记录包括工序号、图样版本、检查项、结果、异常说明和确认人。若有异常，先登记差异及关联工序，再转交复核。',
    checks: ['将检查项与实际记录逐项对应。', '保留异常说明、处理结果和复核人。'],
  },
  {
    id: 'drawing', match: /图样|图纸|图号|升版|装配位置|零件标识/,
    answer: '先核对工程图号和版次，再查看变更涉及的零件标识与装配位置。更新适用工序的引用，并复核相关检验记录。',
    checks: ['记录变更前后的图样版本。', '在受影响的装配或检验工序中核对图号与操作部位。'],
  },
  {
    id: 'DEMO-WI-04', match: /工序|正文|作业|编写|编制|模板|依据|资料|操作部位/,
    answer: '工序正文包括作业对象、工艺依据、作业要求、检查与记录四部分。编写时先核对操作部位和参考文件，待补内容应明确标记。',
    checks: ['对照 AO 和图样确认作业对象与操作部位。', '写明采用的文件编号或版本，再核对正文和检验记录。'],
  },
]

export function answerAoKnowledge(
  question: string,
  options: { mode: AoKnowledgeMode; sources: AoReference[]; document?: AoDocument; operation?: AoOperation; previous?: AoKnowledgeTurn },
): AoKnowledgeAnswer {
  const { mode, sources, document, operation, previous } = options
  if (document && /进度|还缺哪|还有几|待确认|当前工序/.test(question)) {
    const pending = document.operations.filter(item => !item.confirmed)
    return {
      context: document.id,
      text: `${document.id} 共 ${document.operations.length} 道工序，${pending.length} 道待确认。${operation ? `当前选中「${operation.name}」，${operation.confirmed ? '已确认。' : '待确认。'}` : ''}`,
      checks: pending.length ? [`待确认工序：${pending.map(item => item.name).join('、')}。`] : [],
    }
  }
  const sourceFor = (id: string) => sources.find(item => id === 'drawing' ? item.kind === '工程图样' : item.id === id)
  const followUp = /详细|继续|展开|具体说|还有吗|举个例/.test(question)
  const topic = topics.find(item => item.match.test(question))
    ?? (followUp && previous?.source ? topics.find(item => sourceFor(item.id)?.id === previous.source?.id) : undefined)
  const source = topic && sourceFor(topic.id)
  if (!source || !topic) {
    return { text: '当前检索范围没有匹配的资料。可以调整知识库范围，或用工序名称、图号和审核方式提问。', checks: [], context: document?.id }
  }
  return {
    text: mode === 'wiki' ? source.excerpt : topic.answer,
    checks: mode === 'reasoning' || followUp ? topic.checks : [],
    source,
    context: document?.id,
  }
}
