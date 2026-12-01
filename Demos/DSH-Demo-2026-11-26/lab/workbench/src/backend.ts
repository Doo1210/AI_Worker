import type { Assistant, Conversation, Resource, WorkspaceFile, WorkspaceFolder, Employee, EmployeeThread, Task } from './stores/platform'

export interface EmployeeState { employees: Employee[]; threads: EmployeeThread[]; tasks: Task[] }

export interface LoginOption {
  id: string
  name: string
  tenantId: string
  platformAdmin: boolean
  tenantAdmin: boolean
  memberships: { orgId: string; orgName: string; role: string }[]
}
export interface Member {
  userId: string
  name: string
  tenantId: string
  orgId: string
  role: string
  // 平台管理员（平台运营账号）不属于任何客户租户，登录后只进平台控制台。
  platformAdmin?: boolean
  tenantAdmin: boolean
  hasRuntime: boolean
}
export interface PersonalState {
  assistants: Assistant[]
  conversations: Conversation[]
  files: WorkspaceFile[]
  workspaceFolders: WorkspaceFolder[]
  resources: Resource[]
}

// 接口错误：message 直接来自后端的错误说明；status/code 供页面区分状态
// （例如插件平台 503 PLUGINS_NOT_CONFIGURED、批准被扫描拦截 409 SCAN_BLOCKED）。
export interface ApiError extends Error {
  status?: number
  code?: string
}

// 统一的会话接口调用：默认 GET；带 body 时 POST；需要无 body 的 POST 或 DELETE 时显式传 method。
export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const init: RequestInit = { credentials: 'same-origin' }
  if (method !== undefined) init.method = method
  else if (body !== undefined) init.method = 'POST'
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const response = await fetch(path, init)
  const result = await response.json()
  if (!response.ok) {
    const error: ApiError = new Error(result.message ?? `请求失败（${response.status}）`)
    error.status = response.status
    if (typeof result.code === 'string') error.code = result.code
    // 会话失效时回到登录页；带上状态码与后端 message，登录卡片才能说明原因
    // （例如租户被平台停用后，已登录会话的下一次请求返回 401 TENANT_DISABLED）。
    if (response.status === 401) {
      window.dispatchEvent(new CustomEvent('wanwu-login', {
        detail: { status: response.status, code: error.code, message: error.message },
      }))
    }
    throw error
  }
  return result as T
}
