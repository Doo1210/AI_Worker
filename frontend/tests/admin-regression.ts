import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { capabilityExtensionCatalog, demoWorkbenchIds } from '@/assetAccess'
import { usePlatformStore } from '@/stores/platform'
import { capabilityResponsibilities, useOrganizationAdminStore } from '@/stores/organizationAdmin'
import { activeCapabilityVersion, activeConfiguration } from '@/stores/organizationAdminData'
import { useAdminRuntimeStore } from '@/stores/adminRuntime'
import { useAdminOverviewStore } from '@/stores/adminOverview'
import { hasMeasuredUsage, isWorkbenchAccess, meteringState, useAdminUsageStore, type AdminUsageRecord } from '@/stores/adminUsage'
import { adminRunMenus, runKinds } from '@/adminRunRoutes'
import { adminCapabilityLink } from '@/adminCatalogs'
import { assistantCatalogSampleIds } from '@/stores/assistantCatalogSample'
import { capabilityNodes, dependencyIssues } from '@/adminDependencies'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { makeAssetDiscoverySamples } from '@/stores/assetDiscoverySample'
import { AO_WORKBENCH_ID } from '@/stores/workbenchScenarios'

const storage = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } })
setActivePinia(createPinia())
const platform = usePlatformStore()
const admin = useOrganizationAdminStore()
const runtime = useAdminRuntimeStore()
const overview = useAdminOverviewStore()
const modelConnection = 'connection-model-deepseek'
const get = (id: string) => admin.capabilities.find(item => item.id === id)!

assert.equal(adminCapabilityLink(get('assistant-org-et-design')).name, 'admin-assistants')
assert.equal(adminCapabilityLink(get(AO_WORKBENCH_ID)).name, 'admin-workbenches')
const sampleAssistants = admin.capabilities.filter(item => assistantCatalogSampleIds.has(item.id))
assert.equal(sampleAssistants.length, 12)
assert(sampleAssistants.every(item => item.type === '组织助理'))
assert(sampleAssistants.some(item => item.enabled && item.ready && item.memberIds.length))
assert(sampleAssistants.some(item => item.enabled && !item.ready && item.issues.some(issue => issue.includes('待检测'))))
assert(sampleAssistants.some(item => !item.enabled && item.availableVersions.length))
assert(sampleAssistants.some(item => !item.availableVersions.length))
assert.equal(get('sample-assistant-project-delivery').pairedId, 'demo-workbench-delivery-checklist')
assert.equal(get('demo-workbench-ticket-review').pairedId, 'sample-assistant-service-review')
const catalogRuns = runtime.records.filter(item => item.id.startsWith('run-catalog-'))
assert.equal(catalogRuns.length, 94)
assert(catalogRuns.every(item => get(item.targetId).memberIds.includes(item.userId)))
const configs = platform.assistants.filter(item => assistantCatalogSampleIds.has(item.id)).map(item => activeConfiguration(item))
assert.equal(new Set(configs.map(item => item.instructions)).size, 12)
assert(configs.every(item => item.instructions.includes('工作步骤') && item.resourceIds.every(id => get(id))))
const deliveryConfig = configs.find(item => item.id === 'sample-assistant-project-delivery')!
assert.deepEqual(new Set(deliveryConfig.resourceIds.map(id => get(id).type)), new Set(['模型', '技能', '工具', '知识']))
const bilingualConfig = configs.find(item => item.id === 'sample-assistant-bilingual-reply')!
assert.deepEqual(bilingualConfig.resourceIds.map(id => get(id).type), ['模型', '技能'])
assert(catalogRuns.every(item => configs.find(config => config.id === item.targetId)?.resourceIds.includes(item.modelId ?? '')))

assert(admin.testConnection(modelConnection, true))
assert(!get('assistant-org-documents').ready, 'A failed model connection must invalidate its assistant dependents')
assert(platform.visibleResources.find(item => item.id === 'model-deepseek')?.status === '未连接')
const issues = overview.snapshot('7d', '').details.issues
assert(issues.some(item => item.id === modelConnection && item.related?.some(capability => capability.id === 'assistant-org-documents')))
assert(!issues.some(item => item.id === 'assistant-org-documents'), 'Affected assistants must not be counted again as independent incidents')
assert(admin.testConnection(modelConnection))
assert(get('assistant-org-documents').ready, 'Restoring the same connection must clear transitive dependency issues')

assert(admin.checkPlugin('plugin-documents', true))
assert(!get('skill-summary').ready && !get('assistant-org-documents').ready, 'Plugin failures must propagate through resource dependencies')
assert(admin.checkPlugin('plugin-documents'))
assert(admin.setPluginEnabled('plugin-workbenches', false))
assert(!platform.visibleWorkbenches.some(item => item.id === 'workbench-design'))
assert(admin.setPluginEnabled('plugin-workbenches', true))
assert(!get('workbench-design').ready, 'Re-enabling a plugin requires a load check')
assert(admin.checkPlugin('plugin-workbenches'))

const connection = admin.connections.find(item => item.id === modelConnection)!
const base = { name: connection.name, type: connection.type, endpoint: connection.endpoint }
assert(admin.saveConnection({ ...base, credentialMode: 'organization' }, modelConnection))
assert(admin.testConnection(modelConnection) && connection.status === '异常', 'Missing shared credentials cannot pass detection')
const fake = 'FAKE-ONLY-DO-NOT-PERSIST'
assert(admin.saveConnection({ ...base, credentialMode: 'organization', credentialValue: fake }, modelConnection))
await nextTick()
assert(!JSON.stringify(connection).includes(fake) && ![...storage.values()].some(value => value.includes(fake)), 'Credential input must never be persisted')
const reference = connection.credentialRef
assert(admin.saveConnection({ ...base, credentialMode: 'organization', credentialValue: '' }, modelConnection))
assert.equal(connection.credentialRef, reference, 'An empty credential field must preserve the saved reference')
assert(admin.saveConnection({ ...base, credentialMode: 'member', credentialMemberId: 'lin', credentialValue: 'fake-member' }, modelConnection))
assert(admin.testConnection(modelConnection))
assert(!admin.capabilityIssues('assistant-org-documents', 'lin').length)
assert(admin.capabilityIssues('assistant-org-documents', 'zhou').some(item => item.includes('本人凭据')), 'One member credential cannot authorize a different member')
assert(admin.saveConnection({ ...base, credentialMode: 'environment' }, modelConnection))
assert(admin.testConnection(modelConnection))

