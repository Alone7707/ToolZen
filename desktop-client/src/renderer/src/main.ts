import { createApp } from 'vue'
import App from './App.vue'
import { ensureBrowserMock } from './browserMock'
import { installScreenEyeDropper } from './utils/screenEyeDropper'
import './style.css'

ensureBrowserMock()
installScreenEyeDropper()

const app = createApp(App)
// Vue 应用实例。

app.mount('#app')
