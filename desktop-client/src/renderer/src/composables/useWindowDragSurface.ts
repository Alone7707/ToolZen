import { onBeforeUnmount, ref, type Ref } from 'vue'

/**
 * 把一片区域做成「按住能拖动主窗体」的拖动面，同时不妨碍它接鼠标事件。
 *
 * 为什么不用 -webkit-app-region: drag：拖动区在 Windows 上会被系统当成原生标题栏，
 * 按下之后鼠标消息进的是系统非客户区处理，DOM 侧连 mousedown / dblclick 都收不到。
 * 于是「双击分离独立窗口」和「按住拖动窗口」没法落在同一片区域上，只能一边挖个洞给另一边让位。
 * 改成这里自己接 pointer 事件、位移交给主进程按屏幕光标算，两个手势就能共用整片区域——
 * 这也是悬浮图片窗口一直在用的做法（见主进程 buildFloatImageHtml）。
 *
 * 取舍：拖动由应用自己驱动，快速甩动时窗口会比原生拖动晚一帧跟上，也拿不到系统的贴边吸附
 * （主窗体本来就 resizable: false，吸附只会把它拉变形，没了反而更稳）。
 */

const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"], [contenteditable="true"]'
// 落在这些元素上就不拖窗口，让位给它们自己的点击、划选与输入。

/**
 * 取指针事件里的屏幕坐标，交给主进程算窗口位移。
 *
 * 为什么不用主进程的 `screen.getCursorScreenPoint()`：那个值在 XWayland 下会**变陈旧**。
 * 实测（Ubuntu 26.04 / mutter / `--ozone-platform=x11`）：连续把指针移到 900,400 → 1100,600
 * → 700,300 → 1300,800，主进程读回来的始终是第一次那个 (900,400)，窗口于是一动不动；
 * 而渲染层事件里的 `screenX/screenY` 每次都跟着走（窗口在 (474,176) 时点 (993,200)，
 * 视口内移到 (1003,206) 就正好对应，逐帧都对得上）。窗口本就把指针位置实时送进了渲染进程，
 * 用这份现成的数据既准确又少一次跨进程往返。
 *
 * `screenX/screenY` 是 CSS 像素（DIP），与 Electron 的窗口坐标同一套单位，所以缩放屏上
 * 也不需要额外换算；项目里没有任何地方设过页面缩放（无 setZoomFactor / setZoomLevel），
 * 不存在「视口坐标被缩放带偏」的问题。
 */
function readScreenPoint(event: PointerEvent): Electron.Point {
  return { x: Math.round(event.screenX), y: Math.round(event.screenY) }
}

export interface WindowDragSurfaceHandlers {
  pointerdown: (event: PointerEvent) => void
  pointermove: (event: PointerEvent) => void
  pointerup: (event: PointerEvent) => void
  pointercancel: (event: PointerEvent) => void
  lostpointercapture: (event: PointerEvent) => void
}

export interface WindowDragSurface {
  /** 拖动面要绑的一组事件处理器，模板里 v-on="handlers" 一次绑完。 */
  handlers: WindowDragSurfaceHandlers
  /** 是否正按住拖动。用来给拖动面加光标反馈，也让这条链路在界面上、在自动化里都看得见。 */
  dragging: Ref<boolean>
}

/**
 * 生成一个拖动面。
 *
 * @param isEnabled 当前是否需要自绘拖动。主窗体与所有无边框独立窗口都可复用；不需要拖动的场景传入返回 false 的函数。
 */
export function useWindowDragSurface(isEnabled: () => boolean = () => true): WindowDragSurface {
  const dragging = ref(false)
  // 当前是否正按住拖动。
  let activePointerId: number | null = null
  // 正在拖动的指针编号；多指针 / 多设备同时按下时只认第一个。

  /** 收尾：清掉拖动状态并告诉主进程拖动结束。 */
  function finish(): void {
    if (activePointerId === null) return
    activePointerId = null
    dragging.value = false
    window.toolzen.endWindowDrag()
  }

  function pointerdown(event: PointerEvent): void {
    if (!isEnabled() || activePointerId !== null) return
    if (event.button !== 0 || !event.isPrimary) return
    const target = event.target as HTMLElement | null
    // 按下的落点。
    if (target?.closest?.(INTERACTIVE_SELECTOR)) return
    const surface = event.currentTarget as Element | null
    // 拖动面本身。
    if (!surface) return
    // 不调 preventDefault：那会连带压掉后面的 click / dblclick，双击分离就没了。
    // 窗口跟上光标要晚一帧，快速甩动时光标会跑到拖动面外面，捕获住才不会中途丢事件。
    try {
      surface.setPointerCapture(event.pointerId)
    } catch {
      // 指针已经抬起或被别处捕获，这一次就不拖了。
      return
    }
    activePointerId = event.pointerId
    dragging.value = true
    window.toolzen.beginWindowDrag(readScreenPoint(event))
  }

  function pointermove(event: PointerEvent): void {
    if (activePointerId !== event.pointerId) return
    window.toolzen.updateWindowDrag(readScreenPoint(event))
  }

  function pointerup(event: PointerEvent): void {
    if (activePointerId === event.pointerId) finish()
  }

  // 双击分离会把这个组件整个换掉，抬手事件就没人接了，得在这里把主进程那边的会话收干净。
  onBeforeUnmount(finish)

  return {
    handlers: { pointerdown, pointermove, pointerup, pointercancel: pointerup, lostpointercapture: pointerup },
    dragging
  }
}
