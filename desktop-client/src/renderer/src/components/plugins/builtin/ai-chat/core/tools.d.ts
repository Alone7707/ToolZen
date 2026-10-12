/**
 * tools.js 的类型声明。
 *
 * 与这个目录下其它实现一样：从独立插件工程搬来的 JavaScript 没有类型标注，
 * 让 TS 去推断会推出含 never 的类型，引用它的 .vue 生成不出类型声明。统一声明成 any。
 */
export const TOOL_DEFINITIONS: any
export const DEFAULT_ENABLED_TOOLS: any
export const toolByName: any
export const toolLabel: any
export const toolIcon: any
export const buildToolSchema: any
export const newToolCallId: any
export const parseToolArguments: any
export const executeTool: any
export const describeToolCall: any
export const htmlToText: any
export const parseDuckDuckGoResults: any