const options = { managementDepartmentIds: [], assignableCapabilityIds: [] }
assert(admin.assignRoles(['zhou'], ['role-office'], options))
const before = admin.directCapabilityIds('zhou')
assert(admin.setMembersCapabilities([{ memberId: 'zhou', capabilityIds: before.filter(id => id !== 'skill-summary') }]))
assert(get('skill-summary').memberIds.includes('zhou'), 'Revoking a direct grant must preserve a business-role grant')
assert(admin.previewRoleGrants('zhou', ['role-member'], []).removed.includes('文档总结'))
const grantsBeforeInvalidSave = [...get('skill-summary').memberIds]
assert(!admin.setCapabilityPersonnel('skill-summary', { memberIds: [], maintainerId: 'missing-member', configuratorIds: [], publisherIds: [], includePair: false }))
assert.deepEqual(get('skill-summary').memberIds, grantsBeforeInvalidSave, 'Invalid personnel settings must not partially revoke existing grants')
assert(admin.setCapabilityPersonnel('skill-summary', { memberIds: platform.users.filter(member => admin.directCapabilityIds(member.id).includes('skill-summary')).map(member => member.id), maintainerId: 'lin', configuratorIds: [], publisherIds: ['lin'], includePair: false }))
assert(get('skill-summary').memberIds.includes('zhou'), 'Combined personnel saves must preserve business-role grants')
assert(admin.setRoleEnabled('role-office', false))
assert(!get('skill-summary').memberIds.includes('zhou'))
assert(admin.setRoleEnabled('role-office', true))
assert(get('skill-summary').memberIds.includes('zhou'))

assert(admin.assignRoles(['zhou'], ['role-operator'], options))
platform.setCurrentUser('zhou')
assert(admin.canViewRuns && !admin.canManagePlatform && !admin.isAdmin)
assert(admin.canVisitAdmin('admin-activity') && !admin.canVisitAdmin('admin-roles') && !admin.canVisitAdmin('admin-connections'))
assert(runKinds.every(kind => admin.canVisitAdmin(adminRunMenus[kind].route)))
assert(admin.canVisitAdmin('admin-assistants') && admin.canVisitAdmin('admin-workbenches'))
assert(!admin.testConnection(modelConnection) && !admin.setCapabilityEnabled('assistant-org-documents', false))
assert(!admin.saveRole({ name: 'unauthorized', description: '', kind: 'business', capabilityIds: [] }))
platform.setCurrentUser('lin')
assert(admin.assignRoles(['zhou'], ['role-platform-operator'], options))
platform.setCurrentUser('zhou')
assert(admin.canManagePlatform && !admin.canViewRuns)
assert(admin.canVisitAdmin('admin-assistants') && admin.canVisitAdmin('admin-workbenches'))
assert(runKinds.every(kind => !admin.canVisitAdmin(adminRunMenus[kind].route)) && runtime.records.length === 0)
assert(admin.canVisitAdmin('admin-plugins') && !admin.canVisitAdmin('admin-members'))
assert(!admin.setMembersCapabilities([{ memberId: 'song', capabilityIds: [] }]))
assert(!admin.visibleChanges.some(item => ['member', 'role'].includes(item.targetType ?? '')))
platform.setCurrentUser('lin')

// Persisted member maintenance fields must not grant workbench administration.
const workbench = platform.workbenches.find(item => item.id === 'workbench-design')!
workbench.maintainerId = 'zhou'
workbench.publisherIds = ['zhou']
assert.equal(get(workbench.id).maintainerId, undefined)
assert.deepEqual(get(workbench.id).publisherIds, [])
assert.equal(capabilityResponsibilities(get(workbench.id), 'zhou'), '')
assert(!admin.setCapabilityMaintainer(workbench.id, 'zhou'))
assert(!admin.setCapabilityPublishers(workbench.id, ['zhou']))
assert(!admin.setCapabilityPersonnel(workbench.id, { memberIds: [], maintainerId: 'zhou', configuratorIds: [], publisherIds: ['zhou'], includePair: false }))
const storedName = workbench.name
const storedVersions = [...get(workbench.id).availableVersions]
platform.setCurrentUser('zhou')
assert(!admin.canConfigureCapability(workbench.id) && !admin.canPublishCapability(workbench.id))
assert(!admin.saveWorkbenchConfiguration(workbench.id, { name: 'unauthorized', description: '', dependencyIds: [] }))
assert(!admin.publishCapability(workbench.id))
assert.equal(workbench.name, storedName)
assert.deepEqual(get(workbench.id).availableVersions, storedVersions)
platform.setCurrentUser('lin')
assert(admin.assignRoles(['zhou'], ['role-member'], options))
platform.setCurrentUser('zhou')
assert(!admin.canOpenAdmin && !admin.canConfigureCapability(workbench.id) && !admin.canPublishCapability(workbench.id))
platform.setCurrentUser('lin')

assert(admin.canConfigureCapability(workbench.id) && !admin.canPublishCapability(workbench.id))
assert(admin.saveWorkbenchConfiguration(workbench.id, { name: '已保存的新名称', description: '立即生效的用途说明', dependencyIds: ['model-deepseek'] }))
assert.equal(get(workbench.id).name, '已保存的新名称', 'Saving workbench settings must take effect immediately')
assert.equal(platform.visibleWorkbenches.find(item => item.id === workbench.id)?.description, '立即生效的用途说明')
assert.deepEqual(capabilityNodes(platform).find(item => item.id === workbench.id)?.dependencies, ['model-deepseek'])
assert.deepEqual(get(workbench.id).availableVersions, [], 'Workbenches must not have configuration versions')
assert(!admin.publishCapability(workbench.id) && !admin.setCapabilityVersion(workbench.id, '1.0.0'))
assert(admin.testConnection(modelConnection, true))
assert(!get(workbench.id).ready, 'Saved dependencies must immediately affect workbench readiness')
assert(!admin.saveWorkbenchConfiguration(workbench.id, { name: '失败不应覆盖', description: '失败不应覆盖', dependencyIds: ['model-deepseek', 'mcp-files'] }))
assert.equal(workbench.name, '已保存的新名称', 'Invalid dependency changes must not partially update settings')
assert.deepEqual(workbench.dependencyIds, ['model-deepseek'])
assert(admin.testConnection(modelConnection))
assert(get(workbench.id).ready)
assert(admin.setCapabilityEnabled(workbench.id, false) && admin.setCapabilityEnabled(workbench.id, true))
assert.equal(workbench.activeVersion, undefined, 'Enabling a workbench must not create a configuration version')
const plugin = admin.plugins.find(item => item.id === 'plugin-workbenches')!
assert(admin.setPluginVersion(plugin.id, '1.1.0'))
assert.equal(workbench.name, '已保存的新名称', 'Plugin upgrades must preserve administrator settings')
assert(admin.checkPlugin(plugin.id))
assert(admin.setPluginVersion(plugin.id, '1.0.0') && admin.checkPlugin(plugin.id))

