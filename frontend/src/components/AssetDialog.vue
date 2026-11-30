<script setup lang="ts">
import type { LucideIcon } from 'lucide-vue-next'
import type { AssetType } from '@/assetAccess'
import { assetTypeIcons } from '@/resourceNavigation'

defineProps<{
  type: AssetType
  title: string
  context?: string
  description?: string
  facts?: { label: string; value: string }[]
  icon?: LucideIcon
}>()
const open = defineModel<boolean>({ required: true })
</script>

<template>
  <el-dialog v-model="open" :title="title" class="asset-dialog" width="min(620px, calc(100vw - 24px))" append-to-body align-center>
    <template #header="{ titleId }">
      <div class="asset-dialog-heading">
        <span class="asset-dialog-icon" aria-hidden="true"><component :is="icon ?? assetTypeIcons.get(type)" :size="22" :stroke-width="1.7" /></span>
        <div class="asset-dialog-heading-text">
          <p v-if="context" class="asset-dialog-context">{{ context }}</p>
          <h2 :id="titleId">{{ title }}</h2>
        </div>
      </div>
    </template>
    <div class="asset-dialog-content">
      <p v-if="description" class="asset-dialog-description">{{ description }}</p>
      <dl v-if="facts?.length" class="asset-dialog-facts">
        <div v-for="fact in facts" :key="fact.label">
          <dt>{{ fact.label }}</dt>
          <dd>{{ fact.value }}</dd>
        </div>
      </dl>
      <slot />
    </div>
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </el-dialog>
</template>

<style>
.asset-dialog.el-dialog { --el-dialog-padding-primary: 0px; --el-dialog-border-radius: 14px; }
.asset-dialog .el-dialog__header { margin: 0; padding: 22px 58px 18px 24px; border-bottom: 1px solid var(--line); }
.asset-dialog .el-dialog__headerbtn { inset-block-start: 15px; inset-inline-end: 14px; width: 36px; height: 36px; }
.asset-dialog .el-dialog__body { padding: 0; }
.asset-dialog .el-dialog__footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding: 14px 24px; border-top: 1px solid var(--line); }
.asset-dialog .el-dialog__footer .el-button { margin: 0; }
.asset-dialog-heading { display: flex; align-items: center; gap: 12px; color: var(--text); }
.asset-dialog-heading-text { min-width: 0; }
.asset-dialog-icon { display: grid; flex: none; width: 42px; height: 42px; place-items: center; border-radius: var(--radius-surface); background: var(--soft); color: var(--accent); }
.asset-dialog-context { margin: 0 0 3px; color: var(--text-secondary); font-size: 12px; }
.asset-dialog-heading h2 { margin: 0; font-size: 21px; font-weight: 650; line-height: 1.3; overflow-wrap: anywhere; }
.asset-dialog-content { display: grid; gap: 16px; max-height: min(62vh, calc(100dvh - 175px)); overflow-y: auto; padding: 20px 24px; color: var(--text); }
.asset-dialog-description { margin: 0; color: var(--text-secondary); line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.asset-dialog-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(154px, 100%), 1fr)); gap: 12px 16px; margin: 0; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius-surface); background: var(--surface-muted); }
.asset-dialog-facts dt { margin-bottom: 4px; color: var(--text-secondary); font-size: 12px; }
.asset-dialog-facts dd { margin: 0; color: var(--text); font-weight: 620; overflow-wrap: anywhere; }
.asset-dialog-section { display: grid; gap: 8px; padding-top: 13px; border-top: 1px solid var(--line); }
.asset-dialog-section h3 { margin: 0; font-size: 14px; font-weight: 650; }
.asset-dialog-section > p { margin: 0; color: var(--text-secondary); line-height: 1.6; overflow-wrap: anywhere; }
@media (max-width: 480px) {
  .asset-dialog .el-dialog__header { padding: 16px 52px 14px 16px; }
  .asset-dialog .el-dialog__headerbtn { inset-block-start: 10px; inset-inline-end: 8px; }
  .asset-dialog-content { padding: 16px; }
  .asset-dialog .el-dialog__footer { padding: 12px 16px; }
  .asset-dialog-heading h2 { font-size: 18px; }
  .asset-dialog-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; padding: 12px; }
}
</style>
