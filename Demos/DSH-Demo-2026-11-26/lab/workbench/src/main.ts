import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import {
  ElButton, ElCheckbox, ElConfigProvider, ElDialog, ElDrawer, ElDropdown, ElDropdownItem, ElDropdownMenu,
  ElEmpty, ElForm, ElFormItem, ElIcon, ElInput, ElOption, ElPopover, ElProgress, ElSelect, ElSwitch, ElTag,
} from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import '@fontsource-variable/instrument-sans'
import App from './WorkbenchApp.vue'
import { makeRouter } from './router'
import 'github-markdown-css/github-markdown-light.css'
import './styles.css'

const pinia = createPinia()
const app = createApp({ render: () => h(ElConfigProvider, { locale: zhCn }, () => h(App)) })
// 全局注册的 Element Plus 组件：平台控制台的弹窗、抽屉与开关都依赖这里。
// ElDrawer 供成员目录/插件版本详情抽屉使用，ElSwitch 供平台运维的自动刷新开关使用。
const components = {
  ElButton, ElCheckbox, ElDialog, ElDrawer, ElDropdown, ElDropdownItem, ElDropdownMenu, ElEmpty, ElForm,
  ElFormItem, ElIcon, ElInput, ElOption, ElPopover, ElProgress, ElSelect, ElSwitch, ElTag,
}
for (const [name, component] of Object.entries(components)) app.component(name, component)
app.use(pinia).use(makeRouter(pinia)).mount('#app')
