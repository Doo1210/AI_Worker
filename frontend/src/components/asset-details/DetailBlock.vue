<script setup lang="ts">
import type { AssetDetailSection } from '@/assetDetailContent'

defineProps<{ section: AssetDetailSection; codePanel?: boolean }>()
</script>

<template>
  <section class="detail-block" :class="{ 'detail-block-code': codePanel }">
    <h2>{{ section.title }}</h2>
    <p v-if="section.description">{{ section.description }}</p>
    <ol v-if="section.steps?.length">
      <li v-for="step in section.steps" :key="step">{{ step }}</li>
    </ol>
    <div v-if="section.columns && section.rows?.length" class="detail-table" tabindex="0" role="region" :aria-label="section.title">
      <table>
        <thead><tr><th v-for="column in section.columns" :key="column" scope="col">{{ column }}</th></tr></thead>
        <tbody><tr v-for="row in section.rows" :key="row.join('|')"><td v-for="(column, index) in section.columns" :key="column">{{ row[index] }}</td></tr></tbody>
      </table>
    </div>
    <dl v-if="section.entries?.length" class="detail-definition-list">
      <div v-for="entry in section.entries" :key="entry.title">
        <dt>{{ entry.title }} <small v-if="entry.meta">{{ entry.meta }}</small></dt>
        <dd>{{ entry.text }}</dd>
      </div>
    </dl>
    <pre v-if="section.code"><code>{{ section.code }}</code></pre>
  </section>
</template>

<style scoped>
.detail-block { display: grid; align-content: start; gap: 12px; min-width: 0; }
.detail-block h2 { margin: 0; color: var(--text); font-size: 16px; line-height: 1.35; font-weight: 670; }
.detail-block p, .detail-block ol, .detail-definition-list dd { margin: 0; color: var(--text-secondary); line-height: 1.65; overflow-wrap: anywhere; }
.detail-block ol { display: grid; gap: 8px; padding-inline-start: 22px; }
.detail-block li::marker { color: var(--accent); font-weight: 630; }
.detail-table { min-width: 0; overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius-surface); }
.detail-table table { width: 100%; border-collapse: collapse; font-size: 13px; }
.detail-table :is(th, td) { padding: 10px 12px; border-bottom: 1px solid var(--line); text-align: start; overflow-wrap: anywhere; vertical-align: top; }
.detail-table tr:last-child td { border-bottom: 0; }
.detail-table th { background: var(--surface-muted); color: var(--text-secondary); font-weight: 630; white-space: nowrap; }
.detail-definition-list { display: grid; gap: 12px; margin: 0; }
.detail-definition-list dt { margin-bottom: 3px; font-weight: 640; overflow-wrap: anywhere; }
.detail-definition-list small { margin-inline-start: 6px; color: var(--muted); font-size: 12px; }
.detail-block pre { overflow: auto; max-width: 100%; margin: 0; padding: 12px; border-radius: var(--radius-surface); background: var(--surface-muted); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.detail-block-code { padding: 16px; border-radius: var(--radius-surface); background: #18253a; color: #e6eefb; }
.detail-block-code h2 { color: #f2f6ff; }
.detail-block-code pre { padding: 0; background: transparent; color: inherit; }
</style>
