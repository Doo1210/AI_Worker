<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { capabilityExtensionCatalog } from '@/assetAccess'
import AssetCard from '@/components/AssetCard.vue'
import AssetCatalog from '@/components/AssetCatalog.vue'
import { assetDetailLocation, capabilityExtensionIcons, capabilityExtensionLocation, isAssetDiscovery } from '@/resourceNavigation'
import { useAssetAccessStore } from '@/stores/assetAccess'
import { usePlatformStore } from '@/stores/platform'

const route = useRoute()
const router = useRouter()
const platform = usePlatformStore()
const access = useAssetAccessStore()
const discover = computed(() => isAssetDiscovery(route.query))
const search = computed({
  get: () => typeof route.query.q === 'string' ? route.query.q : '',
  set: (value: string) => { void router.replace({ query: { ...route.query, q: value || undefined } }) },
})
const myExtensions = computed(() => capabilityExtensionCatalog.filter(item => access.hasAccess(item, platform.currentUser.id)
  && `${item.name} ${item.description}`.toLowerCase().includes(search.value.trim().toLowerCase())))
</script>

<template>
  <AssetCatalog v-model:search="search" type="能力扩展" :discover="discover" search-label="搜索能力扩展" :count="myExtensions.length">
    <div v-if="myExtensions.length" class="page-body asset-grid">
      <AssetCard v-for="item in myExtensions" :key="item.id" type="能力扩展" :name="item.name" :description="item.description"
        :icon="capabilityExtensionIcons.get(item.id)" status="可用" :detail="assetDetailLocation(item, route.query)">
        <template #action>
          <RouterLink class="asset-card-action" :to="capabilityExtensionLocation(item.id)" :aria-label="`打开${item.name}`">打开</RouterLink>
        </template>
      </AssetCard>
    </div>
    <el-empty v-else class="asset-empty" :description="search.trim() ? '没有符合搜索条件的能力扩展' : '暂无可用能力扩展'" :image-size="80">
      <el-button v-if="search.trim()" @click="search = ''">清除搜索</el-button>
    </el-empty>
  </AssetCatalog>
</template>
