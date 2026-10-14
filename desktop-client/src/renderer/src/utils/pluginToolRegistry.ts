/**
 * registerTool 的进程内注册表。
 *
 * 为什么放模块级、而不是走 IPC：插件和宿主（AI 对话）跑在**同一个渲染进程**里，
 * 模型要调工具时宿主就在这个进程内直接拿到 handler 调用——工具本身往往又是同步的
 * 纯计算（读剪贴板、算个数、查本插件自己的数据），跨进程走一圈纯属白等。
 * 注册表挂在渲染进程模块上，也不会因为某个窗口被销毁而把插件的登记一起弄丢。
 *
 * 为什么按插件隔离、而不是一张全局大表：工具名是插件自己起的，两个插件都可能叫 `search`，
 * 放一张表就会互相顶掉。注册表内部一律 `pluginCode → 工具名` 两级索引，插件之间互不可见。
 * 但发给模型时工具名必须全局唯一，否则模型回 tool_calls 时宿主不知道调谁——
 * **跨插件加前缀（如 `pluginCode__name`）的活儿不在这里干**，由组装请求的调用方
 * （pluginApi / 主进程）在拿 `listPluginTools` 的结果之后自己加，并负责在回来时把前缀剥掉。
 * 本模块对外只认插件自己的名字，`listPluginTools` 原样返回，不做任何改名。
 *
 * 这个文件不 import vue、不碰 window、不做任何 IO——于是烟测能在 Node 里直接 import 它，
 * 注册表和执行收窄都是纯函数，不依赖渲染环境也好推理。
 */

/** 工具的参数 schema（JSON Schema 子集，照 uTools 的口径）。 */
export type PluginToolParameter = {
  type: 'string' | 'number' | 'boolean' | 'integer' | 'array' | 'object'
  description?: string
  /** type 为 array 时的元素类型。 */
  items?: PluginToolParameter
  /** type 为 object 时的属性表。 */
  properties?: Record<string, PluginToolParameter>
  /** type 为 object 时哪些属性必填。 */
  required?: string[]
  /** 允许的取值。 */
  enum?: unknown[]
}

/** 插件注册的一个工具。 */
export type PluginToolDefinition = {
  /** 工具名；模型按它调用。同一插件内唯一。 */
  name: string
  /** 给模型看的说明——模型靠它决定什么时候用这个工具，写清楚点。 */
  description: string
  /** 参数 schema；无参数的工具可以省。 */
  parameters?: PluginToolParameter
}

/** 工具执行时拿到的上下文。 */
export type PluginToolContext = {
  /** 工具名（同一个 handler 可以注册多个工具时靠它区分）。 */
  name: string
  /** 本次调用的参数，已从 JSON 字符串解析成对象。 */
  arguments: Record<string, unknown>
  /** 上报进度（可选实现）。 */
  sendProgress?: (progress: { progress?: number; total?: number; message?: string }) => void
}

/** 工具执行函数；返回的内容会作为工具结果回给模型。 */
export type PluginToolHandler = (context: PluginToolContext) => unknown | Promise<unknown>

/** 一个插件登记的工具：定义给宿主组装请求用，handler 用来执行。 */
type RegisteredTool = {
  definition: PluginToolDefinition
  handler: PluginToolHandler
}

/** 插件编码 → 工具名 → 登记项。两级索引，插件之间天然隔离。 */
const registry = new Map<string, Map<string, RegisteredTool>>()

/**
 * 回给模型的工具结果上限（字符）。
 *
 * 模型上下文有限，一个工具回几十万字符（比如把整个文件读出来）会把整轮对话挤爆，
 * 后面模型就再没地方放推理了。超出的部分截断，并在结尾附一句说明让模型知道内容被截了——
 * 模型看不到这句会以为拿到的就是全部，基于半截内容下结论。
 */
const MAX_RESULT_CHARS = 32000

/** 规范化插件编码；空编码视为未注册。 */
function normalizeCode(pluginCode: string): string {
  return String(pluginCode || '').trim()
}

/** 规范化工具名；空名视为无效。 */
function normalizeName(name: string): string {
  return String(name || '').trim()
}

/**
 * 把一个工具定义收窄成宿主认得的样子。
 *
 * 定义是三方插件给的，形状不可信：name / description 可能是数字、可能是空串。
 * 宿主只认 name 与 description 都非空的定义，其余一律丢弃——模型拿不到名字就调不了，
 * 没有说明也就不知道该不该调。
 */
function narrowDefinition(value: unknown): PluginToolDefinition | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const name = normalizeName(typeof record.name === 'string' ? record.name : '')
  const description = typeof record.description === 'string' ? record.description.trim() : ''
  // 缺名字或说明：这条定义宿主发出去也没用，直接丢。
  if (!name || !description) return null
  const definition: PluginToolDefinition = { name, description }
  // parameters 原样透传：schema 的合法性交给上游，宿主这层只管搬。
  if (record.parameters && typeof record.parameters === 'object') {
    definition.parameters = record.parameters as PluginToolParameter
  }
  return definition
}

/**
 * 把 handler 的返回值转成给模型的字符串。
 *
 * 模型只吃文本：字符串原样给；对象/数组序列化成 JSON（模型读得懂结构）；
 * undefined / null 回空串（工具没内容可说）。JSON.stringify 本身可能抛
 * （循环引用、BigInt 等）——那种情况绝不能把异常冒出去炸掉整轮对话，
 * 转成一句描述性文本，让模型知道「工具没给出可用的结果」。
 */
