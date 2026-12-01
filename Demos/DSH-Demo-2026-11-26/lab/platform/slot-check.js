// 页面槽位检查（平台侧纯函数）：把「插件只能注册批准过的页面槽位」拆成可检查的 L1/L2 链路，
// 并记录 L3 运行时锁的调研结论。
//
// 分层（对应 docs/插件设计决策-2026-11-23.md 第 2 节）：
//   L1 构建清单  wanwu.client.json ↔ capabilities.pages[]/mounts[]：声明与产物不一致即阻断；
//   L2 静态扫描  客户端产物里的 slots.register / slots.inject 字面量 ↔ 清单/声明：
//                明显多注册、错 id 为 high/medium；动态字符串只提示审核人，不阻断；
//   L3 运行时锁  DSH 客户端 SlotRegistry.register 没有允许清单扩展点，未实现（见 L3_RUNTIME_LOCK）。
//
// 本模块不读文件；平台审批时把解包后的 `wanwu.client.json` 与客户端 bundle 文本传进来即可。
import {
  CLIENT_MANIFEST_FILENAME,
  compareClientManifest,
  compareClientSource,
  isBlockingFindings,
  scanClientSlots,
} from '../devkit/lib/client-manifest.js';

/**
 * L1：能力声明（capabilities.pages[]/mounts[]）与构建清单比对。
 * @param {object} manifest - package.json 对象。
 * @param {object | null | undefined} clientManifest - wanwu.client.json 对象。
 * @param {{ file?: string }} options
 * @returns {{ blocked: boolean, findings: object[] }}
 */
export function checkSlotDeclarations(manifest, clientManifest, { file = CLIENT_MANIFEST_FILENAME } = {}) {
  const findings = compareClientManifest(manifest, clientManifest, { file });
  return { blocked: isBlockingFindings(findings), findings };
}

/**
 * L2：单个客户端产物与清单/声明的字面量比对。
 * @param {object} manifest - package.json 对象。
 * @param {object | null | undefined} clientManifest - wanwu.client.json 对象。
 * @param {string | ReturnType<typeof scanClientSlots>} source - bundle 文本或已扫描结果。
 * @param {{ file?: string }} options
 * @returns {{ blocked: boolean, findings: object[], scan: object }}
 */
export function checkSlotSource(manifest, clientManifest, source, { file = 'client.js' } = {}) {
  const scan = typeof source === 'string' ? scanClientSlots(source, { file }) : source;
  const findings = [...scan.findings, ...compareClientSource(manifest, clientManifest, scan, { file: scan.file ?? file })];
  return { blocked: isBlockingFindings(findings), findings, scan };
}

/**
 * 组合 L1 + L2。`clientSources` 每项可以是字符串或 `{ file, text }`。
 * @param {{ manifest: object, clientManifest?: object | null, clientSources?: Array<string | {file: string, text: string}> }} input
 * @returns {{ blocked: boolean, findings: object[] }}
 */
export function checkSlotLock({ manifest, clientManifest = null, clientSources = [] } = {}) {
  const findings = [...checkSlotDeclarations(manifest, clientManifest).findings];
  for (const source of clientSources) {
    if (typeof source === 'string') findings.push(...checkSlotSource(manifest, clientManifest, source).findings);
    else findings.push(...checkSlotSource(manifest, clientManifest, source.text, { file: source.file ?? 'client.js' }).findings);
  }
  return { blocked: isBlockingFindings(findings), findings };
}

/**
 * L3 运行时锁调研结论（2026-11-23）。
 *
 * 调研对象：
 * - lab: `lab/node_modules/@deepseek-ai/dsh-client-ui-renderer@0.2.2-rc.1/lib/client.js`
 * - 桌面: `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` 内
 *   `@deepseek-ai/dsh-client-ui-renderer@0.2.2-rc.5/lib/client.js` 与
 *   `@deepseek-ai/dsh-client-modules` 的 `dsh.client` 解析。
 *
 * 结论：DSH 0.2.2 的客户端 slot API **没有**按插件注入允许清单的扩展点。SlotRegistry.register
 * 只做「槽位必须被父 entry 的 children 声明」与重复校验；__DSH_BOOT__ 条目只有
 * id/url/rev/inject/immediately/external，没有 allowedSlots 一类字段。因此 L3 未实现，
 * 不把 L1/L2 说成运行时锁。
 */
