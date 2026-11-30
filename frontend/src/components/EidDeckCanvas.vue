<script setup lang="ts">
import { computed, ref, watch, watchEffect } from 'vue'
import { Focus, Minus, Plus, Ruler } from 'lucide-vue-next'
import {
  eidPlot, eidUnbound, eidWorld, type EidDeck, type EidElement, type EidMode, type EidPoint, type EidSelection, type EidSystem,
} from '@/stores/eidWorkbench'

const props = defineProps<{
  deck: EidDeck; system: EidSystem; mode: EidMode; selection: EidSelection;
  layers: { drawing: boolean; rooms: boolean; elements: boolean; connections: boolean }; measuring?: 'point' | 'room';
}>()
const emit = defineEmits<{
  select: [selection: EidSelection]; move: [target: { type: 'room' | 'element'; id: string }, offset: EidPoint];
}>()
const canvas = ref<HTMLCanvasElement>()
const size = ref({ width: 0, height: 0 })
const zoom = ref(1)
const pan = ref({ x: 0, y: 0 })
const measure = ref<(EidPoint & { roomId?: string })[]>([])
type MoveTarget = { type: 'room' | 'element'; id: string }
const drag = ref<{ target?: MoveTarget; offset: EidPoint; start: EidPoint; pointer: number; originalPan: EidPoint; hit: EidSelection }>()
const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value))
const visibleElements = computed(() => props.deck.elements.filter(item => item.system === props.system))
const projection = computed(() => {
  const { width, height } = size.value
  const scale = Math.max(.001, Math.min((width - 18) / eidWorld.width, (height - 14) / eidWorld.height)) * zoom.value
  return { scale, x: (width - eidWorld.width * scale) / 2 + pan.value.x, y: (height - eidWorld.height * scale) / 2 + pan.value.y }
})
const distance = computed(() => measure.value.length === 2
  ? Math.hypot(measure.value[1]!.x - measure.value[0]!.x, measure.value[1]!.y - measure.value[0]!.y) * eidWorld.metresPerUnit
  : undefined)
const measureHint = computed(() => props.measuring === 'room'
  ? (measure.value.length ? '选取第二个舱室' : '选取第一个舱室')
  : (measure.value.length ? '选取第二个点' : '选取测量起点'))

