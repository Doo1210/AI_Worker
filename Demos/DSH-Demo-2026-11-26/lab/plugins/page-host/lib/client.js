// 平台页面宿主：只注册 main 槽位；被托管页面在 sandbox iframe 内运行。
// 子页面没有 DSH ctx / cookie / 父页面 DOM，只能通过 postMessage 与宿主交换数据。
window.__ModuleLoader__.load({
  id: '@wanwu/page-host',
  factory: require => {
    const { createElement: h, useEffect, useRef, useState } = require('react')
    const PAGE_KEY = 'wanwu-page-host'

    // 内联 hosted app：原型用只读资源列表证明边界；生产应换成独立页面/宿主 SDK。
    const HOSTED_APP = [
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      '<style>',
      ':root{color-scheme:light dark}*{box-sizing:border-box}',
      'body{margin:0;font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f7f9;color:#18212b}',
      '@media (prefers-color-scheme:dark){body{background:#10151b;color:#e8edf3}}',
      'main{max-width:960px;margin:0 auto;padding:28px 20px}',
      'h1{font-size:22px;margin:0 0 4px}p{margin:4px 0;opacity:.72}',
      '.member{font-family:ui-monospace,monospace;font-size:12px;opacity:.6}',
      'table{width:100%;border-collapse:collapse;margin-top:18px}',
      'th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #8884}',
      'th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;opacity:.65}',
      '[role=alert]{color:#b42318}',
      '</style></head><body><main>',
      '<h1>平台页面宿主</h1>',
      '<p id="status">正在连接宿主…</p>',
      '<p id="member" class="member"></p>',
      '<div id="root"></div>',
      '<p><a href="/workbench/">返回企业工作台</a></p>',
      '</main><script>',
      'const status = document.getElementById("status")',
      'const root = document.getElementById("root")',
      'const member = document.getElementById("member")',
      'function esc(v){return String(v ?? "").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]))}',
      'function render(payload){',
      '  const rows = payload && Array.isArray(payload.resources) ? payload.resources : []',
      '  const who = payload && payload.member ? payload.member : null',
      '  member.textContent = who ? `${who.userId} · ${who.tenantId} · ${who.orgId}` : ""',
      '  status.textContent = rows.length ? "已从宿主取得 " + rows.length + " 项可见资源" : "宿主返回空列表"',
      '  root.innerHTML = rows.length ? "<table><caption style=\\"caption-side:top;text-align:left;padding:8px 0;opacity:.65\\">只读资源</caption><thead><tr><th>名称</th><th>编号</th></tr></thead><tbody>" + rows.map(row => "<tr><td>" + esc(row.title) + "</td><td><code>" + esc(row.id) + "</code></td></tr>").join("") + "</tbody></table>" : ""',
      '}',
      'window.addEventListener("message", event => {',
      '  if (event.source !== window.parent) return',
      '  const msg = event.data || {}',
      '  if (msg.type === "wanwu:data") render(msg.payload)',
      '  if (msg.type === "wanwu:error") { status.textContent = "宿主读取失败"; root.innerHTML = "<p role=alert>" + esc(msg.message) + "</p>" }',
      '})',
      // 证明沙箱隔离：没有 allow-same-origin 时访问父文档会抛错。
      'try { window.parent.document; status.textContent = "隔离失败：可以访问父页面" }',
      'catch { status.textContent = "沙箱已隔离，等待宿主数据…" }',
      'window.parent.postMessage({ type: "wanwu:ready" }, "*")',
      '</script></body></html>',
    ].join('')

    function PageHost() {
      const frame = useRef(null)
      const [error, setError] = useState('')
      const [loaded, setLoaded] = useState(false)

      useEffect(() => {
        let disposed = false
        const target = () => frame.current?.contentWindow
        const send = message => target()?.postMessage(message, '*')
        const load = async () => {
          try {
            const url = new URL('api/wanwu/resource-board', document.baseURI)
            const response = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
            if (!response.ok) throw new Error(`页面宿主读取失败（${response.status}）`)
            const payload = await response.json()
            if (disposed) return
            setError('')
            setLoaded(true)
            send({ type: 'wanwu:data', payload })
          } catch (reason) {
            if (disposed) return
            const message = reason instanceof Error ? reason.message : String(reason)
            setError(message)
            send({ type: 'wanwu:error', message })
          }
        }
        const onMessage = event => {
          if (event.source !== target()) return
          const type = event.data?.type
          if (type === 'wanwu:ready' || type === 'wanwu:refresh') void load()
        }
        window.addEventListener('message', onMessage)
        return () => {
          disposed = true
          window.removeEventListener('message', onMessage)
        }
      }, [])

      return h('section', {
        className: 'wanwu-page-host',
        'aria-label': '平台页面宿主',
        style: { height: '100%', width: '100%', padding: 0, margin: 0, overflow: 'hidden' },
      },
        error && h('p', { role: 'alert', style: { color: '#b42318', padding: '12px 20px', margin: 0 } }, error),
        h('iframe', {
          ref: frame,
          title: '托管的页面',
          sandbox: 'allow-scripts',
          srcDoc: HOSTED_APP,
          style: { display: 'block', width: '100%', height: '100%', border: 0, background: 'transparent' },
          onLoad: () => { if (!loaded) setLoaded(true) },
        }),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PAGE_KEY,
          order: -100,
          label: '平台页面宿主',
          inject: () => ({}),
          }, PageHost))
      },
    }
  },
})
