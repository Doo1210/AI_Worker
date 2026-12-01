<script setup lang="ts">
// 工作区文件预览：按扩展名分流，能渲染的渲染，不能渲染的给原文/明确提示不支持。
// 只依赖入参里的 content/dataUrl，不自己请求文件；脚本一律不执行（HTML 走 sandbox=""，SVG 走 <img>）。
import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from 'vue'
import { CircleAlert, Copy, Download, ExternalLink, FileText, FileWarning, ListOrdered, LoaderCircle, X } from 'lucide-vue-next'
import MarkdownText from './MarkdownText.vue'

interface PreviewFile {
  name: string
  type?: string
  content?: string
  dataUrl?: string
  size?: number
}

const props = defineProps<{ file: PreviewFile }>()
const emit = defineEmits<{ close: [] }>()

// ===== 分流阈值 =====
const MAX_TEXT_BYTES = 1024 * 1024
const MAX_CODE_LINES = 500
const MAX_CSV_ROWS = 200
const MAX_CSV_COLUMNS = 20

const MARKDOWN_EXT = new Set(['md', 'markdown', 'mdown'])
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'svgz', 'bmp', 'avif', 'ico', 'apng'])
const HTML_EXT = new Set(['html', 'htm', 'xhtml'])
const CSV_EXT = new Set(['csv', 'tsv', 'tab'])
const JSON_EXT = new Set(['json', 'jsonc', 'json5', 'ndjson', 'jsonl'])
// 纯文本 / 代码：等宽展示。dxf 是文本格式的图纸文件，一并按文本预览。
const CODE_EXT = new Set([
  'txt', 'text', 'log', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'py', 'pyi', 'css', 'scss', 'sass', 'less',
  'sh', 'bash', 'zsh', 'fish', 'sql', 'yaml', 'yml', 'xml', 'dxf', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties',
  'java', 'kt', 'kts', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'rb', 'php', 'swift', 'cs', 'm', 'mm', 'lua',
  'r', 'pl', 'gradle', 'diff', 'patch',
])

type PreviewKind = 'markdown' | 'image' | 'pdf' | 'html' | 'csv' | 'json' | 'code' | 'unsupported' | 'empty'

// 预览数据：解析结果约束成普通对象，模板里按 kind 取用（避免联合类型在模板里收窄不到）。
interface Prepared {
  kind: PreviewKind
  text?: string
  src?: string
  lines?: string[]
  rows?: string[][]
  html?: string
  invalid?: boolean
  truncatedBytes?: boolean
  truncatedLines?: boolean
  totalLines?: number
  truncatedRows?: boolean
  truncatedCols?: boolean
  reason?: string
}

function extOf(name: string) {
  const match = /\.([A-Za-z0-9]+)$/.exec(name.trim())
  return match ? match[1]!.toLowerCase() : ''
}

function utf8Bytes(text: string) {
  return new TextEncoder().encode(text).length
}

// 文本按 UTF-8 字节截断到 1 MB，返回截断后的字符串与是否截断。
function clampBytes(source: string) {
  if (source.length * 3 <= MAX_TEXT_BYTES) return { text: source, truncated: false }
  if (utf8Bytes(source) <= MAX_TEXT_BYTES) return { text: source, truncated: false }
  let low = 0
  let high = source.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (utf8Bytes(source.slice(0, middle)) <= MAX_TEXT_BYTES) low = middle
    else high = middle - 1
  }
  return { text: source.slice(0, low), truncated: true }
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// JSON 语法着色：先整体转义 HTML，再包 <span>，输入永远当文本处理。
function highlightJson(source: string) {
  return escapeHtml(source).replace(
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (match: string, quoted: string | undefined, colon: string | undefined, literal: string | undefined, number: string | undefined) => {
      if (quoted) return `<span class="${colon ? 'json-key' : 'json-string'}">${quoted}</span>${colon ?? ''}`
      if (literal) return `<span class="json-literal">${literal}</span>`
      return `<span class="json-number">${number ?? match}</span>`
    },
  )
}

