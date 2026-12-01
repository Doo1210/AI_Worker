# 平台页面宿主（原型）

`@wanwu/page-host` 是平台级页面插件：它只注册一个 `main` 槽位，内部渲染
`sandbox="allow-scripts"` 的 iframe。被托管的页面没有 DSH `ctx`，不能调用
`ctx.slots.register`，只能通过 `postMessage` 与宿主交换数据。

当前原型用内联 `srcdoc` 托管一个只读示例页；宿主用当前 DSH 会话请求
`/api/wanwu/resource-board`，把结果发给 iframe。它是 `@wanwu/resource-board`
的只读展示适配，不是原页面组件的透明复用。

验证：

```sh
cd lab
node --test test/page-host.test.mjs
```

限制：现有 DSH 页面插件不能原样搬入；需要独立页面/宿主 SDK，或在 iframe
内实现兼容运行时。启动入口和验收步骤见 [演示与验收](../../../docs/演示与验收.md#dsh-插件页面)。
