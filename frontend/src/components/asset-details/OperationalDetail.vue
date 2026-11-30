<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Boxes, Check, Plug } from 'lucide-vue-next'
import type { AssetDetailSection } from '@/assetDetailContent'
import DetailBlock from './DetailBlock.vue'

const props = defineProps<{ category?: string; description?: string; sections: AssetDetailSection[]; discover: boolean }>()
const tab = ref('')
const tool = computed(() => props.category === '工具' || props.category === '可调用服务')
const feature = computed(() => props.category === '工作台' || props.category === '能力扩展')
const contractCode = computed(() => props.sections.find(section => !!section.code))
const mcpSection = computed(() => props.sections.find(section => section.title === tab.value) ?? props.sections[0])
const workflowFlow = computed(() => props.sections.find(section => ['流程步骤', '流程梗概'].includes(section.title)))
const workflowSteps = computed(() => workflowFlow.value?.rows ?? workflowFlow.value?.steps?.map(step => [step]) ?? [])
const workflowConditions = computed(() => props.sections.find(section => ['运行条件', '所需材料'].includes(section.title)))
const ontologyObjects = computed(() => props.sections.find(section => ['对象类型', '覆盖对象'].includes(section.title)))
const ontologyRelations = computed(() => props.sections.find(section => section.title === '关联关系'))
const connectorInstances = computed(() => props.sections.find(section => section.title === '相关连接'))
const featureSet = computed(() => props.sections.find(section => ['可办理事项', '提供的能力'].includes(section.title)))
</script>

<template>
  <div v-if="tool" class="ops-detail" :class="{ 'tool-contract': contractCode }">
    <div class="ops-primary">
      <p v-if="description" class="ops-description">{{ description }}</p>
      <DetailBlock v-for="section in sections.filter(item => item !== contractCode)" :key="section.title" :section="section" />
    </div>
    <DetailBlock v-if="contractCode" :section="contractCode" code-panel />
  </div>

  <div v-else-if="category === 'MCP'" class="ops-detail">
    <p v-if="description" class="ops-description">{{ description }}</p>
    <nav v-if="!discover && sections.length > 1" class="page-tabs ops-tabs" aria-label="MCP 服务能力">
      <button v-for="section in sections" :key="section.title" type="button" class="page-tab" :aria-pressed="mcpSection?.title === section.title" @click="tab = section.title">{{ section.title }}</button>
    </nav>
    <DetailBlock v-if="!discover && mcpSection" :section="mcpSection" class="mcp-capability" />
    <template v-else>
      <DetailBlock v-for="section in sections" :key="section.title" :section="section" />
    </template>
  </div>

  <div v-else-if="category === '本体'" class="ops-detail ontology-detail">
    <p v-if="description" class="ops-description">{{ description }}</p>
    <section v-if="ontologyObjects" class="ops-section">
      <h2>{{ ontologyObjects.title }}</h2>
      <div class="ontology-entities">
        <article v-for="row in ontologyObjects.rows" :key="row[0]" class="ontology-entity">
          <h3><Boxes :size="16" aria-hidden="true" />{{ row[0] }}</h3>
          <dl>
            <div v-for="(column, index) in ontologyObjects.columns?.slice(1)" :key="column">
              <dt>{{ column }}</dt><dd :class="{ 'entity-key': column === '主键' }">{{ row[index + 1] }}</dd>
            </div>
          </dl>
        </article>
      </div>
    </section>
    <section v-if="ontologyRelations" class="ops-section">
      <h2>{{ ontologyRelations.title }}</h2>
      <ul class="ontology-relations">
        <li v-for="row in ontologyRelations.rows" :key="row.join('|')">
          <span class="relation-object">{{ row[0] }}</span>
          <span class="relation-edge"><span>{{ row[1] }}</span><ArrowRight :size="19" aria-hidden="true" /></span>
          <span class="relation-object">{{ row[2] }}</span><small>{{ row[3] }}</small>
        </li>
      </ul>
    </section>
    <DetailBlock v-for="section in sections.filter(item => item !== ontologyObjects && item !== ontologyRelations)" :key="section.title" :section="section" />
  </div>

  <div v-else-if="category === '工作流'" class="ops-detail">
    <p v-if="description" class="ops-description">{{ description }}</p>
    <DetailBlock v-if="workflowConditions" :section="workflowConditions" class="workflow-conditions" />
    <section v-if="workflowFlow" class="ops-section">
      <h2>{{ workflowFlow.title }}</h2>
      <ol class="workflow-steps" role="list">
        <li v-for="(row, index) in workflowSteps" :key="row[0]">
          <span class="workflow-index" aria-hidden="true">{{ index + 1 }}</span>
          <div class="workflow-node">
            <h3>{{ row[0] }}</h3><p v-if="row[1]"><strong v-if="workflowFlow.columns?.[1] === '职责'" class="workflow-role">职责</strong>{{ row[1] }}</p>
            <p v-if="row[2]" class="workflow-branch"><strong>{{ workflowFlow.columns?.[2] }}</strong>{{ row[2] }}</p>
          </div>
        </li>
      </ol>
    </section>
    <DetailBlock v-for="section in sections.filter(item => item !== workflowFlow && item !== workflowConditions)" :key="section.title" :section="section" />
  </div>

  <div v-else-if="category === '连接器'" class="ops-detail">
    <div v-if="description" class="connector-intro"><Plug :size="22" aria-hidden="true" /><p>{{ description }}</p></div>
    <DetailBlock v-if="connectorInstances" :section="connectorInstances" />
    <DetailBlock v-for="section in sections.filter(item => item !== connectorInstances)" :key="section.title" :section="section" />
  </div>

  <div v-else-if="feature" class="ops-detail" :class="{ 'extension-detail': category === '能力扩展' }">
    <p v-if="description" class="ops-description">{{ description }}</p>
    <section v-if="featureSet" class="ops-section feature-overview">
      <h2>{{ featureSet.title }}</h2>
      <ul class="feature-list"><li v-for="item in featureSet.steps" :key="item"><Check :size="17" aria-hidden="true" />{{ item }}</li></ul>
    </section>
    <DetailBlock v-for="section in sections.filter(item => item !== featureSet)" :key="section.title" :section="section" />
  </div>

  <div v-else class="ops-detail">
    <p v-if="description" class="ops-description">{{ description }}</p>
    <DetailBlock v-for="section in sections" :key="section.title" :section="section" />
  </div>
