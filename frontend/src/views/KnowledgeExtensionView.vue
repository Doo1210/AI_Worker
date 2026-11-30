<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { capabilityExtensionDirectories } from '@/assetAccess'
import { knowledgeDirectoryAssets } from '@/assetDetailContent'
import AssetCard from '@/components/AssetCard.vue'
import AssetCatalog from '@/components/AssetCatalog.vue'
import { assetDetailLocation, capabilityExtensionIcons, isAssetDiscovery } from '@/resourceNavigation'

const route = useRoute()
const router = useRouter()
const extension = computed(() => capabilityExtensionDirectories.find(item => item.id === route.params.id))
const discover = computed(() => isAssetDiscovery(route.query))
const search = computed({
  get: () => typeof route.query.q === 'string' ? route.query.q : '',
  set: (value: string) => { void router.replace({ query: { ...route.query, q: value || undefined } }) },
})
const visible = computed(() => {
  if (!extension.value) return []
  const term = search.value.trim().toLowerCase()
  return knowledgeDirectoryAssets[extension.value.id].filter(item => {
    if (!!item.discover !== discover.value) return false
    if (!term) return true
    const values = [...item.overview, ...item.sections].flatMap(section => [
      section.description, ...(section.rows ?? []).flat(), ...(section.steps ?? []),
      ...(section.entries ?? []).flatMap(entry => [entry.title, entry.text, entry.meta]),
    ])
    return [item.name, item.description, ...values].join(' ').toLowerCase().includes(term)
  })
})
</script>

<template>
  <AssetCatalog v-if="extension" v-model:search="search" type="能力扩展" :title="extension.directoryName" :discover="discover"
    :search-label="`搜索${extension.directoryName}`" :count="visible.length" custom-discovery>
    <div v-if="visible.length" class="page-body asset-grid">
      <AssetCard v-for="item in visible" :key="item.id" type="能力扩展" :name="item.name" :description="item.description"
        :icon="capabilityExtensionIcons.get(extension.id)" :status="discover ? undefined : '可用'" :metadata="discover ? '目录模板' : '平台内置'"
        :detail="assetDetailLocation({ kind: extension.id, id: item.id }, route.query)" />
    </div>
    <el-empty v-else class="asset-empty" :description="`没有符合搜索条件的${extension.directoryName}`" :image-size="80">
      <el-button @click="search = ''">清除搜索</el-button>
    </el-empty>
  </AssetCatalog>
</template>
