/**
 * AI 对话内置工具的端到端烟测：把 store.js 的 function calling 循环整条跑起来。
 *
 * 前面那份 smoke-ai-chat-tools.ts 验的是各层的形状；这一份验的是**循环本身**：
 * 用户发一句 → 模型要求调工具 → 工具真的跑了 → 结果回给模型 → 模型给出最终回答，
 * 以及这条链路上几个容易出错的地方：
 *   - 工具往返在会话里怎么落盘（助手消息 + toolCalls 上挂着结果）；
 *   - 下一轮请求里工具结果有没有被展开成上游认得的形状；
 *   - 模型一直要工具时会不会停在轮数上限上；
 *   - 用户点停止时正在跑的那次调用会不会被标成「已停止」而不是永远转圈。
 *
 * 上游是假的（一个记录请求体的桩），所以这里验的是「我们这一侧的逻辑对不对」，
 * 而不是某个真实网关的行为。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
/** 记一条通过的检查。 */
function pass(name: string): void {
  checks.push(name)
}

/** 造一个 OpenAI 兼容的 SSE 回复（要求调用某个工具）。 */
function toolCallSse(id: string, name: string, args: unknown): string {
  return [
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}`,
    'data: [DONE]',
    ''
  ].join('\n\n')
}

/** 造一个 OpenAI 兼容的 SSE 回复（普通文本，可分段）。 */
function textSse(...chunks: string[]): string {
  const events = chunks.map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}`)
  events.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}`)
  events.push('data: [DONE]')
  return `${events.join('\n\n')}\n\n`
}

async function run(): Promise<void> {
  const providers = await import('../desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/providers.js')
  const tools = await import('../desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/tools.js')

  /** 上游收到的每一次请求体。 */
  const requests: any[] = []
  /** 按顺序排好的应答；用完之后回一段默认文本。 */
  const replies: string[] = []
  /** 每次请求前要不要先等一下（用来测「停止」）。 */
  let beforeReply: (() => Promise<void>) | null = null

  providers.setHostFetch(async (_input: any, init: any) => {
    requests.push(JSON.parse(init.body))
    if (beforeReply) await beforeReply()
    const body = replies.shift() || textSse('（默认回答）')
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  })

  /** 每个用例前重置宿主状态。 */
  function resetHost(): void {
    requests.length = 0
    replies.length = 0
    beforeReply = null
  }

  const store = await import('../desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/store.js')

  /**
   * 把 store 初始化成一个可用的状态。
   *
   * initStorage 在没有 api 时退 localStorage，node 里没有这个全局，于是后端是 none——
   * 读写全部变成空操作，正好适合测试：会话只活在内存里。
   */
  store.init(null)
  // 塞一个自备密钥的服务商进去，并把平台服务商挤掉。
  store.saveProvider({
    id: 'test_provider',
    name: '测试服务商',
    kind: 'openai',
    baseUrl: 'https://gw.example.com/v1',
    apiKey: 'sk-test',
    apiKeys: ['sk-test'],
    models: [{ id: 'gpt-x', label: 'GPT-X' }]
  })
  store.setDefaultProvider('test_provider')

  /** 新建一个干净的会话，返回它。 */
  function freshSession(): any {
    const session = store.createSession()
    store.setSessionProvider(session, 'test_provider')
    store.setSessionModel(session, 'gpt-x')
    return session
  }

  // ---------------- 1. 完整的工具往返 ----------------

  resetHost()
  let session = freshSession()
  // 用 memory 的读路径：这份用例只关心「循环跑不跑得通」，而 memory 的 list 在本环境里结果是确定的
  // （store.init(null) 让存储后端为 none，写会失败，所以只走那条读的）。
  replies.push(toolCallSse('call_1', 'memory', { action: 'list' }))
  replies.push(textSse('我看了一下，', '你还没让我记过什么'))

  await store.sendIn(session.id, '你记得什么')

  // 请求应该发了两次：第一次带工具，第二次带着工具结果。
  assert(requests.length === 2, `应发两次请求，实际 ${requests.length} 次`)
  assert(Array.isArray(requests[0].tools) && requests[0].tools.length > 0, '第一次请求没带工具清单')
  assert(
    requests[0].tools.some((t: any) => t.function.name === 'memory'),
    '工具清单里没有 memory'
  )
  // 第二次请求要带上工具结果
  const second = requests[1].messages
  const toolMessage = second.find((m: any) => m.role === 'tool')
  assert(toolMessage, '第二次请求里没有 role=tool 的结果消息')
  assert(toolMessage.tool_call_id === 'call_1', '工具结果的 tool_call_id 对不上')
  assert(toolMessage.content.includes('没有存过'), `工具结果里没有 memory 的返回：${toolMessage.content}`)
  const secondAssistant = second.find((m: any) => m.role === 'assistant' && Array.isArray(m.tool_calls))
  assert(secondAssistant, '第二次请求里没有带 tool_calls 的助手消息')
  assert(secondAssistant.tool_calls[0].function.name === 'memory', '助手消息里的调用名不对')
  pass('端到端：一次工具往返（模型要工具 → 工具跑了 → 模型给出结论）')

  // 会话里怎么落的盘
  const assistantMessages = session.messages.filter((m: any) => m.role === 'assistant')
  assert(assistantMessages.length === 2, `应留下两条助手消息，实际 ${assistantMessages.length} 条`)
  const callHost = assistantMessages[0]
  assert(Array.isArray(callHost.toolCalls) && callHost.toolCalls.length === 1, '第一条助手消息没挂上工具调用')
  assert(callHost.toolCalls[0].status === 'ok', `工具调用状态应为 ok，实际 ${callHost.toolCalls[0].status}`)
  assert(callHost.toolCalls[0].result.includes('没有存过'), '工具结果没落进会话')
  assert(callHost.toolCalls[0].id === 'call_1', '工具调用 id 没落进会话')
  assert(assistantMessages[1].content === '我看了一下，你还没让我记过什么', `最终回答不对：${assistantMessages[1].content}`)
  assert(!assistantMessages[1].toolCalls || !assistantMessages[1].toolCalls.length, '收尾那条不该再挂工具调用')
  pass('端到端：工具调用与结果落在会话里，收尾回答单独一条')

  // ---------------- 2. 不需要工具时只有一次请求 ----------------

  resetHost()
  session = freshSession()
  replies.push(textSse('直接回答你'))
  await store.sendIn(session.id, '你好')
  assert(requests.length === 1, `不该有第二轮，实际 ${requests.length} 次`)
  assert(session.messages.filter((m: any) => m.role === 'assistant').length === 1, '不该多出一条助手消息')
  pass('端到端：模型不调工具时只发一次请求')

  // ---------------- 3. 连续多轮工具 ----------------

  resetHost()
  session = freshSession()
  replies.push(toolCallSse('c1', 'memory', { action: 'list' }))
  replies.push(toolCallSse('c2', 'memory', { action: 'recall', keyword: '项目' }))
  replies.push(textSse('看完了'))
  await store.sendIn(session.id, '先看看你记得什么')
  assert(requests.length === 3, `应发三次请求，实际 ${requests.length} 次`)
  assert(session.messages.filter((m: any) => m.role === 'assistant').length === 3, '三轮应留下三条助手消息')
  // 第三轮请求要带上前面两次工具结果
  const thirdTools = requests[2].messages.filter((m: any) => m.role === 'tool')
  assert(thirdTools.length === 2, `第三轮应带两条工具结果，实际 ${thirdTools.length} 条`)
  assert(thirdTools[0].tool_call_id === 'c1' && thirdTools[1].tool_call_id === 'c2', '两条工具结果的 id 顺序不对')
  pass('端到端：连续两轮工具调用，历史逐轮累积')

  // ---------------- 4. 一轮里并行调多个工具 ----------------

  resetHost()
  session = freshSession()
  // 两个调用写在同一个 delta 里（index 0 / 1）。用同一个工具的两个不同动作：
  // 这份用例要的是「并行两条能各自认回自己的结果」，而本环境里只有 memory 的读路径是确定的。
  replies.push([
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [
      { index: 0, id: 'p0', type: 'function', function: { name: 'memory', arguments: '{"action":"list"}' } },
      { index: 1, id: 'p1', type: 'function', function: { name: 'memory', arguments: '{"action":"recall","keyword":"项目"}' } }
    ] } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}`,
    'data: [DONE]',
    ''
  ].join('\n\n'))
  replies.push(textSse('都好了'))
  await store.sendIn(session.id, '两件事一起做')
  const parallelHost = session.messages.filter((m: any) => m.role === 'assistant')[0]
  assert(parallelHost.toolCalls.length === 2, `应记下两个调用，实际 ${parallelHost.toolCalls.length} 个`)
  assert(parallelHost.toolCalls.every((c: any) => c.status === 'ok'), '两个调用都该成功')
  assert(parallelHost.toolCalls[1].result.includes('没有和'), `并行调用结果不对：${parallelHost.toolCalls[1].result}`)
  const parallelToolMessages = requests[1].messages.filter((m: any) => m.role === 'tool')
  assert(parallelToolMessages.length === 2, '第二轮应带两条工具结果')
  pass('端到端：一轮里并行调两个工具')

  // ---------------- 5. 工具失败也要继续，并把失败告诉模型 ----------------

  resetHost()
  session = freshSession()
  replies.push(toolCallSse('bad', 'fetch_url', { url: 'file:///C:/secret.txt' }))
  replies.push(textSse('这个地址我读不了'))
  await store.sendIn(session.id, '读一下这个文件')
  const failedCall = session.messages.filter((m: any) => m.role === 'assistant')[0].toolCalls[0]
  assert(failedCall.status === 'error', `非 http 地址应记为失败，实际 ${failedCall.status}`)
  assert(failedCall.error.includes('只支持 http/https'), `失败原因不对：${failedCall.error}`)
  const failedToolMessage = requests[1].messages.find((m: any) => m.role === 'tool')
  assert(failedToolMessage.content.includes('只支持 http/https'), '失败原因没有回给模型')
  // 失败也要有最终回答，不能整轮挂掉
  const finalMessage = session.messages.filter((m: any) => m.role === 'assistant').pop()
  assert(finalMessage.content === '这个地址我读不了', '工具失败后应继续拿到回答')
  pass('端到端：工具失败被回报给模型，对话继续')

  // ---------------- 6. 未知工具 ----------------

  resetHost()
  session = freshSession()
  replies.push(toolCallSse('u1', 'no_such_tool', { a: 1 }))
  replies.push(textSse('没有这个工具'))
  await store.sendIn(session.id, '用个不存在的工具')
  const unknownCall = session.messages.filter((m: any) => m.role === 'assistant')[0].toolCalls[0]
  assert(unknownCall.status === 'error' && unknownCall.error.includes('没有名为'), `未知工具应记为失败：${JSON.stringify(unknownCall)}`)
  pass('端到端：未知工具记为失败而不是崩掉')

  // ---------------- 7. 参数是残缺 JSON ----------------

  resetHost()
  session = freshSession()
  // 手工造一段 arguments 被截断的流
  replies.push([
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'trunc', type: 'function', function: { name: 'memory', arguments: '{"action":"' } }] } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}`,
    'data: [DONE]',
    ''
  ].join('\n\n'))
  replies.push(textSse('参数没给全'))
  await store.sendIn(session.id, '算一下')
  const truncatedCall = session.messages.filter((m: any) => m.role === 'assistant')[0].toolCalls[0]
  assert(truncatedCall.status === 'error', '残缺参数应记为失败')
  assert(truncatedCall.error.includes('JSON'), `应说明是 JSON 的问题：${truncatedCall.error}`)
  pass('端到端：残缺的 arguments 记为失败并回报')

  // ---------------- 8. 轮数上限 ----------------

  resetHost()
  session = freshSession()
  // 前 MAX_TOOL_ROUNDS 轮都要求调工具；到上限那一轮不再给工具，模型于是只能出文本。
  for (let i = 0; i < store.MAX_TOOL_ROUNDS; i += 1) {
    replies.push(toolCallSse(`loop_${i}`, 'memory', { action: 'list' }))
  }
  replies.push(textSse('终于答完了'))
  await store.sendIn(session.id, '一直调工具')
  assert(
    requests.length === store.MAX_TOOL_ROUNDS + 1,
    `应正好发 ${store.MAX_TOOL_ROUNDS + 1} 次请求（上限轮 + 收尾轮），实际 ${requests.length} 次`
  )
  // 到上限之后那一轮不带工具，模型于是没法再要工具
  const lastRequest = requests[requests.length - 1]
  assert(lastRequest.tools === undefined, '到上限的那一轮不该再带工具清单')
  const lastAssistant = session.messages.filter((m: any) => m.role === 'assistant').pop()
  assert(lastAssistant.content === '终于答完了', `应拿到收尾回答：${lastAssistant.content}`)
  // 前 MAX_TOOL_ROUNDS 轮各自都真的调了工具
  const toolRounds = session.messages
    .filter((m: any) => m.role === 'assistant' && (m.toolCalls || []).length)
  assert(toolRounds.length === store.MAX_TOOL_ROUNDS, `应有 ${store.MAX_TOOL_ROUNDS} 轮带工具调用，实际 ${toolRounds.length}`)
  pass(`端到端：模型反复要工具时停在 ${store.MAX_TOOL_ROUNDS} 轮上限`)

  // 到上限后模型还在要工具（畸形上游 / 幻觉）：不该无限转下去
  resetHost()
  session = freshSession()
  for (let i = 0; i < store.MAX_TOOL_ROUNDS + 4; i += 1) {
    replies.push(toolCallSse(`hard_${i}`, 'memory', { action: 'list' }))
  }
  await store.sendIn(session.id, '一直要工具')
  assert(
    requests.length <= store.MAX_TOOL_ROUNDS + 1,
    `即便上游一直回工具调用，请求数也必须被卡住，实际 ${requests.length} 次`
  )
  const stuckAssistant = session.messages.filter((m: any) => m.role === 'assistant').pop()
  assert(stuckAssistant.error, '到上限仍拿不到回答时应给出说明')
  assert(stuckAssistant.error.includes('工具已经跑完'), `说明文案不对：${stuckAssistant.error}`)
  pass('端到端：到上限后仍被要求调工具时不会无限循环')

  // ---------------- 9. 工具被关掉时不带工具 ----------------

  resetHost()
  const originalEnabled = [...store.enabledTools()]
  for (const tool of tools.TOOL_DEFINITIONS) store.toggleTool(tool.name, false)
  assert(store.enabledTools().length === 0, '应能全部关掉')
  session = freshSession()
  replies.push(textSse('没有工具也能答'))
  await store.sendIn(session.id, '你好')
  assert(requests[0].tools === undefined, '工具全关时不该带 tools 字段')
  // 关掉之后即便模型硬要工具，也只能得到一次失败的调用，不会真去执行
  resetHost()
  session = freshSession()
  replies.push(toolCallSse('x1', 'fetch_url', { url: 'https://a.b' }))
  replies.push(textSse('好吧'))
  await store.sendIn(session.id, '读一下')
  // 关掉工具只是不给清单；模型仍可能幻觉出调用，这时工具照样会执行（这是刻意的：
  // 执行权在客户端，模型要调就让它调，结果好坏由用户看得到）。这里只确认流程没崩。
  assert(session.messages.filter((m: any) => m.role === 'assistant').length >= 1, '关掉工具后流程仍应正常')
  // 恢复
  for (const tool of tools.TOOL_DEFINITIONS) store.toggleTool(tool.name, originalEnabled.includes(tool.name))
  pass('端到端：工具全关时不带 tools 字段')

  // ---------------- 10. 停止生成 ----------------

  resetHost()
  session = freshSession()
  replies.push(toolCallSse('s1', 'memory', { action: 'list' }))
  // 第一次请求回完之后（也就是工具要开始跑的时候）掐断
  let abortOnNext = false
  providers.setHostFetch(async (_input: any, init: any) => {
    requests.push(JSON.parse(init.body))
    if (abortOnNext) {
      // 第二次请求直接当作被中断
      const error = new Error('已停止生成')
      error.name = 'AbortError'
      throw error
    }
    abortOnNext = true
    const body = replies.shift() || textSse('（默认回答）')
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  })
  const pending = store.sendIn(session.id, '看下时间')
  // 等工具那一轮跑起来再停：这里给一个很短的窗口让第一轮流跑完
  await new Promise((resolve) => setTimeout(resolve, 30))
  store.stopGenerating()
  await pending
  const stoppedAssistant = session.messages.filter((m: any) => m.role === 'assistant').pop()
  assert(stoppedAssistant.stopped === true, `应标记为已停止：${JSON.stringify(stoppedAssistant)}`)
  // 正在跑的那次调用不能留在「调用中」，否则界面永远转圈
  const stillRunning = session.messages
    .flatMap((m: any) => m.toolCalls || [])
    .filter((call: any) => call.status === 'running')
  assert(stillRunning.length === 0, `不该留下调用中的工具：${JSON.stringify(stillRunning)}`)
  pass('端到端：停止生成时正在跑的调用被收尾，不留转圈的卡片')

  // ---------------- 11. 工具开关的持久化语义 ----------------

  store.toggleTool('memory', false)
  assert(!store.isToolEnabled('memory'), '关掉之后 isToolEnabled 应为 false')
  store.toggleTool('memory', true)
  assert(store.isToolEnabled('memory'), '开回来之后 isToolEnabled 应为 true')
  pass('端到端：工具开关读写')

  console.log(`\nAI 对话内置工具端到端烟测通过：${checks.length} 项`)
  for (const name of checks) console.log(`  ✓ ${name}`)
}

run().catch((error) => {
  console.error('\n烟测失败：', error && error.message ? error.message : error)
  if (error && error.stack) console.error(error.stack)
  process.exitCode = 1
})
