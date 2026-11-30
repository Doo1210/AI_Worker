<script setup lang="ts">
import { computed, ref } from 'vue'
import { codingLanguage, type CodingReference } from '@/stores/codingWorkbench'

const props = defineProps<{ modelValue: string; path: string; readonly?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [text: string]; position: [line: number, column: number]; save: []; reference: [] }>()
const field = ref<HTMLTextAreaElement>()
const painting = ref<HTMLElement>()
const scrollTop = ref(0)
const activeLine = ref(1)
const lines = computed(() => props.modelValue.split('\n'))
const syntax = /\/\/.*|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|export|interface|type|import|from|function|return|let|readonly|boolean|number|string|true|false|if|else|new|async|await|undefined|null|void|class)\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*(?=\s*\()/g

function highlight(text: string) {
  if (['Markdown', '纯文本'].includes(codingLanguage(props.path))) return [{ text, style: '' }]
  const tokens = []
  let offset = 0
  for (const match of text.matchAll(syntax)) {
    const value = match[0]
    const start = match.index
    if (start > offset) tokens.push({ text: text.slice(offset, start), style: '' })
    const style = value.startsWith('/') ? 'comment' : /^["'`]/.test(value) ? 'string' : /^\d/.test(value) ? 'number'
      : /^\s*\(/.test(text.slice(start + value.length)) ? 'call' : 'keyword'
    tokens.push({ text: value, style })
    offset = start + value.length
  }
  if (offset < text.length) tokens.push({ text: text.slice(offset), style: '' })
  return tokens
}

const highlighted = computed(() => lines.value.map(highlight))

function updatePosition() {
  const input = field.value
  if (!input) return
  const before = input.value.slice(0, input.selectionStart)
  activeLine.value = before.split('\n').length
  emit('position', activeLine.value, before.length - before.lastIndexOf('\n'))
}

function syncScroll() {
  if (!field.value || !painting.value) return
  scrollTop.value = field.value.scrollTop
  painting.value.scrollTop = scrollTop.value
  painting.value.scrollLeft = field.value.scrollLeft
}

function inputChanged(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
  updatePosition()
}

function shortcuts(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  if (event.isComposing || !(event.metaKey || event.ctrlKey)) return
  if (key === 's') {
    event.preventDefault()
    emit('save')
  } else if (key === 'k' && event.altKey) {
    event.preventDefault()
    emit('reference')
  }
}

function selectedReference(): CodingReference | undefined {
  const input = field.value
  if (!input || input.selectionStart === input.selectionEnd) return
  const text = input.value.slice(input.selectionStart, input.selectionEnd)
  const start = input.value.slice(0, input.selectionStart).split('\n').length
  const end = start + text.replace(/\n$/, '').split('\n').length - 1
  return { path: props.path, start, end, text }
}

function reveal(line: number, column = 0, length = 0) {
  const input = field.value
  if (!input) return
  const index = Math.max(0, Math.min(line - 1, lines.value.length - 1))
  const position = lines.value.slice(0, index).reduce((total, item) => total + item.length + 1, 0) + column
  input.focus({ preventScroll: true })
  input.setSelectionRange(position, position + length)
  input.scrollTop = Math.max(0, (index - 3) * 22)
  syncScroll()
  updatePosition()
}

defineExpose({ selectedReference, reveal })
</script>

<template>
  <div class="coding-editor">
    <div class="coding-line-numbers" aria-hidden="true"><div :style="{ transform: `translateY(-${scrollTop}px)` }"><span v-for="(_, index) in lines" :key="index" :class="{ current: index + 1 === activeLine }">{{ index + 1 }}</span></div></div>
    <div class="coding-editor-content">
      <pre ref="painting" class="coding-syntax" aria-hidden="true"><code><span v-for="(tokens, index) in highlighted" :key="index" class="coding-code-line" :class="{ current: index + 1 === activeLine }"><span v-for="(token, tokenIndex) in tokens" :key="tokenIndex" :class="token.style">{{ token.text }}</span>{{ tokens.length ? '' : ' ' }}</span></code></pre>
      <textarea ref="field" :value="modelValue" :readonly="readonly" :aria-label="`${readonly ? '查看' : '编辑'} ${path}`" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" @input="inputChanged" @scroll="syncScroll" @click="updatePosition" @keyup="updatePosition" @select="updatePosition" @focus="updatePosition" @keydown="shortcuts"></textarea>
    </div>
  </div>
</template>
