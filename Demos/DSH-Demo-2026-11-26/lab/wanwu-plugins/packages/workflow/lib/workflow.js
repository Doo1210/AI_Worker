// 原样迁移自 wanwu-dsh 演示插件 src/workflow.js（2026-09-24，062ef95），业务逻辑未改。
export const WORKFLOW_RUN_TIMEOUT_MS = 5 * 60 * 1000

export async function listWorkflowCatalog(client, { name = '', signal } = {}) {
  const query = new URLSearchParams({ appType: 'workflow', searchType: 'all' })
  if (String(name).trim()) query.set('name', String(name).trim())
  const data = await client.getJSON('/v1/exploration/app/list?' + query, signal)
  if (!data || !Object.hasOwn(data, 'list')) throw new Error('万悟工作流目录缺少 list')
  const entries = data.list ?? []
  if (!Array.isArray(entries)) throw new Error('万悟工作流目录的 list 格式错误')
  const seen = new Set()
  return entries.flatMap((item) => {
    const id = item?.appId
    if (item?.appType !== 'workflow' || !item.publishType || typeof id !== 'string' || !id || seen.has(id)) return []
    seen.add(id)
    return [{
      id,
      name: item.name || id,
      description: item.desc || '',
      version: item.version || '',
      publishType: item.publishType,
      updatedAt: item.updatedAt || ''
    }]
  })
}

export async function getWorkflowInput(client, { workflowId, signal }) {
  if (typeof workflowId !== 'string' || !workflowId.trim()) throw new Error('workflowId 不能为空')
  const workflow = (await listWorkflowCatalog(client, { signal })).find((item) => item.id === workflowId)
  if (!workflow) throw new Error('工作流未发布或不在当前用户可见目录中')
  return readPublishedInput(client, workflow, signal)
}

async function readPublishedInput(client, workflow, signal) {
  const query = new URLSearchParams({ workflow_id: workflow.id })
  // BFF treats an omitted version as the latest published snapshot (qType=2).
  const bytes = await client.getBytes(`/v1/appspace/workflow/export?${query}`, signal)
  let exported, canvas
  try {
    exported = JSON.parse(bytes.toString('utf8'))
    canvas = typeof exported.schema === 'string' ? JSON.parse(exported.schema) : exported.schema
  } catch { throw new Error('万悟发布版工作流导出不是有效的 JSON schema') }
  if (exported.code !== undefined && exported.code !== 0) throw new Error(`万悟工作流导出失败：${exported.msg || exported.code}`)
  const start = canvas?.nodes?.find((node) => String(node.type) === '1' || String(node.id) === '100001')
  if (!start || !Array.isArray(start.data?.outputs)) throw new Error('万悟工作流导出缺少开始节点参数定义')
  const fields = start.data.outputs.filter((item) => typeof item?.name === 'string' && item.name).map((item) => ({
    name: item.name, type: item.type || 'string', required: Boolean(item.required),
    description: item.description || '',
    ...(item.defaultValue === undefined ? {} : { defaultValue: item.defaultValue }),
    ...(item.schema === undefined ? {} : { schema: item.schema })
  }))
  return { workflow, fields }
}

export function validateWorkflowInput(input, fields) {
  for (const field of fields) {
    if (field.required && (input[field.name] === undefined || input[field.name] === null || input[field.name] === '')) {
      throw new Error(`工作流缺少必填输入 ${field.name}`)
    }
    const value = input[field.name]
    if (value === undefined || value === null) continue
    const valid = field.type === 'integer' ? Number.isInteger(value)
      : ['float', 'number'].includes(field.type) ? typeof value === 'number' && Number.isFinite(value)
        : field.type === 'boolean' ? typeof value === 'boolean'
          : field.type === 'object' ? typeof value === 'object' && !Array.isArray(value)
            : field.type === 'list' ? Array.isArray(value)
              : field.type === 'string' ? typeof value === 'string' : true
    if (!valid) throw new Error(`工作流输入 ${field.name} 类型应为 ${field.type}`)
  }
}

export async function runWorkflow(client, { workflowId, input = {}, signal, inputFields }) {
  if (typeof workflowId !== 'string' || !workflowId.trim()) throw new Error('workflowId 不能为空')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('input 必须是 JSON 对象')
  if (JSON.stringify(input).length > 256 * 1024) throw new Error('input 超过 256 KiB')
  const workflow = (await listWorkflowCatalog(client, { signal })).find((item) => item.id === workflowId)
  if (!workflow) throw new Error('工作流未发布或不在当前用户可见目录中')
  let fields = inputFields
  if (!fields && typeof client.getBytes === 'function') {
    try { fields = (await readPublishedInput(client, workflow, signal)).fields }
    catch (error) { if (signal?.aborted) throw error }
  }
  if (fields) validateWorkflowInput(input, fields)
  const data = await client.postJSON('/v1/workflow/run', {
    workflow_id: workflow.id,
    input
  }, signal, WORKFLOW_RUN_TIMEOUT_MS)
  if (!data || typeof data !== 'object' || typeof data.output !== 'string') {
    throw new Error('万悟工作流未返回 End 节点输出')
  }
  if ([3, 4].includes(data.nodeStatus) || data.errorInfo) throw new Error(`万悟工作流执行失败：${data.errorInfo || `节点状态 ${data.nodeStatus}`}`)
  let output = data.output
  try { output = JSON.parse(output) } catch {}
  return {
    workflow: { id: workflow.id, name: workflow.name, version: workflow.version },
    inputValidation: fields ? 'validated' : 'unavailable',
    status: data.nodeStatus === 2 ? 'succeeded' : 'completed',
    output,
    nodeStatus: data.nodeStatus,
    nodeId: data.nodeId || '',
    nodeName: data.NodeName || data.nodeName || '',
    errorInfo: data.errorInfo || ''
  }
}
