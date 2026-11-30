export const eidSystems = { primary: '一次系统', secondary: '二次系统', lighting: '照明系统' } as const
export const eidModes = { browse: '浏览', room: '舱室编辑', element: '元件编辑' } as const
export const eidKinds = { board: '配电板', box: '分配电箱', load: '负载', light: '灯具' } as const
export type EidSystem = keyof typeof eidSystems
export type EidMode = keyof typeof eidModes
export type EidKind = keyof typeof eidKinds
export type EidPoint = { x: number; y: number }
export type EidSelection = { type: 'ship' } | { type: 'deck' | 'room' | 'element'; id: string }

export interface EidRoom extends EidPoint {
  id: string
  code: string
  name: string
  width: number
  height: number
}

export interface EidElement extends EidPoint {
  id: string
  code: string
  name: string
  kind: EidKind
  system: EidSystem
  roomId: string
  kw: number
  supplyId: string
}

export interface EidDeck {
  id: string
  code: string
  name: string
  rooms: EidRoom[]
  elements: EidElement[]
}

export interface EidLayout { revision: number; decks: EidDeck[] }

export const eidWorld = { width: 900, height: 400, metresPerUnit: .1 }
export const eidPlot = { left: 68, right: 791, top: 71, bottom: 331 }

export function makeEidLayout(): EidLayout {
  const makeRoom = (id: string, code: string, name: string, x: number, y: number, width: number): EidRoom =>
    ({ id, code, name, x, y, width, height: 105 })
  const element = (code: string, name: string, system: EidSystem, kind: EidKind, roomId: string, x: number, y: number, kw: number, supplyId = ''): EidElement =>
    ({ id: code, code, name, system, kind, roomId, x, y, kw, supplyId })
  return {
    revision: 1,
    decks: [
      {
        id: 'main-deck', code: 'D01', name: '主甲板',
        rooms: [
          makeRoom('main-engine', 'D01-01', '机舱', 86, 88, 215),
          makeRoom('main-power', 'D01-02', '主配电间', 319, 88, 189),
          makeRoom('main-control', 'D01-03', '集控室', 526, 88, 244),
          makeRoom('main-pump', 'D01-04', '泵舱', 86, 204, 215),
          makeRoom('main-equipment', 'D01-05', '设备舱', 319, 204, 189),
          makeRoom('main-store', 'D01-06', '备件舱', 526, 204, 244),
        ],
        elements: [
          element('MSB-01', '主配电板', 'primary', 'board', 'main-power', 412, 151, 120),
          element('PD-01', '集控配电箱', 'primary', 'box', 'main-control', 634, 151, 20, 'MSB-01'),
          element('PD-02', '备件舱配电箱', 'primary', 'box', 'main-store', 635, 269, 12),
          element('P-101', '海水泵组', 'primary', 'load', 'main-pump', 188, 271, 38, 'MSB-01'),
          element('F-102', '机舱通风机', 'primary', 'load', 'main-engine', 190, 150, 25),
          element('UPS-01', '设备电源', 'primary', 'load', 'main-equipment', 408, 271, 12, 'MSB-01'),
          element('SD-01', '机舱分配电箱', 'secondary', 'box', 'main-engine', 188, 150, 32),
          element('SD-02', '集控分配电箱', 'secondary', 'box', 'main-control', 630, 151, 24),
          element('C-101', '机舱控制柜', 'secondary', 'load', 'main-power', 408, 151, 6, 'SD-01'),
          element('C-102', '设备舱控制箱', 'secondary', 'load', 'main-equipment', 412, 270, 9),
          element('L-101', '机舱顶灯', 'lighting', 'light', 'main-engine', 151, 152, .04, 'SD-01'),
          element('L-102', '机舱检修灯', 'lighting', 'light', 'main-engine', 239, 152, .03, 'SD-01'),
          element('L-103', '集控室顶灯', 'lighting', 'light', 'main-control', 630, 151, .04, 'SD-02'),
          element('L-104', '泵舱顶灯', 'lighting', 'light', 'main-pump', 187, 270, .04),
          element('L-105', '设备舱顶灯', 'lighting', 'light', 'main-equipment', 411, 270, .04, 'SD-01'),
        ],
      },
      {
        id: 'upper-deck', code: 'D02', name: '上层甲板',
        rooms: [
          makeRoom('upper-lounge', 'D02-01', '会议区', 125, 88, 234),
          makeRoom('upper-bridge', 'D02-02', '驾驶室', 377, 88, 373),
          makeRoom('upper-comm', 'D02-03', '通信舱', 125, 204, 234),
          makeRoom('upper-duty', 'D02-04', '值班室', 377, 204, 373),
        ],
        elements: [
          element('MSB-02', '上层配电板', 'primary', 'board', 'upper-comm', 242, 269, 45),
          element('PD-03', '驾驶室配电箱', 'primary', 'box', 'upper-bridge', 548, 153, 15, 'MSB-02'),
          element('N-201', '通信设备', 'primary', 'load', 'upper-duty', 548, 269, 6, 'MSB-02'),
          element('SD-03', '上层分配电箱', 'secondary', 'box', 'upper-comm', 242, 269, 20),
          element('C-201', '驾驶室控制台', 'secondary', 'load', 'upper-bridge', 548, 151, 7, 'SD-03'),
          element('L-201', '会议区顶灯', 'lighting', 'light', 'upper-lounge', 242, 153, .04, 'SD-03'),
          element('L-202', '驾驶室顶灯', 'lighting', 'light', 'upper-bridge', 548, 151, .03),
          element('L-203', '值班室顶灯', 'lighting', 'light', 'upper-duty', 548, 269, .03, 'SD-03'),
        ],
      },
    ],
  }
}