export const L3_RUNTIME_LOCK = deepFreeze({
  status: 'blocked',
  implemented: false,
  title: 'L3 运行时槽位允许清单',
  inspected: [
    'lab @deepseek-ai/dsh-client-ui-renderer@0.2.2-rc.1/lib/client.js: SlotRegistry.prototype.register = function register(rawOptions, component)；SlotRegistry.inject(key, callback) 只等待槽位声明',
    '桌面 DSH 0.2.2-rc.5 app.asar 内 @deepseek-ai/dsh-client-ui-renderer/lib/client.js: 同样只有 register(options, component) / registerFactory(options, component)，没有允许清单参数',
    '桌面 DSH 0.2.2-rc.5 @deepseek-ai/dsh-client-modules: dsh.client 只解析 platform/inject/external/immediately；__DSH_BOOT__ 行只有 id/url/rev/inject/immediately/external',
    'SlotCore.register(options, component) 只校验「槽位由父 entry 的 children 声明」以及 single/keyed/list/chain 的重复注册，声明账本是全局槽位表，不是按插件包的允许清单',
    'SlotRegistry 只暴露 onEntryError 等事后观察面；没有 beforeRegister / onRegister 钩子，无法在写入注册表前拒绝',
    '@deepseek-ai/cordis@4.1.0 的 Service intercept 只合并服务配置（resolveConfig），不提供方法级拦截；ctx.slots 也不是 callable service，无法靠 intercept 注入 register 策略',
  ],
  blockers: [
    'register(options, component) / registerFactory(options, component) 没有 allowedSlots 之类的参数，也没有 beforeRegister 钩子；平台无法在 DSH 客户端注册点注入按插件包的允许清单。',
    '注册归属不可靠：renderer 用渲染器上下文填 registrant，DSH 客户端模块加载器没有把包名/版本传到 Cordis 插件上下文，平台无法按包判定「这个注册属于哪个插件」。',
    '平台没有自己的客户端宿主：资源看板等页面插件由 DSH Web 直接加载，服务端扫描不能替代客户端执行时的拦截。',
  ],
  requiredDshChanges: [
    '在 dsh.client / __DSH_BOOT__ entry 中增加 slots: [{ name, id }] 允许清单，由平台按批准过的 wanwu.client.json 注入。',
    '客户端模块加载器把包身份（package name/version 或安装来源）绑定到插件 fiber/registrant，并传入 SlotRegistry.register。',
    '在 SlotRegistry.register/registerFactory 与 SlotCore.register 入口按 (registrant, options.name, options.key ?? options.id) 校验允许清单；未批准时返回空 disposer 并发出结构化诊断（包名、槽位、id、原因），不中断整个页面。',
    '覆盖 slots.inject + register 组合、动态字符串、registerFactory、嵌套子槽位；若只包装 register，仍可从 inject 或工厂路径绕过。',
    '若要防恶意代码，允许清单和拦截器必须在插件代码不可改写的作用域（iframe/微前端宿主或封闭的模块加载器）；同页面 monkey-patch 不能作为安全边界。',
  ],
  residualRisks: [
    '未实现 L3 前，L1/L2 只能抓字面量；动态拼接、混淆、条件注册、包装函数或故意绕过仍可在运行时注册未批准槽位。',
    '插件客户端代码与 DSH 同页面、同 JS realm，仍有 DOM/CSS、页面 API 和网络访问能力；槽位锁即使实现也不能替代源码审查与进程/沙箱隔离。',
    '当前审核规则仍以清单扫描为主，客户端槽位越界只能靠人工复核；这是需要评审记录明确的残余风险。',
  ],
});

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}
