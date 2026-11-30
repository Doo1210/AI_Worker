<script setup lang="ts">
import { computed, ref } from 'vue'
import { FileText, FolderOpen } from 'lucide-vue-next'
import type { AssetDetailSection } from '@/assetDetailContent'
import DetailBlock from './DetailBlock.vue'

const props = defineProps<{ title: string; description?: string; sections: AssetDetailSection[]; discover: boolean }>()
const active = ref('instructions')
const instructions = computed(() => props.sections.filter(section => section.title !== '参考资料'))
const entryPath = computed(() => instructions.value.some(section => section.title === '使用指令') ? 'SKILL.md' : '使用说明')
const files = computed(() => props.sections.find(section => section.title === '参考资料')?.entries ?? [])
const packageFiles = computed(() => [{ id: 'instructions', name: entryPath.value }, ...files.value.map(item => ({ id: item.title, name: item.meta ?? item.title }))])
const fileFolders = computed(() => {
  const folders = new Map<string, typeof packageFiles.value>()
  for (const file of packageFiles.value.slice(1)) {
    const parts = file.name.split('/')
    const folder = parts.slice(0, -1).join('/')
    const items = folders.get(folder) ?? []
    items.push(file)
    folders.set(folder, items)
  }
  return [...folders]
})
const currentFile = computed(() => files.value.find(item => item.title === active.value))
const currentPath = computed(() => currentFile.value?.meta ?? currentFile.value?.title ?? entryPath.value)
</script>

<template>
  <div v-if="discover" class="skill-intro">
    <p v-if="description" class="skill-description">{{ description }}</p>
    <DetailBlock v-for="section in sections" :key="section.title" :section="section" />
  </div>
  <div v-else class="skill-package">
    <aside class="skill-files" aria-label="技能包文件">
      <header><FolderOpen :size="17" aria-hidden="true" /><h2>{{ files.length ? '技能包' : '技能内容' }}</h2></header>
      <ul class="skill-file-tree">
        <li><button type="button" :aria-current="active === 'instructions' ? 'true' : undefined" @click="active = 'instructions'"><FileText :size="15" aria-hidden="true" /><span>{{ entryPath }}</span></button></li>
        <li v-for="[folder, items] in fileFolders" :key="folder" class="skill-folder">
          <span v-if="folder" class="skill-folder-name"><FolderOpen :size="14" aria-hidden="true" />{{ folder }}</span>
          <ul :class="{ 'skill-nested-files': folder }">
            <li v-for="file in items" :key="file.id"><button type="button" :aria-label="file.name" :aria-current="active === file.id ? 'true' : undefined" @click="active = file.id"><FileText :size="15" aria-hidden="true" /><span>{{ file.name.split('/').at(-1) }}</span></button></li>
          </ul>
        </li>
      </ul>
      <label v-if="files.length" class="skill-file-select">文件
        <select v-model="active" class="filter-field" aria-label="切换技能文件">
          <option v-for="file in packageFiles" :key="file.id" :value="file.id">{{ file.name }}</option>
        </select>
      </label>
    </aside>
    <article class="skill-reader" aria-label="技能文件阅读区">
      <header class="skill-reader-path"><FileText :size="15" aria-hidden="true" /><span :title="currentPath">{{ currentPath }}</span></header>
      <div :key="active" class="skill-reader-scroll" tabindex="0" role="region" :aria-label="currentPath + ' 正文'">
        <div v-if="currentFile" class="skill-reader-body">
          <h2>{{ currentFile.title }}</h2><p>{{ currentFile.text }}</p>
          <section v-for="part in currentFile.paragraphs" :key="part.heading"><h3>{{ part.heading }}</h3><p>{{ part.body }}</p></section>
        </div>
        <div v-else class="skill-reader-body">
          <h2>{{ title }}</h2>
          <p v-if="description">{{ description }}</p>
          <DetailBlock v-for="section in instructions" :key="section.title" :section="section" />
        </div>
      </div>
    </article>
  </div>
</template>

<style scoped>
.skill-package { display: grid; grid-template-columns: clamp(165px, 28cqi, 220px) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); height: clamp(340px, calc(100dvh - 168px), 660px); border: 1px solid var(--line); border-radius: var(--radius-surface); overflow: clip; }
.skill-files { display: grid; grid-template-rows: 44px minmax(0, 1fr); min-width: 0; min-height: 0; border-inline-end: 1px solid var(--line); background: var(--surface-muted); }
.skill-files header, .skill-reader-path { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 0 14px; border-bottom: 1px solid var(--line); }
.skill-files header svg, .skill-reader-path svg { flex: none; color: var(--accent); }
.skill-files h2 { margin: 0; font-size: 14px; }
.skill-files ul { margin: 0; padding: 0; list-style: none; }
.skill-files .skill-file-tree { padding: 7px; overflow-y: auto; overscroll-behavior-y: contain; }
.skill-files button { display: flex; align-items: center; gap: 7px; width: 100%; padding: 8px; border: 1px solid transparent; border-radius: 6px; background: transparent; text-align: start; font-size: 13px; }
.skill-files button:hover, .skill-files button[aria-current='true'] { background: var(--surface); }
.skill-files button[aria-current='true'] { border-color: var(--line); color: var(--accent); font-weight: 650; }
.skill-files button svg { flex: none; }
.skill-files button span { min-width: 0; overflow-wrap: anywhere; }
.skill-folder { margin-top: 5px; }
.skill-folder-name { display: flex; align-items: center; gap: 7px; padding: 5px 9px; color: var(--muted); font-size: 12px; }
.skill-files .skill-nested-files { padding-inline-start: 15px; }
.skill-file-select { display: none; }
.skill-reader { display: grid; grid-template-rows: 44px minmax(0, 1fr); min-width: 0; min-height: 0; }
.skill-reader-path { color: var(--muted); font-family: ui-monospace, monospace; font-size: 12px; }
.skill-reader-path span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.skill-reader-scroll { min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; scrollbar-gutter: stable; overflow-anchor: none; }
.skill-reader-scroll:focus-visible { outline-offset: -2px; }
.skill-reader-body { display: grid; max-width: 72ch; margin-inline: auto; gap: 18px; padding: clamp(16px, 3.2cqi, 28px); }
.skill-reader-body h2 { margin: 0; font-size: 22px; overflow-wrap: anywhere; }
.skill-reader-body h3 { margin: 0 0 6px; font-size: 15px; }
.skill-reader-body p, .skill-description { margin: 0; color: var(--text-secondary); line-height: 1.65; overflow-wrap: anywhere; }
.skill-intro { display: grid; align-content: start; gap: 18px; }
@container asset-detail-main (max-width: 520px) {
  .skill-package { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: clamp(320px, calc(100dvh - 150px), 580px); }
  .skill-files { display: block; border-inline-end: 0; }
  .skill-files header, .skill-files ul { display: none; }
  .skill-file-select { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px; padding: 9px 12px; border-bottom: 1px solid var(--line); font-size: 13px; }
  .skill-file-select select { min-width: 0; width: 100%; text-overflow: ellipsis; }
}
@container asset-detail (max-width: 830px) {
  .skill-reader-scroll { overscroll-behavior-y: auto; }
}
</style>
