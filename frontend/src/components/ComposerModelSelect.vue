<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, Cpu } from 'lucide-vue-next'
import { usePlatformStore, type Assistant } from '@/stores/platform'

const props = defineProps<{ assistant?: Assistant; disabled?: boolean }>()
const modelId = defineModel<string>({ required: true })
const platform = usePlatformStore()
const models = computed(() => platform.availableComposerModels)
const defaultModel = computed(() => platform.resolveComposerModel(props.assistant))
const selectedModel = computed(() => models.value.find(model => model.id === modelId.value))
const selectedValue = computed({
  get: () => selectedModel.value?.id ?? '',
  set: (value: string) => { modelId.value = value },
})
const label = computed(() => selectedModel.value?.name ?? defaultModel.value?.name ?? '暂无可用模型')
const defaultLabel = computed(() => defaultModel.value ? `跟随默认 · ${defaultModel.value.name}` : '暂无可用模型')
</script>

<template>
  <label class="composer-model-select" :class="{ 'is-disabled': disabled || !models.length }"
    :title="selectedModel ? label : defaultLabel">
    <Cpu :size="14" aria-hidden="true" />
    <span>{{ label }}</span>
    <ChevronDown :size="12" aria-hidden="true" />
    <select v-model="selectedValue" aria-label="选择模型" :disabled="disabled || !models.length">
      <option value="">{{ defaultLabel }}</option>
      <option v-for="model in models" :key="model.id" :value="model.id">{{ model.name }}</option>
    </select>
  </label>
</template>

<style scoped>
.composer-model-select {
  position: relative;
  display: inline-flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 5px;
  min-width: 48px;
  max-width: min(100%, var(--composer-model-max, 224px));
  min-height: var(--composer-model-height, 29px);
  padding-inline: 7px;
  border: 1px solid var(--composer-model-border, var(--line));
  border-radius: 6px;
  background: var(--composer-model-background, var(--surface));
  color: var(--composer-model-color, var(--text-secondary));
  font-size: 12px;
}
.composer-model-select span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer-model-select svg { flex: none; }
.composer-model-select select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.composer-model-select:not(.is-disabled):hover { border-color: var(--composer-model-focus, var(--accent)); }
.composer-model-select:focus-within { outline: 2px solid var(--composer-model-focus, var(--accent)); outline-offset: 1px; }
.composer-model-select.is-disabled { opacity: .6; }
.composer-model-select select:disabled { cursor: default; }
</style>
