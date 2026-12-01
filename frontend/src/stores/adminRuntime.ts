import { computed } from 'vue'
import { defineStore } from 'pinia'
import { usePlatformStore } from './platform'
import { useOrganizationAdminStore } from './organizationAdmin'
import { filterUsage, hasMeasuredUsage, isWorkbenchAccess, meteringState, usageCost, useAdminUsageStore } from './adminUsage'

export const useAdminRuntimeStore = defineStore('admin-runtime', () => {
  const platform = usePlatformStore()
  const organization = useOrganizationAdminStore()
  const usage = useAdminUsageStore()
  const records = computed(() => {
    if (!organization.canViewRuns) return []
    const targets = new Set(organization.capabilities.map(capability => capability.id))
    return usage.records.filter(item => targets.has(item.targetId))
  })
  const memberName = (id: string) => platform.users.find(item => item.id === id)?.name ?? '成员已移除'
  const capabilityName = (id?: string) => organization.capabilities.find(item => item.id === id)?.name ?? (id ? '能力已移除' : '未使用模型')
  const inScope = (filters: Parameters<typeof filterUsage>[1], end?: number) => filterUsage(records.value, filters, platform.users, end)
  const totals = (rows: typeof records.value) => ({
    count: rows.length, members: new Set(rows.map(item => item.userId)).size,
    failed: rows.filter(item => item.status === '失败').length,
    accesses: rows.filter(isWorkbenchAccess).length,
    operations: rows.filter(item => item.kind === 'workbench' && !isWorkbenchAccess(item)).length,
    measured: rows.filter(hasMeasuredUsage).length,
    tokens: rows.reduce((total, item) => total + (hasMeasuredUsage(item) ? item.inputTokens + item.outputTokens : 0), 0),
    cost: rows.reduce((total, item) => total + usageCost(item), 0),
    unpriced: rows.filter(item => meteringState(item) === 'unpriced').length,
  })
  return { records, memberName, capabilityName, inScope, totals }
})
