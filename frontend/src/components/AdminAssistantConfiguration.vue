<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { ArrowUpRight } from 'lucide-vue-next'
import { adminCapabilityLink } from '@/adminCatalogs'
import { resourceTypeItems } from '@/resourceNavigation'
import { useOrganizationAdminStore } from '@/stores/organizationAdmin'
import { activeCapabilityVersion, activeConfiguration } from '@/stores/organizationAdminData'
import type { Assistant } from '@/stores/platform'

const props = defineProps<{ assistant: Assistant }>()
const route = useRoute()
const organization = useOrganizationAdminStore()
const configuration = computed(() => activeConfiguration(props.assistant))
const version = computed(() => activeCapabilityVersion(props.assistant))
const resourceTypes = new Set<string>(resourceTypeItems.map(item => item.type))
const bindings = computed(() => {
  const byId = new Map(organization.capabilities.filter(item => resourceTypes.has(item.type)).map(item => [item.id, item]))
  return [...new Set(configuration.value.resourceIds)].map(id => ({ id, resource: byId.get(id) }))
})
const groups = computed(() => resourceTypeItems.map(item => ({
  ...item,
  resources: bindings.value.flatMap(binding => binding.resource?.type === item.type ? [binding.resource] : []),
})).filter(group => group.resources.length || ['模型', '技能', '工具', '知识'].includes(group.type)))
const missing = computed(() => bindings.value.filter(binding => !binding.resource))
</script>

<template>
  <div class="assistant-configuration">
    <section class="panel admin-detail-card" aria-labelledby="assistant-prompt-title">
      <div class="config-heading">
        <h2 id="assistant-prompt-title">提示词</h2>
        <el-tag size="small" effect="plain" type="info">{{ version ? '生效版本 ' + version : '未发布 · 草稿' }}</el-tag>
      </div>
      <div v-if="configuration.instructions.trim()" class="prompt-text">{{ configuration.instructions }}</div>
      <p v-else class="config-empty muted">尚未设置提示词</p>
    </section>

    <section class="panel admin-detail-card" aria-labelledby="assistant-bindings-title">
      <div class="config-heading">
        <h2 id="assistant-bindings-title">绑定资源</h2>
        <span class="muted">{{ bindings.length }} 项</span>
      </div>
      <div v-for="group in groups" :key="group.type" class="binding-group">
        <h3><component :is="group.icon" :size="15" aria-hidden="true" />{{ group.label }}</h3>
        <ul v-if="group.resources.length" class="binding-list" :aria-label="'绑定的' + group.label">
          <li v-for="resource in group.resources" :key="resource.id" class="binding-row">
            <div class="binding-summary">
              <RouterLink :to="{ ...adminCapabilityLink(resource), query: { returnTo: route.fullPath } }" class="resource-link">
                {{ resource.name }} <ArrowUpRight :size="13" aria-hidden="true" />
              </RouterLink>
              <p v-if="resource.description" class="muted">{{ resource.description }}</p>
            </div>
            <el-tag size="small" effect="plain" :type="!resource.enabled ? 'info' : resource.ready ? 'success' : 'warning'">
              {{ !resource.enabled ? '已停用' : resource.ready ? '可用' : '接入未就绪' }}
            </el-tag>
          </li>
        </ul>
        <p v-else class="config-empty muted">未绑定{{ group.label }}</p>
      </div>
      <div v-if="missing.length" class="binding-group">
        <h3>失效引用</h3>
        <ul class="binding-list">
          <li v-for="binding in missing" :key="binding.id" class="binding-row">
            <span class="binding-summary">{{ binding.id }}</span>
            <el-tag size="small" effect="plain" type="warning">资源不可查</el-tag>
          </li>
        </ul>
      </div>
    </section>
  </div>
</template>

<style scoped>
.assistant-configuration {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 14px;
  min-width: 0;
}
.config-heading { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 12px; }
.config-heading h2 { margin: 0; }
.config-heading > .muted { font-size: 13px; }
.prompt-text { padding: 14px; border-radius: var(--radius-surface); background: var(--surface-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
.binding-group + .binding-group { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line); }
.binding-group h3 { display: flex; align-items: center; gap: 6px; margin: 0 0 4px; }
.binding-list { list-style: none; margin: 0; padding: 0; }
.binding-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; padding: 4px 0; }
.binding-row .el-tag { flex: none; }
.binding-summary { min-width: 0; overflow-wrap: anywhere; }
.binding-summary p, .config-empty { margin: 2px 0 0; font-size: 13px; }
.resource-link { color: var(--accent); }
.resource-link:hover { text-decoration: underline; }
.resource-link svg { vertical-align: middle; }
@container (max-width: 820px) {
  .assistant-configuration { grid-template-columns: minmax(0, 1fr); }
}
</style>
