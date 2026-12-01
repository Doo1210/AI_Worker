// 个人 Host 工具的中文目录：页面只展示可读的中文名与一句短说明，
// 原始英文名和完整英文描述保留在详情里，供排查与配置对照。
// 这里只放静态文案，不依赖 store 或 UI 组件；未收录的工具由下面的兜底规则生成。
export const toolCategories = [
  '文件与代码',
  '命令与任务',
  '网络与检索',
  '协作与智能体',
  '会话与记忆',
  '界面与展示',
  '系统与设置',
  '其他',
] as const

export type ToolCategory = (typeof toolCategories)[number]

export interface ToolCatalogEntry {
  // DSH 工具 id（英文原名），与个人 Host 返回的 resource.name 一致。
  name: string
  // 页面主标题使用的中文名。
  title: string
  category: ToolCategory
  // 一句话说明，用于列表；详情仍展示 Host 返回的完整描述。
  summary: string
}

const entries: ToolCatalogEntry[] = [
  // ---- 文件与代码 ----
  { name: 'read', title: '读取文件', category: '文件与代码', summary: '按行读取文本文件，返回带行号的内容。' },
  { name: 'write', title: '写入文件', category: '文件与代码', summary: '新建或整体覆盖一个文本文件。' },
  { name: 'edit', title: '编辑文件', category: '文件与代码', summary: '通过替换文本片段修改已有文件。' },
  { name: 'apply_patch', title: '应用补丁', category: '文件与代码', summary: '按补丁格式批量增删改多个文件。' },
  { name: 'str_replace_editor', title: '文本编辑器', category: '文件与代码', summary: '用查看、创建和替换命令编辑文件。' },
  { name: 'glob', title: '查找文件', category: '文件与代码', summary: '按路径模式查找文件，含隐藏与忽略项。' },
  { name: 'grep', title: '搜索内容', category: '文件与代码', summary: '用正则表达式搜索文件内容并返回匹配行。' },
  { name: 'ls', title: '列出目录', category: '文件与代码', summary: '列出目录下的文件与子目录。' },
  { name: 'read_image', title: '查看图片', category: '文件与代码', summary: '读取 PNG、JPEG 等图片供直接查看。' },
  { name: 'working_directory', title: '工作目录', category: '文件与代码', summary: '查看或切换当前工作目录。' },
  { name: 'create_worktree', title: '创建工作树', category: '文件与代码', summary: '新建 Git 分支与工作树并切换过去。' },

  // ---- 命令与任务 ----
  { name: 'bash', title: '执行命令', category: '命令与任务', summary: '在 shell 中运行命令并返回输出。' },
  { name: 'pwsh', title: '执行 PowerShell', category: '命令与任务', summary: '在 PowerShell 中运行命令并返回输出。' },
  { name: 'job_list', title: '后台任务列表', category: '命令与任务', summary: '列出运行中和已完成的后台任务。' },
  { name: 'job_output', title: '读取任务输出', category: '命令与任务', summary: '读取后台任务的增量输出或最终结果。' },
  { name: 'job_kill', title: '终止后台任务', category: '命令与任务', summary: '请求取消正在运行的后台任务。' },
  { name: 'todo_write', title: '待办清单', category: '命令与任务', summary: '记录并更新多步任务的进度清单。' },
  { name: 'schedule_list', title: '定时任务列表', category: '命令与任务', summary: '查看已创建的定时任务。' },
  { name: 'schedule_view', title: '查看定时任务', category: '命令与任务', summary: '按编号查看一个定时任务的详情。' },
  { name: 'schedule_create', title: '创建定时任务', category: '命令与任务', summary: '按重复规则创建定时触发的任务。' },
  { name: 'schedule_edit', title: '修改定时任务', category: '命令与任务', summary: '更新、暂停、恢复或删除定时任务。' },
  { name: 'terminal_open', title: '打开终端', category: '命令与任务', summary: '创建一个可复用的持久终端会话。' },
  { name: 'terminal_send', title: '终端输入', category: '命令与任务', summary: '向持久终端发送命令或输入。' },
  { name: 'terminal_read', title: '读取终端', category: '命令与任务', summary: '查看持久终端最近一段输出。' },
  { name: 'terminal_list', title: '终端列表', category: '命令与任务', summary: '列出当前打开的持久终端。' },
  { name: 'terminal_close', title: '关闭终端', category: '命令与任务', summary: '关闭终端并等待其进程退出。' },
  { name: 'terminal_signal', title: '发送信号', category: '命令与任务', summary: '向终端当前进程发送控制信号。' },

  // ---- 网络与检索 ----
  { name: 'web_search', title: '网页搜索', category: '网络与检索', summary: '搜索网络上的最新信息并返回来源链接。' },
  { name: 'web_fetch', title: '抓取网页', category: '网络与检索', summary: '获取指定网址的内容并转为文本。' },

  // ---- 协作与智能体 ----
  { name: 'ask_user_question', title: '向用户提问', category: '协作与智能体', summary: '继续之前向用户确认或补充必要信息。' },
  { name: 'skill', title: '加载技能', category: '协作与智能体', summary: '加载技能说明，按其中的步骤执行任务。' },
  { name: 'subagent', title: '委派子代理', category: '协作与智能体', summary: '把独立任务交给子代理完成。' },
  { name: 'subagent_fork', title: '派生对话子代理', category: '协作与智能体', summary: '让继承当前对话的子代理继续处理任务。' },
  { name: 'workflow', title: '编排工作流', category: '协作与智能体', summary: '用脚本把工作分发给多个子代理。' },
  { name: 'list_agents', title: '子代理列表', category: '协作与智能体', summary: '查看子代理及其运行状态。' },
  { name: 'send_message', title: '发送消息', category: '协作与智能体', summary: '向子代理发送消息或继续对话。' },
  { name: 'wait_agent', title: '等待子代理', category: '协作与智能体', summary: '等待子代理回复、完成通知或用户指示。' },
  { name: 'interrupt_agent', title: '中断子代理', category: '协作与智能体', summary: '请求子代理停止当前工作。' },
  { name: 'list_subagent_models', title: '可选模型', category: '协作与智能体', summary: '查看子代理可用的模型与推理强度。' },
  { name: 'exit_plan_mode', title: '退出计划模式', category: '协作与智能体', summary: '提交计划请用户确认并开始执行。' },
  { name: 'ralph', title: '迭代推进目标', category: '协作与智能体', summary: '每轮换新子代理，持续逼近一个目标。' },

  // ---- 会话与记忆 ----
  { name: 'create_goal', title: '创建目标', category: '会话与记忆', summary: '为长任务建立跨轮次持续的目标。' },
  { name: 'get_goal', title: '查看目标', category: '会话与记忆', summary: '读取当前目标及其版本信息。' },
  { name: 'update_goal', title: '更新目标', category: '会话与记忆', summary: '暂停、恢复、编辑或完成当前目标。' },
  { name: 'session_search', title: '搜索历史会话', category: '会话与记忆', summary: '在以往会话中查找相关内容。' },
  { name: 'session_trace', title: '会话脉络', category: '会话与记忆', summary: '查看一个会话的上下游会话关系。' },
  { name: 'session_event_search', title: '搜索会话事件', category: '会话与记忆', summary: '在指定会话内查找历史事件。' },
  { name: 'session_event_read', title: '读取会话事件', category: '会话与记忆', summary: '读取一条完整的历史事件。' },
  { name: 'session_event_trace', title: '事件溯源', category: '会话与记忆', summary: '查看事件的替换与关联关系。' },

  // ---- 界面与展示 ----
  { name: 'present', title: '交付文件', category: '界面与展示', summary: '把生成的文件作为最终交付物展示给用户。' },
  { name: 'render_ui', title: '渲染界面', category: '界面与展示', summary: '在回复中渲染交互式界面卡片。' },
  { name: 'validate_dsh_ui', title: '校验界面', category: '界面与展示', summary: '校验界面描述的结构与字段是否合法。' },

  // ---- 系统与设置 ----
  { name: 'plugin_manager', title: '插件管理', category: '系统与设置', summary: '查看、启用、安装或移除插件与捆绑包。' },
  { name: 'cordis_inspect_list', title: '查看插件实例', category: '系统与设置', summary: '列出当前加载的 Cordis 插件实例。' },
  { name: 'cordis_inspect_query', title: '查询插件信息', category: '系统与设置', summary: '查询指定插件实例的状态与配置。' },
  { name: 'load_workspace_dependencies', title: '工作区依赖', category: '系统与设置', summary: '获取可用的 Python、Node 与库路径。' },
]

const catalog = new Map(entries.map(entry => [entry.name, entry]))

// 兜底：把英文 id 拆成可读文本，例如 custom_tool_name → Custom tool name。
export function readableToolName(name: string) {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_\-.]+/)
    .filter(Boolean)
  if (!words.length) return name
  const text = words.join(' ').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// 兜底：取描述第一句，去掉常见 Markdown 标记，超过 max 个字符时截断。
export function toolSummary(description: string, max = 80) {
  const clean = description.replace(/[`*_>#]/g, '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const first = clean.match(/^.*?[.。!?！？](?:\s|$)/)?.[0] ?? clean
  const sentence = first.trim()
  return sentence.length > max ? `${sentence.slice(0, max).trimEnd()}…` : sentence
}

export function toolCatalogEntry(id: string, description = ''): ToolCatalogEntry {
  const known = catalog.get(id)
  if (known) return known
  return {
    name: id,
    title: readableToolName(id),
    category: '其他',
    summary: toolSummary(description) || '暂无说明。',
  }
}
