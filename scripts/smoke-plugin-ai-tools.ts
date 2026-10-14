/**
 * 插件 AI 工具注册表（8 级能力 `ai:tools`）的验证。
 *
 * 验的是 `renderer/src/utils/pluginToolRegistry.ts`：注册 / 注销、同名覆盖、
 * 以及最要紧的一条——**`executePluginTool` 面对模型给的各种坏输入都不能抛**。
 *
 * 为什么这一条值得钉住：工具的参数是**模型生成的 JSON 字符串**，它不是可信输入——
 * 模型会拼错、会传一个不存在的工具名、会回一段不是 JSON 的东西、会回一个不是对象的 JSON。
 * 这些都不是异常情况，是**常态**。抛出去会打断整轮对话（用户看到「对话失败」，
 * 而真正的原因只是模型拼错了一个括号）；回一段描述性文本，模型下一轮能自己纠正。
 *
 * 不需要 Electron：这个模块刻意只依赖 JS 内置，就是为了能这样直接跑。
 * 用法：npx tsx scripts/smoke-plugin-ai-tools.ts
 */

import {
  executePluginTool,
  hasPluginTools,
  listPluginTools,
  registerPluginTool,
  unregisterPluginTool,
  unregisterPluginTools
} from '../desktop-client/src/renderer/src/utils/pluginToolRegistry'

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

