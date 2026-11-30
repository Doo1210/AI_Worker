import type { Resource } from '@/stores/platform'

export type ConnectorType = '业务系统' | '业务 API' | '企业消息'

interface ConnectorCatalogEntry {
  id: string
  type: ConnectorType
  name: string
  description: string
  connectionId?: string
}

interface ConnectorExample extends ConnectorCatalogEntry {
  connectionId: string
  connectionName: string
  endpoint: string
  sampleVersion: number
  preapproved?: boolean
}

export const discoveryConnectorExamples: readonly ConnectorExample[] = [
  {
    id: 'demo-connector-erp-material', type: '业务系统', name: 'ERP 物料连接器',
    description: '对接物料主数据，按物料编码查询规格、单位和停用状态。',
    connectionId: 'connection-demo-erp-material', connectionName: 'ERP 物料系统（演示）', endpoint: 'https://erp-material.example.com/api', sampleVersion: 1,
  },
  {
    id: 'demo-connector-quality-results', type: '业务 API', name: '质检结果 API 连接器',
    description: '按批次查询检验结论、异常项目和复核进度。',
    connectionId: 'connection-demo-quality-results', connectionName: '质检结果接口（演示）', endpoint: 'https://quality-results.example.com/api', sampleVersion: 1,
  },
  {
    id: 'demo-connector-project-notifications', type: '企业消息', name: '项目通知连接器',
    description: '对接项目消息渠道，按授权接收里程碑和交付提醒。',
    connectionId: 'connection-demo-project-notifications', connectionName: '项目通知渠道（演示）', endpoint: 'https://project-notifications.example.com/api', sampleVersion: 1,
  },
  {
    id: 'demo-connector-supplier-directory', type: '业务系统', name: '供应商档案连接器',
    description: '查询供应商档案、合作类别及资质有效期，用于采购复核。',
    connectionId: 'connection-demo-supplier-directory', connectionName: '供应商档案系统（演示）', endpoint: 'https://supplier-directory.example.com/api', sampleVersion: 2, preapproved: true,
  },
  {
    id: 'demo-connector-material-lookup', type: '业务 API', name: '物料编码查询连接器',
    description: '通过编码查询规格、计量单位和替代物料。',
    connectionId: 'connection-demo-material-lookup', connectionName: '物料编码查询接口（演示）', endpoint: 'https://material-lookup.example.com/api', sampleVersion: 2, preapproved: true,
  },
  {
    id: 'demo-connector-department-bulletins', type: '企业消息', name: '部门公告连接器',
    description: '查看本部门已发布的通知和公告。',
    connectionId: 'connection-demo-department-bulletins', connectionName: '部门公告渠道（演示）', endpoint: 'https://department-bulletins.example.com/api', sampleVersion: 2, preapproved: true,
  },
  {
    id: 'demo-connector-contract-archive', type: '业务系统', name: '合同档案连接器',
    description: '按合同编号查询归档状态、版本和签署日期。',
    connectionId: 'connection-demo-contract-archive', connectionName: '合同档案系统（演示）', endpoint: 'https://contract-archive.example.com/api', sampleVersion: 2,
  },
  {
    id: 'demo-connector-production-progress', type: '业务 API', name: '生产进度 API 连接器',
    description: '按生产批次查询工序进展、计划完成日期和延误记录。',
    connectionId: 'connection-demo-production-progress', connectionName: '生产进度接口（演示）', endpoint: 'https://production-progress.example.com/api', sampleVersion: 2,
  },
  {
    id: 'demo-connector-ticket-alerts', type: '企业消息', name: '工单通知连接器',
    description: '接收服务工单的派发、待复核和结案提醒。',
    connectionId: 'connection-demo-ticket-alerts', connectionName: '工单通知渠道（演示）', endpoint: 'https://ticket-alerts.example.com/api', sampleVersion: 2,
  },
]