export function eidSupplyOptions(deck: EidDeck, element: EidElement) {
  if (element.system === 'primary' && element.kind !== 'board') return deck.elements.filter(item => item.system === 'primary' && item.kind === 'board')
  if (element.kind === 'light' || element.system === 'secondary' && element.kind === 'load') return deck.elements.filter(item => item.system === 'secondary' && item.kind === 'box')
  return []
}

export function eidRequiresSupply(element: EidElement) {
  return element.kind === 'load' || element.kind === 'light' || element.kind === 'box' && element.system === 'primary'
}

export function eidUnbound(deck: EidDeck, element: EidElement) {
  return eidRequiresSupply(element) && !eidSupplyOptions(deck, element).some(item => item.id === element.supplyId)
}

export function eidRoomArea(room: EidRoom) {
  return room.width * room.height * eidWorld.metresPerUnit ** 2
}

export interface EidFinding {
  type: 'room' | 'element'
  id: string
  deckId: string
  title: string
  detail: string
}

export function runEidCheck(topic: 'binding' | 'capacity' | 'coverage', decks: EidDeck[], system: EidSystem, roomId?: string): EidFinding[] {
  return decks.flatMap<EidFinding>(deck => {
    const elements = deck.elements.filter(item => item.system === system && (!roomId || item.roomId === roomId))
    if (topic === 'binding') return elements.filter(item => eidUnbound(deck, item)).map(item => ({
      type: 'element', id: item.id, deckId: deck.id, title: `${item.code} · ${item.name}`, detail: '尚未绑定供电设备。可在元件详情中选择同甲板的可用设备。',
    } satisfies EidFinding))
    if (topic === 'coverage') return deck.rooms.filter(room => (!roomId || room.id === roomId)
      && !deck.elements.some(item => item.kind === 'light' && item.roomId === room.id)).map(room => ({
      type: 'room', id: room.id, deckId: deck.id, title: `${room.code} · ${room.name}`, detail: '舱室内尚未布置灯具。可切到照明系统添加灯具并绑定配电。',
    } satisfies EidFinding))
    return elements.filter(item => item.kind === 'board' || item.kind === 'box').flatMap(item => {
      const total = deck.elements.filter(child => child.supplyId === item.id).reduce((sum, child) => sum + child.kw, 0)
      return total > item.kw ? [{ type: 'element', id: item.id, deckId: deck.id, title: `${item.code} · ${item.name}`, detail: `直属元件合计 ${total.toFixed(1)} kW，超过记录容量 ${item.kw} kW。` } satisfies EidFinding] : []
    })
  })
}
