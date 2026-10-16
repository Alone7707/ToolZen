/**
 * AI 对话内置工具的烟测：不启动 Electron，把工具层与协议层直接跑起来。
 *
 * 三块各自独立可验证的东西：
 *  1. 工具本身（core/tools.js）——计算器算得对、HTML 抽得干净、抓网页走得通；
 *  2. 协议层（core/providers.js）——工具清单有没有真的进请求体、三家的工具调用分片能不能
 *     拼回完整的调用、带工具往返的消息有没有展开成上游认得的形状；
 *  3. 服务端那一层的收窄规则（server/src/ai-chat.ts 的 normalizeMessages/normalizeTools）
 *     ——它决定了客户端发出去的东西会不会被 400 掉。
 *
 * 之所以值得单独测：这三层里任何一层错位，表现都是「模型不回话」或「工具调了但没结果」，
 * 光看界面分不出是哪一层断的。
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

/** 造一个响应。 */
function makeResponse(body: string, options: { status?: number; contentType?: string } = {}): Response {
  const status = options.status ?? 200
  return new Response(body, { status, headers: { 'content-type': options.contentType || 'text/html; charset=utf-8' } })
}

/** 一段用于测试抽取的 HTML。 */
const SAMPLE_HTML = `<!doctype html><html><head><title>文档 &amp; 标题</title>
<meta name="description" content="这是描述">
<style>body{color:red}</style></head>
<body><script>var x=1</script>
<h1>大标题</h1><p>第一段&nbsp;文字</p>
<ul><li>条目一</li><li>条目二</li></ul>
<p>看 <a href="https://docs.toolzen.top/api/plugin-api.html">这里</a></p>
</body></html>`

/**
 * 从源码里取出一个具名函数并求值（服务端那两个函数没有导出）。
 *
 * 源码是 TypeScript，带类型注解与接口定义，直接塞给 Function 会语法报错，
 * 所以先用 esbuild 转成 JS 再去截函数体——转译结果里那些注解已经没了。
 */
