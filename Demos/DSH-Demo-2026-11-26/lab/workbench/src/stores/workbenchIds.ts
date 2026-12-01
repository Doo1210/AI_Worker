// 客户端生成记录 ID：POST 时带上 id，服务端「有则更新、无则新建」，
// 这样新建对象在本地就能确定 ID，任务/想法/复盘互相引用时不必回查。
// 记录按租户/组织隔离、ID 全局唯一，所以不要用固定值（不同组织会撞到同一条记录）。
export function newRecordId(prefix: string) {
  const unique = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${prefix}-${unique}`
}
