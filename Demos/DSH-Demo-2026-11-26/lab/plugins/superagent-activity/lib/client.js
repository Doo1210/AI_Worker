// 复用 DSH 的 React 与 Slot；固定事件只在企业服务中，浏览器不打包原始样本或管理 API。
window.__ModuleLoader__.load({ id: '@wanwu/superagent-activity', factory: require => {
  const { createElement: h, useEffect, useState } = require('react');
  const panel = 'wanwu-superagent-activity';
  const kinds = { issue: 'Issue', pull_request: 'PR', comment: '评论', ci: 'CI' };
  const healthLabels = { ready: '就绪', starting: '启动中', paused: '已暂停', error: '异常' };
  function Activity() {
    const [data, setData] = useState(null);
    const [selected, setSelected] = useState('');
    const [kind, setKind] = useState('');
    const [query, setQuery] = useState('');
    const [revision, setRevision] = useState(0);
    const [error, setError] = useState('');
    useEffect(() => {
      const abort = new AbortController();
      setData(null); setError('');
      const url = new URL('api/wanwu/superagent-activity', document.baseURI);
      if (selected) url.searchParams.set('id', selected);
      fetch(url, { signal: abort.signal, credentials: 'same-origin' }).then(async response => {
        if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('登录状态已变化，请从企业工作台重新打开插件应用。');
        const result = await response.json();
        if (!response.ok) throw new Error(result.message ?? `读取失败（${response.status}）`);
        if (!abort.signal.aborted) setData(result);
      }).catch(reason => { if (!abort.signal.aborted) setError(reason.message); });
      return () => abort.abort();
    }, [selected, revision]);
    const rows = (data?.events ?? []).filter(row => (!kind || row.kind === kind) && `${row.title} ${row.id}`.toLowerCase().includes(query.toLowerCase()));
    return h('section', { className: 'wanwu-activity', 'aria-label': 'Super Agent 活动' },
      h('style', null, `.wanwu-activity{padding:32px;width:100%;max-width:1120px;margin:0 auto;overflow:auto;height:100%;box-sizing:border-box;color:inherit}.wanwu-activity header,.wanwu-activity .filters{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.wanwu-activity header{justify-content:space-between}.wanwu-activity h1{font-size:24px;margin:0}.wanwu-activity h2{font-size:18px;margin:28px 0 12px}.wanwu-activity p{line-height:1.6}.wanwu-activity .muted{opacity:.7}.wanwu-activity button,.wanwu-activity input,.wanwu-activity select{font:inherit;color:inherit;background:transparent;border:1px solid #8886;border-radius:8px;padding:8px 12px}.wanwu-activity button{cursor:pointer}.wanwu-activity input{width:min(100%,320px);box-sizing:border-box}.wanwu-activity .sources{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;list-style:none;padding:0}.wanwu-activity .sources li{border:1px solid #8884;border-radius:10px;padding:16px}.wanwu-activity .sources p{margin:8px 0 0;font-size:13px}.wanwu-activity .health{display:inline-block;margin-left:10px;font-size:12px}.wanwu-activity [data-state=ready]{color:#15803d}.wanwu-activity [data-state=error],.wanwu-activity [role=alert]{color:#c2410c}.wanwu-activity .table-wrap{overflow:auto}.wanwu-activity table{width:100%;border-collapse:collapse;text-align:left}.wanwu-activity th,.wanwu-activity td{padding:14px 8px;border-bottom:1px solid #8884}.wanwu-activity pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.8;border:1px solid #8884;padding:20px;border-radius:12px}`),
      h('header', null, h('h1', null, 'Super Agent 活动'), h('button', { onClick: () => setRevision(value => value + 1) }, '刷新')),
      h('p', { className: 'muted' }, '固定事件样本 · 只读验证'),
      data && h('p', { 'data-testid': 'member', className: 'muted' }, `${data.member.userId} · ${data.member.tenantId} · ${data.member.orgId}`),
      error ? h('p', { role: 'alert' }, error) : !data ? h('p', { role: 'status' }, '正在读取活动…') : null,
      selected && h('button', { onClick: () => setSelected('') }, '返回列表'),
      data?.sources && h('div', null,
        h('h2', null, `来源状态 · ${data.summary.sources}`),
        h('ul', { className: 'sources' }, data.sources.map(source => h('li', { key: source.id },
          h('strong', null, source.title), h('span', { className: 'health', 'data-state': source.health.state }, healthLabels[source.health.state]),
          h('p', null, source.health.detail), h('p', { className: 'muted' }, new Date(source.health.at).toLocaleString('zh-CN', { hour12: false }))))),
        h('h2', null, `活动记录 · ${data.summary.events}`),
        h('div', { className: 'filters' },
          h('input', { 'aria-label': '搜索活动', placeholder: '搜索标题或编号', value: query, onChange: event => setQuery(event.target.value) }),
          h('select', { 'aria-label': '事件类型', value: kind, onChange: event => setKind(event.target.value) },
            h('option', { value: '' }, '全部类型'), Object.entries(kinds).map(([value, title]) => h('option', { key: value, value }, title)))),
        rows.length ? h('div', { className: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, ...['时间', '类型', '活动', '来源', '详情'].map(title => h('th', { key: title }, title)))),
          h('tbody', null, rows.map(row => h('tr', { key: row.id },
            h('td', null, new Date(row.at).toLocaleString('zh-CN', { hour12: false })), h('td', null, kinds[row.kind]), h('td', null, row.title),
            h('td', null, data.sources.find(source => source.id === row.sourceId).title),
            h('td', null, h('button', { onClick: () => setSelected(row.id), 'aria-label': `查看 ${row.title}` }, '查看')))))))
          : h('p', { role: 'status' }, data.summary.events ? '没有匹配的活动。' : '暂无可见活动。')),
      data?.event && h('article', null, h('h2', null, data.event.title),
        h('p', { className: 'muted' }, `${kinds[data.event.kind]} · ${data.event.actor} · ${new Date(data.event.at).toLocaleString('zh-CN', { hour12: false })}`),
        h('pre', null, data.event.text)),
      h('p', null, h('a', { href: '/workbench/' }, '返回企业工作台')));
  }
  return {
    inject: ['slots'],
    apply(ctx) {
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, inject: () => ({}) }, Activity));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: panel, order: 21, label: 'Super Agent 活动' },
        ({ size = 18 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
          h('path', { d: 'M3 12h4l3-7 4 14 3-7h4' }))));
    },
  };
} });