function stringifyResult(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    const text = JSON.stringify(value)
    // JSON.stringify(undefined) 之外，函数、symbol 也会得到 undefined，统一回空串。
    return text === undefined ? '' : text
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return '工具返回的内容无法序列化：' + message
  }
}

/** 结果过长时截断，并附一句说明让模型知道内容被截了。 */
function truncateResult(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text
  const note = '\n\n[内容过长，已截断，仅保留前 ' + MAX_RESULT_CHARS + ' 个字符]'
  return text.slice(0, MAX_RESULT_CHARS) + note
}

/**
 * 注册一个工具；返回注销函数。
 *
 * 注销函数只在「当前登记的仍是本次这份 handler」时才真的清掉——插件重挂时新实例已经顶上来，
 * 旧实例卸载时再调一次注销，不能把新实例的登记一起抹掉。
 */
export function registerPluginTool(pluginCode: string, definition: PluginToolDefinition, handler: PluginToolHandler): () => void {
  const code = normalizeCode(pluginCode)
  // 没有插件编码就没有可索引的键，注册了也没人查得到，直接给个空操作。
  if (!code) return () => {}
  const narrowed = narrowDefinition(definition)
  if (!narrowed) return () => {}
  if (typeof handler !== 'function') return () => {}
  const name = narrowed.name
  let tools = registry.get(code)
  if (!tools) {
    tools = new Map<string, RegisteredTool>()
    registry.set(code, tools)
  }
  // 同名直接覆盖：与 uTools 一致，插件重注册同名工具就是要换掉旧的实现。
  tools.set(name, { definition: narrowed, handler })
  return () => {
    const current = registry.get(code)
    if (!current) return
    // 只有当前登记的还是本次这份 handler，才认这是「我注册的那条」并删掉。
    if (current.get(name)?.handler === handler) {
      current.delete(name)
      // 插件一个工具都不剩了就把空表也收掉，免得留下查得到但没内容的插件编码。
      if (current.size === 0) registry.delete(code)
    }
  }
}

/** 注销某个插件的某个工具。 */
export function unregisterPluginTool(pluginCode: string, name: string): void {
  const code = normalizeCode(pluginCode)
  const tools = registry.get(code)
  if (!tools) return
  tools.delete(normalizeName(name))
  if (tools.size === 0) registry.delete(code)
}

/** 注销某个插件的全部工具（插件卸载时调用）。 */
export function unregisterPluginTools(pluginCode: string): void {
  registry.delete(normalizeCode(pluginCode))
}

/**
 * 列出某个插件已注册的工具定义（给宿主组装请求用）。
 *
 * 返回的是**插件自己的名字**，不加任何前缀；跨插件去重由调用方负责（见文件头注释）。
 * 返回副本而非内部对象：调用方可能往定义上挂前缀再改回来，不能让它改坏注册表里的原件。
 */
export function listPluginTools(pluginCode: string): PluginToolDefinition[] {
  const tools = registry.get(normalizeCode(pluginCode))
  if (!tools) return []
  const definitions: PluginToolDefinition[] = []
  for (const entry of tools.values()) {
    definitions.push({ ...entry.definition })
  }
  return definitions
}

/** 该插件是否注册了工具。 */
export function hasPluginTools(pluginCode: string): boolean {
  const tools = registry.get(normalizeCode(pluginCode))
  return !!tools && tools.size > 0
}

/**
 * 执行一个工具，返回给模型的结果字符串。
 *
 * 这里每一条失败路径都**返回错误字符串、绝不抛异常**：rawArguments 是模型给的 JSON，
 * 模型会编出不存在的工具名、会给出坏 JSON、会漏参数——这些都是常态，不是宿主 bug。
 * 回一句描述性错误，模型看得到就能自己纠正再试一次；抛异常则会直接把整轮对话中断，
 * 用户看到一个没头没尾的报错，比模型自己重试糟糕得多。
 */
export async function executePluginTool(pluginCode: string, name: string, rawArguments: string): Promise<string> {
  const code = normalizeCode(pluginCode)
  if (!code) return '工具调用失败：缺少插件编码。'
  const toolName = normalizeName(name)
  const tool = registry.get(code)?.get(toolName)
  // 工具不存在：模型可能编了一个名字，如实告诉它有哪些工具可用，它才好改。
  if (!tool) {
    return '工具调用失败：插件「' + code + '」未注册名为「' + toolName + '」的工具。'
  }
  // rawArguments 是模型给的 JSON 字符串；空串按「无参数」处理，给个空对象。
  const source = typeof rawArguments === 'string' ? rawArguments.trim() : ''
  let parsed: unknown = {}
  if (source) {
    try {
      parsed = JSON.parse(source)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return '工具调用失败：参数不是合法的 JSON（' + message + '）。请修正后重新调用。'
    }
  }
  // 参数必须是对象：数组 / 数字 / 字符串都不是合法的参数表，模型常在这里出错。
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return '工具调用失败：参数必须是 JSON 对象，例如 {"key":"value"}。'
  }
  const context: PluginToolContext = { name: toolName, arguments: parsed as Record<string, unknown> }
  let result: unknown
  try {
    // handler 可能是异步的（要读文件、发请求），await 一把才拿得到真正的结果。
    result = await tool.handler(context)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[plugin:' + code + '] 工具 ' + toolName + ' 执行异常', error)
    return '工具执行出错：' + message
  }
  return truncateResult(stringifyResult(result))
}