const snapshot = overview.snapshot('7d', '')
const scoped = runtime.inScope({ period: '7d' })
assert.equal(Number(snapshot.metrics.find(item => item.id === 'assistant')!.value.replaceAll(',', '')), scoped.filter(item => item.kind === 'assistant').length)
assert.equal(Number(snapshot.metrics.find(item => item.id === 'workbench')!.value.replaceAll(',', '')), scoped.filter(item => item.kind === 'workbench').length)
assert.equal(snapshot.runs.length, scoped.length, 'Overview and run details must use the same ledger')
assert.equal(runtime.records.filter(item => item.id.startsWith('run-v2-')).length, 900)
assert.equal(new Set(scoped.map(item => item.id)).size, scoped.length)
const workbenchActivity = runtime.inScope({ period: '7d', kind: 'workbench' })
const accesses = runtime.inScope({ period: '7d', kind: 'workbench', operation: 'access' })
const operations = runtime.inScope({ period: '7d', kind: 'workbench', operation: 'operation' })
assert(accesses.length > 20 && operations.length > 20)
assert.equal(accesses.length + operations.length, workbenchActivity.length)
assert(accesses.every(item => meteringState(item) === 'not-called'))
const measured = runtime.inScope({ period: '7d', metering: 'measured' })
assert(measured.every(item => hasMeasuredUsage(item) && !isWorkbenchAccess(item)))
for (const model of new Set(measured.map(item => item.modelId))) {
  const sameModel = { period: '7d', metering: 'measured', model }
  assert.equal(runKinds.reduce((total, kind) => total + runtime.inScope({ ...sameModel, kind }).length, 0),
    runtime.inScope(sameModel).length, 'Model drilldowns partition a single count by run kind')
}
assert.equal(runtime.totals(scoped).unpriced, scoped.filter(item => meteringState(item) === 'unpriced').length)
assert(dependencyIssues('a', [{ id: 'a', name: 'A', enabled: true, dependencies: ['b'] }, { id: 'b', name: 'B', enabled: true, dependencies: ['a'] }], [], []).some(item => item.includes('循环依赖')))
assert(capabilityNodes(platform).length > 0)
const resourceName = get('skill-summary').name
assert(admin.prepareCapabilityEdit('skill-summary'))
platform.resources.find(item => item.id === 'skill-summary')!.name = '新版文档总结'
assert.equal(get('skill-summary').name, resourceName)
assert(admin.publishCapability('skill-summary'))
assert(admin.setCapabilityVersion('skill-summary', get('skill-summary').availableVersions.at(-1)!))
assert.equal(platform.visibleResources.find(item => item.id === 'skill-summary')?.name, '新版文档总结')
await nextTick()
const legacy = JSON.parse(storage.get('ai-worker-platform-prototype-v2')!)
legacy.workbenches.find((item: { id: string }) => item.id === AO_WORKBENCH_ID).name = 'AO 工艺文件编制智能助手'
const legacyWorkbench = legacy.workbenches.find((item: { id: string }) => item.id === workbench.id)
Object.assign(legacyWorkbench, {
  name: '旧的未生效草稿', description: '旧的未生效说明', activeVersion: '1.1.0', availableVersions: ['1.0.0', '1.1.0', '1.2.0'],
  versionSnapshots: { '1.1.0': { name: '沿用已生效配置', description: '保留已生效说明', instructions: '', resourceIds: ['mcp-files'] } },
  releases: [{ version: '1.2.0', at: '2026-11-25T00:00:00Z', actor: 'test', notes: '尚未启用' }],
})
delete legacy.organizationPlugins
legacy.organizationRoles = legacy.organizationRoles.filter((item: { id: string }) => !['role-operator', 'role-platform-operator'].includes(item.id))
storage.set('ai-worker-platform-prototype-v2', JSON.stringify(legacy))
setActivePinia(createPinia())
const migrated = usePlatformStore()
assert(migrated.organizationPlugins.length > 0)
assert(migrated.organizationRoles.some(item => item.id === 'role-operator'))
assert.equal(migrated.resources.find(item => item.id === 'skill-summary')?.name, '新版文档总结', 'Migration must preserve saved user edits')
const migratedWorkbench = migrated.workbenches.find(item => item.id === workbench.id)!
assert.equal(migratedWorkbench.name, '沿用已生效配置', 'Migration must retain the active settings instead of activating a legacy draft')
assert.equal(migratedWorkbench.description, '保留已生效说明')
assert.deepEqual(migratedWorkbench.dependencyIds, ['mcp-files'])
assert(['activeVersion', 'availableVersions', 'versionSnapshots', 'releases'].every(key => !(key in migratedWorkbench)))
assert.equal(migrated.workbenches.find(item => item.id === AO_WORKBENCH_ID)?.name, '工艺编制工作台')
assert(useOrganizationAdminStore().saveWorkbenchConfiguration(workbench.id, { name: '迁移后直接保存', description: '刷新后保留的说明', dependencyIds: [] }))
assert(useOrganizationAdminStore().saveWorkbenchConfiguration(AO_WORKBENCH_ID, { name: '产线工艺工作台', description: '自定义工艺说明', dependencyIds: [] }))
await nextTick()
setActivePinia(createPinia())
const reloaded = usePlatformStore()
const reloadedWorkbench = reloaded.workbenches.find(item => item.id === workbench.id)!
assert.equal(reloadedWorkbench.name, '迁移后直接保存')
assert.equal(reloadedWorkbench.description, '刷新后保留的说明', 'Reloading must preserve the administrator description')
assert.equal(reloaded.workbenches.find(item => item.id === AO_WORKBENCH_ID)?.name, '产线工艺工作台')

