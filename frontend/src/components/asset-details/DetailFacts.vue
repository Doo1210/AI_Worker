<script setup lang="ts">
import type { AssetDetailFact } from '@/assetDetailContent'

defineProps<{ title: string; facts: AssetDetailFact[] }>()
</script>

<template>
  <section v-if="facts.length" class="detail-facts">
    <h2>{{ title }}</h2>
    <dl>
      <div v-for="fact in facts" :key="fact.label">
        <dt>{{ fact.label }}</dt>
        <dd :class="{ 'is-ready': ['状态', '申请状态'].includes(fact.label) && ['可用', '已获得'].includes(fact.value) }">{{ fact.value }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.detail-facts { align-self: start; min-width: 0; border: 1px solid var(--line); border-radius: var(--radius-surface); padding: 16px; background: var(--surface); }
.detail-facts h2 { margin: 0 0 9px; color: var(--text); font-size: 14px; font-weight: 650; }
.detail-facts dl { margin: 0; }
.detail-facts dl > div { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.3fr); gap: 8px 12px; align-items: baseline; padding: 9px 0; border-top: 1px solid var(--line); }
.detail-facts dl > div:last-child { padding-bottom: 2px; }
.detail-facts dt { font-size: 13px; color: var(--muted); }
.detail-facts dd { margin: 0; font-size: 13px; font-weight: 610; text-align: end; overflow-wrap: anywhere; }
.detail-facts dd.is-ready { color: #24533a; }
</style>