/** 跑一批断言并推进检查项；异步，因为 executePluginTool 是异步的。 */
async function run(): Promise<void> {
  // ---- 1. 注册 / 列出 / 注销 ----
  {
    const plugin = 'smoke_tool_a'
    assert(!hasPluginTools(plugin), '未注册时应当回 false')
    assert(listPluginTools(plugin).length === 0, '未注册时列表为空')
    registerPluginTool(plugin, { name: 'echo', description: '回声' }, ({ arguments: args }) => String(args.text || ''))
    assert(hasPluginTools(plugin), '注册后应当回 true')
    const list = listPluginTools(plugin)
    assert(list.length === 1 && list[0].name === 'echo', '列表里应当有 echo')
    unregisterPluginTool(plugin, 'echo')
    assert(!hasPluginTools(plugin), '注销单个工具后应当回 false')
    checks.push('注册 / 列出 / 注销单个工具')
  }

  // ---- 2. 同名覆盖 ----
  {
    const plugin = 'smoke_tool_overwrite'
    registerPluginTool(plugin, { name: 'dup', description: '第一版' }, () => 'first')
    registerPluginTool(plugin, { name: 'dup', description: '第二版' }, () => 'second')
    const list = listPluginTools(plugin)
    assert(list.length === 1, `同名工具应当只有一条，实际 ${list.length}`)
    assert(list[0].description === '第二版', '后注册的应当覆盖先注册的')
    const result = await executePluginTool(plugin, 'dup', '{}')
    assert(result === 'second', `执行的应当是后注册的那份，实际 ${result}`)
    unregisterPluginTools(plugin)
    checks.push('同名工具覆盖（后注册的赢）')
  }

  // ---- 3. 执行：正常路径 ----
  {
    const plugin = 'smoke_tool_run'
    registerPluginTool(plugin, { name: 'join', description: '拼接' }, ({ arguments: args }) => `${args.a}-${args.b}`)
    assert(await executePluginTool(plugin, 'join', '{"a":"x","b":"y"}') === 'x-y', '参数应当解析后传进 handler')
    // 返回对象 → JSON 字符串。
    registerPluginTool(plugin, { name: 'obj', description: '回对象' }, () => ({ ok: true, n: 1 }))
    const objResult = await executePluginTool(plugin, 'obj', '{}')
    assert(objResult === '{"ok":true,"n":1}', `对象应当序列化，实际 ${objResult}`)
    // 返回 Promise → 要 await。
    registerPluginTool(plugin, { name: 'async', description: '异步' }, async () => 'awaited')
    assert(await executePluginTool(plugin, 'async', '{}') === 'awaited', 'Promise 返回值应当被 await')
    // undefined / null → 空串。
    registerPluginTool(plugin, { name: 'nil', description: '无返回' }, () => undefined)
    assert(await executePluginTool(plugin, 'nil', '{}') === '', 'undefined 应当回空串')
    unregisterPluginTools(plugin)
    checks.push('执行正常路径：参数解析、对象序列化、Promise await、undefined 回空串')
  }

  // ---- 4. 执行：坏输入一律回描述性文本而不是抛 ----
  {
    const plugin = 'smoke_tool_bad'
    // 注意 handler 的返回值故意取一个**不会出现在错误文案里**的词：早先这里用了 'ok'，
    // 而「不是合法的 JSON」里恰好含 "ok" 两个字母，断言于是永远为真、测不出东西。
    registerPluginTool(plugin, { name: 't', description: '测试用工具' }, () => 'HANDLER_RAN')
    // 非法 JSON。
    const badJson = await executePluginTool(plugin, 't', 'not json at all')
    assert(badJson.length > 0, '非法 JSON 应当回一段文本')
    assert(!badJson.includes('HANDLER_RAN'), '非法 JSON 不该真的执行到 handler')
    // 非对象 JSON。
    const arrJson = await executePluginTool(plugin, 't', '[1,2]')
    assert(arrJson.length > 0 && !arrJson.includes('HANDLER_RAN'), '数组参数不该执行 handler')
    const numJson = await executePluginTool(plugin, 't', '42')
    assert(numJson.length > 0 && !numJson.includes('HANDLER_RAN'), '数字参数不该执行 handler')
    // 不存在的工具。
    const missing = await executePluginTool(plugin, 'no_such_tool', '{}')
    assert(missing.length > 0, '不存在的工具应当回一段文本')
    // 插件压根没注册。
    const unknownPlugin = await executePluginTool('smoke_tool_never_registered', 't', '{}')
    assert(unknownPlugin.length > 0, '未注册插件应当回一段文本')
    unregisterPluginTools(plugin)
    checks.push('坏输入（非法 JSON / 非对象 / 工具不存在 / 插件未注册）一律回文本，不抛')
  }

  // ---- 5. 执行：handler 抛错要吞掉并带上原消息 ----
  {
    const plugin = 'smoke_tool_throw'
    registerPluginTool(plugin, { name: 'boom', description: '会抛' }, () => { throw new Error('内部炸了') })
    const result = await executePluginTool(plugin, 'boom', '{}')
    assert(result.includes('内部炸了'), `错误消息应当回给模型，实际 ${result}`)
    // 循环引用对象：JSON.stringify 会抛，也不能让它冒出去。
    const circular: Record<string, unknown> = {}
    circular.self = circular
    registerPluginTool(plugin, { name: 'circular', description: '循环引用' }, () => circular)
    const circularResult = await executePluginTool(plugin, 'circular', '{}')
    assert(circularResult.length > 0, '循环引用应当回一段文本而不是抛')
    unregisterPluginTools(plugin)
    checks.push('handler 抛错 / 返回循环引用对象都被吞掉并回文本')
  }

  // ---- 6. 超长结果截断 ----
  {
    const plugin = 'smoke_tool_long'
    registerPluginTool(plugin, { name: 'long', description: '超长' }, () => 'x'.repeat(200000))
    const result = await executePluginTool(plugin, 'long', '{}')
    assert(result.length < 200000, `超长结果应当被截断，实际 ${result.length}`)
    assert(result.length > 0, '截断后仍应有内容')
    unregisterPluginTools(plugin)
    checks.push('超长结果被截断（不把模型的上下文挤爆）')
  }

  // ---- 7. 注销一个插件的全部工具，不影响别的插件 ----
  {
    const a = 'smoke_tool_multi_a'
    const b = 'smoke_tool_multi_b'
    registerPluginTool(a, { name: 'a1', description: 'a 的第一个' }, () => 'a1')
    registerPluginTool(a, { name: 'a2', description: 'a 的第二个' }, () => 'a2')
    registerPluginTool(b, { name: 'b1', description: 'b 的第一个' }, () => 'b1')
    assert(listPluginTools(a).length === 2, 'a 应当有 2 个工具')
    unregisterPluginTools(a)
    assert(listPluginTools(a).length === 0, 'a 的工具应当被清空')
    assert(listPluginTools(b).length === 1, 'b 的工具不该受影响')
    assert(await executePluginTool(b, 'b1', '{}') === 'b1', 'b 的工具仍应可执行')
    unregisterPluginTools(b)
    checks.push('注销按插件隔离，不影响别的插件')
  }

  // ---- 8. 空插件编码：安全空转 ----
  {
    registerPluginTool('', { name: 'x', description: 'y' }, () => 'z')
    assert(!hasPluginTools(''), '空编码不该被登记')
    assert(listPluginTools('').length === 0, '空编码列表为空')
    const result = await executePluginTool('', 'x', '{}')
    assert(result.length > 0, '空编码执行应当回文本')
    checks.push('空插件编码不登记、不执行（安全空转）')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin ai-tools: 工具注册表验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