storage.clear()
setActivePinia(createPinia())
const requestPlatform = usePlatformStore()
const requestAdmin = useOrganizationAdminStore()
const assetAccess = useAssetAccessStore()
const knowledge = { id: 'knowledge-design', kind: 'resource' } as const
const coding = { id: 'workbench-coding', kind: 'workbench' } as const
const connector = { id: '企业消息', kind: 'connector' } as const

assert(requestAdmin.updateMemberRole('zhou', { role: 'department-admin', managementDepartmentIds: ['department-service'], assignableCapabilityIds: [knowledge.id] }))
const expectedWorkbenchNavigationIds = [coding.id, 'workbench-eid', 'workbench-ao']
assert.deepEqual(requestPlatform.workbenchNavigationItems.map(item => item.id), expectedWorkbenchNavigationIds)
const additionalWorkbenchId = 'demo-workbench-delivery-checklist'
assert(requestAdmin.setCapabilityMembers(additionalWorkbenchId, ['lin']))
assert(requestPlatform.visibleWorkbenches.some(item => item.id === additionalWorkbenchId))
assert(!assetAccess.discoveryEntries.some(({ asset }) => asset.id === additionalWorkbenchId))
assert.deepEqual(requestPlatform.workbenchNavigationItems.map(item => item.id), expectedWorkbenchNavigationIds)
assert(requestAdmin.setCapabilityMembers(additionalWorkbenchId, []))
const etWorkbench = { id: 'workbench-design', kind: 'workbench' } as const
assert(assetAccess.activateDemo(etWorkbench))
assert(!assetAccess.activateDemo(etWorkbench))
assert.deepEqual(requestPlatform.workbenchNavigationItems.map(item => item.id), [...expectedWorkbenchNavigationIds, etWorkbench.id])
assert.equal(assetAccess.latestRequest(etWorkbench), undefined)
requestPlatform.setCurrentUser('song')
const requestableAssets = assetAccess.discoveryEntries.filter(({ asset }) => assetAccess.canRequest(asset) || assetAccess.canActivateDemo(asset))
for (const type of ['模型', '技能', '工具', 'MCP', '知识', '工作台', '连接器']) {
  assert(requestableAssets.filter(({ asset }) => asset.type === type).length >= 6, `${type} must have at least six requestable examples`)
}
for (const [type, total] of Object.entries({ 模型: 10, 技能: 24, 工具: 24, MCP: 24, 知识: 24, 工作台: 9, 连接器: 12 })) {
  assert.equal(assetAccess.discoveryEntries.filter(({ asset }) => asset.type === type).length, total)
}
for (const type of ['模型', '技能', '工具', 'MCP', '知识']) {
  const resources = requestPlatform.visibleResources.filter(item => item.type === type)
  assert(resources.length >= (type === '模型' ? 3 : 9))
  assert.deepEqual(new Set(resources.map(item => item.scope)), new Set(['personal', 'shared', 'organization']))
}
assert(!requestPlatform.visibleResources.some(item => item.id === 'demo-mine-personal-model-lin'))
assert.equal(requestPlatform.workbenchNavigationItems.length, 0)
assert(!requestPlatform.openableWorkbenches.some(item => item.id === etWorkbench.id))
const formalGrants = [...requestAdmin.directCapabilityIds('song')]
const recordedRequests = requestPlatform.assetAccessRequests.length
for (const id of demoWorkbenchIds) {
  const demo = { id, kind: 'workbench' } as const
  assert(!assetAccess.submitRequest(demo, '使用演示工作台'))
  assert(assetAccess.activateDemo(demo))
  assert(requestPlatform.openableWorkbenches.some(item => item.id === id))
  assert.equal(requestPlatform.workbenchNavigationItems.find(item => item.id === id)?.canOpen, true)
}
assert.equal(requestPlatform.assetAccessRequests.length, recordedRequests)
assert.deepEqual(requestAdmin.directCapabilityIds('song'), formalGrants)
assert(!requestPlatform.visibleWorkbenches.some(item => item.id === etWorkbench.id))
assert(assetAccess.discoveryEntries.filter(({ asset }) => asset.kind === 'connector' && assetAccess.hasAccess(asset, 'song')).length >= 3)
assert.equal(requestableAssets.filter(({ asset }) => asset.type === '可调用服务').length, 5)
assert(!assetAccess.submitRequest({ id: 'skill-weekly', kind: 'resource' }, '申请私人资源'))
assert(!assetAccess.submitRequest(knowledge, '   '))
assert(assetAccess.submitRequest(knowledge, '用于设计复核'))
const knowledgeRequest = assetAccess.latestRequest(knowledge)!
assert(!assetAccess.submitRequest(knowledge, '重复申请'))
assert(assetAccess.submitRequest(coding, '用于修订代码'))
const codingRequest = assetAccess.latestRequest(coding)!
assert.equal(requestPlatform.workbenchNavigationItems.find(item => item.id === coding.id)?.canOpen, false)
assert(!requestPlatform.visibleWorkbenches.some(item => item.id === coding.id))
assert(assetAccess.submitRequest(connector, '用于项目通知'))
const connectorRequest = assetAccess.latestRequest(connector)!
assert(!requestPlatform.visibleResources.some(item => item.id === knowledge.id))
assert(!assetAccess.hasConnectorAccess('企业消息'))
assert.equal(assetAccess.reviewQueue.length, 0)
assert(assetAccess.reviewRequest(knowledgeRequest.id, 'approved', ''))

requestPlatform.setCurrentUser('zhou')
assert.deepEqual(requestPlatform.workbenchNavigationItems.map(item => item.id), expectedWorkbenchNavigationIds)
assert.deepEqual(assetAccess.reviewQueue.map(request => request.id), [knowledgeRequest.id])
assert(assetAccess.reviewRequest(codingRequest.id, 'approved', ''))
assert.equal(assetAccess.reviewRequest(knowledgeRequest.id, 'approved', ''), '')
assert(requestAdmin.directCapabilityIds('song').includes(knowledge.id))

