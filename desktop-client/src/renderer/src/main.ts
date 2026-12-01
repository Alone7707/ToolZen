import { createApp } from 'vue'
import App from './App.vue'
import DeveloperWindowApp from './DeveloperWindowApp.vue'
import FloatWindowApp from './FloatWindowApp.vue'
import PluginWindowApp from './PluginWindowApp.vue'
import { ensureBrowserMock } from './browserMock'
import { installScreenEyeDropper } from './utils/screenEyeDropper'
import './style.css'
import './styles/workbench.css'

ensureBrowserMock()
installScreenEyeDropper()

const windowKind = new URLSearchParams(window.location.search).get('window') || ''
// 当前渲染页要装载的窗口类型：'plugin' 独立插件窗口、'float' 置顶悬浮窗、
// 'developer' 开发者专区窗口，空为主窗体。
const rootComponent = windowKind === 'plugin'
  ? PluginWindowApp
  : windowKind === 'float'
    ? FloatWindowApp
    : windowKind === 'developer'
      ? DeveloperWindowApp
      : App
// 当前页面使用的根组件。
if (windowKind === 'float') {
  // 悬浮窗是透明窗：默认的不透明底色会在桌面上盖出一块方块，
  // 所以这里给 <html> 挂一个标记，让 FloatWindowApp 里那条非 scoped 规则兜住底色。
  document.documentElement.classList.add('plugin-float-document')
}
const app = createApp(rootComponent)
// Vue 应用实例。

app.mount('#app')
