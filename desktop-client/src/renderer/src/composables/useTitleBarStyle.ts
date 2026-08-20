import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

/** 自绘标题栏的风格。 */
export type TitleBarStyle = 'mac' | 'win'

/**
 * 读取本窗口开窗时被指定的标题栏风格。
 *
 * 主进程在加载 URL 上挂了 titlebar 参数（见 loadPluginWindow / loadDeveloperWindow /
 * loadAccountWindow），这样第一帧就能画对风格；换成开窗后走 IPC 问一次的话，窗口会先按
 * 默认风格画一帧交通灯再跳过去。参数不认识就回落 mac——这是这套标题栏原本的样子。
 */
function readInitialTitleBarStyle(): TitleBarStyle {
  const value = new URLSearchParams(window.location.search).get('titlebar')
  // 加载 URL 上指定的标题栏风格。
  return value === 'win' ? 'win' : 'mac'
}

/**
 * 独立窗口的标题栏风格：开窗时取 URL 参数，之后跟着设置的保存实时换装。
 */
export function useTitleBarStyle() {
  const titleBarStyle = ref<TitleBarStyle>(readInitialTitleBarStyle())
  // 当前窗口使用的标题栏风格。
  let removeTitleBarStyleChangedListener: (() => void) | null = null
  // 标题栏风格变化监听器清理方法。

  const titleBarClass = computed(() => titleBarStyle.value === 'win' ? 'titlebar-win' : 'titlebar-mac')
  // 挂到窗口外壳上的风格类名。

  onMounted(() => {
    removeTitleBarStyleChangedListener = window.atoolbox.onTitleBarStyleChanged((style) => {
      titleBarStyle.value = style
    })
  })

  onBeforeUnmount(() => {
    removeTitleBarStyleChangedListener?.()
    removeTitleBarStyleChangedListener = null
  })

  return {
    titleBarStyle,
    titleBarClass
  }
}