export const connectorCatalog: readonly ConnectorCatalogEntry[] = [
  { id: '业务系统', type: '业务系统', name: '业务系统连接器', description: '接入 PLM、ERP 和项目系统，按业务权限查询图纸、单据及项目状态。' },
  { id: '业务 API', type: '业务 API', name: '业务 API 连接器', description: '接入企业业务接口，为助理或工作台提供查询、校验及获授权的写回操作。' },
  { id: '企业消息', type: '企业消息', name: '企业消息连接器', description: '接入企业消息渠道，用于发送业务通知或接收获授权的消息事件。' },
  ...discoveryConnectorExamples.map(({ id, type, name, description, connectionId }) => ({ id, type, name, description, connectionId })),
]

export type AssetType = Resource['type'] | '工作台' | '连接器' | '能力扩展'
export type AssetKind = 'resource' | 'workbench' | 'connector' | 'extension'

export const assetUsageGuidance: Record<AssetType, string> = {
  模型: '在助理配置中选择模型，供会话理解与内容生成使用。',
  技能: '在助理配置中绑定技能，助理可按该技能的指令处理对应任务。',
  工具: '在助理配置中绑定工具，用于查询、计算或处理任务所需的数据。',
  MCP: '在助理配置中选择 MCP 服务，使用所需的工具和数据能力。',
  知识: '在助理配置中绑定知识库，用于查找业务资料并在回答时引用。',
  可调用服务: '在助理配置中选择服务，用于执行服务支持的业务操作。',
  工作台: '可从资产库的「我的」或工作区侧栏打开，并在同一入口继续处理业务。',
  连接器: '开通后可在「我的」查看接入方式和当前账号可见的连接状态。',
  能力扩展: '开通后可从资产库侧栏或「能力扩展 → 我的」打开对应目录。',
}

export interface DiscoverableAsset {
  id: string
  kind: AssetKind
  type: AssetType
  name: string
  description: string
}

export const capabilityExtensionCatalog = [
  { id: 'knowledge', kind: 'extension', type: '能力扩展', name: '知识引擎', description: '集中浏览和维护可用的知识库，为助理提供可引用的资料。' },
  { id: 'ontology', kind: 'extension', type: '能力扩展', name: '本体引擎', directoryName: '本体', description: '用实体、属性与关系组织业务知识，统一对象之间的关联。' },
  { id: 'workflow', kind: 'extension', type: '能力扩展', name: '工作流', directoryName: '工作流', description: '将资料处理、审核和发布组织成可重复的流程。' },
] as const satisfies readonly (DiscoverableAsset & { directoryName?: string })[]

export const capabilityExtensionDirectories = capabilityExtensionCatalog.filter(item => 'directoryName' in item)

export const assetRequestStatus = { pending: '审核中', approved: '已通过', rejected: '未通过' } as const

export interface AssetAccessRequest {
  id: string
  asset: Omit<DiscoverableAsset, 'description'>
  memberId: string
  purpose: string
  submittedAt: string
  status: keyof typeof assetRequestStatus
  reviewedAt?: string
  reviewerId?: string
  note?: string
}

export const defaultWorkbenchIds = new Set(['workbench-coding', 'workbench-eid', 'workbench-ao'])
export const demoWorkbenchIds = new Set([
  'workbench-design', 'workbench-cost', 'workbench-tender', 'workbench-trade', 'workbench-design-studio', 'workbench-project',
])

export function isDemoWorkbench(asset: Pick<DiscoverableAsset, 'kind' | 'id'>) {
  return asset.kind === 'workbench' && demoWorkbenchIds.has(asset.id)
}

export function isDemoAsset(asset: Pick<DiscoverableAsset, 'kind' | 'id'>) {
  return asset.kind === 'extension' || isDemoWorkbench(asset)
}

const sampleDiscoverableAssets = new Set([
  'model-deepseek', 'skill-summary', 'tool-sheet', 'mcp-files', 'knowledge-design',
  ...defaultWorkbenchIds, ...demoWorkbenchIds,
])

export function isAssetDiscoverable(asset: { id: string; discoverable?: boolean }) {
  return asset.discoverable ?? sampleDiscoverableAssets.has(asset.id)
}
