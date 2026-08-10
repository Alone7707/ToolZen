import { computed, reactive } from 'vue'

/**
 * 视口断点状态。
 *
 * 模块级单例，与 session.ts / stores/theme.ts 同一套做法，不引 pinia。
 *
 * 不用 antd 的 Grid.useBreakpoint()：它内部依赖 useToken() 的 inject，只能在 setup 里调，
 * 每个用到的组件各订阅一份；而这里要同时供 layout/* 与 views/* 使用，
 * 做成单例只需要一个 matchMedia 监听。
 *
 * 原则：纯视觉的响应式一律写 CSS @media，只有 markup 或行为需要分叉时才读 isMobile。
 */

/**
 * 手机断点。
 *
 * 767.98px 与 antd md 的 min-width: 768px 互补（差 0.02px 是为了避开小数像素缩放下
 * 两条规则同时命中或同时落空）。style.css 与各视图 scoped 样式里的 @media 必须用同一个值，
 * 否则会出现「CSS 已按手机排版、JS 还在给桌面 markup」的错位。
 */
const MOBILE_QUERY = '(max-width: 767.98px)'

const query = window.matchMedia(MOBILE_QUERY)
// 断点查询对象。

const state = reactive({
  mobile: query.matches
})

// 监听刻意不解绑：它与应用同生命周期，页面关闭时随之释放。
query.addEventListener('change', (event) => {
  state.mobile = event.matches
})

/** 当前是否为手机视口。桌面端（≥768px）恒为 false，所有分叉都以此为界。 */
export const isMobile = computed(() => state.mobile)
