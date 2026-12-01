<script setup lang="ts">
// Markdown 渲染：marked 解析 + DOMPurify 白名单清洗；外链统一新窗口打开。
// 只用于消息正文，不解析用户可执行的 HTML（脚本/事件属性会被清掉）。
import { computed } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

const props = withDefaults(defineProps<{ text?: string }>(), { text: '' })

const html = computed(() => {
  const source = props.text ?? ''
  if (!source.trim()) return ''
  const rendered = marked.parse(source, { gfm: true, breaks: true, async: false })
  const clean = DOMPurify.sanitize(rendered, { ADD_ATTR: ['target'] })
  const template = document.createElement('template')
  template.innerHTML = clean
  template.content.querySelectorAll('a[href]').forEach(anchor => {
    anchor.setAttribute('target', '_blank')
    anchor.setAttribute('rel', 'noopener noreferrer')
  })
  return template.innerHTML
})
</script>

<template>
  <div class="markdown-body" v-html="html"></div>
</template>
