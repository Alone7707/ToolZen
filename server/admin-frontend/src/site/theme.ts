import { computed, reactive, readonly } from 'vue'

/**
 * 官网深浅色主题。
 *
 * 与 src/stores/theme.ts 同一套做法（模块级 reactive + readonly，不引 pinia），但有两处
 * 刻意的不同：
 *
 * 1. 存储键是 toolzen_site_theme，与后台的 toolzen_admin_theme 分开。同域下官网和后台是
 *    两个独立的界面，共用一个键会让人在后台切了深色、回官网发现也跟着变。
 *    改造前官网首页和下载页各用一个键（toolzen-home-theme / toolzen-download-theme），
 *    在两页之间跳转主题会跳回去，这里合成了一个。
 *
 * 2. 模块顶层不读 document、不读 localStorage，进入官网路由后再激活官网主题。
 */
export type ThemeMode = 'light' | 'dark'

/** 与 index.html 内联脚本里的字面量是同一个键，改名要一起改。 */
const STORAGE_KEY = 'toolzen_site_theme'

const state = reactive({ mode: 'light' as ThemeMode })
// 当前主题。

export const themeState = readonly(state)
export const isDark = computed(() => state.mode === 'dark')

/** 激活官网主题，读取官网独立的本地设置并同步到 HTML 根节点。 */
export function activateSiteTheme(): void {
  const mode = readStoredMode() || matchInitialPreference()
  // 官网当前主题模式。
  state.mode = mode
  document.documentElement.dataset.theme = mode
}

/** 读本地保存的主题。只认字面量 'dark'，读不到或是脏值都按浅色。 */
function readStoredMode(): ThemeMode | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    // 本地保存的值。
    return stored === 'dark' ? 'dark' : stored === 'light' ? 'light' : null
  } catch {
    // 隐私模式下 localStorage 会直接抛，读不到就当没存过。
    return null
  }
}

/** 没有存储值时按系统偏好定初始主题。 */
function matchInitialPreference(): ThemeMode {
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** 翻转主题，落盘并同步到 data-theme。 */
export function toggleTheme(): void {
  state.mode = state.mode === 'dark' ? 'light' : 'dark'
  try {
    localStorage.setItem(STORAGE_KEY, state.mode)
  } catch {
    // 存不下就只在本次会话生效，不影响当前页面表现。
  }
  document.documentElement.dataset.theme = state.mode
}
