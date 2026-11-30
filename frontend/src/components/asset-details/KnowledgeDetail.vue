<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ArrowLeft, BookOpen, ChevronRight, FileText, Search } from 'lucide-vue-next'
import type { AssetDetailSection } from '@/assetDetailContent'
import DetailBlock from './DetailBlock.vue'

const props = defineProps<{ description?: string; sections: AssetDetailSection[]; discover: boolean }>()
const page = ref<'documents' | 'info'>('documents')
const query = ref('')
const category = ref('')
const selectedTitle = ref('')
const reading = ref(false)
const documentList = ref<HTMLElement>()
const backButton = ref<HTMLButtonElement>()
const documents = computed(() => (props.sections.find(section => section.title === '知识文档')?.entries ?? []).map(document => {
  const [group = '文档', version] = (document.meta || '文档').split(' · ')
  return { ...document, group, version }
}))
const groups = computed(() => [...new Set(documents.value.map(document => document.group))])
const visibleDocuments = computed(() => {
  const term = query.value.trim().toLowerCase()
  return documents.value.filter(document => (!category.value || document.group === category.value)
    && (!term || [document.title, document.group, document.version, document.text,
      ...(document.paragraphs ?? []).flatMap(part => [part.heading, part.body])].join(' ').toLowerCase().includes(term)))
})
const selected = computed(() => visibleDocuments.value.find(document => document.title === selectedTitle.value) ?? visibleDocuments.value[0])
const information = computed(() => props.sections.filter(section => section.title !== '知识文档'))
const previewTopics = computed(() => props.sections.find(section => section.title === '主题目录'))

async function openDocument(title: string) {
  selectedTitle.value = title
  reading.value = true
  await nextTick()
  if (backButton.value?.getClientRects().length) backButton.value.focus()
}

async function backToDocuments() {
  reading.value = false
  await nextTick()
  documentList.value?.querySelector<HTMLButtonElement>('button[aria-current="true"]')?.focus()
}
</script>

<template>
  <div v-if="discover" class="knowledge-info">
    <p v-if="description" class="knowledge-description">{{ description }}</p>
    <section v-if="previewTopics?.rows?.length" class="knowledge-preview-topics">
      <h2>主题目录</h2>
      <ul>
        <li v-for="topic in previewTopics.rows" :key="topic[0]">
          <FileText :size="17" aria-hidden="true" /><div><strong>{{ topic[0] }}</strong><small>{{ topic[1] }}</small></div>
        </li>
      </ul>
    </section>
    <DetailBlock v-for="section in sections.filter(item => item !== previewTopics)" :key="section.title" :section="section" />
  </div>
  <div v-else class="knowledge-detail">
    <nav class="page-tabs detail-tabs" aria-label="知识库详情">
      <button class="page-tab" type="button" :aria-pressed="page === 'documents'" @click="page = 'documents'"><FileText :size="15" aria-hidden="true" />文档</button>
      <button class="page-tab" type="button" :aria-pressed="page === 'info'" @click="page = 'info'"><BookOpen :size="15" aria-hidden="true" />使用说明</button>
    </nav>

    <div v-if="page === 'documents'" class="knowledge-library" :data-reading="reading">
      <aside class="knowledge-catalog" aria-label="知识文档列表">
        <div class="knowledge-catalog-tools">
          <div class="knowledge-catalog-heading"><h2>文档目录</h2><span role="status">{{ visibleDocuments.length }} 份文档</span></div>
          <label class="filter-search knowledge-search">
            <Search :size="15" aria-hidden="true" />
            <input v-model="query" type="search" aria-label="搜索知识文档" placeholder="搜索标题或正文" />
          </label>
          <div v-if="groups.length > 1" class="knowledge-filters" role="group" aria-label="文档分类">
            <button type="button" :aria-pressed="!category" @click="category = ''">全部</button>
            <button v-for="group in groups" :key="group" type="button" :aria-pressed="category === group" @click="category = group">{{ group }}</button>
          </div>
        </div>
        <ul v-if="visibleDocuments.length" ref="documentList" class="knowledge-documents">
          <li v-for="document in visibleDocuments" :key="document.title">
            <button type="button" :aria-current="selected?.title === document.title ? 'true' : undefined" @click="openDocument(document.title)">
              <span class="document-icon"><FileText :size="16" aria-hidden="true" /></span>
              <span class="document-title"><strong>{{ document.title }}</strong><small>{{ [document.group, document.version].filter(Boolean).join(' · ') }}</small></span>
              <ChevronRight class="document-chevron" :size="15" aria-hidden="true" />
            </button>
          </li>
        </ul>
        <p v-else class="knowledge-empty">{{ documents.length ? '没有匹配的文档' : '当前知识库暂无文档' }}</p>
      </aside>

      <article class="knowledge-reader" aria-label="文档阅读">
        <button ref="backButton" type="button" class="knowledge-back" @click="backToDocuments"><ArrowLeft :size="15" aria-hidden="true" />返回文档列表</button>
        <div v-if="selected" :key="selected.title" class="knowledge-reader-content">
          <header>
            <p>{{ [selected.group, selected.version].filter(Boolean).join(' · ') }}</p>
            <h2>{{ selected.title }}</h2>
          </header>
          <p class="knowledge-lead">{{ selected.text }}</p>
          <section v-for="part in selected.paragraphs" :key="part.heading">
            <h3>{{ part.heading }}</h3><p>{{ part.body }}</p>
          </section>
        </div>
        <p v-else class="knowledge-empty">{{ documents.length ? '调整搜索或分类以查看文档。' : '可从「使用说明」查看使用方式。' }}</p>
      </article>
    </div>

    <div v-else class="knowledge-info">
      <p v-if="description" class="knowledge-description">{{ description }}</p>
      <DetailBlock v-for="section in information" :key="section.title" :section="section" />
    </div>
  </div>
