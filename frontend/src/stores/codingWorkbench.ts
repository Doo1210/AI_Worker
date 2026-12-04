import type { ComposerModel } from './platform'

export const codingProjectName = '库存巡检控制台'
export const inventoryPath = 'src/inventory.ts'
export const inventoryTestPath = 'tests/inventory.test.ts'

const originalKeyword = 'const keyword = query.toLowerCase()'
const normalizedKeyword = 'const keyword = query.trim().toLowerCase()'
const nameMatch = 'item.name.toLowerCase().includes(keyword)'
const skuMatch = 'item.sku.toLowerCase().includes(keyword)'

export const codingSampleFiles: Record<string, string> = {
  [inventoryPath]: `export interface StockItem {
  sku: string
  name: string
  quantity: number
  reorderAt: number
}

export function searchInventory(
  items: readonly StockItem[],
  query: string,
): StockItem[] {
  ${originalKeyword}

  return items.filter((item) =>
    ${nameMatch},
  )
}

export function needsRestock(item: StockItem): boolean {
  return item.quantity <= item.reorderAt
}
`,
  'src/sample.ts': `import type { StockItem } from './inventory.ts'

export const inventory: StockItem[] = [
  { sku: 'INK-014', name: 'Ink cartridge', quantity: 3, reorderAt: 5 },
  { sku: 'PAP-005', name: 'Paper ream', quantity: 24, reorderAt: 8 },
  { sku: 'BOX-082', name: 'Storage box', quantity: 7, reorderAt: 4 },
]
`,
  [inventoryTestPath]: `import { deepEqual } from 'node:assert/strict'
import { test } from 'node:test'
import { searchInventory } from '../src/inventory.ts'
import { inventory } from '../src/sample.ts'

test('matches a product name case-insensitively', () => {
  deepEqual(searchInventory(inventory, 'INK'), [inventory[0]])
})

test('trims the query before matching', () => {
  deepEqual(searchInventory(inventory, '  paper  '), [inventory[1]])
})

test('accepts an exact or partial SKU', () => {
  deepEqual(searchInventory(inventory, 'BOX-082'), [inventory[2]])
})
`,
  'README.md': `# 库存巡检控制台

订单履约团队在库存巡检时，按品名或 SKU 查找库存，并查看低于补货阈值的商品。

## 验收条件

- 支持忽略大小写的品名和 SKU 匹配。
- 忽略查询首尾空格。
- 空查询返回完整库存列表。

从 src/inventory.ts 开始，运行检查后对照 tests/inventory.test.ts。
`,
  'package.json': `{
  "name": "inventory-console",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test tests/inventory.test.ts"
  }
}
`,
}

export const codingModes = { ask: '问答', plan: '计划', edit: '修改' } as const
export type CodingMode = keyof typeof codingModes
export interface CodingReference { path: string; start: number; end: number; text: string }
export interface CodingPatch { path: string; before: string; after: string; status: 'pending' | 'applied' | 'discarded' }
export interface CodingTurn {
  id: string
  question: string
  answer: string
  mode: CodingMode
  assistant: string
  model?: ComposerModel
  path: string
  reference?: CodingReference
  patch?: CodingPatch
}

export function suggestInventoryPatch(before: string): CodingPatch | undefined {
  const after = before.replace(originalKeyword, normalizedKeyword)
    .replace(`${nameMatch},`, `${nameMatch}\n    || ${skuMatch},`)
  return after === before ? undefined : { path: inventoryPath, before, after, status: 'pending' }
}

export function codingChecks(source: string) {
  const lines = source.split('\n')
  const keywordLine = Math.max(1, lines.findIndex(line => line.includes('const keyword')) + 1)
  const nameLine = Math.max(1, lines.findIndex(line => line.includes(nameMatch)) + 1)
  const skuLine = lines.findIndex(line => line.includes(skuMatch)) + 1
  return [
    { name: '品名匹配忽略大小写', detail: 'INK → Ink cartridge', line: nameLine, passed: source.includes(nameMatch) && /query(?:\.trim\(\))?\.toLowerCase\(\)/.test(source) },
    { name: '忽略查询首尾空格', detail: '“  paper  ” → Paper ream', line: keywordLine, passed: source.includes(normalizedKeyword) },
    { name: '按 SKU 查找库存', detail: 'BOX-082 → Storage box', line: skuLine || nameLine, passed: !!skuLine },
  ]
}

