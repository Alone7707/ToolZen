/**
 * presets.js 的类型声明。
 *
 * 这个实现是从独立插件工程整体搬来的 JavaScript，没有类型标注。让 TS 去推断它，推出来的
 * 类型里含 never，引用它的 .vue 会因此生成不出类型声明（表现为引用方报「找不到模块」）。
 * 所以这里把导出统一声明成 any：宿主这一侧只要求模块能解析，插件内部的正确性由它自己的代码保证。
 */
export const KIND_META: any
export const KIND_ORDER: any
export const PROVIDER_PRESETS: any
export const blankProvider: any
export const presetProvider: any
export const kindMeta: any