</template>

<style scoped>
.knowledge-detail { min-width: 0; }
.detail-tabs { padding: 0; margin-bottom: 14px; }
.knowledge-library { display: grid; grid-template-columns: clamp(205px, 31cqi, 284px) minmax(0, 1fr); min-height: 460px; border: 1px solid var(--line); border-radius: var(--radius-surface); overflow: clip; }
.knowledge-catalog { min-width: 0; border-inline-end: 1px solid var(--line); background: var(--surface-muted); }
.knowledge-catalog-tools { display: grid; gap: 12px; padding: 16px; border-bottom: 1px solid var(--line); }
.knowledge-catalog-heading { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 5px 10px; }
.knowledge-catalog-heading h2 { margin: 0; font-size: 15px; font-weight: 680; }
.knowledge-catalog-heading span { color: var(--muted); font-size: 12px; }
.knowledge-search { background: var(--surface); }
.knowledge-filters { display: flex; flex-wrap: wrap; gap: 5px; }
.knowledge-filters button { min-height: 28px; padding: 4px 8px; border: 1px solid transparent; border-radius: var(--radius-surface); background: transparent; color: var(--text-secondary); font-size: 12px; }
.knowledge-filters button:hover { background: var(--surface); }
.knowledge-filters button[aria-pressed='true'] { border-color: var(--line); background: var(--surface); color: var(--accent); font-weight: 650; }
.knowledge-documents { margin: 0; padding: 6px; list-style: none; }
.knowledge-documents button { display: flex; align-items: center; gap: 9px; width: 100%; padding: 9px; border: 1px solid transparent; border-radius: var(--radius-surface); background: transparent; text-align: start; }
.knowledge-documents button:hover { background: var(--surface); }
.knowledge-documents button[aria-current='true'] { border-color: var(--line); background: var(--surface); color: var(--accent); }
.document-icon { display: grid; flex: none; width: 30px; height: 32px; place-items: center; border-radius: 6px; color: var(--accent); background: var(--soft); }
.document-title { display: grid; flex: 1; min-width: 0; gap: 3px; overflow-wrap: anywhere; }
.document-title strong { font-size: 13px; font-weight: 650; }
.document-title small, .document-chevron { color: var(--muted); font-size: 12px; }
.knowledge-reader { min-width: 0; padding: clamp(16px, 4cqi, 40px); background: var(--surface); }
.knowledge-reader-content { max-width: 720px; margin: 0 auto; }
.knowledge-reader-content header { padding-bottom: 19px; border-bottom: 1px solid var(--line); }
.knowledge-reader-content header p, .knowledge-reader-content h2, .knowledge-reader-content h3 { margin: 0; }
.knowledge-reader-content header p { margin-bottom: 8px; color: var(--muted); font-size: 13px; }
.knowledge-reader-content h2 { font-size: clamp(22px, 2.6cqi, 30px); line-height: 1.25; overflow-wrap: anywhere; }
.knowledge-reader-content h3 { margin-bottom: 7px; font-size: 16px; }
.knowledge-reader-content section, .knowledge-lead { margin: 22px 0 0; }
.knowledge-reader-content section p, .knowledge-lead, .knowledge-description { margin-bottom: 0; color: var(--text-secondary); line-height: 1.75; overflow-wrap: anywhere; }
.knowledge-empty { padding: 12px; color: var(--muted); }
.knowledge-back { display: none; }
.knowledge-info { display: grid; align-content: start; gap: 17px; }
.knowledge-description { margin-top: 0; }
.knowledge-preview-topics { overflow: clip; border: 1px solid var(--line); border-radius: var(--radius-surface); }
.knowledge-preview-topics h2 { margin: 0; padding: 12px 14px; background: var(--surface-muted); font-size: 15px; }
.knowledge-preview-topics ul { margin: 0; padding: 0; list-style: none; }
.knowledge-preview-topics li { display: flex; align-items: center; gap: 9px; padding: 11px 14px; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
.knowledge-preview-topics li svg { flex: none; color: var(--accent); }
.knowledge-preview-topics li div { display: grid; min-width: 0; gap: 3px; }
.knowledge-preview-topics li strong { font-size: 13px; font-weight: 650; }
.knowledge-preview-topics li small { color: var(--muted); font-size: 12px; }
@container asset-detail-main (max-width: 520px) {
  .knowledge-library { grid-template-columns: minmax(0, 1fr); }
  .knowledge-library { min-height: 310px; }
  .knowledge-catalog { border-inline-end: 0; }
  .knowledge-library[data-reading='true'] .knowledge-catalog, .knowledge-library[data-reading='false'] .knowledge-reader { display: none; }
  .knowledge-back { display: inline-flex; align-items: center; gap: 6px; margin-bottom: 16px; padding: 0; border: 0; background: none; color: var(--accent); font-size: 13px; }
}
</style>