requestPlatform.setCurrentUser('lin')
assert(requestAdmin.setCapabilityDiscoverable(coding.id, false))
assert(assetAccess.reviewRequest(codingRequest.id, 'approved', ''))
assert(assetAccess.reviewRequest(codingRequest.id, 'rejected', ' '))
assert.equal(assetAccess.reviewRequest(codingRequest.id, 'rejected', '等待项目开通'), '')
assert(assetAccess.reviewRequest(codingRequest.id, 'approved', ''))
assert(!assetAccess.discoveryEntries.some(entry => entry.asset.id === coding.id))
requestPlatform.setCurrentUser('song')
assert(assetAccess.discoveryEntries.some(entry => entry.asset.id === coding.id && !entry.listed))
assert(!requestPlatform.workbenchNavigationItems.some(item => item.id === coding.id))
assert(!assetAccess.submitRequest(coding, '项目已开通'))
requestPlatform.setCurrentUser('lin')
assert(requestAdmin.setCapabilityDiscoverable(coding.id, true))
assert.equal(assetAccess.reviewRequest(connectorRequest.id, 'approved', ''), '')

requestPlatform.setCurrentUser('song')
assert.equal(assetAccess.latestRequest(coding)?.note, '等待项目开通')
assert(assetAccess.hasConnectorAccess('企业消息'))
assert(requestPlatform.visibleResources.some(item => item.id === knowledge.id))
assert(assetAccess.submitRequest(coding, '项目已开通'))
const newCodingRequest = assetAccess.latestRequest(coding)!
requestPlatform.setCurrentUser('lin')
assert.equal(assetAccess.reviewRequest(newCodingRequest.id, 'approved', ''), '')
requestPlatform.setCurrentUser('song')
await nextTick()
setActivePinia(createPinia())
assert(usePlatformStore().workbenchNavigationItems.some(item => item.id === coding.id))
assert(!usePlatformStore().openableWorkbenches.some(item => item.id === etWorkbench.id))
assert(useAssetAccessStore().canActivateDemo(etWorkbench))
assert(useAssetAccessStore().hasConnectorAccess('企业消息'))
assert.equal(useAssetAccessStore().latestRequest(coding)?.status, 'approved')
assert(!useAssetAccessStore().hasConnectorAccess('demo-connector-project-notifications'))
assert(!useAssetAccessStore().connectorConnections('企业消息').some(connection => connection.id === 'connection-demo-project-notifications'))
usePlatformStore().setCurrentUser('lin')
assert.deepEqual(usePlatformStore().workbenchNavigationItems.map(item => item.id), expectedWorkbenchNavigationIds)
usePlatformStore().setCurrentUser('song')

const discoveryExamples = makeAssetDiscoverySamples()
const beforeDiscoveryUpgrade = JSON.parse(storage.get('ai-worker-platform-prototype-v2')!) as ReturnType<typeof usePlatformStore>['$state']
delete (beforeDiscoveryUpgrade as Partial<typeof beforeDiscoveryUpgrade>).assetDiscoverySampleVersion
const preservedService = beforeDiscoveryUpgrade.resources.find(item => item.id === 'demo-service-drawing-check')!
preservedService.name = '自定义图纸校核服务'
preservedService.discoverable = false
beforeDiscoveryUpgrade.resources = beforeDiscoveryUpgrade.resources.filter(item => item.id === preservedService.id || !discoveryExamples.resources.some(example => example.id === item.id))
beforeDiscoveryUpgrade.workbenches = beforeDiscoveryUpgrade.workbenches.filter(item => !discoveryExamples.workbenches.some(example => example.id === item.id))
beforeDiscoveryUpgrade.organizationConnections = beforeDiscoveryUpgrade.organizationConnections.filter(item => !discoveryExamples.connections.some(example => example.id === item.id))
storage.set('ai-worker-platform-prototype-v2', JSON.stringify(beforeDiscoveryUpgrade))
setActivePinia(createPinia())
const upgradedDiscovery = usePlatformStore()
assert.equal(upgradedDiscovery.resources.find(item => item.id === preservedService.id)?.name, preservedService.name)
assert.equal(upgradedDiscovery.resources.find(item => item.id === preservedService.id)?.discoverable, false)
assert(discoveryExamples.resources.every(example => upgradedDiscovery.resources.filter(item => item.id === example.id).length === 1))
assert(discoveryExamples.workbenches.every(example => upgradedDiscovery.workbenches.some(item => item.id === example.id)))
assert(discoveryExamples.connections.every(example => upgradedDiscovery.organizationConnections.some(item => item.id === example.id)))
assert.equal(useAssetAccessStore().latestRequest(coding)?.status, 'approved')

const versionTwoExamples = makeAssetDiscoverySamples(1)
const beforeVersionTwo = JSON.parse(storage.get('ai-worker-platform-prototype-v2')!) as typeof beforeDiscoveryUpgrade
beforeVersionTwo.assetDiscoverySampleVersion = 1
beforeVersionTwo.resources = beforeVersionTwo.resources.filter(item => item.id !== 'demo-model-code-review' && item.id !== 'demo-model-long-document')
const preservedApproval = versionTwoExamples.approvals.find(request => request.memberId === 'song')!
const storedApproval = beforeVersionTwo.assetAccessRequests.find(request => request.id === preservedApproval.id)!
storedApproval.status = 'rejected'
storedApproval.note = '保留原审核结果'
storage.set('ai-worker-platform-prototype-v2', JSON.stringify(beforeVersionTwo))
setActivePinia(createPinia())
const upgradedVersionTwo = usePlatformStore()
assert(upgradedVersionTwo.resources.some(item => item.id === 'demo-model-code-review'))
assert(!upgradedVersionTwo.resources.some(item => item.id === 'demo-model-long-document'))
assert.equal(useAssetAccessStore().latestRequest({ id: preservedApproval.asset.id, kind: 'connector' })?.note, '保留原审核结果')
assert(!useAssetAccessStore().hasConnectorAccess(preservedApproval.asset.id))

