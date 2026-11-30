<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import { ChevronRight } from 'lucide-vue-next'

defineProps<{ references: { id: string; name: string; kind: string; to: RouteLocationRaw }[]; discover: boolean }>()
</script>

<template>
  <section class="detail-references">
    <h2>配置引用</h2>
    <ul v-if="references.length">
      <li v-for="item in references" :key="`${item.kind}:${item.id}`">
        <RouterLink :to="item.to">
          <span><small>{{ item.kind }}</small>{{ item.name }}</span>
          <ChevronRight :size="15" aria-hidden="true" />
        </RouterLink>
      </li>
    </ul>
    <p v-else>{{ discover ? '获授权后，可在「我的」查看配置引用。' : '暂无可查看的配置引用。' }}</p>
  </section>
</template>

<style scoped>
.detail-references { min-width: 0; padding: 16px; border: 1px solid var(--line); border-radius: var(--radius-surface); background: var(--surface); }
.detail-references h2 { margin: 0 0 9px; color: var(--text); font-size: 14px; font-weight: 650; }
.detail-references ul { margin: 0; padding: 0; list-style: none; }
.detail-references li { border-top: 1px solid var(--line); }
.detail-references a { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 0; color: var(--accent); font-size: 13px; overflow-wrap: anywhere; }
.detail-references li:last-child a { padding-bottom: 2px; }
.detail-references a:hover { text-decoration: underline; }
.detail-references a small { display: block; margin-bottom: 2px; color: var(--muted); font-size: 12px; }
.detail-references a svg { flex: none; }
.detail-references p { margin: 0; padding-top: 9px; border-top: 1px solid var(--line); color: var(--text-secondary); font-size: 13px; line-height: 1.6; }
</style>