// CSV/TSV：按 RFC 4180 处理双引号包裹、"" 转义与字段内换行；只保留前 200 行 × 20 列。
function parseDelimited(source: string, delimiter: string) {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let truncatedRows = false
  let truncatedCols = false
  let rowOpen = false
  const text = source.replace(/^\uFEFF/, '')
  const finishField = () => {
    if (row.length < MAX_CSV_COLUMNS) row.push(field)
    else if (field.length) truncatedCols = true
    field = ''
  }
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else inQuotes = false
      } else field += char
      continue
    }
    if (char === '"' && !field) {
      inQuotes = true
      continue
    }
    if (char === delimiter) {
      finishField()
      rowOpen = true
      continue
    }
    if (char === '\r') continue
    if (char === '\n') {
      finishField()
      rows.push(row)
      row = []
      rowOpen = false
      if (rows.length >= MAX_CSV_ROWS) {
        if (text.slice(index + 1).trim()) truncatedRows = true
        break
      }
      continue
    }
    field += char
    rowOpen = true
  }
  if (!truncatedRows && (rowOpen || field.length || row.length)) {
    finishField()
    rows.push(row)
  }
  const columns = Math.min(MAX_CSV_COLUMNS, rows.reduce((max, cells) => Math.max(max, cells.length), 0))
  return { rows: rows.map(cells => cells.slice(0, columns)), truncatedRows, truncatedCols }
}

function mimeOf(name: string, hasContent: boolean) {
  switch (extOf(name)) {
    case 'md':
    case 'markdown':
    case 'mdown': return 'text/markdown;charset=utf-8'
    case 'html':
    case 'htm': return 'text/html;charset=utf-8'
    case 'css': return 'text/css;charset=utf-8'
    case 'js':
    case 'mjs':
    case 'cjs': return 'text/javascript;charset=utf-8'
    case 'json':
    case 'jsonc': return 'application/json;charset=utf-8'
    case 'csv': return 'text/csv;charset=utf-8'
    case 'tsv': return 'text/tab-separated-values;charset=utf-8'
    case 'xml': return 'application/xml;charset=utf-8'
    case 'pdf': return 'application/pdf'
    case 'png': return 'image/png'
    case 'jpg':
    case 'jpeg': return 'image/jpeg'
    case 'gif': return 'image/gif'
    case 'webp': return 'image/webp'
    case 'svg': return 'image/svg+xml'
    case 'bmp': return 'image/bmp'
    case 'avif': return 'image/avif'
    case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case 'xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case 'pptx': return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    case 'zip': return 'application/zip'
    default: return hasContent ? 'text/plain;charset=utf-8' : 'application/octet-stream'
  }
}

type DecodedDataUrl = { kind: 'bytes'; bytes: Uint8Array; mime: string } | { kind: 'text'; text: string; mime: string }

function decodeDataUrl(dataUrl: string): DecodedDataUrl | undefined {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(dataUrl)
  if (!match) return undefined
  const mime = match[1] || 'application/octet-stream'
  const payload = match[3] ?? ''
  if (match[2]) {
    try {
      const binary = atob(payload)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      return { kind: 'bytes', bytes, mime }
    } catch {
      return undefined
    }
  }
  try {
    return { kind: 'text', text: decodeURIComponent(payload), mime: mime.startsWith('text/') ? mime : 'text/plain;charset=utf-8' }
  } catch {
    return undefined
  }
}

function svgDataUrl(source: string) {
  // 用 data URL 交给 <img>：img 里的 SVG 不会执行脚本。
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source)
}

function detectKind(file: PreviewFile): PreviewKind {
  const ext = extOf(file.name)
  const content = file.content ?? ''
  if (MARKDOWN_EXT.has(ext)) return 'markdown'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (HTML_EXT.has(ext)) return 'html'
  if (CSV_EXT.has(ext)) return 'csv'
  if (JSON_EXT.has(ext)) return 'json'
  if (CODE_EXT.has(ext)) return 'code'
  // 没有可识别扩展名时退回服务端的粗类型（image/pdf/text），其它一律按不支持处理。
  const hint = (file.type ?? '').toLowerCase()
  if (hint === 'image' && file.dataUrl) return 'image'
  if (hint === 'pdf' && file.dataUrl) return 'pdf'
  if (hint === 'text' && content.trim()) return 'code'
  if (!ext && content.trim()) return 'code'
  return 'unsupported'
}