const beforeVersionThree = JSON.parse(storage.get('ai-worker-platform-prototype-v2')!) as typeof beforeDiscoveryUpgrade
beforeVersionThree.assetDiscoverySampleVersion = 2
const previousWorkbenchId = 'demo-mine-workbench-project-review'
beforeVersionThree.workbenches.push({ id: previousWorkbenchId, name: '已保存的项目周会工作台', description: '原有配置', status: 'active', allowedUserIds: ['song'], records: [], icon: 'clipboard-list', color: '#365a96' })
beforeVersionThree.organizationDirectGrants.song.push(previousWorkbenchId)
beforeVersionThree.resources = beforeVersionThree.resources.filter(item => item.id !== 'demo-expanded-archive-policy' && item.id !== 'demo-mine-assigned-knowledge-reference')
beforeVersionThree.organizationDirectGrants.song = beforeVersionThree.organizationDirectGrants.song.filter(id => id !== 'demo-mine-assigned-knowledge-reference')
storage.set('ai-worker-platform-prototype-v2', JSON.stringify(beforeVersionThree))
setActivePinia(createPinia())
const upgradedVersionThree = usePlatformStore()
assert(upgradedVersionThree.resources.some(item => item.id === 'demo-expanded-archive-policy'))
assert(useOrganizationAdminStore().directCapabilityIds('song').includes('demo-mine-assigned-knowledge-reference'))
assert(upgradedVersionThree.visibleWorkbenches.some(item => item.id === previousWorkbenchId))
assert(!upgradedVersionThree.workbenchNavigationItems.some(item => item.id === previousWorkbenchId))
assert(!upgradedVersionThree.workbenches.some(item => item.id === 'demo-mine-workbench-document-archive'))

const beforeModelRename = JSON.parse(storage.get('ai-worker-platform-prototype-v2')!) as typeof beforeDiscoveryUpgrade
beforeModelRename.assetDiscoverySampleVersion = 3
const defaultModel = beforeModelRename.resources.find(item => item.id === 'model-deepseek')!
defaultModel.name = 'DeepSeek 工作模型'
defaultModel.versionSnapshots = {
  '1.0.0': { name: defaultModel.name, description: defaultModel.description, instructions: '', resourceIds: [] },
  '1.1.0': { name: '自定义备用模型', description: '自定义说明', instructions: '', resourceIds: [] },
}
beforeModelRename.resources.find(item => item.id === 'demo-mine-personal-model-song')!.name = '我的试验模型'
beforeModelRename.resources.find(item => item.id === 'demo-mine-shared-model')!.name = '服务材料归纳模型'
beforeModelRename.resources.find(item => item.id === 'demo-model-table-analysis')!.name = '数据表格推理模型'
beforeModelRename.resources = beforeModelRename.resources.filter(item => item.id !== 'demo-mine-assigned-model-kimi')
beforeModelRename.organizationDirectGrants.song = beforeModelRename.organizationDirectGrants.song.filter(id => id !== 'demo-mine-assigned-model-kimi')
beforeModelRename.assetAccessRequests.unshift({
  id: 'legacy-model-request', asset: { id: 'demo-model-table-analysis', kind: 'resource', type: '模型', name: '数据表格推理模型' },
  memberId: 'song', purpose: '用于材料审阅', submittedAt: '2026-11-30T09:30:00+08:00', status: 'pending',
})
storage.set('ai-worker-platform-prototype-v2', JSON.stringify(beforeModelRename))
setActivePinia(createPinia())
const renamedModels = usePlatformStore()
const renamedDefaultModel = renamedModels.resources.find(item => item.id === defaultModel.id)
assert.equal(renamedDefaultModel?.name, 'DeepSeek-V4.1-Flash-1017')
assert.equal(renamedDefaultModel?.versionSnapshots?.['1.0.0'].name, 'DeepSeek-V4.1-Flash-1017')
assert.equal(renamedDefaultModel?.versionSnapshots?.['1.1.0'].name, '自定义备用模型')
assert(renamedModels.visibleResources.some(item => item.name === '我的试验模型'))
assert(renamedModels.visibleResources.some(item => item.name === 'GLM-5.3-Flash'))
assert(renamedModels.visibleResources.some(item => item.name === 'Kimi-K3.1-Pro'))
assert(useOrganizationAdminStore().directCapabilityIds('song').includes('demo-mine-assigned-model-kimi'))
assert(useAssetAccessStore().discoveryEntries.some(({ asset }) => asset.id === 'demo-model-table-analysis' && asset.name === 'Qwen3.6-35B-A3B'))
assert.equal(useAssetAccessStore().latestRequest({ id: 'demo-model-table-analysis', kind: 'resource' })?.asset.name, 'Qwen3.6-35B-A3B')
assert.deepEqual(renamedDefaultModel?.allowedUserIds, defaultModel.allowedUserIds)

const beforeModelRepair = JSON.parse(storage.get('ai-worker-platform-prototype-v2')!) as typeof beforeDiscoveryUpgrade
beforeModelRepair.assetDiscoverySampleVersion = 4
beforeModelRepair.resources.find(item => item.id === 'model-deepseek')!.versionSnapshots!['1.0.0'].name = 'DeepSeek 工作模型'
beforeModelRepair.resources.find(item => item.id === 'demo-mine-assigned-model')!.name = '项目材料摘要模型'
beforeModelRepair.resources.find(item => item.id === 'demo-model-visual-document')!.name = 'DeepSeek-V4-Flash-Vision-Exp'
beforeModelRepair.resources.find(item => item.id === 'demo-expanded-meeting-minutes')!.name = 'MiMo-V2.6-Flash-RL'
const missingModelIds = ['demo-expanded-specification-review', 'demo-expanded-operations-assistant', 'demo-mine-assigned-model-kimi']
beforeModelRepair.resources = beforeModelRepair.resources.filter(item => !missingModelIds.includes(item.id))
beforeModelRepair.organizationDirectGrants.song = beforeModelRepair.organizationDirectGrants.song.filter(id => id !== 'demo-mine-assigned-model-kimi')
const pendingModelRequest = beforeModelRepair.assetAccessRequests.find(item => item.id === 'legacy-model-request')!
pendingModelRequest.asset.name = '数据表格推理模型'
storage.set('ai-worker-platform-prototype-v2', JSON.stringify(beforeModelRepair))
setActivePinia(createPinia())
const repairedModels = usePlatformStore()
assert.equal(repairedModels.assetDiscoverySampleVersion, 7)
assert.equal(repairedModels.resources.find(item => item.id === 'model-deepseek')?.versionSnapshots?.['1.0.0'].name, 'DeepSeek-V4.1-Flash-1017')
assert(repairedModels.visibleResources.some(item => item.name === 'Qwen3.8-27B'))
assert(repairedModels.visibleResources.some(item => item.name === 'Kimi-K3.1-Pro'))
assert(repairedModels.visibleResources.some(item => item.name === '我的试验模型'))
for (const name of ['Qwen3.8-27B-FP8', 'MiniMax-M3.1-Flash', 'Kimi-K3', 'MiniMax-M3']) {
  assert(useAssetAccessStore().discoveryEntries.some(({ asset }) => asset.name === name))
}
assert(!repairedModels.resources.some(item => item.id === 'demo-model-long-document'))
assert.deepEqual(repairedModels.assetAccessRequests.find(item => item.id === pendingModelRequest.id), {
  ...pendingModelRequest, asset: { ...pendingModelRequest.asset, name: 'Qwen3.6-35B-A3B' },
})
setActivePinia(createPinia())
assert(missingModelIds.every(id => usePlatformStore().resources.filter(item => item.id === id).length === 1))

