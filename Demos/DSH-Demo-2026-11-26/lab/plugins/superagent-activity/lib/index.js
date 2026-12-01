export const name = 'wanwu-superagent-activity';
export const inject = ['connection', 'wanwuEnterprise'];

export function apply(ctx) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/wanwu/superagent-activity', methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      const id = new URL(request.url).searchParams.get('id');
      const headers = { 'Cache-Control': 'no-store' };
      // 不接受浏览器的用户、组织、来源地址或管理操作；只转发这一条只读企业接口。
      return ctx.wanwuEnterprise.request(`/v1/superagent/activity${id ? `/${encodeURIComponent(id)}` : ''}`)
        .then(result => Response.json(result, { headers }), error => Response.json({
          code: error.code ?? 'ACTIVITY_ERROR', message: error.message,
        }, { status: error.status ?? 502, headers }));
    },
  }), 'Super Agent 只读活动接口');
}