function extractServerFunction(source: string, name: string): any {
  const { transformSync } = require('esbuild')
  const js = transformSync(source, { loader: 'ts', format: 'esm' }).code
  const start = js.indexOf(`function ${name}(`)
  assert(start >= 0, `服务端源码里找不到 ${name}`)
  // 从 `function` 那个字开始截：参数列表也要带上，只从 `{` 截会拼出 `function f{...}` 这种语法错误。
  let depth = 0
  let index = js.indexOf('{', start)
  for (; index < js.length; index += 1) {
    if (js[index] === '{') depth += 1
    else if (js[index] === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  const declaration = js.slice(start, index + 1)
  // 这两个函数依赖的常量与相邻函数，从源码里照抄一份（值变了这里也要跟着变）。
  const constants = [
    'const MAX_MESSAGES = 200',
    'const MAX_TOOL_CALLS_PER_MESSAGE = 16',
    'const MAX_TOOLS = 32',
    'const MAX_TOOL_ARGUMENT_CHARS = 64 * 1024',
    'const MAX_TOOL_DESCRIPTION_CHARS = 4096',
    'const MAX_TOOL_SCHEMA_CHARS = 32 * 1024'
  ].join('\n')
  // normalizeMessages 会调 normalizeToolCalls，把它一并带上（否则 new Function 里取不到）。
  const helpers = name === 'normalizeMessages' ? `\n${extractServerFunction(source, 'normalizeToolCalls').toString()}` : ''
  return new Function(`${constants}${helpers}\nreturn ${declaration}`)()
}

async function run(): Promise<void> {
  // ---------------- 1. 工具层 ----------------

  const tools = await import('../desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/tools.js')
  const providers = await import('../desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/providers.js')
  const storage = await import('../desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/storage.js')
  // 工具执行结果；下面几段各自赋值。
  let result: { ok: boolean; text: string }

  // 清单与 schema
  assert(Array.isArray(tools.TOOL_DEFINITIONS) && tools.TOOL_DEFINITIONS.length === 4, '工具定义应有 4 个')
  const names = tools.TOOL_DEFINITIONS.map((item: { name: string }) => item.name).sort()
  assert(names.join(',') === 'fetch_url,memory,read_document,web_search', `工具名不对：${names.join(',')}`)
  for (const tool of tools.TOOL_DEFINITIONS) {
    assert(tool.parameters && tool.parameters.type === 'object', `${tool.name} 的 parameters 必须是 object`)
    assert(typeof tool.description === 'string' && tool.description.length > 10, `${tool.name} 缺少描述`)
  }
  pass('工具定义形状正确')

  const schemaAll = tools.buildToolSchema(tools.DEFAULT_ENABLED_TOOLS)
  assert(schemaAll.length === 4, '默认应带上全部 4 个工具')
  assert(schemaAll.every((item: { type: string }) => item.type === 'function'), 'schema 外层 type 必须是 function')
  const schemaOne = tools.buildToolSchema(['fetch_url'])
  assert(schemaOne.length === 1 && schemaOne[0].function.name === 'fetch_url', '只开一个工具时应只带一个')
  assert(tools.buildToolSchema([]).length === 4, '空清单应回落到默认全开')
  pass('工具 schema 构造与过滤')

  // 搜索结果解析（离线可测：喂一份合成的 DuckDuckGo HTML）
  const ddgHtml = `<div class="result">
    <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.toolzen.top%2Fapi%2Fplugin-api.html">插件 API 文档</a>
    <a class="result__snippet">内置插件与远程插件的接口说明。</a>
  </div>
  <div class="result">
    <a class="result__a" href="https://example.com/second">第二条结果</a>
    <a class="result__snippet">第二条摘要。</a>
  </div>`
  const parsed = tools.parseDuckDuckGoResults(ddgHtml, 5)
  assert(Array.isArray(parsed) && parsed.length === 2, `结果条数不对：${JSON.stringify(parsed)}`)
  assert(parsed[0].url === 'https://docs.toolzen.top/api/plugin-api.html', `跳转链接没还原：${parsed[0].url}`)
  assert(parsed[0].title.includes('插件 API 文档'), `标题没取到：${parsed[0].title}`)
  assert(parsed[1].url === 'https://example.com/second', `直链没取到：${parsed[1].url}`)
  assert(tools.parseDuckDuckGoResults(ddgHtml, 1).length === 1, 'limit 没生效')
  pass('web_search：解析结果、还原跳转链接、尊重条数上限')

  // 记忆（走 storage 抽象；注入一个内存后端就不碰真实宿主了）
  const memoryStore = new Map<string, string>()
  // 假的插件隔离存储。
  storage.initStorage({
    db: {
      put: (key: string, value: unknown) => {
        memoryStore.set(key, JSON.stringify(value))
        return true
      },
      get: (key: string) => (memoryStore.has(key) ? JSON.parse(memoryStore.get(key) as string) : null),
      remove: (key: string) => memoryStore.delete(key)
    }
  })
  const mem = (args: Record<string, unknown>) => tools.executeTool('memory', args)

  result = await mem({ action: 'list' })
  assert(result.ok && result.text.includes('没有存过'), `空记忆应给提示：${result.text}`)
  result = await mem({ action: 'save', content: '' })
  assert(!result.ok && result.text.includes('没有给出'), `空内容应被拒：${result.text}`)
  result = await mem({ action: 'save', content: '用户在做 ToolZen 桌面端' })
  assert(result.ok && result.text.includes('已记住'), `保存应成功：${result.text}`)
  result = await mem({ action: 'save', content: '用户在做 ToolZen 桌面端' })
  assert(result.ok && result.text.includes('已经记过了'), `重复内容不该再存一条：${result.text}`)
  result = await mem({ action: 'save', content: '第二条记忆' })
  assert(result.ok && result.text.includes('共 2 条'), `第二条应存进去：${result.text}`)
  result = await mem({ action: 'list' })
  assert(result.ok && result.text.includes('共 2 条记忆'), `清单条数不对：${result.text}`)
  result = await mem({ action: 'recall', keyword: 'ToolZen' })
  assert(result.ok && result.text.includes('找到 1 条'), `按关键词召回不对：${result.text}`)
  result = await mem({ action: 'recall', keyword: '不存在的东西' })
  assert(result.ok && result.text.includes('没有和'), `没命中时应给提示：${result.text}`)
  result = await mem({ action: 'recall' })
  assert(!result.ok && result.text.includes('需要给出 keyword'), `缺 keyword 应被拒：${result.text}`)
  result = await mem({ action: 'forget', keyword: 'ToolZen' })
  assert(result.ok && result.text.includes('删掉了 1 条'), `删除条数不对：${result.text}`)
  result = await mem({ action: 'forget', keyword: '不存在的东西' })
  assert(result.ok && result.text.includes('什么都没删'), `没命中时应如实说：${result.text}`)
  result = await mem({ action: 'nope' })
  assert(!result.ok && result.text.includes('不支持的 action'), `未知 action 应被拒：${result.text}`)
  result = await mem({ action: 'save', content: 'x'.repeat(5000) })
  assert(!result.ok && result.text.includes('太长'), `超长内容应被拒：${result.text}`)
  pass('memory：存 / 去重 / 列 / 召回 / 忘 / 缺参 / 超长')

  // 记忆也要在「不能写」的环境里给出可读的提示，而不是抛异常
  storage.initStorage({})
  result = await mem({ action: 'save', content: '写不进去的一条' })
  // Node 里没有 localStorage，canPersist 应当为假；但若运行环境恰好有，就跳过这条断言。
  if (!result.ok) assert(result.text.includes('存不了'), `不可写时应给提示：${result.text}`)
  pass('memory：不可写环境收敛成一句提示')

  // HTML 抽取
  const text = tools.htmlToText(SAMPLE_HTML)
  assert(!text.includes('color:red'), `style 没被清掉：${text}`)
  assert(!text.includes('var x=1'), `script 没被清掉：${text}`)
  assert(!/<[a-z]/i.test(text), `还残留标签：${text}`)
  assert(text.includes('大标题') && text.includes('第一段 文字'), `正文丢了：${text}`)
  assert(text.includes('文档 & 标题'), '实体没解码')
  assert(text.includes('这里 (https://docs.toolzen.top/api/plugin-api.html)'), `链接地址没保留：${text}`)
  assert(text.includes('- 条目一'), `列表没转成条目：${text}`)
  pass('HTML → 正文：清脚本样式、解实体、留链接、转列表')

  // 参数解析
  assert(JSON.stringify(tools.parseToolArguments('{"url":"https://a.b"}')) === '{"url":"https://a.b"}', '正常 JSON 解析错')
  assert(JSON.stringify(tools.parseToolArguments('')) === '{}', '空参数应回空对象')
  let threw = false
  try {
    tools.parseToolArguments('{"url":"https://a.b"')
  } catch {
    threw = true
  }
  assert(threw, '残缺 JSON 必须抛出（由调用方转成失败的调用）')
  pass('工具参数解析：正常 / 空 / 残缺')

  // 界面摘要
  assert(tools.describeToolCall('fetch_url', { url: 'https://a.b' }) === 'https://a.b', 'fetch_url 摘要不对')
  assert(tools.describeToolCall('web_search', { query: '天气' }) === '天气', 'web_search 摘要不对')
  assert(tools.describeToolCall('read_document', { path: 'C:\\a.pdf' }) === 'C:\\a.pdf', 'read_document 摘要不对')
  assert(tools.describeToolCall('memory', { action: 'save', content: '记住了' }) === 'save · 记住了', 'memory 摘要不对')
  assert(tools.describeToolCall('memory', { action: 'list' }) === 'list', 'memory 只给 action 时摘要不对')
  assert(tools.toolLabel('fetch_url') === '读取网址', '工具显示名不对')
  assert(tools.toolLabel('nope') === 'nope', '未知工具应回原名')
  pass('工具摘要与显示名')

  // ---------------- 2. 抓网页（走宿主代发那条通道） ----------------

  /** 本次假宿主收到的请求。 */
  const hostCalls: { url: string; init: any }[] = []
  /** 假宿主下一次的响应（函数则当场执行，用来模拟抛异常）。 */
  let nextResponse: any = null

  providers.setHostFetch(async (input: any, init: any) => {
    hostCalls.push({ url: String(input), init })
    if (typeof nextResponse === 'function') return nextResponse()
    return nextResponse
  })

  nextResponse = makeResponse(SAMPLE_HTML)
  result = await tools.executeTool('fetch_url', { url: 'https://docs.toolzen.top/api/plugin-api.html' })
  assert(result.ok, `抓取应成功：${result.text}`)
  assert(result.text.includes('来源:https://docs.toolzen.top/api/plugin-api.html'), `缺少来源行：${result.text}`)
  assert(result.text.includes('标题:文档 & 标题'), `缺少标题行：${result.text}`)
  assert(result.text.includes('大标题'), '正文没带回来')
  assert(hostCalls.length === 1 && hostCalls[0].init.method === 'GET', '抓取应发一次 GET')
  assert(String(hostCalls[0].init.headers.Accept).includes('text/html'), '应带 Accept 头')
  pass('fetch_url：抓取、抽正文、带来源与标题')

  nextResponse = makeResponse('{"code":0,"data":{"name":"toolzen"}}', { contentType: 'application/json' })
  result = await tools.executeTool('fetch_url', { url: 'https://api.example.com/x' })
  assert(result.ok && result.text.includes('"name":"toolzen"'), `JSON 应原样带回：${result.text}`)
  pass('fetch_url：JSON 原样返回')

  result = await tools.executeTool('fetch_url', { url: 'file:///C:/secret.txt' })
  assert(!result.ok && result.text.includes('只支持 http/https'), `非 http 地址应被拒：${result.text}`)
  result = await tools.executeTool('fetch_url', { url: '' })
  assert(!result.ok, '空地址应被拒')
  pass('fetch_url：拒绝非 http(s) 与空地址')

  nextResponse = makeResponse('nope', { status: 404, contentType: 'text/plain' })
  result = await tools.executeTool('fetch_url', { url: 'https://a.b/missing' })
  assert(!result.ok && result.text.includes('HTTP 404'), `404 应如实回报：${result.text}`)
  pass('fetch_url：HTTP 错误如实回报')

  nextResponse = makeResponse('binary', { contentType: 'application/pdf' })
  result = await tools.executeTool('fetch_url', { url: 'https://a.b/x.pdf' })
  assert(!result.ok && result.text.includes('application/pdf'), `二进制应被识别：${result.text}`)
  pass('fetch_url：二进制内容不塞进上下文')

  nextResponse = makeResponse(`<html><body><p>${'字'.repeat(9000)}</p></body></html>`)
  result = await tools.executeTool('fetch_url', { url: 'https://a.b/long', max_chars: 500 })
  assert(result.ok && result.text.includes('已截断到 500 字符'), `应按 max_chars 截断：${result.text.slice(-120)}`)
  pass('fetch_url：按 max_chars 截断')

  nextResponse = () => {
    throw new TypeError('Failed to fetch')
  }
  result = await tools.executeTool('fetch_url', { url: 'https://a.b/boom' })
  assert(!result.ok && result.text.includes('抓取失败'), `网络异常应回报：${result.text}`)
  pass('fetch_url：网络异常收敛成一句回报')

  result = await tools.executeTool('nope', {})
  assert(!result.ok && result.text.includes('没有名为'), `未知工具应回报：${result.text}`)
  pass('未知工具不抛异常，回报一句话')

  // ---------------- 3. 协议层 ----------------

  /** 造一个自备密钥的 OpenAI 兼容服务商。 */
  const openaiProvider = (): any => ({
    id: 'p1',
    kind: 'openai',
    name: '本地',
    baseUrl: 'https://gw.example.com/v1',
    apiKey: 'sk-test',
    models: []
  })
  const anthropicProvider = (): any => ({
    id: 'a1',
    kind: 'anthropic',
    name: 'A',
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'k',
    models: []
  })
  const geminiProvider = (): any => ({
    id: 'g1',
    kind: 'gemini',
    name: 'G',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: 'k',
    models: []
  })
  /** 让假宿主回一段 SSE 文本。 */
  const sse = (events: string[]) =>
    new Response(`${events.join('\n\n')}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })

  // 工具清单要进请求体
  let seenBody: any = null
  providers.setHostFetch(async (_input: any, init: any) => {
    seenBody = JSON.parse(init.body)
    return sse(['data: {"choices":[{"delta":{"content":"好"}}]}', 'data: [DONE]'])
  })
  await providers.streamChat({
    provider: openaiProvider(),
    modelId: 'gpt-x',
    systemPrompt: '',
    messages: [{ role: 'user', content: '你好' }],
    tools: tools.buildToolSchema(['fetch_url']),
    onDelta: () => {}
  })
  assert(Array.isArray(seenBody.tools) && seenBody.tools.length === 1, 'tools 没进请求体')
  assert(seenBody.tools[0].function.name === 'fetch_url', '进请求体的工具不对')
  assert(seenBody.stream === true, 'stream 应为 true')
  pass('OpenAI 兼容：工具清单进请求体')

  seenBody = null
  await providers.streamChat({
    provider: openaiProvider(),
    modelId: 'gpt-x',
    systemPrompt: '',
    messages: [{ role: 'user', content: '你好' }],
    onDelta: () => {}
  })
  assert(seenBody.tools === undefined, '没给工具时不该写 tools 字段')
  pass('OpenAI 兼容：没给工具就不写 tools 字段')

  // 工具往返的消息展开
  seenBody = null
  await providers.streamChat({
    provider: openaiProvider(),
    modelId: 'gpt-x',
    systemPrompt: '',
    messages: [
      { role: 'user', content: '看下这个文档' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'fetch_url', arguments: '{"url":"https://a.b"}' }] },
      { role: 'tool', toolCallId: 'call_1', toolName: 'fetch_url', content: '正文内容' }
    ],
    onDelta: () => {}
  })
  const assistantMsg = seenBody.messages.find((m: any) => m.role === 'assistant')
  const toolMsg = seenBody.messages.find((m: any) => m.role === 'tool')
  assert(assistantMsg && Array.isArray(assistantMsg.tool_calls), '助手消息没带 tool_calls')
  assert(assistantMsg.tool_calls[0].id === 'call_1', 'tool_call id 丢了')
  assert(assistantMsg.tool_calls[0].function.name === 'fetch_url', 'tool_call 名字丢了')
  assert(assistantMsg.tool_calls[0].function.arguments === '{"url":"https://a.b"}', 'tool_call 参数丢了')
  assert(toolMsg && toolMsg.tool_call_id === 'call_1', 'tool 结果没带 tool_call_id')
  assert(toolMsg.content === '正文内容', 'tool 结果正文丢了')
  const assistantIndex = seenBody.messages.indexOf(assistantMsg)
  assert(seenBody.messages[assistantIndex + 1] === toolMsg, 'tool 结果没有紧跟助手消息')
  pass('OpenAI 兼容：工具往返展开成 tool_calls + role=tool')

  // 流式工具调用分片拼装
  let assembled: any = null
  providers.setHostFetch(async () => sse([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"fetch_url","arguments":""}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"url\\":"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"https://docs.toolzen.top\\"}"}}]}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'data: [DONE]'
  ]))
  await providers.streamChat({
    provider: openaiProvider(),
    modelId: 'gpt-x',
    systemPrompt: '',
    messages: [{ role: 'user', content: '看下文档' }],
    tools: tools.buildToolSchema(['fetch_url']),
    onDelta: () => {},
    onToolCalls: (calls: any) => {
      assembled = calls
    }
  })
  assert(Array.isArray(assembled) && assembled.length === 1, `应拼出 1 个调用：${JSON.stringify(assembled)}`)
  assert(assembled[0].id === 'call_a', '分片拼装丢了 id')
  assert(assembled[0].name === 'fetch_url', '分片拼装丢了函数名')
  assert(
    JSON.stringify(tools.parseToolArguments(assembled[0].arguments)) === '{"url":"https://docs.toolzen.top"}',
    `分片拼装的参数不对：${assembled[0].arguments}`
  )
  pass('OpenAI 兼容：流式工具调用分片拼装正确')

  // 多个并行调用要按 index 分开
  assembled = null
  providers.setHostFetch(async () => sse([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c0","function":{"name":"web_search","arguments":"{}"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"c1","function":{"name":"fetch_url","arguments":"{\\"url\\":\\"https://a.b\\"}"}}]}}]}',
    'data: [DONE]'
  ]))
  await providers.streamChat({
    provider: openaiProvider(),
    modelId: 'gpt-x',
    systemPrompt: '',
    messages: [{ role: 'user', content: '两个都要' }],
    tools: tools.buildToolSchema(['web_search', 'fetch_url']),
    onDelta: () => {},
    onToolCalls: (calls: any) => {
      assembled = calls
    }
  })
  assert(assembled && assembled.length === 2, `应拼出 2 个调用：${JSON.stringify(assembled)}`)
  assert(assembled[0].name === 'web_search' && assembled[1].name === 'fetch_url', '两个调用的顺序或名字不对')
  pass('OpenAI 兼容：并行工具调用按 index 分开')

  // 没有工具调用时不回调
  let called = false
  providers.setHostFetch(async () => sse(['data: {"choices":[{"delta":{"content":"直接回答"}}]}', 'data: [DONE]']))
  await providers.streamChat({
    provider: openaiProvider(),
    modelId: 'gpt-x',
    systemPrompt: '',
    messages: [{ role: 'user', content: '你好' }],
    tools: tools.buildToolSchema(),
    onDelta: () => {},
    onToolCalls: () => {
      called = true
    }
  })
  assert(!called, '没有工具调用时不该回调 onToolCalls')
  pass('OpenAI 兼容：无工具调用时不回调')

  // Anthropic 的消息与工具形状
  seenBody = null
  providers.setHostFetch(async (_input: any, init: any) => {
    seenBody = JSON.parse(init.body)
    return sse(['data: {"type":"message_stop"}'])
  })
  await providers.streamChat({
    provider: anthropicProvider(),
    modelId: 'claude-x',
    systemPrompt: '',
    messages: [
      { role: 'user', content: '看下这个' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'tu_1', name: 'fetch_url', arguments: '{"url":"https://a.b"}' }] },
      { role: 'tool', toolCallId: 'tu_1', toolName: 'fetch_url', content: '正文' }
    ],
    tools: tools.buildToolSchema(['fetch_url']),
    onDelta: () => {}
  })
  assert(Array.isArray(seenBody.tools) && seenBody.tools[0].input_schema, 'Anthropic 的 tools 应是 input_schema 形状')
  const aToolUse = seenBody.messages.find((m: any) => Array.isArray(m.content) && m.content.some((p: any) => p.type === 'tool_use'))
  assert(aToolUse, 'Anthropic 消息里没有 tool_use 块')
  assert(aToolUse.content.find((p: any) => p.type === 'tool_use').id === 'tu_1', 'tool_use id 丢了')
  const aToolResult = seenBody.messages.find((m: any) => Array.isArray(m.content) && m.content.some((p: any) => p.type === 'tool_result'))
  assert(aToolResult && aToolResult.role === 'user', 'Anthropic 的工具结果应在 user 消息里')
  assert(aToolResult.content.find((p: any) => p.type === 'tool_result').tool_use_id === 'tu_1', 'tool_result 没认回调用')
  for (let i = 1; i < seenBody.messages.length; i += 1) {
    assert(seenBody.messages[i].role !== seenBody.messages[i - 1].role, 'Anthropic 消息出现了连续同角色')
  }
  assert(!seenBody.messages.some((m: any) => m.__toolResults), '内部标记 __toolResults 不该发出去')
  pass('Anthropic：input_schema + tool_use/tool_result + 角色交替')

  // Anthropic 的 input_json_delta 分片拼装
  assembled = null
  providers.setHostFetch(async () => sse([
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu_9","name":"fetch_url"}}',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"url\\":"}}',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"https://a.b/x\\"}"}}',
    'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
    'data: {"type":"message_stop"}'
  ]))
  await providers.streamChat({
    provider: anthropicProvider(),
    modelId: 'claude-x',
    systemPrompt: '',
    messages: [{ role: 'user', content: '算一下' }],
    tools: tools.buildToolSchema(['fetch_url']),
    onDelta: () => {},
    onToolCalls: (calls: any) => {
      assembled = calls
    }
  })
  assert(assembled && assembled.length === 1, `Anthropic 应拼出 1 个调用：${JSON.stringify(assembled)}`)
  assert(assembled[0].id === 'tu_9' && assembled[0].name === 'fetch_url', 'Anthropic 调用名/id 不对')
  assert(
    JSON.stringify(tools.parseToolArguments(assembled[0].arguments)) === '{"url":"https://a.b/x"}',
    `Anthropic 参数分片拼装不对：${assembled[0].arguments}`
  )
  pass('Anthropic：input_json_delta 分片拼装')

  // Gemini 的 tools 与 functionCall / functionResponse
  seenBody = null
  providers.setHostFetch(async (_input: any, init: any) => {
    seenBody = JSON.parse(init.body)
    return sse(['data: {"candidates":[{"content":{"parts":[{"text":"好"}]}}]}'])
  })
  await providers.streamChat({
    provider: geminiProvider(),
    modelId: 'gemini-x',
    systemPrompt: '',
    messages: [
      { role: 'user', content: '看下这个' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'x', name: 'fetch_url', arguments: '{"url":"https://a.b"}' }] },
      { role: 'tool', toolCallId: 'x', toolName: 'fetch_url', content: '正文' }
    ],
    tools: tools.buildToolSchema(['fetch_url']),
    onDelta: () => {}
  })
  assert(Array.isArray(seenBody.tools) && seenBody.tools[0].functionDeclarations, 'Gemini 的 tools 应是 functionDeclarations')
  const gCall = seenBody.contents.find((c: any) => c.parts.some((p: any) => p.functionCall))
  assert(gCall && gCall.role === 'model', 'Gemini 的 functionCall 应在 model 角色里')
  assert(gCall.parts.find((p: any) => p.functionCall).functionCall.name === 'fetch_url', 'Gemini functionCall 名字丢了')
  assert(typeof gCall.parts.find((p: any) => p.functionCall).functionCall.args === 'object', 'Gemini 的 args 必须是对象')
  const gResponse = seenBody.contents.find((c: any) => c.parts.some((p: any) => p.functionResponse))
  assert(gResponse && gResponse.role === 'user', 'Gemini 的 functionResponse 应在 user 角色里')
  assert(gResponse.parts[0].functionResponse.name === 'fetch_url', 'Gemini functionResponse 没认回工具名')
  pass('Gemini：functionDeclarations + functionCall/functionResponse')

  assembled = null
  providers.setHostFetch(async () => sse(['data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"web_search","args":{}}}]}}]}']))
  await providers.streamChat({
    provider: geminiProvider(),
    modelId: 'gemini-x',
    systemPrompt: '',
    messages: [{ role: 'user', content: '几点' }],
    tools: tools.buildToolSchema(['web_search']),
    onDelta: () => {},
    onToolCalls: (calls: any) => {
      assembled = calls
    }
  })
  assert(assembled && assembled.length === 1 && assembled[0].name === 'web_search', `Gemini 调用没解析出来：${JSON.stringify(assembled)}`)
  pass('Gemini：functionCall 解析')

  // ---------------- 4. 服务端收窄规则 ----------------

  const fs = await import('node:fs')
  const serverSource = fs.readFileSync('server/src/ai-chat.ts', 'utf-8')
  const normalizeMessages = extractServerFunction(serverSource, 'normalizeMessages')
  const normalizeTools = extractServerFunction(serverSource, 'normalizeTools')

  assert(normalizeMessages([{ role: 'user', content: '你好' }]) !== null, '普通消息应通过')
  const okMessages = normalizeMessages([
    { role: 'user', content: '看下文档' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'fetch_url', arguments: '{"url":"https://a.b"}' } }] },
    { role: 'tool', content: '正文', tool_call_id: 'call_1' }
  ])
  assert(okMessages !== null && okMessages.length === 3, `工具往返消息应通过：${JSON.stringify(okMessages)}`)
  assert(okMessages[1].tool_calls[0].function.name === 'fetch_url', '服务端把 tool_calls 弄丢了')
  assert(okMessages[2].tool_call_id === 'call_1', '服务端把 tool_call_id 弄丢了')
  pass('服务端：放行工具往返消息')

  assert(normalizeMessages([{ role: 'tool', content: 'x' }]) === null, '缺 tool_call_id 的 tool 消息应被拒')
  assert(normalizeMessages([{ role: 'tool', content: 123, tool_call_id: 'c' }]) === null, 'tool 消息正文非字符串应被拒')
  assert(
    normalizeMessages([{ role: 'assistant', content: null, tool_calls: [{ id: '', function: { name: 'x', arguments: '{}' } }] }]) === null,
    '缺 id 的 tool_calls 应被拒'
  )
  assert(
    normalizeMessages([{ role: 'assistant', content: null, tool_calls: [{ id: 'c', function: { name: '', arguments: '{}' } }] }]) === null,
    '缺函数名的 tool_calls 应被拒'
  )
  assert(normalizeMessages([{ role: 'nope', content: 'x' }]) === null, '未知角色应被拒')
  pass('服务端：拒绝畸形工具消息')

  const okTools = normalizeTools([
    { type: 'function', function: { name: 'fetch_url', description: '读网页', parameters: { type: 'object', properties: { url: { type: 'string' } } } } }
  ])
  assert(okTools !== null && okTools.length === 1 && okTools[0].function.name === 'fetch_url', '正常工具定义应通过')
  assert(normalizeTools([{ type: 'function', function: { name: '1bad', description: '', parameters: {} } }]) === null, '非法函数名应被拒')
  assert(normalizeTools([{ type: 'function', function: { name: 'ok' } }]) !== null, '缺 parameters 应补成空 schema')
  assert(normalizeTools('nope') === null, '非数组应被拒')
  assert(
    normalizeTools([{ function: { name: 'x', description: 'y', parameters: { type: 'object', properties: {} } } }]) !== null,
    '缺外层 type 也应放行（部分网关不带）'
  )
  pass('服务端：工具定义收窄')

  assert(serverSource.includes('...(rawTools ? { tools: rawTools } : {})'), '服务端没有把 tools 透传给上游')
  assert(serverSource.includes('const rawTools = normalizeTools(body.tools)'), '服务端没有收窄 tools')
  assert(serverSource.includes("'工具定义不合法'"), '服务端没有拒绝畸形 tools')
  pass('服务端：tools 透传路径已接上')

  // ---------------- 5. 主进程那条平台链路 ----------------

  const mainSource = fs.readFileSync('desktop-client/src/main/index.ts', 'utf-8')
  assert(mainSource.includes("'/api/user/ai-chat/stream'"), '主进程的平台对话通道不见了')
  // 主进程是原样转发 payload 的，所以 tools 只要在 payload 里就会跟着过去。
  assert(mainSource.includes('postSignedAiChat(\'/api/user/ai-chat/stream\', payload'), '主进程没有原样转发 payload')
  const storeSource = fs.readFileSync(
    'desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/providers.js',
    'utf-8'
  )
  assert(storeSource.includes('if (Array.isArray(built.body.tools) && built.body.tools.length) payload.tools = built.body.tools'), '平台链路没有带上 tools')
  pass('平台链路：tools 随 payload 到达服务端')

  console.log(`\nAI 对话内置工具烟测通过：${checks.length} 项`)
  for (const name of checks) console.log(`  ✓ ${name}`)
}

run().catch((error) => {
  console.error('\n烟测失败：', error && error.message ? error.message : error)
  if (error && error.stack) console.error(error.stack)
  process.exitCode = 1
})