function imageSource(file: PreviewFile, content: string) {
  if (file.dataUrl) return file.dataUrl
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(content)) return svgDataUrl(content)
  return ''
}

function htmlSource(file: PreviewFile) {
  const content = file.content ?? ''
  if (content.trim()) return content
  if (file.dataUrl) {
    const decoded = decodeDataUrl(file.dataUrl)
    if (decoded?.kind === 'text') return decoded.text
  }
  return ''
}

function prepare(file: PreviewFile): Prepared {
  const kind = detectKind(file)
  const content = file.content ?? ''
  const ext = extOf(file.name)
  switch (kind) {
    case 'markdown': {
      const clamped = clampBytes(content)
      if (!clamped.text.trim()) return { kind: 'empty', reason: '文件内容为空' }
      return { kind, text: clamped.text, truncatedBytes: clamped.truncated }
    }
    case 'image': {
      const src = imageSource(file, content)
      if (!src) return { kind: 'unsupported', reason: '缺少可显示的图片数据，可下载后用本地应用打开。' }
      return { kind, src }
    }
    case 'pdf': {
      if (!file.dataUrl) return { kind: 'unsupported', reason: '缺少可显示的 PDF 数据，可下载后用本地应用打开。' }
      return { kind, src: file.dataUrl }
    }
    case 'html': {
      const source = htmlSource(file)
      if (!source.trim()) return { kind: 'empty', reason: 'HTML 内容为空' }
      const clamped = clampBytes(source)
      return { kind, text: clamped.text, truncatedBytes: clamped.truncated }
    }
    case 'csv': {
      const clamped = clampBytes(content)
      if (!clamped.text.trim()) return { kind: 'empty', reason: '表格内容为空' }
      const parsed = parseDelimited(clamped.text, ext === 'tsv' ? '\t' : ',')
      if (!parsed.rows.length) return { kind: 'empty', reason: '表格内容为空' }
      return {
        kind, text: clamped.text, rows: parsed.rows,
        truncatedBytes: clamped.truncated, truncatedRows: parsed.truncatedRows, truncatedCols: parsed.truncatedCols,
      }
    }
    case 'json': {
      const clamped = clampBytes(content)
      if (!clamped.text.trim()) return { kind: 'empty', reason: 'JSON 内容为空' }
      let text = clamped.text
      let invalid = false
      try {
        text = JSON.stringify(JSON.parse(clamped.text), null, 2)
      } catch {
        invalid = true
      }
      return { kind, text, html: highlightJson(text), invalid, truncatedBytes: clamped.truncated }
    }
    case 'code': {
      const clamped = clampBytes(content)
      if (!clamped.text) return { kind: 'empty', reason: '文件内容为空' }
      const allLines = clamped.text.split('\n')
      const truncatedLines = allLines.length > MAX_CODE_LINES
      return {
        kind, text: clamped.text, lines: truncatedLines ? allLines.slice(0, MAX_CODE_LINES) : allLines,
        truncatedBytes: clamped.truncated, truncatedLines, totalLines: allLines.length,
      }
    }
    default:
      return { kind: 'unsupported', reason: '可在下载后用本地应用打开。' }
  }
}

// ===== 状态 =====
const busy = ref(true)
const buildError = ref('')
const prepared = ref<Prepared>({ kind: 'empty', reason: '未选择文件' })
const imageState = ref<'loading' | 'ready' | 'error'>('loading')
const lineNumbers = ref(true)
const copied = ref(false)
const objectUrls = new Set<string>()
let buildToken = 0
let copiedTimer = 0

const instance = getCurrentInstance()
const closeable = computed(() => typeof instance?.vnode.props?.onClose === 'function')