const beforeResourceBackfill = JSON.parse(storage.get('ai-worker-platform-prototype-v2')!) as typeof beforeDiscoveryUpgrade
beforeResourceBackfill.assetDiscoverySampleVersion = 5
const expandedResourceIds = new Set(makeAssetDiscoverySamples(5).resources.map(item => item.id))
const preservedKnowledge = beforeResourceBackfill.resources.find(item => item.id === 'demo-expanded-archive-policy')!
preservedKnowledge.name = '本部门档案制度'
preservedKnowledge.discoverable = false
beforeResourceBackfill.resources = beforeResourceBackfill.resources.filter(item => item.id === preservedKnowledge.id || !expandedResourceIds.has(item.id))
const missingKnowledgeGrant = 'demo-mine-assigned-knowledge-reference'
beforeResourceBackfill.organizationDirectGrants.song = beforeResourceBackfill.organizationDirectGrants.song.filter(id => id !== missingKnowledgeGrant)
storage.set('ai-worker-platform-prototype-v2', JSON.stringify(beforeResourceBackfill))
setActivePinia(createPinia())
const backfilledResources = usePlatformStore()
assert([...expandedResourceIds].every(id => backfilledResources.resources.filter(item => item.id === id).length === 1))
assert.equal(backfilledResources.resources.find(item => item.id === preservedKnowledge.id)?.name, preservedKnowledge.name)
assert(!useAssetAccessStore().discoveryEntries.some(({ asset }) => asset.id === preservedKnowledge.id))
assert(useOrganizationAdminStore().directCapabilityIds('song').includes(missingKnowledgeGrant))
for (const type of ['技能', '工具', 'MCP', '知识'] as const) {
  assert(backfilledResources.visibleResources.filter(item => item.type === type).length >= 10)
  assert(useAssetAccessStore().discoveryEntries.filter(({ asset }) => asset.type === type).length >= 20)
}

const extensionAccess = useAssetAccessStore()
const [knowledgeEngine, ontology, workflow] = capabilityExtensionCatalog
backfilledResources.setCurrentUser('song')
assert.equal(extensionAccess.discoveryEntries.filter(({ asset }) => asset.type === '能力扩展').length, 3)
assert(extensionAccess.hasAccess(knowledgeEngine, 'song'))
assert(!extensionAccess.activateDemo(knowledgeEngine))
assert(!extensionAccess.activateDemo({ id: 'missing-extension', kind: 'extension' }))
for (const [{ id, kind, type, name }, status] of [[ontology, 'approved'], [workflow, 'pending']] as const) {
  backfilledResources.assetAccessRequests.push({
    id: `legacy-${id}-request`, asset: { id, kind, type, name }, memberId: 'song',
    purpose: '演示申请', submittedAt: '2026-11-30T00:00:00Z', status,
  })
}
const requestsBeforeExtensionActivation = backfilledResources.assetAccessRequests.length
const grantsBeforeExtensionActivation = [...useOrganizationAdminStore().directCapabilityIds('song')]
for (const extension of [ontology, workflow]) {
  assert(!extensionAccess.hasAccess(extension, 'song'))
  assert.equal(extensionAccess.latestRequest(extension), undefined)
  assert(!extensionAccess.submitRequest(extension, '演示申请'))
  assert(extensionAccess.canActivateDemo(extension))
  assert(extensionAccess.activateDemo(extension))
  assert(extensionAccess.hasAccess(extension, 'song'))
  assert(!extensionAccess.activateDemo(extension))
}
assert.equal(backfilledResources.assetAccessRequests.length, requestsBeforeExtensionActivation)
assert.deepEqual(useOrganizationAdminStore().directCapabilityIds('song'), grantsBeforeExtensionActivation)
backfilledResources.setCurrentUser('lin')
assert(!extensionAccess.reviewQueue.some(request => request.asset.kind === 'extension'))
assert(extensionAccess.reviewRequest('legacy-workflow-request', 'approved', ''))
assert(!extensionAccess.hasAccess(ontology, 'lin'))
assert(!extensionAccess.hasAccess(workflow, 'lin'))
backfilledResources.setCurrentUser('song')
assert(extensionAccess.hasAccess(ontology, 'song'))
assert(extensionAccess.hasAccess(workflow, 'song'))
await nextTick()
setActivePinia(createPinia())
assert(useAssetAccessStore().hasAccess(knowledgeEngine, 'song'))
assert(!useAssetAccessStore().hasAccess(ontology, 'song'))
assert(!useAssetAccessStore().hasAccess(workflow, 'song'))
assert(useAssetAccessStore().canActivateDemo(workflow))
assert(!useOrganizationAdminStore().canVisitAdmin('admin-scenario-runs'))
usePlatformStore().setCurrentUser('lin')
const pendingSamples = useAssetAccessStore().reviewQueue.filter(request => request.id.startsWith('sample-pending-'))
assert.equal(pendingSamples.length, 8)
assert.deepEqual(new Set(pendingSamples.map(request => request.asset.kind)), new Set(['resource', 'workbench', 'connector']))
const sampleApproval = pendingSamples.find(request => request.asset.kind === 'connector')!
assert.equal(useAssetAccessStore().reviewRequest(sampleApproval.id, 'approved', '同意用于工单处理'), '')
await nextTick()
setActivePinia(createPinia())
assert.equal(usePlatformStore().assetAccessRequests.filter(request => request.id === sampleApproval.id).length, 1)
assert.equal(usePlatformStore().assetAccessRequests.find(request => request.id === sampleApproval.id)?.status, 'approved')