export function codingFileName(path: string) { return path.split('/').at(-1) ?? path }

export function codingLanguage(path: string) {
  if (/\.[cm]?[jt]sx?$/.test(path)) return /\.[cm]?tsx?$/.test(path) ? 'TypeScript' : 'JavaScript'
  if (path.endsWith('.json')) return 'JSON'
  if (path.endsWith('.md')) return 'Markdown'
  return '纯文本'
}

export function codingFileMark(path: string) {
  const marks: Record<string, string> = { TypeScript: 'TS', JavaScript: 'JS', Markdown: 'MD', JSON: '{}' }
  return marks[codingLanguage(path)] ?? '·'
}

interface CodingTreeEntry { path: string; name: string; depth: number; folder: boolean }
export function codingTree(paths: string[], closed: Set<string>, folders: string[]) {
  const tree = new Map<string, CodingTreeEntry>()
  const folderPaths = new Set(folders)
  for (const path of [...folders, ...paths]) {
    const parts = path.split('/')
    for (const [index, name] of parts.entries()) {
      const key = parts.slice(0, index + 1).join('/')
      if (!tree.has(key)) tree.set(key, { path: key, name, depth: index, folder: index < parts.length - 1 || folderPaths.has(key) })
      if (closed.has(key)) break
    }
  }
  return [...tree.values()].sort((left, right) => {
    const first = left.path.split('/')
    const second = right.path.split('/')
    const index = first.findIndex((part, i) => part !== second[i])
    if (index < 0 || second[index] === undefined) return first.length - second.length
    const leftFolder = index < first.length - 1 || left.folder
    const rightFolder = index < second.length - 1 || right.folder
    return Number(rightFolder) - Number(leftFolder) || first[index]!.localeCompare(second[index]!)
  })
}

export function codingSearch(files: Record<string, string>, query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return []
  return Object.entries(files).flatMap(([path, text]) => {
    const hits = text.split('\n').flatMap((line, index) => {
      const column = line.toLowerCase().indexOf(term)
      return column < 0 ? [] : [{ path, line: index + 1, column, preview: line.trim().slice(0, 140) }]
    })
    return !hits.length && path.toLowerCase().includes(term) ? [{ path, line: 0, column: 0, preview: '' }] : hits
  }).slice(0, 80)
}

type DiffKind = 'same' | 'added' | 'removed'
interface CodingDiffLine { kind: DiffKind; text: string; left?: number; right?: number }
export function codingDiff(before: string, after: string): CodingDiffLine[] {
  const oldLines = before ? before.split('\n') : []
  const newLines = after ? after.split('\n') : []
  if (oldLines.length * newLines.length > 360_000) {
    return [
      ...oldLines.map((text, index) => ({ kind: 'removed' as const, text, left: index + 1 })),
      ...newLines.map((text, index) => ({ kind: 'added' as const, text, right: index + 1 })),
    ]
  }
  const lengths = Array.from({ length: oldLines.length + 1 }, () => new Int32Array(newLines.length + 1))
  for (let i = oldLines.length - 1; i >= 0; i--) {
    for (let j = newLines.length - 1; j >= 0; j--) {
      lengths[i]![j] = oldLines[i] === newLines[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!)
    }
  }
  const rows: CodingDiffLine[] = []
  let i = 0
  let j = 0
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      rows.push({ kind: 'same', text: oldLines[i]!, left: ++i, right: ++j })
    } else if (i < oldLines.length && (j === newLines.length || lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) {
      rows.push({ kind: 'removed', text: oldLines[i]!, left: ++i })
    } else {
      rows.push({ kind: 'added', text: newLines[j]!, right: ++j })
    }
  }
  return rows
}
