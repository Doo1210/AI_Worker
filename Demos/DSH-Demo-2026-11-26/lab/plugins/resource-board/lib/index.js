// 复用 DSH 的认证通道；企业身份和读权限由本人 Host 的 wanwuEnterprise 确认。
export const name = 'wanwu-resource-board';
export const inject = ['connection', 'wanwuEnterprise'];

export function apply(ctx) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/wanwu/resource-board', methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      const id = new URL(request.url).searchParams.get('id');
      const headers = { 'Cache-Control': 'no-store' };
      return Promise.all([ctx.wanwuEnterprise.whoami(), id ? ctx.wanwuEnterprise.read(id) : ctx.wanwuEnterprise.list()])
        .then(([member, resources]) => Response.json({ member, ...(id ? { resource: resources } : { resources }) }, { headers }),
          error => Response.json({ code: error.code ?? 'RESOURCE_ERROR', message: error.message }, { status: error.status ?? 502, headers }));
    },
  }), '企业资源看板只读接口');
}
