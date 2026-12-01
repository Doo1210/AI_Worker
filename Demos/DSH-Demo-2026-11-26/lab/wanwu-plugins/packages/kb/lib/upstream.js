// 迁移自 wanwu-dsh 演示插件的 WanwuClient（src/wanwu.js）：接口不变（getJSON / postJSON / getBytes），
// 传输改为经平台适配层 ctx.wanwuEnterprise.upstream 代当前用户调用。插件不再持有万悟 JWT、账号或 Key，
// 也不再自己带 x-user-id / x-org-id：身份由平台按已验证的凭证填写，上游据此判定可见性。
export function upstreamClient(enterprise, system, label) {
  const unwrap = (path, envelope) => {
    if (envelope && typeof envelope === 'object' && 'code' in envelope && envelope.code !== 0) {
      const error = new Error(`${label} ${path} 业务错误 ${envelope.code}: ${envelope.msg || ''}`);
      error.code = envelope.code;
      throw error;
    }
    return envelope?.data;
  };
  return {
    getJSON: async path => unwrap(path, await enterprise.upstream(system, path)),
    postJSON: async (path, body) => unwrap(path, await enterprise.upstream(system, path, { method: 'POST', body })),
    // 原接口读取字节流（如工作流导出）；适配层返回的是解析后的 JSON，这里还原成字节以保持调用方代码不变
    getBytes: async path => Buffer.from(JSON.stringify(await enterprise.upstream(system, path))),
    raw: (path, options) => enterprise.upstream(system, path, options),
  };
}
