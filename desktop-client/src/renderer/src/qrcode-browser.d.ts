/**
 * `qrcode` 浏览器构建的最小类型声明。
 *
 * 这个包不自带 .d.ts，也没有 @types/qrcode 可装。浏览器预览只用它一条路径
 * （`lib/browser` 的 toCanvas，见 browserMock.ts 的 renderQrCode），所以这里按**实际用到的形状**声明。
 *
 * 为什么是单独一个 browser 声明、而不是与主进程共用一份：两边用的根本不是同一个构建。
 * 主进程走 `lib/core/qrcode` + `lib/renderer/png`（Node，需要 pngjs/zlib），
 * 渲染层走 `lib/browser`（canvas，不需要 Node 内置模块）。混用一份声明会掩盖这个区别——
 * 而一旦有人在主进程里 import 了 browser 构建，打包时就会把 canvas 分支拖进去。
 */
declare module 'qrcode/lib/browser' {
  /** 编码选项；浏览器预览只用到纠错级别、尺寸与留白。 */
  export type QRCodeBrowserOptions = {
    version?: number
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'
    margin?: number
    width?: number
    scale?: number
    color?: { dark?: string; light?: string }
  }

  /**
   * 把一个 canvas 画成二维码。
   *
   * 省略回调时返回 Promise；文本超出二维码容量时 Promise 会 reject。
   * 注意它只画，**不负责建 canvas**——调用方自己 document.createElement('canvas')。
   */
  export function toCanvas(
    canvas: HTMLCanvasElement,
    text: string,
    options?: QRCodeBrowserOptions
  ): Promise<HTMLCanvasElement>

  /** 把一段文本编码成二维码数据；内容超出容量时抛错。 */
  export function create(text: string, options?: QRCodeBrowserOptions): unknown
}
