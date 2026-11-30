<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { isDemoAsset, type AssetType, type DiscoverableAsset } from '@/assetAccess'
import { assetDetailLocation, capabilityExtensionIcons, capabilityExtensionLocation } from '@/resourceNavigation'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { usePlatformStore } from '@/stores/platform'
import AssetCard from './AssetCard.vue'
import AssetRequestDialog from './AssetRequestDialog.vue'

const props = defineProps<{ type: AssetType; search: string; entries: { asset: DiscoverableAsset; listed: boolean }[] }>()
const emit = defineEmits<{ clearSearch: [] }>()
const access = useAssetAccessStore()
const platform = usePlatformStore()
const route = useRoute()
const selected = ref<DiscoverableAsset>()
const open = ref(false)
const assets = computed(() => props.entries.map(({ asset, listed }) => {
  if (isDemoAsset(asset)) {
    const canApply = access.canActivateDemo(asset)
    if (asset.kind === 'extension') {
      const available = access.hasAccess(asset, platform.currentUser.id)
      const destination = available ? capabilityExtensionLocation(asset.id) : undefined
      return { asset, listed, canApply, status: available ? '可用' : '', note: '', destination }
    }
    return { asset, listed, canApply, status: canApply ? '' : '已添加', note: '', destination: undefined }
  }
  const obtained = access.hasAccess(asset, platform.currentUser.id)
  const latest = access.latestRequest(asset)
  return {
    asset, listed, canApply: access.canRequest(asset), destination: undefined,
    status: obtained ? '已获得' : latest?.status === 'pending' ? '审核中' : latest?.status === 'rejected' ? '未通过' : '',
    note: !obtained && latest?.status === 'rejected' ? latest.note : '',
  }
}))
watch([() => props.type, () => platform.currentUser.id], () => { open.value = false })

function start(asset: DiscoverableAsset) {
  if (isDemoAsset(asset)) {
    if (access.activateDemo(asset)) {
      open.value = false
      ElMessage.success(asset.kind === 'extension'
        ? '已添加到「我的」和资产库侧栏，刷新后恢复默认。'
        : '已添加到「我的」和工作区，刷新后恢复默认列表。')
    }
    return
  }
  selected.value = asset
  open.value = true
}
</script>

<template>
  <div v-if="assets.length" class="page-body asset-grid">
    <AssetCard v-for="entry in assets" :key="entry.asset.id" :type="entry.asset.type" :name="entry.asset.name"
      :icon="entry.asset.kind === 'extension' ? capabilityExtensionIcons.get(entry.asset.id) : undefined"
      :description="entry.asset.description" :status="entry.status" :detail="assetDetailLocation(entry.asset, route.query)">
      <template #notice>
        <p v-if="!entry.listed" class="availability-note">该资产当前未开放申请。</p>
        <p v-if="entry.note" class="review-note"><strong>未通过原因</strong> {{ entry.note }}</p>
      </template>
      <template v-if="entry.canApply || entry.destination" #action>
        <RouterLink v-if="entry.destination" class="asset-card-action" :to="entry.destination" :aria-label="`打开${entry.asset.name}`">打开</RouterLink>
        <button v-else-if="entry.canApply" type="button" class="asset-card-action" :aria-label="`申请使用 ${entry.asset.name}`" @click="start(entry.asset)">
          {{ entry.status === '未通过' ? '重新申请' : '申请使用' }}
        </button>
      </template>
    </AssetCard>
  </div>
  <el-empty v-else class="asset-empty" :description="search.trim() ? '没有符合搜索条件的资产' : '暂无开放申请的资产'" :image-size="80">
    <el-button v-if="search.trim()" @click="emit('clearSearch')">清除搜索</el-button>
  </el-empty>

  <AssetRequestDialog v-model="open" :asset="selected" />
</template>

<style scoped>
.availability-note, .review-note { margin: 0 0 12px; color: var(--text-secondary); font-size: 13px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.review-note { padding: 7px 9px; border-radius: var(--radius-surface); background: var(--surface-muted); }
</style>
