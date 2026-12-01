import type { LocationQueryRaw } from 'vue-router'
import type { RunKind } from '@/stores/adminUsage'

export const adminRunMenus = {
  assistant: { title: '助理运行', path: '/admin/assistant-runs', route: 'admin-assistant-runs' },
  workbench: { title: '工作台运行', path: '/admin/workbench-runs', route: 'admin-workbench-runs' },
} as const

export const runKinds = ['assistant', 'workbench'] as const

export function adminRunLocation(kind: RunKind, query: LocationQueryRaw = {}) {
  return { name: adminRunMenus[kind].route, query }
}

export function adminRunKind(capabilityType?: string): RunKind | undefined {
  if (capabilityType === '组织助理') return 'assistant'
  if (capabilityType === '工作台') return 'workbench'
}

export function isAdminRunLocation(value: unknown): value is string {
  return typeof value === 'string' && /^\/admin\/(assistant-runs|workbench-runs|activity)(?:\?|$)/.test(value)
}