const usageKey = 'ai-worker-admin-usage-v1'
const legacyRun: AdminUsageRecord = { id: 'legacy-runtime-access', userId: 'lin', targetId: AO_WORKBENCH_ID,
  kind: 'workbench', operation: '打开工作台', status: '成功', at: Date.now() - 1000,
  priced: false, inputTokens: 0, outputTokens: 0, source: '原型操作' }
storage.set(usageKey, JSON.stringify({ initialized: true, records: [legacyRun] }))
setActivePinia(createPinia())
useOrganizationAdminStore()
const migratedRuns = useAdminUsageStore().records
assert.equal(migratedRuns.filter(item => item.id.startsWith('run-v2-')).length, 900)
assert.deepEqual(migratedRuns.find(item => item.id === legacyRun.id), legacyRun)
await nextTick()
setActivePinia(createPinia())
useOrganizationAdminStore()
assert.equal(JSON.stringify(useAdminUsageStore().records), JSON.stringify(migratedRuns), 'Seeded records preserve IDs and times across reloads')

const platformKey = 'ai-worker-platform-prototype-v2'
const beforeAssistantCatalog = JSON.parse(storage.get(platformKey)!)
delete beforeAssistantCatalog.assistantCatalogSampleVersion
beforeAssistantCatalog.assistants = beforeAssistantCatalog.assistants.filter((item: { id: string }) => !assistantCatalogSampleIds.has(item.id))
const savedAssistant = beforeAssistantCatalog.assistants.find((item: { id: string }) => item.id === 'assistant-org-documents')
savedAssistant.name = '保留已有助理名称'
beforeAssistantCatalog.workbenches.find((item: { id: string }) => item.id === 'demo-workbench-delivery-checklist').pairedAssistantId = null
storage.set(platformKey, JSON.stringify(beforeAssistantCatalog))
storage.set(usageKey, JSON.stringify({ version: 2, records: [legacyRun] }))
setActivePinia(createPinia())
const upgradedPlatform = usePlatformStore()
const upgradedAdmin = useOrganizationAdminStore()
assert.equal(upgradedPlatform.assistants.find(item => item.id === savedAssistant.id)?.name, '保留已有助理名称')
assert.equal(upgradedAdmin.capabilities.find(item => item.id === 'demo-workbench-delivery-checklist')?.pairedId, undefined)
assert.equal(upgradedPlatform.assistants.filter(item => assistantCatalogSampleIds.has(item.id)).length, 12)
assert.deepEqual(upgradedAdmin.grantSources('lin', 'sample-assistant-project-delivery'), ['直接分配'])
assert.deepEqual(useAdminUsageStore().records.find(item => item.id === legacyRun.id), legacyRun)
assert.equal(useAdminUsageStore().records.filter(item => item.id.startsWith('run-v2-')).length, 0)
const upgradedCount = useAdminUsageStore().records.length
await nextTick()
setActivePinia(createPinia())
useOrganizationAdminStore()
assert.equal(useAdminUsageStore().records.length, upgradedCount)
assert.equal(usePlatformStore().assistants.filter(item => assistantCatalogSampleIds.has(item.id)).length, 12)

const priorSamples = JSON.parse(storage.get(platformKey)!)
priorSamples.assistantCatalogSampleVersion = 1
const priorDelivery = priorSamples.assistants.find((item: { id: string }) => item.id === deliveryConfig.id)
priorDelivery.instructions = '管理员已保存的自定义提示词'
priorDelivery.resourceIds = ['model-deepseek', 'demo-knowledge-project-templates', 'demo-skill-project-handover']
const priorBilingual = priorSamples.assistants.find((item: { id: string }) => item.id === bilingualConfig.id)
priorBilingual.instructions = '保留编号、日期和专有名词，明确需要客户反馈的事项。'
priorBilingual.resourceIds = ['model-deepseek']
priorBilingual.availableVersions = ['1.0.0']
priorBilingual.activeVersion = '1.0.0'
priorBilingual.versionSnapshots = {
  '1.0.0': { name: priorBilingual.name, description: priorBilingual.description, instructions: priorBilingual.instructions,
    resourceIds: ['model-deepseek', 'demo-expanded-delivery-notice'] },
}
storage.set(platformKey, JSON.stringify(priorSamples))
setActivePinia(createPinia())
const configuredPlatform = usePlatformStore()
const configuredAdmin = useOrganizationAdminStore()
const configuredDelivery = configuredPlatform.assistants.find(item => item.id === deliveryConfig.id)!
const configuredBilingual = configuredPlatform.assistants.find(item => item.id === bilingualConfig.id)!
assert.equal(configuredDelivery.instructions, priorDelivery.instructions)
assert.deepEqual(configuredDelivery.resourceIds, deliveryConfig.resourceIds)
assert.deepEqual(configuredBilingual.resourceIds, ['model-deepseek'])
assert.deepEqual(activeConfiguration(configuredBilingual).resourceIds, bilingualConfig.resourceIds)
assert.equal(activeConfiguration(configuredBilingual).instructions, bilingualConfig.instructions)
const configuredDraft = configuredPlatform.assistants.find(item => item.id === 'sample-assistant-process-instructions')!
assert.equal(activeCapabilityVersion(configuredDraft), undefined)
assert.match(activeConfiguration(configuredDraft).instructions, /检验点/)
configuredBilingual.instructions = '下一版双语通知提示词'
assert(configuredAdmin.publishCapability(configuredBilingual.id))
assert.equal(activeConfiguration(configuredBilingual).instructions, bilingualConfig.instructions)
assert(configuredAdmin.setCapabilityVersion(configuredBilingual.id, '1.1.0'))
assert.equal(activeConfiguration(configuredBilingual).instructions, '下一版双语通知提示词')
assert.deepEqual(activeConfiguration(configuredBilingual).resourceIds, ['model-deepseek'])
console.log('Admin regression checks passed: dependency recovery, plugin lifecycle, credential isolation, role boundaries, workbench settings, versions, saved-data migration, assistant configurations, split run scopes and metering, and asset approvals.')
