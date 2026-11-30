<script setup lang="ts">
import { computed, useId } from 'vue'
import { Search } from 'lucide-vue-next'
import type { AssetType } from '@/assetAccess'
import { useAssetAccessStore } from '@/stores/assetAccess'
import AssetDiscovery from './AssetDiscovery.vue'
import AssetLibraryTabs from './AssetLibraryTabs.vue'
import PageHeader from './PageHeader.vue'

const props = defineProps<{
  type: AssetType
  title?: string
  discover: boolean
  customDiscovery?: boolean
  searchLabel: string
  count: number
}>()
const search = defineModel<string>('search', { required: true })
const access = useAssetAccessStore()
const searchId = useId()
const title = computed(() => props.title ?? props.type)
const showAssetDiscovery = computed(() => props.discover && !props.customDiscovery)
const discoveryEntries = computed(() => {
  if (!showAssetDiscovery.value) return []
  const term = search.value.trim().toLowerCase()
  return access.discoveryEntries.filter(({ asset }) => asset.type === props.type
    && `${asset.name} ${asset.description}`.toLowerCase().includes(term))
})
const resultCount = computed(() => showAssetDiscovery.value ? discoveryEntries.value.length : props.count)
</script>

<template>
  <section class="page-surface page-with-control-inset asset-catalog" :data-asset-type="title" :aria-label="title">
    <PageHeader :title="title">
      <template v-if="$slots.actions && !discover" #actions><slot name="actions" /></template>
      <AssetLibraryTabs />
      <div class="page-toolbar page-tab-toolbar">
        <el-input :id="searchId" v-model="search" :aria-label="searchLabel" class="filter-field asset-catalog-search" clearable>
          <template #prefix>
            <label :for="searchId" class="asset-search-label"><Search :size="16" aria-hidden="true" />{{ searchLabel }}</label>
          </template>
        </el-input>
        <p class="asset-catalog-count" role="status">{{ resultCount }} 项{{ title === 'MCP' ? ' MCP' : title }}</p>
      </div>
    </PageHeader>

    <AssetDiscovery v-if="showAssetDiscovery" :type="type" :entries="discoveryEntries" :search="search" @clear-search="search = ''" />
    <slot v-else />
  </section>
</template>

<style scoped>
.asset-catalog {
  container-name: asset-catalog;
  --asset-link: #2347d9;
  background: var(--surface);
}
.asset-catalog-search {
  flex: 0 1 280px;
  min-width: 0;
  --filter-border: #8e8b8b;
  --filter-hover-border: var(--muted);
}
.asset-catalog-search :deep(.el-input__wrapper.is-focus) { outline: 2px solid var(--accent); outline-offset: 2px; }
.asset-catalog-search :deep(.el-input__prefix-inner) { pointer-events: auto; }
.asset-catalog-search :deep(.el-input__clear) { color: var(--muted); }
.asset-search-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-inline-end: 9px;
  color: var(--text-secondary);
  font-size: 13px;
  white-space: nowrap;
  cursor: text;
}
.asset-catalog-count {
  flex: none;
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.asset-catalog :deep(.asset-grid) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}
.asset-catalog :deep(.asset-empty) {
  margin: var(--page-body-start) var(--page-control-inline);
  padding-block: 30px;
}
@container asset-catalog (max-width: 520px) {
  .asset-catalog :deep(.asset-grid) { gap: 12px; }
}
@container asset-catalog (min-width: 700px) {
  .asset-catalog :deep(.asset-grid) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container asset-catalog (min-width: 1060px) {
  .asset-catalog :deep(.asset-grid) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container asset-catalog (min-width: 1420px) {
  .asset-catalog:not([data-asset-type='模型'], [data-asset-type='工作台'], [data-asset-type='能力扩展']) :deep(.asset-grid) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
</style>