watch(
  [() => props.file.name, () => props.file.type, () => props.file.content, () => props.file.dataUrl],
  async () => {
    const token = ++buildToken
    for (const url of objectUrls) URL.revokeObjectURL(url)
    objectUrls.clear()
    imageState.value = 'loading'
    busy.value = true
    buildError.value = ''
    // 让加载态先渲染一帧，再解析大文本（仍保持同步解析，避免引入额外竞态）。
    await new Promise(resolve => setTimeout(resolve, 0))
    if (token !== buildToken) return
    try {
      prepared.value = prepare(props.file)
    } catch (cause) {
      buildError.value = (cause as Error)?.message || '解析文件内容失败'
      prepared.value = { kind: 'empty', reason: '无法解析此文件' }
    } finally {
      if (token === buildToken) busy.value = false
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  for (const url of objectUrls) URL.revokeObjectURL(url)
  objectUrls.clear()
  window.clearTimeout(copiedTimer)
})

// ===== 派生视图数据 =====
const kind = computed(() => prepared.value.kind)
const markdownText = computed(() => prepared.value.text ?? '')
const codeLines = computed(() => prepared.value.lines ?? [])
const jsonHtml = computed(() => prepared.value.html ?? '')
const csvRows = computed(() => prepared.value.rows ?? [])
const csvHeader = computed(() => csvRows.value[0] ?? [])
const csvBody = computed(() => csvRows.value.slice(1))
const htmlMarkup = computed(() => prepared.value.text ?? '')
const previewSrc = computed(() => prepared.value.src ?? '')

const ext = computed(() => extOf(props.file.name))

const badge = computed(() => {
  const label = ext.value.toUpperCase()
  switch (kind.value === 'empty' ? detectKind(props.file) : kind.value) {
    case 'markdown': return 'Markdown'
    case 'image': return label || '图片'
    case 'pdf': return 'PDF'
    case 'html': return 'HTML'
    case 'csv': return label || 'CSV'
    case 'json': return 'JSON'
    case 'code': return label || '文本'
    default: return label || '未知类型'
  }
})

function displaySize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(bytes / 1024) + ' KB'
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024)) + ' MB'
}

const sizeLabel = computed(() => {
  const size = props.file.size ?? 0
  if (size > 0) return displaySize(size)
  const content = props.file.content ?? ''
  if (content) return displaySize(utf8Bytes(content))
  const dataUrl = props.file.dataUrl ?? ''
  const comma = dataUrl.indexOf(',')
  if (comma > 0) {
    const payload = dataUrl.slice(comma + 1)
    const bytes = dataUrl.slice(5, comma).includes(';base64') ? Math.floor(payload.length * 3 / 4) : payload.length
    if (bytes > 0) return '约 ' + displaySize(bytes)
  }
  return ''
})

const notes = computed(() => {
  const state = prepared.value
  const list: string[] = []
  if (state.truncatedBytes) list.push('文件超过 1 MB，仅显示前 1 MB 内容')
  if (state.truncatedLines) list.push(`文件较长，仅显示前 ${MAX_CODE_LINES} 行（共 ${state.totalLines ?? 0} 行）`)
  if (state.truncatedRows) list.push(`表格较大，仅显示前 ${MAX_CSV_ROWS} 行`)
  if (state.truncatedCols) list.push(`列数较多，仅显示前 ${MAX_CSV_COLUMNS} 列`)
  if (state.invalid) list.push('JSON 解析失败，以下为原始文本')
  return list
})

const canDownload = computed(() => !!(props.file.dataUrl || (props.file.content ?? '').length))
const canOpenInWindow = computed(() => canDownload.value && (
  kind.value === 'image' || kind.value === 'pdf' || kind.value === 'html' || !!props.file.dataUrl
))
const canCopy = computed(() => !!prepared.value.text && (kind.value === 'markdown' || kind.value === 'code' || kind.value === 'json' || kind.value === 'csv' || kind.value === 'html'))

// ===== 动作 =====
function createBlobUrl(parts: BlobPart[], mime: string) {
  const url = URL.createObjectURL(new Blob(parts, { type: mime }))
  objectUrls.add(url)
  return url
}

