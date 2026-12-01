// 小型样例直接交付 DSH 的浏览器模块工厂，无额外构建器或前端运行时。
window.__ModuleLoader__.load({ id: '@wanwu/resource-board', factory: require => {
  const { createElement: h, useEffect, useState } = require('react');
  const panel = 'wanwu-resource-board';
  function Board() {
    const [data, setData] = useState(null);
    const [detail, setDetail] = useState(null);
    const [query, setQuery] = useState('');
    const [error, setError] = useState('');
    const [revision, setRevision] = useState(0);
    const [selected, setSelected] = useState('');
    useEffect(() => {
      const abort = new AbortController();
      setData(null); setDetail(null); setError('');
      const url = new URL('api/wanwu/resource-board', document.baseURI);
      if (selected) url.searchParams.set('id', selected);
      fetch(url, { signal: abort.signal, credentials: 'same-origin' })
        .then(async response => {
          if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('登录状态已变化，请从企业工作台重新打开插件应用。');
          const result = await response.json();
          if (!response.ok) throw new Error(result.message ?? `读取失败（${response.status}），请从工作台重新打开插件应用。`);
          if (selected) setDetail(result); else setData(result);
        }).catch(reason => { if (!abort.signal.aborted) setError(reason.message); });
      return () => abort.abort();
    }, [revision, selected]);
    const rows = (data?.resources ?? []).filter(row => `${row.title} ${row.id}`.toLowerCase().includes(query.toLowerCase()));
    const member = (data ?? detail)?.member;
    return h('section', { className: 'wanwu-resource-board', 'aria-label': '企业资源看板' },
      h('style', null, `.wanwu-resource-board{padding:32px;width:100%;max-width:1120px;margin:0 auto;overflow:auto;height:100%;box-sizing:border-box;color:inherit}.wanwu-resource-board header{display:flex;justify-content:space-between;align-items:center;gap:16px}.wanwu-resource-board h1{font-size:24px;margin:0}.wanwu-resource-board p{margin:12px 0 24px;opacity:.72}.wanwu-resource-board button,.wanwu-resource-board input{font:inherit;color:inherit;background:transparent;border:1px solid #8886;border-radius:8px;padding:8px 12px}.wanwu-resource-board button{cursor:pointer}.wanwu-resource-board input{width:min(100%,360px);box-sizing:border-box}.wanwu-resource-board table{width:100%;border-collapse:collapse;margin-top:20px;text-align:left}.wanwu-resource-board th,.wanwu-resource-board td{padding:14px 8px;border-bottom:1px solid #8884}.wanwu-resource-board pre{white-space:pre-wrap;line-height:1.8;border:1px solid #8884;padding:20px;border-radius:12px}.wanwu-resource-board [role=alert]{color:#c2410c}`),
      h('header', null, h('h1', null, '企业资源看板'), h('button', { onClick: () => setRevision(value => value + 1) }, '刷新')),
      member && h('p', { 'data-testid': 'member' }, `${member.userId} · ${member.tenantId} · ${member.orgId}`),
      error ? h('p', { role: 'alert' }, error) : !data && !detail ? h('p', { role: 'status' }, '正在读取企业资源…') : null,
      data && h('div', null,
        h('input', { 'aria-label': '筛选资源', placeholder: '搜索资源名称或编号', value: query, onChange: event => setQuery(event.target.value) }),
        h('table', null, h('caption', { style: { textAlign: 'left', padding: '12px 8px' } }, `${rows.length} 项可见资源`),
          h('thead', null, h('tr', null, h('th', null, '名称'), h('th', null, '编号'), h('th', null, '详情'))),
          h('tbody', null, rows.map(row => h('tr', { key: row.id }, h('td', null, row.title), h('td', null, row.id),
            h('td', null, h('button', { onClick: () => setSelected(row.id), 'aria-label': `查看 ${row.title}` }, '查看'))))))),
      detail && h('article', null, h('button', { onClick: () => setSelected('') }, '返回列表'), h('h2', null, detail.resource.title), h('pre', null, detail.resource.content)),
      h('p', null, h('a', { href: '/workbench/' }, '返回企业工作台')));
  }
  return {
    inject: ['slots'],
    apply(ctx) {
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, inject: () => ({}) }, Board));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: panel, order: 20, label: '企业资源看板' },
        ({ size = 18 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
          h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }), h('path', { d: 'M3 10h18M10 10v10' }))));
    },
  };
} });
