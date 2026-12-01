// 页面宿主本身不注册工具或页面 API；它只在客户端占一个 main 槽位，
// 把第三方页面放进沙箱 iframe。数据由宿主用当前用户的 DSH 会话取得后，
// 通过 postMessage 交给 iframe；iframe 不接触 DSH ctx、cookie 或父页面 DOM。
export const name = 'wanwu-page-host';
export function apply() {}