function toArrayBuffer(bytes: Uint8Array) {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function download() {
  const file = props.file
  if (!canDownload.value) return
  const temporary = !file.dataUrl
  const url = file.dataUrl ?? URL.createObjectURL(new Blob([file.content ?? ''], { type: mimeOf(file.name, true) }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.rel = 'noopener'
  link.click()
  if (temporary) window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

function openInWindow() {
  const file = props.file
  if (!canOpenInWindow.value) return
  let url = ''
  if (kind.value === 'html' && file.content?.trim()) {
    url = createBlobUrl([file.content], 'text/html;charset=utf-8')
  } else if (file.dataUrl) {
    const decoded = decodeDataUrl(file.dataUrl)
    if (decoded?.kind === 'bytes') url = createBlobUrl([toArrayBuffer(decoded.bytes)], decoded.mime)
    else if (decoded?.kind === 'text') url = createBlobUrl([decoded.text], decoded.mime)
    else url = file.dataUrl
  } else if (file.content) {
    url = createBlobUrl([file.content], mimeOf(file.name, true))
  }
  if (url) window.open(url, '_blank', 'noopener')
}

async function copyText() {
  const text = prepared.value.text ?? ''
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // 非安全上下文或没有剪贴板权限时退回 execCommand。
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  }
  copied.value = true
  window.clearTimeout(copiedTimer)
  copiedTimer = window.setTimeout(() => { copied.value = false }, 1600)
}

function markImageLoaded() {
  imageState.value = 'ready'
}
</script>

<template>
  <section class="file-preview" aria-label="文件预览">
    <header class="preview-toolbar">
      <div class="preview-identity">
        <span class="preview-identity-icon" aria-hidden="true">
          <FileWarning v-if="kind === 'unsupported'" :size="15" /><FileText v-else :size="15" />
        </span>
        <span class="preview-name" :title="file.name">{{ file.name }}</span>
        <span class="preview-badge">{{ badge }}</span>
        <span v-if="sizeLabel" class="preview-size">{{ sizeLabel }}</span>
      </div>
      <div class="preview-tools" role="toolbar" aria-label="预览操作">
        <slot name="actions" />
        <button v-if="kind === 'code'" type="button" class="preview-button" :aria-pressed="lineNumbers"
          :title="lineNumbers ? '隐藏行号' : '显示行号'" @click="lineNumbers = !lineNumbers">
          <ListOrdered :size="13" aria-hidden="true" /><span>{{ lineNumbers ? '隐藏行号' : '显示行号' }}</span>
        </button>
        <button v-if="canCopy" type="button" class="preview-button" :title="'复制文件内容'" @click="copyText">
          <Copy :size="13" aria-hidden="true" /><span>{{ copied ? '已复制' : '复制' }}</span>
        </button>
        <button v-if="canOpenInWindow" type="button" class="preview-button"
          :title="kind === 'html' ? '在新窗口打开（沙箱外，页面脚本会执行）' : '在新窗口打开'" @click="openInWindow">
          <ExternalLink :size="13" aria-hidden="true" /><span>新窗口打开</span>
        </button>
        <button v-if="canDownload" type="button" class="preview-button" title="下载文件" @click="download">
          <Download :size="13" aria-hidden="true" /><span>下载</span>
        </button>
        <button v-if="closeable" type="button" class="preview-button" aria-label="关闭预览" title="关闭预览" @click="emit('close')">
          <X :size="14" aria-hidden="true" />
        </button>
      </div>
    </header>

    <div class="preview-body">
      <ul v-if="notes.length && !busy" class="preview-notes">
        <li v-for="note in notes" :key="note"><CircleAlert :size="12" aria-hidden="true" />{{ note }}</li>
      </ul>

      <div v-if="busy" class="preview-state"><LoaderCircle :size="16" class="spin" aria-hidden="true" />正在解析文件…</div>
      <div v-else-if="buildError" class="preview-state preview-error" role="alert">
        <FileWarning :size="16" aria-hidden="true" />{{ buildError }}
      </div>

      <div v-else-if="kind === 'markdown'" class="markdown-wrap">
        <MarkdownText :text="markdownText" />
      </div>

      <div v-else-if="kind === 'image'" class="image-wrap">
        <img v-if="imageState !== 'error'" :src="previewSrc" :alt="file.name" @load="markImageLoaded" @error="imageState = 'error'" />
        <div v-if="imageState === 'loading'" class="preview-state"><LoaderCircle :size="16" class="spin" aria-hidden="true" />正在加载图片…</div>
        <div v-else-if="imageState === 'error'" class="preview-state preview-error" role="alert">
          <FileWarning :size="16" aria-hidden="true" />无法显示此图片，可下载后用本地应用打开。
        </div>
      </div>

      <div v-else-if="kind === 'pdf'" class="pdf-wrap">
        <object :data="previewSrc" type="application/pdf" class="pdf-object" aria-label="PDF 文件预览">
          <div class="preview-state preview-error" role="alert">
            <FileWarning :size="16" aria-hidden="true" />
            <span>当前浏览器无法内嵌显示 PDF，请
              <button type="button" class="inline-link" @click="download">下载</button> 或
              <button type="button" class="inline-link" @click="openInWindow">在新窗口打开</button>。
            </span>
          </div>
        </object>
      </div>

      <div v-else-if="kind === 'html'" class="html-wrap">
        <p class="preview-hint">脚本与表单已在沙箱中禁用；需要完整交互时可在新窗口打开。</p>
        <iframe class="html-frame" :srcdoc="htmlMarkup" sandbox="" title="HTML 文件预览"></iframe>
      </div>

      <div v-else-if="kind === 'csv'" class="csv-wrap">
        <table v-if="csvRows.length" class="csv-table">
          <thead>
            <tr><th v-for="(cell, index) in csvHeader" :key="index" scope="col">{{ cell }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="(row, rowIndex) in csvBody" :key="rowIndex">
              <td v-for="(cell, cellIndex) in row" :key="cellIndex">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="preview-state">表格内容为空</div>
      </div>

      <div v-else-if="kind === 'json'" class="json-wrap">
        <pre class="code-block json-code"><code v-html="jsonHtml"></code></pre>
      </div>

      <div v-else-if="kind === 'code'" class="code-wrap">
        <pre class="code-block" :class="{ 'with-lines': lineNumbers }"><code><span
          v-for="(line, index) in codeLines" :key="index" class="code-line">{{ line }}</span></code></pre>
      </div>

      <div v-else-if="kind === 'unsupported'" class="unsupported">
        <span class="unsupported-icon" aria-hidden="true"><FileWarning :size="22" /></span>
        <p class="unsupported-title">该类型暂不支持预览</p>
        <p class="unsupported-reason">{{ prepared.reason || '可在下载后用本地应用打开。' }}</p>
        <dl class="unsupported-meta">
          <div><dt>文件名</dt><dd>{{ file.name }}</dd></div>
          <div><dt>类型</dt><dd>{{ badge }}</dd></div>
          <div v-if="sizeLabel"><dt>大小</dt><dd>{{ sizeLabel }}</dd></div>
        </dl>
        <div v-if="canDownload" class="unsupported-actions">
          <button type="button" class="preview-button primary" @click="download"><Download :size="13" aria-hidden="true" />下载文件</button>
          <button v-if="canOpenInWindow" type="button" class="preview-button" @click="openInWindow">
            <ExternalLink :size="13" aria-hidden="true" />新窗口打开
          </button>
        </div>
      </div>

      <div v-else class="preview-state">
        {{ prepared.reason || '文件内容为空或不可读取' }}
      </div>
    </div>
  </section>
</template>

<style scoped>
.file-preview {
  display: flex; flex-direction: column; min-height: 0; height: 100%; max-height: 100%;
  color: var(--text);
}
.preview-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px 10px; flex-wrap: wrap;
  flex: none; padding: 6px 10px; border-bottom: 1px solid var(--line); background: var(--surface);
}
.preview-identity { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }
.preview-identity-icon { display: inline-flex; flex: none; color: var(--muted); }
.preview-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }
.preview-badge {
  flex: none; padding: 1px 7px; border-radius: 999px; background: var(--soft); color: var(--accent);
  font-size: 11px; font-weight: 600; letter-spacing: 0.02em;
}
.preview-size { flex: none; color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.preview-tools { display: flex; align-items: center; gap: 1px; flex: none; }
.preview-button {
  display: inline-flex; align-items: center; gap: 4px; min-height: 27px; padding: 3px 7px;
  border: 0; border-radius: 6px; background: transparent; color: var(--muted);
  font: inherit; font-size: 12px; white-space: nowrap;
}
.preview-button:hover { color: var(--accent); background: var(--soft); }
.preview-button[aria-pressed="true"] { color: var(--accent); background: var(--soft); }
.preview-button.primary { color: var(--accent); background: var(--soft); font-weight: 600; }
.preview-button:focus-visible { outline-offset: -2px; }
.preview-body { flex: 1 1 auto; min-height: 0; overflow: auto; max-height: var(--file-preview-max-height, none); }
.preview-notes {
  display: grid; gap: 3px; margin: 0; padding: 6px 10px; list-style: none;
  border-bottom: 1px dashed var(--line); background: #fff8e8; color: #8a5a12; font-size: 11px;
}
.preview-notes li { display: flex; align-items: center; gap: 5px; }
.preview-notes svg { flex: none; }
.preview-state {
  display: flex; align-items: center; justify-content: center; gap: 7px;
  padding: 26px 14px; color: var(--muted); font-size: 12px; line-height: 1.6;
}
.preview-error { color: #a5342a; }
.preview-hint { margin: 0; padding: 6px 11px; border-bottom: 1px solid var(--line); background: #f6f8fd; color: var(--muted); font-size: 11px; }
.inline-link { padding: 0; border: 0; background: transparent; color: var(--accent); font: inherit; text-decoration: underline; }
.spin { animation: preview-spin 1s linear infinite; }
@keyframes preview-spin { to { transform: rotate(360deg); } }
.markdown-wrap { padding: 13px 16px 16px; }
.markdown-wrap :deep(.markdown-body) { font-size: 13.5px; overflow-wrap: anywhere; }
.markdown-wrap :deep(.markdown-body pre) { overflow-x: auto; }
.image-wrap { position: relative; display: grid; place-items: center; min-height: 150px; padding: 10px; }
.image-wrap img { display: block; max-width: 100%; max-height: 62vh; object-fit: contain; }
.image-wrap .preview-state { position: absolute; inset: 0; background: var(--canvas); }
.pdf-wrap { min-height: 220px; }
.pdf-object { display: block; width: 100%; height: min(62vh, 640px); border: 0; }
.html-frame { display: block; width: 100%; height: min(58vh, 560px); border: 0; background: #fff; }
.csv-wrap { min-width: 0; }
.csv-table { border-collapse: collapse; width: max-content; min-width: 100%; font-size: 12px; }
.csv-table th, .csv-table td {
  max-width: 260px; padding: 5px 9px; border: 1px solid var(--line);
  text-align: left; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere;
}
.csv-table th { position: sticky; top: 0; z-index: 1; background: #f4f6fb; font-weight: 650; }
.csv-table tbody tr:nth-child(even) { background: #fafbfe; }
.code-block {
  margin: 0; padding: 12px 14px; overflow-x: auto;
  background: #fbfcfe; color: var(--text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 12px; line-height: 1.6; tab-size: 2;
}
.code-block code { font: inherit; }
.code-line { display: block; min-height: 1.6em; white-space: pre; }
.code-block.with-lines { counter-reset: code-line; }
.code-block.with-lines .code-line { position: relative; padding-left: 3.1em; counter-increment: code-line; }
.code-block.with-lines .code-line::before {
  content: counter(code-line); position: absolute; left: 0; width: 2.3em; padding-right: 0.5em;
  text-align: right; color: #a8b0c0; font-variant-numeric: tabular-nums;
}
.json-wrap :deep(.json-key) { color: #0b5cad; }
.json-wrap :deep(.json-string) { color: #2c7a43; }
.json-wrap :deep(.json-number) { color: #b45309; }
.json-wrap :deep(.json-literal) { color: #8b3fb5; }
.unsupported { display: grid; justify-items: center; gap: 5px; padding: 26px 18px; text-align: center; }
.unsupported-icon {
  display: grid; place-items: center; width: 40px; height: 40px; margin-bottom: 3px;
  border-radius: 10px; color: #a06a1b; background: #fff4de;
}
.unsupported-title { margin: 0; font-size: 13px; font-weight: 650; }
.unsupported-reason { margin: 0; max-width: 34em; color: var(--muted); font-size: 12px; line-height: 1.6; }
.unsupported-meta {
  display: grid; gap: 3px; margin: 9px 0 0; padding: 9px 12px; width: min(100%, 420px);
  border: 1px solid var(--line); border-radius: 8px; background: var(--canvas); text-align: left; font-size: 12px;
}
.unsupported-meta div { display: flex; gap: 10px; min-width: 0; }
.unsupported-meta dt { flex: none; width: 3.2em; color: var(--muted); }
.unsupported-meta dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.unsupported-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; margin-top: 11px; }
.unsupported-actions .preview-button { border: 1px solid var(--line); background: var(--surface); }
</style>
