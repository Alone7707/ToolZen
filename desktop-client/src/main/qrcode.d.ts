/**
 * `qrcode` 的最小类型声明。
 *
 * 这个包不自带 .d.ts，也没有 @types/qrcode 可装，而宿主只用它两条深路径
 * （核心编码 + PNG 渲染，见 main/index.ts 的导入注释）。为两个函数装一整套第三方类型
 * 不划算，这里按**实际用到的形状**声明，顺便把「只走这两条路径」这件事固定下来。
 *
 * 声明范围故意收得很窄：没写进这里的成员在 TS 里就是不存在，想用到别的渲染器时
 * 必须先来这里补声明——那一步正好是提醒「你正在把 canvas / 文件写盘分支拉进主进程」。
 */
declare module 'qrcode/lib/core/qrcode' {
  /** 编码后的二维码数据；modules.size 是边长（不含静默区）。 */
  export type QRCodeData = {
    modules: { size: number; data: Uint8Array }
    version: number
    errorCorrectionLevel: { bit: number }
    maskPattern: number
    segments: unknown[]
  }

  /** 编码选项；宿主只用到纠错级别。 */
  export type QRCodeOptions = {
    version?: number
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'
    maskPattern?: number
    toSJISFunc?: (codePoint: number) => number
  }

  /** 把一段文本编码成二维码数据；内容超出容量时抛错。 */
  export function create(text: string, options?: QRCodeOptions): QRCodeData
}

declare module 'qrcode/lib/renderer/png' {
  import type { QRCodeData, QRCodeOptions } from 'qrcode/lib/core/qrcode'
  import type { Readable } from 'node:stream'

  /** PNG 渲染选项：width 是含静默区的总边长，margin 是静默区宽度（模块数）。 */
  export type QRCodePngOptions = QRCodeOptions & {
    width?: number
    margin?: number
    scale?: number
    color?: { dark?: string; light?: string }
  }

  /**
   * 渲染成 PNG 流。
   *
   * 注意返回的是 pngjs 的流对象，**必须调 pack() 才会开始出数据**——
   * 直接监听 data / end 而不 pack，会安静地一个字节都收不到。
   */
  export function render(data: QRCodeData, options?: QRCodePngOptions): Readable & { pack: () => unknown }
}
