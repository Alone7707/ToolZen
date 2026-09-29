import App from './App.vue'

// 插件入口：宿主按 entryUrl 动态 import 本模块，取 default 导出的组件自行挂载。
// 不要在这里 createApp().mount()——宿主已经在自己的容器里挂了，再挂一次会重复渲染。
export default App
