// 原样迁移自 wanwu-dsh 演示插件 src/knowledge.js（2026-09-24，062ef95），业务逻辑未改。
const CATEGORY_NAMES = { 0: '文档知识库', 1: '问答库', 2: '多模态知识库' }

export async function listKnowledgeCatalog(client, { name = '', signal } = {}) {
  const data = await client.postJSON('/v1/knowledge/select', {
    name: String(name).trim(),
    category: -1,
    external: -1
  }, signal)
  if (!Array.isArray(data?.knowledgeList)) throw new Error('万悟知识库目录缺少 knowledgeList')
  const seen = new Set()
  return data.knowledgeList.flatMap((entry) => {
    const id = entry?.knowledgeId
    if (typeof id !== 'string' || !id || seen.has(id)) return []
    seen.add(id)
    return [{
      id,
      name: entry.name || id,
      category: entry.category,
      categoryName: CATEGORY_NAMES[entry.category] || '其他知识库',
      external: entry.external === 1,
      orgName: entry.orgName || '',
      description: entry.description || '',
      docCount: Number.isFinite(entry.docCount) ? entry.docCount : 0,
      searchable: Object.hasOwn(CATEGORY_NAMES, entry.category)
    }]
  })
}

export async function searchKnowledge(client, {
  knowledgeId, knowledgeIds, question, topK = 5, matchType = 'mix', threshold = 0.4,
  semanticsPriority = 0.2, keywordPriority = 0.8, rerankModelId = '', useGraph = false,
  termWeight, signal
}) {
  const ids = knowledgeIds === undefined ? [knowledgeId] : knowledgeIds
  if (!Array.isArray(ids) || !ids.length || ids.length > 10 || ids.some((id) => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) {
    throw new Error('knowledgeIds 必须包含 1 到 10 个不重复的知识库 ID')
  }
  if (typeof question !== 'string' || !question.trim()) throw new Error('question 不能为空')
  if (!Number.isInteger(topK) || topK < 1 || topK > 20) throw new Error('topK 必须是 1 到 20 的整数')
  if (!['mix', 'vector', 'text'].includes(matchType)) throw new Error('matchType 必须为 mix、vector 或 text')
  for (const [name, value] of Object.entries({ threshold, semanticsPriority, keywordPriority })) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} 必须在 0 到 1 之间`)
  }
  if (termWeight !== undefined && (typeof termWeight !== 'number' || !Number.isFinite(termWeight) || termWeight < 0)) {
    throw new Error('termWeight 必须是非负有限数')
  }
  if (matchType === 'mix' && Math.abs(semanticsPriority + keywordPriority - 1) > 0.000001) {
    throw new Error('semanticsPriority 与 keywordPriority 之和必须为 1')
  }
  if (typeof rerankModelId !== 'string' || typeof useGraph !== 'boolean') throw new Error('检索参数格式错误')
  const catalog = await listKnowledgeCatalog(client, { signal })
  const selected = ids.map((id) => catalog.find((item) => item.id === id))
  if (selected.some((item) => !item)) throw new Error('该知识库不在当前用户可见目录中')
  if (selected.some((item) => !item.searchable)) throw new Error('该类型知识库暂不支持检索')
  if (selected.some((item) => (item.category === 1) !== (selected[0].category === 1))) throw new Error('问答库与文档库需要分别检索')
  const path = selected[0].category === 1 ? '/v1/knowledge/qa/hit' : '/v1/knowledge/hit'
  const params = {
    matchType, priorityMatch: matchType === 'mix' ? 1 : 0,
    semanticsPriority, keywordPriority, topK, threshold
  }
  if (rerankModelId) params.rerankModelId = rerankModelId
  if (useGraph && path === '/v1/knowledge/hit') params.useGraph = true
  if (termWeight !== undefined) { params.termWeight = termWeight; params.termWeightEnable = true }
  const data = await client.postJSON(path, {
    knowledgeList: selected.map((item) => ({ id: item.id, name: item.name, category: item.category, external: item.external ? 1 : 0 })),
    knowledgeMatchParams: params,
    question: question.trim()
  }, signal)
  if (!Array.isArray(data?.searchList)) throw new Error('万悟知识库检索响应缺少 searchList')
  return {
    knowledge: { id: selected[0].id, name: selected[0].name, category: selected[0].categoryName },
    knowledgeSources: selected.map(({ id, name, categoryName }) => ({ id, name, category: categoryName })),
    matchParams: params,
    question: question.trim(),
    results: data.searchList.map((hit, index) => {
      const metadata = hit.metaData && typeof hit.metaData === 'object' && !Array.isArray(hit.metaData) ? hit.metaData : {}
      const sourceId = hit.knowledgeId || metadata.knowledge_id
      const sourceName = hit.knowledgeName || hit.qaBase
      const byId = selected.find((item) => item.id === sourceId)
      const byName = selected.filter((item) => sourceName && item.name === sourceName)
      const hitKnowledge = byId || (byName.length === 1 ? byName[0] : selected.length === 1 ? selected[0] : null)
      const result = {
        citation: '[' + (index + 1) + ']',
        title: hit.title || '',
        contentType: hit.contentType || '',
        source: {
          knowledgeId: hitKnowledge?.id || '', knowledgeName: sourceName || hitKnowledge?.name || '',
          fileName: metadata.file_name || '', pageNum: metadata.page_num ?? null,
          docId: metadata.doc_id || '', chunkId: metadata.chunk_id || ''
        }
      }
      if (selected[0].category === 1) {
        result.question = hit.question || ''
        result.answer = hit.answer || ''
        result.qaPairId = hit.qaPairId || ''
        result.qaId = hit.qaId || ''
      } else {
        result.snippet = hit.snippet || ''
        result.knowledgeName = sourceName || hitKnowledge?.name || ''
        result.fileName = result.source.fileName
        result.pageNum = result.source.pageNum
        result.children = Array.isArray(hit.childContentList) ? hit.childContentList.map((child) => ({
          snippet: child.childSnippet || '', score: Number.isFinite(child.score) ? child.score : null
        })) : []
      }
      const score = Number.isFinite(hit.score) ? hit.score : data.score?.[index]
      if (Number.isFinite(score)) result.score = score
      return result
    })
  }
}
