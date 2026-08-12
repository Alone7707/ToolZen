import { createApp } from 'vue'
import App from './App.vue'
import PluginWindowApp from './PluginWindowApp.vue'
import { ensureBrowserMock } from './browserMock'
import { installScreenEyeDropper } from './utils/screenEyeDropper'
import './style.css'

ensureBrowserMock()
installScreenEyeDropper()

const isPluginWindow = new URLSearchParams(window.location.search).get('window') === 'plugin'
// 当前渲染页是否为独立插件窗口入口。
const rootComponent = isPluginWindow ? PluginWindowApp : App
// 当前页面使用的根组件。
const app = createApp(rootComponent)
// Vue 应用实例。

app.mount('#app')