</template>

<style scoped>
.ops-detail, .ops-primary { display: grid; align-content: start; gap: 18px; min-width: 0; }
.tool-contract { grid-template-columns: minmax(0, 1fr) minmax(190px, 0.5fr); align-items: start; }
.ops-description, .connector-intro p { margin: 0; color: var(--text-secondary); font-size: 15px; line-height: 1.7; overflow-wrap: anywhere; }
.ops-tabs { padding: 0; }
.mcp-capability { padding: 14px; border: 1px solid var(--line); border-radius: var(--radius-surface); }
.ops-section { display: grid; gap: 12px; min-width: 0; }
.ops-section h2 { margin: 0; font-size: 16px; font-weight: 670; }
.ontology-entities { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); gap: 12px; }
.ontology-entity { overflow: clip; min-width: 0; border: 1px solid var(--line); border-radius: var(--radius-surface); }
.ontology-entity h3 { display: flex; align-items: center; gap: 7px; margin: 0; padding: 11px 12px; border-bottom: 1px solid var(--line); background: var(--soft); font-size: 14px; }
.ontology-entity h3 svg { color: var(--accent); }
.ontology-entity dl { display: grid; gap: 8px; margin: 0; padding: 12px; }
.ontology-entity dt { color: var(--muted); font-size: 12px; }
.ontology-entity dd { margin: 3px 0 0; color: var(--text-secondary); font-size: 13px; overflow-wrap: anywhere; }
.entity-key { font-family: ui-monospace, monospace; }
.ontology-relations { display: grid; gap: 7px; max-width: 720px; margin: 0; padding: 0; list-style: none; }
.ontology-relations li { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)) auto; align-items: center; gap: 7px; font-size: 13px; }
.relation-object { padding: 7px; border: 1px solid var(--line); border-radius: 6px; text-align: center; overflow-wrap: anywhere; }
.relation-edge { display: inline-flex; align-items: center; justify-content: center; gap: 5px; color: var(--accent); }
.ontology-relations small { color: var(--muted); white-space: nowrap; }
.workflow-steps { display: grid; gap: 11px; margin: 0; padding: 0; list-style: none; }
.workflow-steps li { display: grid; grid-template-columns: 30px minmax(0, 1fr); align-items: start; gap: 12px; position: relative; }
.workflow-steps li:not(:last-child)::before { position: absolute; top: 30px; bottom: -11px; left: 14px; width: 2px; background: var(--line); content: ''; }
.workflow-index { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: var(--soft); color: var(--accent); font-size: 13px; font-weight: 650; }
.workflow-node { display: grid; gap: 6px; padding: 11px 13px; border: 1px solid var(--line); border-radius: var(--radius-surface); }
.workflow-node h3, .workflow-node p { margin: 0; overflow-wrap: anywhere; }
.workflow-node h3 { font-size: 14px; }
.workflow-node p { color: var(--text-secondary); font-size: 13px; line-height: 1.55; }
.workflow-branch { padding: 6px 8px; border-radius: 5px; background: var(--surface-muted); }
.workflow-branch strong, .workflow-role { margin-inline-end: 8px; }
.workflow-conditions { padding: 13px; border: 1px solid var(--line); border-radius: var(--radius-surface); background: var(--surface-muted); }
.connector-intro { display: flex; align-items: center; gap: 11px; padding: 13px; background: var(--soft); border-radius: var(--radius-surface); }
.connector-intro svg { flex: none; color: var(--accent); }
.feature-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(195px, 100%), 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
.feature-list li { display: flex; align-items: flex-start; gap: 9px; padding: 13px; border: 1px solid var(--line); border-radius: var(--radius-surface); line-height: 1.55; }
.feature-list li svg { flex: none; color: var(--accent); }
.extension-detail .feature-list { grid-template-columns: minmax(0, 1fr); gap: 0; border-top: 1px solid var(--line); }
.extension-detail .feature-list li { padding: 12px 0; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; }
@container asset-detail-main (max-width: 630px) { .tool-contract { grid-template-columns: minmax(0, 1fr); } }
</style>