watch(canvas, (element, _, onCleanup) => {
  if (!element) return
  const observer = new ResizeObserver(([entry]) => {
    if (entry) size.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  observer.observe(element)
  onCleanup(() => observer.disconnect())
})
watch(() => props.deck.id, fit)
watch(() => props.measuring, () => { measure.value = [] })

function fit() {
  zoom.value = 1
  pan.value = { x: 0, y: 0 }
  measure.value = []
  drag.value = undefined
}

function offsetFor(roomId: string, elementId?: string): EidPoint {
  const target = drag.value?.target
  if ((target?.type === 'room' && target.id === roomId) || (target?.type === 'element' && target.id === elementId)) return drag.value!.offset
  return { x: 0, y: 0 }
}

function elementPoint(item: EidElement): EidPoint {
  const offset = offsetFor(item.roomId, item.id)
  return { x: item.x + offset.x, y: item.y + offset.y }
}

function drawDrawing(context: CanvasRenderingContext2D) {
  const hull = [[44,122],[94,61],[676,61],[786,83],[872,199],[786,317],[676,341],[94,341],[44,284]] as const
  context.beginPath()
  hull.forEach(([x, y], index) => index === 0 ? context.moveTo(x, y) : context.lineTo(x, y))
  context.closePath()
  context.lineWidth = 2
  context.strokeStyle = '#6b8ca9'
  context.fillStyle = '#152e45'
  context.fill()
  context.stroke()
  context.save()
  context.setLineDash([9, 7])
  context.strokeStyle = '#506b86'
  context.beginPath()
  context.moveTo(48, 198)
  context.lineTo(855, 198)
  context.stroke()
  context.restore()
  context.fillStyle = '#9bb6cf'
  context.font = '17px sans-serif'
  context.fillText('艉', 47, 365)
  context.fillText('艏', 822, 365)
  context.strokeStyle = '#8faec9'
  context.beginPath()
  context.moveTo(712, 369)
  context.lineTo(812, 369)
  context.moveTo(812, 369)
  context.lineTo(804, 364)
  context.moveTo(812, 369)
  context.lineTo(804, 374)
  context.stroke()
}

function drawRooms(context: CanvasRenderingContext2D) {
  const selectedRoom = props.selection.type === 'room' ? props.selection.id
    : props.selection.type === 'element' ? props.deck.elements.find(item => 'id' in props.selection && item.id === props.selection.id)?.roomId : undefined
  for (const room of props.deck.rooms) {
    const { x: dx, y: dy } = offsetFor(room.id)
    const x = room.x + dx
    const y = room.y + dy
    const selected = room.id === selectedRoom
    context.fillStyle = selected ? '#234870' : '#19374f'
    context.strokeStyle = selected ? '#82b4ff' : '#55708a'
    context.lineWidth = selected ? 2.5 : 1.3
    context.fillRect(x, y, room.width, room.height)
    context.strokeRect(x, y, room.width, room.height)
    context.font = '600 17px sans-serif'
    context.fillStyle = selected ? '#e3efff' : '#b5cbe0'
    context.fillText(room.name, x + 10, y + 24, room.width - 18)
    if (size.value.width > 430) {
      context.font = '13px monospace'
      context.fillStyle = '#8da9c4'
      context.fillText(room.code, x + 10, y + 42)
    }
  }
}

function drawConnections(context: CanvasRenderingContext2D) {
  context.strokeStyle = '#56b7d6'
  context.lineWidth = 1.55
  context.setLineDash([5, 4])
  for (const item of visibleElements.value) {
    const source = visibleElements.value.find(element => item.supplyId === element.id)
    if (!source) continue
    const from = elementPoint(source)
    const to = elementPoint(item)
    const middle = (from.y + to.y) / 2
    context.beginPath()
    context.moveTo(from.x, from.y)
    context.lineTo(from.x, middle)
    context.lineTo(to.x, middle)
    context.lineTo(to.x, to.y)
    context.stroke()
  }
  context.setLineDash([])
}

function drawElements(context: CanvasRenderingContext2D) {
  for (const item of visibleElements.value) {
    const { x, y } = elementPoint(item)
    const selected = props.selection.type === 'element' && props.selection.id === item.id
    const unbound = eidUnbound(props.deck, item)
    const color = unbound ? '#ffc380' : item.kind === 'board' ? '#8dbaff' : item.kind === 'light' ? '#e4d997' : '#80d8db'
    context.strokeStyle = selected ? '#e3efff' : color
    context.fillStyle = selected ? '#2c5baa' : '#1d354d'
    context.lineWidth = selected ? 3 : 1.7
    context.beginPath()
    if (item.kind === 'board' || item.kind === 'box') context.roundRect(x - 10, y - 8, 20, 16, 2)
    else context.arc(x, y, 8, 0, Math.PI * 2)
    context.fill()
    context.stroke()
    context.fillStyle = color
    context.font = '600 14px monospace'
    context.fillText(item.code, x + 14, y + 5)
  }
}

function drawMeasure(context: CanvasRenderingContext2D) {
  if (!props.measuring || !measure.value.length) return
  context.strokeStyle = '#ffcf8a'
  context.fillStyle = '#ffcf8a'
  context.lineWidth = 2
  const [first, second] = measure.value
  if (first && second) {
    context.beginPath()
    context.moveTo(first.x, first.y)
    context.lineTo(second.x, second.y)
    context.stroke()
  }
  for (const point of measure.value) {
    context.beginPath()
    context.arc(point.x, point.y, 4, 0, Math.PI * 2)
    context.fill()
  }
}

watchEffect(() => {
  const element = canvas.value
  const { width, height } = size.value
  const view = projection.value
  if (!element || !width || !height) return
  const context = element.getContext('2d')
  if (!context) return
  const density = Math.min(window.devicePixelRatio || 1, 2)
  const pixelWidth = Math.round(width * density)
  const pixelHeight = Math.round(height * density)
  if (element.width !== pixelWidth) element.width = pixelWidth
  if (element.height !== pixelHeight) element.height = pixelHeight
  context.setTransform(density, 0, 0, density, 0, 0)
  context.clearRect(0, 0, width, height)
  context.save()
  context.translate(view.x, view.y)
  context.scale(view.scale, view.scale)
  if (props.layers.drawing) drawDrawing(context)
  if (props.layers.rooms) drawRooms(context)
  if (props.layers.elements && props.layers.connections) drawConnections(context)
  if (props.layers.elements) drawElements(context)
  drawMeasure(context)
  context.restore()
})

function toWorld(event: PointerEvent): EidPoint {
  const rect = canvas.value!.getBoundingClientRect()
  const view = projection.value
  return { x: (event.clientX - rect.left - view.x) / view.scale, y: (event.clientY - rect.top - view.y) / view.scale }
}

function hitTest(point: EidPoint): EidSelection {
  const radius = Math.max(12, 10 / projection.value.scale)
  const element = props.layers.elements && visibleElements.value.find(item => Math.hypot(point.x - item.x, point.y - item.y) <= radius)
  if (element) return { type: 'element', id: element.id }
  const room = props.layers.rooms && roomAt(point)
  return room ? { type: 'room', id: room.id } : { type: 'deck', id: props.deck.id }
}

function roomAt(point: EidPoint) {
  return props.deck.rooms.find(item => point.x >= item.x && point.x <= item.x + item.width && point.y >= item.y && point.y <= item.y + item.height)
}

function pointerDown(event: PointerEvent) {
  if (event.button !== 0 || drag.value) return
  const point = toWorld(event)
  if (props.measuring === 'room') {
    const room = roomAt(point)
    if (!room || (measure.value.length === 1 && measure.value[0]?.roomId === room.id)) return
    const center = { roomId: room.id, x: room.x + room.width / 2, y: room.y + room.height / 2 }
    measure.value = measure.value.length === 1 ? [...measure.value, center] : [center]
    return
  }
  if (props.measuring === 'point') {
    measure.value = measure.value.length === 1 ? [...measure.value, point] : [point]
    return
  }
  const hit = hitTest(point)
  const target = hit.type === 'room' && props.mode === 'room' ? { type: 'room' as const, id: hit.id }
    : hit.type === 'element' && props.mode === 'element' ? { type: 'element' as const, id: hit.id } : undefined
  const pane = event.currentTarget as HTMLCanvasElement
  pane.setPointerCapture(event.pointerId)
  drag.value = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, originalPan: { ...pan.value }, offset: { x: 0, y: 0 }, target, hit }
}

function pointerMove(event: PointerEvent) {
  const session = drag.value
  if (!session || session.pointer !== event.pointerId) return
  const dx = event.clientX - session.start.x
  const dy = event.clientY - session.start.y
  if (!session.target) {
    if (zoom.value > 1) pan.value = { x: session.originalPan.x + dx, y: session.originalPan.y + dy }
    return
  }
  const scale = projection.value.scale
  if (session.target.type === 'room') {
    const room = props.deck.rooms.find(item => item.id === session.target?.id)
    if (!room) return
    session.offset = { x: clamp(dx / scale, eidPlot.left - room.x, eidPlot.right - room.width - room.x), y: clamp(dy / scale, eidPlot.top - room.y, eidPlot.bottom - room.height - room.y) }
    return
  }
  const element = props.deck.elements.find(item => item.id === session.target?.id)
  const room = props.deck.rooms.find(item => item.id === element?.roomId)
  if (room && element) session.offset = {
    x: clamp(dx / scale, room.x + 10 - element.x, room.x + room.width - 10 - element.x),
    y: clamp(dy / scale, room.y + 10 - element.y, room.y + room.height - 10 - element.y),
  }
}

function pointerUp(event: PointerEvent) {
  const session = drag.value
  if (!session || event.pointerId !== session.pointer) return
  drag.value = undefined
  const moved = Math.hypot(event.clientX - session.start.x, event.clientY - session.start.y) > 4
  if (moved && session.target) emit('move', session.target, session.offset)
  else if (moved) return
  emit('select', session.hit)
}
</script>

<template>
  <div class="eid-canvas-shell">
    <canvas ref="canvas" class="eid-canvas" role="img" :aria-label="`${deck.name}电气布置图`"
      @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="drag = undefined" @lostpointercapture="drag = undefined" />
    <div v-if="measuring" class="eid-measure-readout" role="status"><Ruler :size="15" aria-hidden="true" />{{ distance !== undefined ? `${distance.toFixed(2)} m` : measureHint }}</div>
    <div class="eid-zoom" role="group" aria-label="画布缩放">
      <button type="button" aria-label="缩小" title="缩小" :disabled="zoom <= .7" @click="zoom = Math.max(.7, zoom - .15)"><Minus :size="16" aria-hidden="true" /></button>
      <span>{{ Math.round(zoom * 100) }}%</span>
      <button type="button" aria-label="放大" title="放大" :disabled="zoom >= 2.2" @click="zoom = Math.min(2.2, zoom + .15)"><Plus :size="16" aria-hidden="true" /></button>
      <button type="button" aria-label="适应画布" title="适应画布" @click="fit"><Focus :size="16" aria-hidden="true" /></button>
    </div>
    <slot />
  </div>
</template>
