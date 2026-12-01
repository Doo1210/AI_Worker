<script setup lang="ts">
import { computed } from 'vue'

// @ 提及的候选员工：来自平台员工目录（name/title/description），过滤与键盘选择在这里完成。
export interface MentionCandidate {
  id: string
  name: string
  title?: string
  description?: string
}

const props = defineProps<{
  employees: MentionCandidate[]
  query: string
  activeIndex: number
  listId: string
}>()

const emit = defineEmits<{
  select: [employee: MentionCandidate]
  close: []
  'update:activeIndex': [index: number]
}>()

// 继续输入 @ 后面的文字即过滤；没有查询词时显示前 8 位。
const filtered = computed(() => {
  const query = props.query.trim().toLowerCase()
  const rows = query
    ? props.employees.filter(employee => [employee.name, employee.title, employee.description]
      .some(value => value?.toLowerCase().includes(query)))
    : props.employees
  return rows.slice(0, 8)
})

function optionId(employee: MentionCandidate) {
  return `${props.listId}-${employee.id}`
}

function choose(index = props.activeIndex) {
  const employee = filtered.value[index]
  if (employee) emit('select', employee)
}

const activeOptionId = computed(() => {
  const employee = filtered.value[props.activeIndex]
  return employee ? optionId(employee) : undefined
})

// 焦点在输入框上，父组件把键盘事件转交给这里；返回 true 表示已处理，不再触发发送。
function handleKeydown(event: KeyboardEvent): boolean {
  const count = filtered.value.length
  if (!count) {
    if (event.key === 'Escape') { emit('close'); return true }
    return false
  }
  if (event.key === 'ArrowDown') {
    emit('update:activeIndex', (props.activeIndex + 1) % count)
    return true
  }
  if (event.key === 'ArrowUp') {
    emit('update:activeIndex', (props.activeIndex - 1 + count) % count)
    return true
  }
  if (event.key === 'Enter' || event.key === 'Tab') {
    choose()
    return true
  }
  if (event.key === 'Escape') {
    emit('close')
    return true
  }
  return false
}

defineExpose({ handleKeydown, activeOptionId })
</script>

<template>
  <div class="mention-picker">
    <p class="mention-heading">@ 咨询 AI 员工</p>
    <ul :id="listId" class="mention-list" role="listbox" aria-label="选择要咨询的 AI 员工">
      <li
        v-for="(employee, index) in filtered"
        :id="optionId(employee)"
        :key="employee.id"
        class="mention-option"
        :class="{ 'is-active': index === activeIndex }"
        role="option"
        :aria-selected="index === activeIndex"
        @mousedown.prevent="choose(index)"
        @mouseenter="emit('update:activeIndex', index)"
      >
        <span class="mention-name">@{{ employee.name }}</span>
        <span v-if="employee.title" class="mention-title">{{ employee.title }}</span>
        <span v-if="employee.description" class="mention-description">{{ employee.description }}</span>
      </li>
    </ul>
    <p v-if="!filtered.length" class="mention-empty" role="status">没有匹配的 AI 员工</p>
  </div>
</template>

<style scoped>
.mention-picker {
  position: absolute;
  inset-inline: 0;
  bottom: calc(100% + 8px);
  z-index: 12;
  padding: 7px;
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: 0 16px 40px #18294324;
}
.mention-heading { margin: 4px 7px 6px; color: var(--muted); font-size: 12px; }
.mention-list { display: grid; gap: 2px; max-height: 260px; margin: 0; padding: 0; overflow: auto; list-style: none; }
.mention-option {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  padding: 8px 9px;
  border-radius: 8px;
  color: var(--text);
  cursor: pointer;
}
.mention-option.is-active { background: var(--soft); }
.mention-name { font-size: 13px; font-weight: 600; }
.mention-title { padding: 1px 6px; color: var(--accent); background: #edf2ff; border-radius: 999px; font-size: 11px; }
.mention-description { flex-basis: 100%; color: var(--muted); font-size: 12px; line-height: 1.5; }
.mention-empty { margin: 6px 7px 8px; color: var(--muted); font-size: 13px; }
</style>
