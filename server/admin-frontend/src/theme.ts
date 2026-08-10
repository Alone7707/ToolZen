import { theme } from 'ant-design-vue'
import type { ThemeConfig } from 'ant-design-vue/es/config-provider/context'

/**
 * 后台的两套 antd 主题。
 *
 * 走 defaultAlgorithm / darkAlgorithm 而不是自己写两套 CSS：组件库内部有几百个派生色
 * （hover、active、disabled、边框、阴影），手写覆盖必然漏，算法能一次性推导出来。
 *
 * 这里只声明全局 token，不碰 components 里的分组件 token：那些名字随 antd 小版本
 * 变动（4.2 还叫 colorBgHeader，5.x 才是 headerBg），钉死会在升级时静默失配。
 * 组件容器色由 colorBgBase 推导，与 style.css 里的 --bg 系列保持一致。
 */

/** 主题模式。 */
export type ThemeMode = 'light' | 'dark'

/** 两套主题共用的排版 token：只有配色随模式变，字号圆角不该跟着跳。 */
const SHARED = {
  borderRadius: 7,
  fontSize: 14,
  fontFamily:
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif"
}

/** 浅色主题：天蓝主色，底色偏冷，整体清爽。 */
export const lightTheme: ThemeConfig = {
  algorithm: theme.defaultAlgorithm,
  token: {
    ...SHARED,
    colorPrimary: '#2f9bf5',
    colorSuccess: '#22c07d',
    colorWarning: '#f5a524',
    colorError: '#f04a52',
    colorBgBase: '#ffffff',
    colorTextBase: '#1f2d3d',
    colorBorder: '#dce7f1',
    colorBorderSecondary: '#ecf3f9'
  }
}

/** 深色主题。 */
export const darkTheme: ThemeConfig = {
  algorithm: theme.darkAlgorithm,
  token: {
    ...SHARED,
    colorPrimary: '#4f8cff',
    colorSuccess: '#35c98b',
    colorWarning: '#f5a524',
    colorError: '#f2555a',
    colorBgBase: '#0f1115',
    colorTextBase: '#e6e9ef',
    colorBorder: '#272e3a',
    colorBorderSecondary: '#212936'
  }
}

/** 按模式取对应主题。 */
export function themeConfigFor(mode: ThemeMode): ThemeConfig {
  return mode === 'dark' ? darkTheme : lightTheme
}
