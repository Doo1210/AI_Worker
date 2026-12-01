<script setup lang="ts">
// 模型提问卡片（ask_user_question）：一次只展示一个问题，带进度、选项编号、自定义回答与跳过。
// 交互参考 DSH 官方问答卡：单选用编号，多选用复选框，上一题/下一题/提交在底部，Enter 继续。
import { computed, nextTick, reactive, ref, watch } from 'vue'
import type { PendingQuestion } from '@/stores/platform'

const props = defineProps<{ pending: PendingQuestion; author?: string }>()
const emit = defineEmits<{ submit: [answers: { id: string; selected: string[]; custom?: string }[], skip: boolean] }>()

const index = ref(0)
const selections = reactive<Record<string, string[]>>({})
const customs = reactive<Record<string, string>>({})
const customInput = ref<HTMLInputElement>()

const questions = computed(() => props.pending.questions)
const question = computed(() => questions.value[index.value])
const isLast = computed(() => index.value >= questions.value.length - 1)
const progress = computed(() => `${index.value + 1} / ${questions.value.length}`)

watch(() => props.pending.id, () => {
  index.value = 0
  for (const key of Object.keys(selections)) delete selections[key]
  for (const key of Object.keys(customs)) delete customs[key]
}, { immediate: true })

function pick(questionId: string, label: string) {
  const current = selections[questionId] ?? []
  selections[questionId] = question.value?.multiSelect
    ? (current.includes(label) ? current.filter(item => item !== label) : [...current, label])
    : [label]
}

function picked(questionId: string, label: string) {
  return (selections[questionId] ?? []).includes(label)
}

function answers(all = false) {
  return questions.value.map(item => {
    const selected = all ? (selections[item.id] ?? []) : []
    return { id: item.id, selected,
      ...(all && customs[item.id]?.trim() ? { custom: customs[item.id].trim() } : {}) }
  })
}

function next() {
  if (!isLast.value) { index.value += 1; void nextTick(() => customInput.value?.focus()); return }
  emit('submit', answers(true), false)
}

function skipQuestion() {
  if (!isLast.value) { index.value += 1; return }
  // 本题跳过：已答的题保留答案，未答的题按空答案提交（表示跳过）。
  emit('submit', answers(true), true)
}

function onEnter() {
  next()
}
</script>

<template>
  <section class="question-card" role="group" aria-label="助理向你提问" v-if="question">
    <header class="question-head">
      <div class="question-eyebrow">{{ question.header || `${author ?? '助理'}需要你确认` }}</div>
      <div class="question-title">{{ question.question }}</div>
      <p v-if="question.detail" class="question-detail">{{ question.detail }}</p>
    </header>

    <div class="question-body">
      <button v-for="(option, optionIndex) in question.options ?? []" :key="option.label" type="button"
        class="question-option" :class="{ picked: picked(question.id, option.label) }"
        :aria-pressed="picked(question.id, option.label)" @click="pick(question.id, option.label)">
        <span class="question-marker" :class="{ multi: question.multiSelect }" aria-hidden="true">
          <template v-if="question.multiSelect">{{ picked(question.id, option.label) ? '✓' : '' }}</template>
          <template v-else>{{ optionIndex + 1 }}</template>
        </span>
        <span class="question-copy">
          <span class="question-label">{{ option.label }}</span>
          <span v-if="option.description" class="question-option-detail">{{ option.description }}</span>
        </span>
      </button>

      <label class="question-custom-row" :class="{ filled: Boolean(customs[question.id]?.trim()) }">
        <span class="question-marker custom" aria-hidden="true">···</span>
        <input ref="customInput" v-model="customs[question.id]" class="question-custom-input"
          :placeholder="question.options?.length ? '其他（输入自己的回答）' : '输入你的回答…'" @keydown.enter.prevent="onEnter" />
      </label>
    </div>

    <footer class="question-footer">
      <span class="question-progress" aria-live="polite">{{ progress }}</span>
      <div class="question-actions">
        <button type="button" class="question-text-button" @click="skipQuestion">{{ isLast ? '跳过' : '跳过本题' }}</button>
        <button v-if="index > 0" type="button" class="question-text-button" @click="index -= 1">上一题</button>
        <button type="button" class="question-primary" @click="next">{{ isLast ? '提交回答' : '下一题' }}</button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.question-card {
  display: flex; flex-direction: column; width: 100%; max-width: min(100%, 640px);
  margin: 4px 0 18px; border: 1px solid var(--line); border-radius: 14px;
  background: #fff; box-shadow: 0 8px 28px rgba(23, 34, 59, 0.08), 0 1px 2px rgba(23, 34, 59, 0.06);
  overflow: hidden;
}
.question-head { padding: 18px 22px 6px; }
.question-eyebrow { margin-bottom: 6px; color: var(--muted); font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.question-title { color: var(--text); font-size: 16px; font-weight: 600; line-height: 1.45; }
.question-detail { margin: 6px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
.question-body { display: flex; flex-direction: column; gap: 2px; padding: 10px 14px 4px; }
.question-option {
  display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 10px 10px;
  border: 1px solid transparent; border-radius: 9px; background: transparent; color: inherit;
  font: inherit; text-align: left; cursor: pointer; transition: background-color .12s, border-color .12s;
}
.question-option:hover { background: #f5f7fb; }
.question-option.picked { border-color: color-mix(in srgb, var(--accent) 45%, transparent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
.question-marker {
  display: grid; place-items: center; flex: 0 0 20px; width: 20px; height: 20px; margin-top: 2px;
  border-radius: 6px; background: #f1f4f9; color: #5b6780; font-size: 11px; font-weight: 600; line-height: 1;
}
.question-marker.multi { border: 1px solid var(--line); background: #fff; }
.question-option.picked .question-marker { background: var(--accent); color: #fff; border-color: var(--accent); }
.question-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.question-label { font-size: 14px; font-weight: 500; line-height: 1.5; }
.question-option-detail { color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.question-custom-row {
  display: flex; align-items: center; gap: 10px; margin-top: 4px; padding: 9px 10px;
  border: 1px solid var(--line); border-radius: 9px; background: #fff;
}
.question-custom-row:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 12%, transparent); }
.question-marker.custom { background: #f5f7fb; font-size: 13px; }
.question-custom-input { flex: 1; min-width: 0; border: 0; background: transparent; color: inherit; font: inherit; font-size: 14px; outline: none; }
.question-footer {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 16px 14px 22px;
}
.question-progress { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.question-actions { display: flex; align-items: center; gap: 6px; }
.question-text-button {
  padding: 7px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--muted);
  font: inherit; font-size: 13px; cursor: pointer;
}
.question-text-button:hover { background: #f3f5f9; color: var(--text); }
.question-primary {
  padding: 8px 16px; border: 0; border-radius: 9px; background: var(--accent); color: #fff;
  font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; transition: filter .12s;
}
.question-primary:hover { filter: brightness(1.05); }
@media (max-width: 720px) {
  .question-head { padding: 16px 16px 4px; }
  .question-body { padding: 8px 8px 2px; }
  .question-footer { padding: 8px 10px 12px 16px; }
}
</style>
