<script setup lang="ts">
/**
 * 置顶悬浮窗的根组件（`?window=float`）。
 *
 * 这个窗口由宿主主进程开在**所有应用之上**，加载的是插件自己的产物。它和独立插件窗口
 * 共用一套加载链路，差别只有两点：
 *  - 没有标题栏、没有外壳，整窗透明，只有插件画的那一条；
 *  - 传给插件的 `getWindowType()` 是 `'float'`，插件据此只渲染控制条。
 *
 * 样式归插件、窗口能力归宿主：这里刻意不做任何外观决策。
 */
import { onMounted, onUnmounted, ref, computed } from 'vue'
import RemotePluginHost from './components/plugins/RemotePluginHost.vue'
import BuiltinPluginHost from './components/plugins/BuiltinPluginHost.vue'

const context = ref<PluginWindowContext | null>(null)
// 主进程绑定到当前悬浮窗的插件上下文。
const loadError = ref('')
// 上下文加载错误。
const systemTheme = ref<'light' | 'dark'>('light')
// 当前系统主题。
let removeSystemThemeChangedListener: (() => void) | null = null
// 系统主题监听器清理方法。
let removeThemeSettingChangedListener: (() => void) | null = null
// 应用主题设置监听器清理方法。

const themeClass = computed(() => context.value?.theme === 'system' ? systemTheme.value : context.value?.theme || systemTheme.value)
// 悬浮窗最终使用的主题。
const enterAction = computed<PluginEnterAction>(() => ({ code: context.value?.featureCode || 'main', type: 'open', payload: '' }))
// 悬浮窗的进入动作：控制条不需要携带内容，只要功能编码对得上。
const enterText = computed(() => String(context.value?.initialText || ''))
// 进入文本（控制条通常用不到，保持与其它窗口一致以免插件解构出错）。

/** 初始化主进程为当前悬浮窗保存的插件上下文。 */
async function initializeFloatWindow(): Promise<void> {
  try {
    systemTheme.value = await window.toolzen.getSystemTheme()
    context.value = await window.toolzen.getPluginWindowContext()
    if (!context.value) throw new Error('未找到悬浮窗上下文')
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '悬浮窗加载失败'
  }
}

onMounted(() => {
  removeThemeSettingChangedListener = window.toolzen.onThemeSettingChanged((theme) => {
    if (context.value) context.value = { ...context.value, theme }
  })
  removeSystemThemeChangedListener = window.toolzen.onSystemThemeChanged((theme) => {
    systemTheme.value = theme
  })
  void initializeFloatWindow()
})

onUnmounted(() => {
  removeThemeSettingChangedListener?.()
  removeThemeSettingChangedListener = null
  removeSystemThemeChangedListener?.()
  removeSystemThemeChangedListener = null
})
</script>

<template>
  <!-- 整窗透明：只有插件画出来的那条控制条可见，其余区域必须完全透出桌面。 -->
  <main class="plugin-float-window" :class="themeClass">
    <div v-if="loadError" class="plugin-float-window__state">{{ loadError }}</div>
    <div v-else-if="!context" class="plugin-float-window__state">正在打开…</div>
    <template v-else>
      <BuiltinPluginHost
        v-if="context.pluginType === 'builtin'"
        class="plugin-float-window__host"
        :plugin-code="context.pluginCode"
        :feature-code="context.featureCode || 'main'"
        :initial-text="enterText"
        detached
      />
      <RemotePluginHost
        v-else-if="(context.pluginType === 'remote' || context.pluginType === 'local') && context.entry"
        class="plugin-float-window__host"
        :entry-url="context.entry"
        :plugin-name="context.pluginName"
        :plugin-code="context.pluginCode"
        :version="context.version"
        :plugin-type="context.pluginType"
        :config="context.config"
        :permissions="context.permissions"
        :initial-text="enterText"
        :enter-action="enterAction"
        :dark="themeClass === 'dark'"
        window-type="float"
        detached
      />
      <div v-else class="plugin-float-window__state">该插件不支持悬浮窗</div>
    </template>
  </main>
</template>

<style>
/*
 * 非 scoped：透明底必须无条件生效。
 *
 * 这条规则要是丢了，窗口会按默认的不透明底色画成一块黑/白方块盖在桌面上——
 * 比控制条本身塌掉更糟，用户会以为程序坏了。所以它不参与 scoped 属性匹配。
 */
html.plugin-float-document,
html.plugin-float-document body,
html.plugin-float-document #app {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent !important;
}

/* 悬浮窗里不允许出现滚动条：控制条就那么大，滚动条会破坏圆角与投影。 */
html.plugin-float-document body {
  scrollbar-width: none;
}
</style>

<style scoped>
.plugin-float-window {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent;
}

.plugin-float-window__host {
  width: 100%;
  height: 100%;
}

/* 出错或加载中的兜底：给一块能看见的小底，别让用户面对一个看不见的窗口。 */
.plugin-float-window__state {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 0 12px;
  border-radius: 12px;
  background: rgba(28, 28, 30, 0.92);
  color: #f2f2f7;
  font: 500 12px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
  text-align: center;
}
</style>
