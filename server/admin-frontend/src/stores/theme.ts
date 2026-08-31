import { computed, reactive, readonly } from 'vue'
import { themeConfigFor, type ThemeMode } from '../theme'

/**
 * 主题状态。
 *
 * 只有一处主题，直接用模块级单例，不引 pinia（与 session.ts 同一套做法）。
 *
 * 两条链路各管一半：antd 组件靠 antdThemeConfig 交给 a-config-provider 的算法推导，
 * 自己写的布局样式靠 <html data-theme> 切 style.css 里的变量。两者都必须切，
 * 因为 antd-vue 4.x 是 CSS-in-JS，CSS 变量进不去组件内部。
 */

const STORAGE_KEY = 'toolzen_admin_theme'
// 主题存储键。与 toolzen_admin_token 同前缀，同域下不与客户端串味。
const LEGACY_STORAGE_KEY = 'atoolbox_admin_theme'
// AToolBox 旧版主题存储键。

type ThemeState = {
  mode: ThemeMode
}

/** 读取上次的选择；没存过或存了脏值都回落到浅色。 */
function readStoredMode(): ThemeMode {
  const storedMode = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY)
  // 当前或旧版保存的主题模式。
  if (storedMode) localStorage.setItem(STORAGE_KEY, storedMode)
  return storedMode === 'dark' ? 'dark' : 'light'
}

const state = reactive<ThemeState>({
  mode: readStoredMode()
})

export const themeState = readonly(state)

/** 当前模式是否为深色。 */
export const isDark = computed(() => state.mode === 'dark')

/** 当前模式对应的 antd 主题配置，直接喂给 a-config-provider。 */
export const antdThemeConfig = computed(() => themeConfigFor(state.mode))

/**
 * 把模式写到 <html data-theme> 上。
 *
 * 要在 mount 之前调一次：变量挂在 html 上，晚一帧设置就会先按 :root 的浅色渲染，
 * 深色用户每次刷新都闪一下白。
 */
export function applyTheme(): void {
  document.documentElement.dataset.theme = state.mode
}

/** 切换深浅并持久化。 */
export function toggleTheme(): void {
  state.mode = state.mode === 'dark' ? 'light' : 'dark'
  localStorage.setItem(STORAGE_KEY, state.mode)
  applyTheme()
}
