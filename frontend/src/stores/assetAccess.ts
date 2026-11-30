import { computed, reactive } from 'vue'
import { defineStore } from 'pinia'
import { capabilityExtensionCatalog, connectorCatalog, isAssetDiscoverable, isDemoAsset, isDemoWorkbench, type AssetAccessRequest, type DiscoverableAsset } from '@/assetAccess'
import { makeId, nowIso, usePlatformStore } from './platform'
import { useOrganizationAdminStore } from './organizationAdmin'

type AssetReference = Pick<DiscoverableAsset, 'id' | 'kind'>
const assetKey = (asset: AssetReference) => `${asset.kind}:${asset.id}`
const connectorsById = new Map(connectorCatalog.map(connector => [connector.id, connector]))
const dedicatedConnectionIds = new Set(connectorCatalog.flatMap(connector => connector.connectionId ? [connector.connectionId] : []))

export const useAssetAccessStore = defineStore('asset-access', () => {
  const platform = usePlatformStore()
  const organization = useOrganizationAdminStore()
  const demoExtensionsByMember = reactive(new Map<string, Set<string>>())
  const capabilities = computed(() => new Map(organization.capabilities.map(item => [item.id, item])))
  const discoverableAssets = computed<DiscoverableAsset[]>(() => [
    ...platform.resources.flatMap((resource): DiscoverableAsset[] => {
      if (resource.scope !== 'organization' || !isAssetDiscoverable(resource)) return []
      const capability = capabilities.value.get(resource.id)
      if (!capability?.enabled || !capability.ready || !capability.version) return []
      return [{ id: resource.id, kind: 'resource', type: resource.type, name: capability.name, description: capability.description }]
    }),
    ...platform.workbenchCatalogItems.flatMap((workbench): DiscoverableAsset[] => {
      if (workbench.status !== 'active' || !isAssetDiscoverable(workbench) || !capabilities.value.get(workbench.id)?.ready) return []
      return [{ id: workbench.id, kind: 'workbench', type: '工作台', name: workbench.name, description: workbench.description }]
    }),
    ...connectorCatalog.map((item): DiscoverableAsset => ({ id: item.id, kind: 'connector', type: '连接器', name: item.name, description: item.description })),
    ...capabilityExtensionCatalog,
  ])
  const listedAssets = computed(() => new Map(discoverableAssets.value.map(asset => [assetKey(asset), asset])))
  const myRequests = computed(() => {
    const latest = new Map<string, AssetAccessRequest>()
    for (const request of platform.assetAccessRequests) {
      if (request.asset.kind === 'extension' || request.memberId !== platform.currentUser.id) continue
      const key = assetKey(request.asset)
      if (!latest.has(key)) latest.set(key, request)
    }
    return latest
  })
  const discoveryEntries = computed(() => [
    ...discoverableAssets.value.map(asset => ({ asset, listed: true })),
    ...[...myRequests.value.values()].flatMap(request => {
      if (isDemoWorkbench(request.asset)) return []
      if (request.asset.kind === 'workbench' && !platform.workbenchCatalogItems.some(item => item.id === request.asset.id)) return []
      if (listedAssets.value.has(assetKey(request.asset)) || request.status === 'approved' || hasAccess(request.asset, request.memberId)) return []
      return [{ asset: { ...request.asset, description: '' }, listed: false }]
    }),
  ])

  function hasApprovedRequest(asset: AssetReference, memberId: string) {
    return platform.assetAccessRequests.some(request => request.memberId === memberId && request.asset.kind === asset.kind
      && request.asset.id === asset.id && request.status === 'approved')
  }

  function connectionsForConnector(connectorId: string) {
    const connector = connectorsById.get(connectorId)
    if (!connector) return []
    return platform.organizationConnections.filter(connection => connection.type === connector.type
      && (connector.connectionId ? connection.id === connector.connectionId : !dedicatedConnectionIds.has(connection.id)))
  }

  function hasConnectionAccess(connectionId: string, memberId: string) {
    return organization.affectedByConnection(connectionId).some(capability => capability.enabled && capability.memberIds.includes(memberId))
  }

  function hasConnectorAccess(connectorId: string) {
    return hasAccess({ id: connectorId, kind: 'connector' }, platform.currentUser.id)
  }

  function connectorConnections(connectorId: string) {
    const memberId = platform.currentUser.id
    const canSeeConnector = organization.canManagePlatform || hasApprovedRequest({ id: connectorId, kind: 'connector' }, memberId)
    return connectionsForConnector(connectorId).filter(connection => canSeeConnector || hasConnectionAccess(connection.id, memberId))
  }

  function hasAccess(asset: AssetReference, memberId: string) {
    if (asset.kind === 'resource' || asset.kind === 'workbench') return capabilities.value.get(asset.id)?.memberIds.includes(memberId) ?? false
    const member = platform.users.find(user => user.id === memberId)
    if (asset.kind === 'extension') {
      return !!member && member.status !== 'disabled'
        && (asset.id === 'knowledge' || demoExtensionsByMember.get(memberId)?.has(asset.id) === true)
    }
    return member?.role === 'admin' || member?.role === 'platform-operator'
      || hasApprovedRequest(asset, memberId)
      || connectionsForConnector(asset.id).some(connection => hasConnectionAccess(connection.id, memberId))
  }

  function latestRequest(asset: AssetReference) {
    return myRequests.value.get(assetKey(asset))
  }

  function canRequest(asset: AssetReference) {
    return !isDemoAsset(asset) && listedAssets.value.has(assetKey(asset)) && platform.currentUser.status !== 'disabled'
      && !hasAccess(asset, platform.currentUser.id) && latestRequest(asset)?.status !== 'pending'
  }

  function canActivateDemo(asset: AssetReference) {
    if (!isDemoAsset(asset) || !listedAssets.value.has(assetKey(asset)) || platform.currentUser.status === 'disabled') return false
    return asset.kind === 'extension'
      ? !hasAccess(asset, platform.currentUser.id)
      : !platform.workbenchNavigationItems.some(item => item.id === asset.id)
  }

  function activateDemo(asset: AssetReference) {
    if (!canActivateDemo(asset)) return false
    if (asset.kind === 'extension') {
      const memberId = platform.currentUser.id
      const active = demoExtensionsByMember.get(memberId) ?? []
      demoExtensionsByMember.set(memberId, new Set([...active, asset.id]))
    } else {
      platform.rememberWorkbenchShortcut(asset.id)
    }
    return true
  }

  function submitRequest(asset: AssetReference, purpose: string) {
    const current = listedAssets.value.get(assetKey(asset))
    const reason = purpose.trim()
    if (!current || !canRequest(current) || !reason || reason.length > 300) return false
    const { id, kind, type, name } = current
    platform.assetAccessRequests.unshift({
      id: makeId('asset-request'), asset: { id, kind, type, name }, memberId: platform.currentUser.id,
      purpose: reason, submittedAt: nowIso(), status: 'pending',
    })
    if (kind === 'workbench') platform.rememberWorkbenchShortcut(id)
    return true
  }

  function canReview(request: AssetAccessRequest) {
    if (request.asset.kind === 'extension') return false
    if (organization.isAdmin) return true
    if (!organization.canVisitAdmin('admin-asset-requests') || request.asset.kind === 'connector') return false
    const member = platform.users.find(user => user.id === request.memberId)
    return !!member && organization.canManageMember(member) && organization.canAssignCapability(request.asset.id)
  }

  const reviewQueue = computed(() => platform.assetAccessRequests.filter(canReview))

  function reviewRequest(id: string, decision: 'approved' | 'rejected', note: string) {
    const request = platform.assetAccessRequests.find(item => item.id === id)
    if (!request || request.status !== 'pending' || !canReview(request)) return '当前申请已处理或超出审核权限。'
    const reason = note.trim()
    if (decision === 'rejected' && !reason) return '请填写未通过原因。'
    if (reason.length > 300) return '审核说明不能超过 300 字。'
    if (decision === 'approved') {
      const member = platform.users.find(user => user.id === request.memberId)
      if (!member || member.status === 'disabled') return '申请人已不可用，请拒绝此申请。'
      if (!listedAssets.value.has(assetKey(request.asset))) {
        return '该资产已停止开放申请或暂不可用。'
      }
      if ((request.asset.kind === 'resource' || request.asset.kind === 'workbench') && !hasAccess(request.asset, member.id)) {
        const capabilityIds = [...organization.directCapabilityIds(member.id), request.asset.id]
        if (!organization.setMembersCapabilities([{ memberId: member.id, capabilityIds }])) return '授权未成功，请检查人员和资产权限。'
      }
    }
    Object.assign(request, { status: decision, reviewedAt: nowIso(), reviewerId: platform.currentUser.id, note: reason })
    return ''
  }

  return { discoveryEntries, reviewQueue, latestRequest, hasAccess, hasConnectorAccess, connectorConnections, canRequest, canActivateDemo, activateDemo, submitRequest, reviewRequest }
})
