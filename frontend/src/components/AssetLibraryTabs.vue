<script setup lang="ts">
import { useRoute } from 'vue-router'
import { isAssetDiscovery } from '@/resourceNavigation'

const route = useRoute()
const tabs = [{ label: '我的', value: undefined }, { label: '发现', value: 'discover' }] as const
</script>

<template>
  <nav class="page-tabs" aria-label="资产目录页签">
    <RouterLink v-for="tab in tabs" :key="tab.label" :to="{ query: { ...route.query, scope: undefined, tab: tab.value } }" custom v-slot="{ href, navigate }">
      <a :href="href" class="page-tab" :aria-current="isAssetDiscovery(route.query) === !!tab.value ? 'page' : undefined" @click="navigate">{{ tab.label }}</a>
    </RouterLink>
  </nav>
</template>
