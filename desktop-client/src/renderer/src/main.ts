import { createApp } from 'vue'
import App from './App.vue'
import { ensureBrowserMock } from './browserMock'
import './style.css'

ensureBrowserMock()

const app = createApp(App)
// Vue 应用实例。

app.mount('#app')
