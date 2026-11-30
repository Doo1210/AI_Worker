import { BookOpen, Cable, Cpu, Layers3, LayoutGrid, Network, Plug, Puzzle, Server, Workflow, Wrench, type LucideIcon } from 'lucide-vue-next'
import type { LocationQueryRaw, RouteLocationRaw } from 'vue-router'
import type { AssetKind, AssetType } from '@/assetAccess'
import type { Resource } from '@/stores/platform'

export const resourceTypes = ['模型', '技能', '工具', 'MCP', '知识', '可调用服务'] as const satisfies readonly Resource['type'][]

const resourceIcons = {
  模型: Cpu,
  技能: Layers3,
  MCP: Cable,
  知识: BookOpen,
  工具: Wrench,
  可调用服务: Server,
} satisfies Record<Resource['type'], LucideIcon>

export const resourceTypeItems = resourceTypes.map(type => ({ type, label: type, icon: resourceIcons[type] }))
export const assetNavigationItems = resourceTypeItems.filter(item => item.type !== '可调用服务')
export const assetTypeIcons = new Map<AssetType, LucideIcon>([
  ...resourceTypeItems.map(({ type, icon }) => [type, icon] as const),
  ['工作台', LayoutGrid], ['连接器', Plug], ['能力扩展', Puzzle],
])
export const capabilityExtensionIcons = new Map<string, LucideIcon>([
  ['knowledge', BookOpen], ['ontology', Network], ['workflow', Workflow],
])

export function capabilityExtensionLocation(id: string) {
  return id === 'knowledge' ? resourceLibraryLocation({}, '知识') : { name: 'asset-knowledge-extension', params: { id } }
}

export function resourceTypeFromQuery(query: LocationQueryRaw) {
  return resourceTypes.find(type => type === query.type) ?? resourceTypes[0]
}

export function isAssetDiscovery(query: LocationQueryRaw) {
  return query.tab === 'discover'
}

export type AssetDetailKind = AssetKind | 'ontology' | 'workflow'

export function assetDetailLocation(asset: { kind: AssetDetailKind; id: string; type?: AssetType }, query: LocationQueryRaw): RouteLocationRaw {
  return {
    name: 'asset-detail', params: { kind: asset.kind, id: asset.id },
    query: {
      type: asset.kind === 'resource' ? asset.type : undefined,
      tab: isAssetDiscovery(query) ? 'discover' : undefined,
      q: typeof query.q === 'string' ? query.q : undefined,
    },
  }
}

export function assetDetailListLocation(kind: AssetDetailKind, query: LocationQueryRaw): RouteLocationRaw {
  const listQuery = { tab: isAssetDiscovery(query) ? 'discover' : undefined, q: typeof query.q === 'string' ? query.q : undefined }
  switch (kind) {
    case 'workbench': return { name: 'asset-workbenches', query: listQuery }
    case 'connector': return { name: 'asset-connectors', query: listQuery }
    case 'extension': return { name: 'asset-extensions', query: listQuery }
    case 'ontology':
    case 'workflow': return { name: 'asset-knowledge-extension', params: { id: kind }, query: listQuery }
    default: return resourceLibraryLocation(query, resourceTypeFromQuery(query))
  }
}

export function resourceLibraryLocation(query: LocationQueryRaw, type: Resource['type']) {
  return {
    path: '/work/resources',
    query: {
      type: type === resourceTypes[0] ? undefined : type,
      tab: type === resourceTypeFromQuery(query) && isAssetDiscovery(query) ? 'discover' : undefined,
      q: type === resourceTypeFromQuery(query) && typeof query.q === 'string' ? query.q : undefined,
    },
  }
}
