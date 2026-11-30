<script setup lang="ts">
import type { LucideIcon } from 'lucide-vue-next'
import type { RouteLocationRaw } from 'vue-router'
import type { AssetType } from '@/assetAccess'
import { assetTypeIcons } from '@/resourceNavigation'

defineProps<{ type: AssetType; name: string; description?: string; status?: string; metadata?: string; icon?: LucideIcon; detail?: RouteLocationRaw; detailLabel?: string }>()

const statusTones: Record<string, string> = {
  可用: 'positive', 已获得: 'positive', 已添加: 'positive',
  未连接: 'warning', 审核中: 'warning', 未通过: 'negative',
}
</script>

<template>
  <article class="asset-card">
    <div class="asset-card-top">
      <span class="asset-card-icon" aria-hidden="true"><component :is="icon ?? assetTypeIcons.get(type)" :size="22" :stroke-width="1.7" /></span>
      <span v-if="status" class="asset-card-status" :data-tone="statusTones[status] ?? 'neutral'">{{ status }}</span>
    </div>
    <h2 class="asset-card-title">
      <RouterLink v-if="detail" class="asset-card-detail-link" :to="detail">{{ name }}</RouterLink>
      <template v-else>{{ name }}</template>
    </h2>
    <p v-if="description" class="asset-card-description">{{ description }}</p>
    <slot name="notice" />
    <footer v-if="metadata || $slots.action || detail" class="asset-card-footer">
      <span v-if="metadata" class="asset-card-metadata">{{ metadata }}</span>
      <div v-if="$slots.action" class="asset-card-actions"><slot name="action" /></div>
      <span v-else-if="detail" class="asset-card-detail-label" aria-hidden="true">{{ detailLabel ?? '查看详情' }}</span>
    </footer>
  </article>
</template>

<style scoped>
.asset-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 202px;
  padding: 19px 20px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-surface);
  background: var(--surface);
  color: var(--text);
}
.asset-card:has(.asset-card-detail-link:hover) { border-color: var(--asset-link); }
.asset-card-detail-link::after { position: absolute; inset: 0; border-radius: var(--radius-surface); content: ''; }
.asset-card-detail-link:focus-visible { outline: none; }
.asset-card-detail-link:focus-visible::after { outline: 2px solid var(--accent); outline-offset: 2px; }
.asset-card-detail-link:hover { color: var(--asset-link); }
.asset-card-detail-label { margin-inline-start: auto; color: var(--asset-link); font-size: 13px; font-weight: 620; }
.asset-card:focus-within { border-color: var(--line-strong); }
.asset-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.asset-card-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-surface);
  background: var(--soft);
  color: var(--asset-link, #2347d9);
}
.asset-card-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  background: var(--surface-muted);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 650;
  line-height: 1.5;
  white-space: nowrap;
}
.asset-card-status::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.asset-card-status[data-tone='positive'] { background: #eaf5ed; color: #24533a; }
.asset-card-status[data-tone='warning'] { background: #fff3df; color: #694311; }
.asset-card-status[data-tone='negative'] { background: #fceef0; color: #832f38; }
.asset-card-title {
  margin: 12px 0 6px;
  font-size: 18px;
  font-weight: 640;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.asset-card-description {
  margin: 0 0 12px;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.asset-card-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: auto;
  padding-top: 9px;
  border-top: 1px solid var(--line);
}
.asset-card-metadata { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.asset-card-actions { position: relative; z-index: 1; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; margin-inline-start: auto; }
.asset-card-actions :deep(.asset-card-action) {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  padding-inline: 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--asset-link);
  font-size: 13px;
  font-weight: 620;
}
.asset-card-actions :deep(.asset-card-action::after) {
  content: '';
  width: 6px;
  height: 6px;
  border-block-start: 1.5px solid currentColor;
  border-inline-end: 1.5px solid currentColor;
  transform: rotate(45deg);
}
.asset-card-actions :deep(.asset-card-action:hover) { background: var(--soft); border-color: var(--asset-link); }
.asset-card-actions :deep(.asset-card-action:active) { background: #e3eaff; color: var(--accent-active); }
@container asset-catalog (max-width: 520px) {
  .asset-card { min-height: 0; padding: 16px; }
  .asset-card-actions :deep(.asset-card-action) { min-height: 36px; }
}
</style>
