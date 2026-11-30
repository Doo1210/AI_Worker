<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDownRight, ArrowUpRight, Cpu } from 'lucide-vue-next'
import type { AssetDetailSection } from '@/assetDetailContent'
import DetailBlock from './DetailBlock.vue'

const props = defineProps<{ description?: string; sections: AssetDetailSection[]; discover: boolean }>()
const current = ref<'overview' | 'config'>('overview')
const task = computed(() => props.sections.find(section => section.title === '参考任务')?.entries?.[0])
const output = computed(() => props.sections.find(section => section.title === '参考任务')?.entries?.[1])
const overview = computed(() => props.discover ? props.sections : props.sections.filter(section => section.title === '使用边界'))
const configuration = computed(() => props.sections.filter(section => ['任务配置建议', '使用边界'].includes(section.title)))
</script>

<template>
  <div class="model-main">
    <nav v-if="!discover" class="page-tabs detail-tabs" aria-label="模型详情">
      <button type="button" class="page-tab" :aria-pressed="current === 'overview'" @click="current = 'overview'">概览</button>
      <button type="button" class="page-tab" :aria-pressed="current === 'config'" @click="current = 'config'">配置说明</button>
    </nav>
    <template v-if="current === 'overview'">
      <section v-if="description" class="model-overview">
        <Cpu :size="22" aria-hidden="true" />
        <div><h2>模型用途</h2><p>{{ description }}</p></div>
      </section>
      <section v-if="task" class="model-task">
        <h2>{{ task.title }}</h2>
        <div class="model-example">
          <div><h3><ArrowUpRight :size="16" aria-hidden="true" />任务输入</h3><p>{{ task.text }}</p></div>
          <div v-if="output"><h3><ArrowDownRight :size="16" aria-hidden="true" />预期输出</h3><p>{{ output.text }}</p></div>
        </div>
      </section>
      <DetailBlock v-for="section in overview" :key="section.title" :section="section" />
    </template>
    <template v-else>
      <DetailBlock v-for="section in configuration" :key="section.title" :section="section" />
    </template>
  </div>
</template>

<style scoped>
.model-main { display: grid; min-width: 0; gap: 20px; }
.detail-tabs { padding: 0; }
.model-overview { display: flex; align-items: flex-start; gap: 12px; padding: 17px; border: 1px solid var(--line); border-radius: var(--radius-surface); background: var(--soft); }
.model-overview svg { flex: none; color: var(--accent); }
.model-overview h2, .model-task h2 { margin: 0 0 8px; font-size: 17px; }
.model-overview p, .model-example p { margin: 0; color: var(--text-secondary); line-height: 1.65; overflow-wrap: anywhere; }
.model-example { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: var(--radius-surface); }
.model-example > div { padding: 15px; }
.model-example > div + div { border-inline-start: 1px solid var(--line); background: var(--surface-muted); }
.model-example h3 { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; font-size: 13px; }
.model-example h3 svg { color: var(--accent); }
@container asset-detail-main (max-width: 420px) {
  .model-example { grid-template-columns: minmax(0, 1fr); }
  .model-example > div + div { border-inline-start: 0; border-top: 1px solid var(--line); }
}
</style>
