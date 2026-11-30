import { BookOpen, Cable, Cpu, Layers3, Server, Wrench, type LucideIcon } from 'lucide-vue-next'
import type { LocationQueryRaw } from 'vue-router'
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

export function resourceTypeFromQuery(query: LocationQueryRaw) {
  return resourceTypes.find(type => type === query.type) ?? resourceTypes[0]
}

export function isAssetDiscovery(query: LocationQueryRaw) {
  return query.tab === 'discover'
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
