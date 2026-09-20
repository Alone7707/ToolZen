/**
 * 插件网络能力的渲染层烟测：不启动 Electron，只把 pluginApi 的 api.network.fetch 直接跑起来。
 *
 * 主进程那半边（net.request 代发、分块推送、中断）由桌面烟测的 runPluginNetworkFetchSmoke 负责；
 * 这一份管的是插件真正摸到的那层：权限门、返回的是不是「真的 Response」、流式推送与中断
 * 是不是按 fetch 的约定表现（AbortError / 带 code 的 TypeError）。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。
const calls: string[] = []
// 交给主进程的每一次调用，参数按 JSON 记下来。
let startResult: unknown = { ok: true, id: 'r1', status: 200, statusText: 'OK', headers: [] }
// 主进程对下一次 networkFetchStart 的回答。

// 事件订阅者（模拟主进程推来的分块 / 结束 / 失败）。
const chunkListeners: Array<(payload: { id: string; chunk: Uint8Array }) => void> = []
const endListeners: Array<(payload: { id: string }) => void> = []
const errorListeners: Array<(payload: { id: string; code: string; message: string }) => void> = []

/** 订阅一个事件源，返回退订函数。 */
function subscribe<T>(list: T[], callback: T): () => void {
  list.push(callback)
  return () => {
    const index = list.indexOf(callback)
    if (index >= 0) list.splice(index, 1)
  }
}

/** 让一个事件发生。 */
function emit<T>(list: T[], payload: T): void {
  for (const callback of [...list]) callback(payload)
}

const bridge = {
  networkFetchStart: async (payload: unknown) => {
    calls.push(`networkFetchStart:${JSON.stringify(payload)}`)
    return startResult
  },
  networkFetchAbort: async (id: unknown) => {
    calls.push(`networkFetchAbort:${String(id)}`)
    return true
  },
  onNetworkFetchChunk: (callback: (payload: { id: string; chunk: Uint8Array }) => void) => subscribe(chunkListeners, callback),
  onNetworkFetchEnd: (callback: (payload: { id: string }) => void) => subscribe(endListeners, callback),
  onNetworkFetchError: (callback: (payload: { id: string; code: string; message: string }) => void) => subscribe(errorListeners, callback)
}

;(globalThis as unknown as { window: unknown }).window = {
  toolzen: bridge,
  matchMedia: () => ({ matches: false }),
  dispatchEvent: () => true
}
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined
}

/** 把一段文本当成分块推给渲染层（按 UTF-8 字节）。 */
function pushText(id: string, text: string): void {
  emit(chunkListeners, { id, chunk: new TextEncoder().encode(text) })
}

/** 等一小会儿，让微任务把事件消费掉。 */
async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function run(): Promise<void> {
  const { createPluginApiContext } = await import('../desktop-client/src/renderer/src/utils/pluginApi.ts')

  /** 建一个带指定权限的插件 api。 */
  function makeApi(permissions: string[]) {
    return createPluginApiContext({
      pluginCode: 'network_smoke',
      pluginName: '网络烟测',
      permissions,
      getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
    }).api
  }

  // ---- 1. 没声明 network:fetch：按 fetch 的约定抛错，一次都不许打扰主进程 ----
  {
    calls.length = 0
    const bare = makeApi([])
    let failure: unknown = null
    try {
      await bare.network.fetch('https://example.com/v1/models')
    } catch (error) {
      failure = error
    }
    assert(failure instanceof TypeError, `没声明权限时应当抛 TypeError：${String(failure)}`)
    assert(String((failure as Error).message).includes('network:fetch'), `错误里应当点明缺哪个权限：${(failure as Error).message}`)
    assert(calls.length === 0, `没声明权限时不该调用主进程：${JSON.stringify(calls)}`)
    checks.push('未声明 network:fetch 时按 fetch 约定抛错，主进程一次都没被打扰')
  }

  // ---- 2. body 只认字符串：别的类型明确拒绝，而不是猜插件意图 ----
  {
    calls.length = 0
    const api = makeApi(['network:fetch'])
    let failure: unknown = null
    try {
      await api.network.fetch('https://example.com/v1/chat/completions', { method: 'POST', body: new FormData() })
    } catch (error) {
      failure = error
    }
    assert(failure instanceof TypeError && String((failure as Error).message).includes('字符串'), `非字符串 body 应当被拒：${String(failure)}`)
    assert(calls.length === 0, `被拒时不该打扰主进程：${JSON.stringify(calls)}`)
    checks.push('body 只支持字符串，非字符串直接拒绝（不猜 FormData / Blob 的意图）')
  }

  // ---- 3. 请求如实转发：方法 / 头（成对，不丢同名头）/ 体 ----
  {
    calls.length = 0
    startResult = { ok: true, id: 'r3', status: 200, statusText: 'OK', headers: [['content-type', 'application/json']] }
    const api = makeApi(['network:fetch'])
    const response = await api.network.fetch('https://example.com/v1/chat/completions', {
      method: 'POST',
      headers: [['Authorization', 'Bearer test'], ['X-Trace', 'a']],
      body: '{"a":1}'
    })
    assert(
      calls[0] === 'networkFetchStart:' + JSON.stringify({ url: 'https://example.com/v1/chat/completions', method: 'POST', headers: [['Authorization', 'Bearer test'], ['X-Trace', 'a']], body: '{"a":1}' }),
      `请求应当原样转给主进程：${calls[0]}`
    )
    assert(response.status === 200 && response.ok === true, `状态与 ok 应当来自主进程：${response.status}`)
    checks.push('方法 / 请求头（成对传，不丢同名头）/ 请求体原样转给主进程')

    // 3.1 headers 传「普通对象」——这是插件最常用的写法（AI 对话插件就是），必须一样能转过去。
    //     这里曾经因为 if-else 链没写大括号而让对象分支挂到内层 if 上，导致头静默变成空数组。
    calls.length = 0
    startResult = { ok: true, id: 'r3b', status: 200, statusText: 'OK', headers: [] }
    await api.network.fetch('https://example.com/v1/models', { method: 'GET', headers: { Authorization: 'Bearer object-form' } })
    assert(
      calls[0] === 'networkFetchStart:' + JSON.stringify({ url: 'https://example.com/v1/models', method: 'GET', headers: [['Authorization', 'Bearer object-form']], body: '' }),
      `对象形式的 headers 必须照样转成成对数组（丢了就会变成裸请求）：${calls[0]}`
    )
    checks.push('headers 传普通对象（插件最常用的写法）照样转成成对数组，不会静默丢头')
  }

  // ---- 4. 流式响应：跨 chunk 的中文字节边界不裂，text() 拿到完整正文 ----
  {
    startResult = { ok: true, id: 'r4', status: 200, statusText: 'OK', headers: [['content-type', 'text/event-stream'], ['x-smoke', 'yes']] }
    const api = makeApi(['network:fetch'])
    const response = await api.network.fetch('https://example.com/v1/chat/completions', { method: 'POST', body: '{}' })
    // 「好」的三个字节被拆到两个分块里，解码器要能自己接住。
    const bytes = new TextEncoder().encode('data: 好\n\n')
    emit(chunkListeners, { id: 'r4', chunk: bytes.slice(0, 7) })
    emit(chunkListeners, { id: 'r4', chunk: bytes.slice(7) })
    emit(endListeners, { id: 'r4' })
    const text = await response.text()
    assert(text === 'data: 好\n\n', `跨 chunk 的中文应当完整拼回来：${JSON.stringify(text)}`)
    assert(response.headers.get('x-smoke') === 'yes', `响应头应当可用：${response.headers.get('x-smoke')}`)
    checks.push('返回的是真 Response：状态 / 响应头可用，跨 chunk 的中文能拼回完整正文')
  }

  // ---- 5. body 流：分块是边收边给，不是攒完一次性给 ----
  {
    startResult = { ok: true, id: 'r5', status: 200, statusText: 'OK', headers: [] }
    const api = makeApi(['network:fetch'])
    const response = await api.network.fetch('https://example.com/sse', { method: 'GET' })
    assert(response.body !== null, '应当有可读的响应体流')
    const reader = response.body.getReader()
    pushText('r5', 'data: 一\n\n')
    await tick()
    // 第一块应当在流结束之前就能读到。
    const first = await reader.read()
    assert(first.done !== true && new TextDecoder().decode(first.value) === 'data: 一\n\n', `第一块应当先到：${JSON.stringify(first)}`)
    pushText('r5', 'data: 二\n\n')
    emit(endListeners, { id: 'r5' })
    await tick()
    const second = await reader.read()
    assert(second.done !== true && new TextDecoder().decode(second.value) === 'data: 二\n\n', `第二块应当随后到：${JSON.stringify(second)}`)
    const finished = await reader.read()
    assert(finished.done === true, `主进程说结束之后流应当收尾：${JSON.stringify(finished)}`)
    checks.push('body 是真正的流：分块边收边读，结束事件到位后收尾')
  }

  // ---- 6. 非 2xx：按 fetch 的约定如实反映状态码与正文 ----
  {
    startResult = { ok: true, id: 'r6', status: 401, statusText: 'Unauthorized', headers: [['content-type', 'application/json']] }
    const api = makeApi(['network:fetch'])
    const response = await api.network.fetch('https://example.com/v1/models', { method: 'GET' })
    pushText('r6', '{"error":"invalid api key"}')
    emit(endListeners, { id: 'r6' })
    const text = await response.text()
    assert(response.ok === false && response.status === 401, `401 应当如实返回：${response.status}`)
    assert(text.includes('invalid api key'), `错误正文应当能读到：${text}`)
    checks.push('非 2xx 如实返回状态与正文（插件照 resp.ok / resp.status 判断即可）')
  }

  // ---- 7. 主进程直接失败：错误码透传，插件能分辨 DNS / 超时这类原因 ----
  {
    startResult = { ok: false, code: 'ENOTFOUND', message: 'net::ERR_NAME_NOT_RESOLVED' }
    const api = makeApi(['network:fetch'])
    let failure: TypeError | null = null
    try {
      await api.network.fetch('https://nothing.example/')
    } catch (error) {
      failure = error as TypeError
    }
    assert(failure instanceof TypeError, `主进程失败时应当抛 TypeError：${String(failure)}`)
    assert((failure as unknown as { code?: string }).code === 'ENOTFOUND', `错误码应当透传：${JSON.stringify(failure)}`)
    checks.push('主进程直接失败时抛带 code 的 TypeError（ENOTFOUND / ETIMEDOUT 这类可判断）')
  }

  // ---- 8. 中断：AbortError + 通知主进程掐掉上游 ----
  {
    calls.length = 0
    startResult = { ok: true, id: 'r8', status: 200, statusText: 'OK', headers: [] }
    const api = makeApi(['network:fetch'])
    const controller = new AbortController()
    const response = await api.network.fetch('https://example.com/v1/chat/completions', { method: 'POST', body: '{}', signal: controller.signal })
    const reader = response.body!.getReader()
    pushText('r8', 'data: 开始\n\n')
    await tick()
    await reader.read()
    controller.abort()
    await tick()
    let failure: unknown = null
    try {
      await reader.read()
    } catch (error) {
      failure = error
    }
    assert(failure instanceof Error && failure.name === 'AbortError', `中断应当以 AbortError 收尾：${String(failure)}`)
    assert(calls.some((call) => call === 'networkFetchAbort:r8'), `中断应当通知主进程：${JSON.stringify(calls)}`)
    checks.push('中断以 AbortError 收尾，并通知主进程掐掉上游（用户点停止不会一直转圈）')
  }

  // ---- 9. 204 这类没有正文的响应：不能因为「空 body」在构造 Response 时炸掉 ----
  {
    startResult = { ok: true, id: 'r9', status: 204, statusText: 'No Content', headers: [] }
    const api = makeApi(['network:fetch'])
    const response = await api.network.fetch('https://example.com/v1/empty', { method: 'GET' })
    assert(response.status === 204 && response.body === null, `204 应当是空 body：${JSON.stringify({ status: response.status, hasBody: response.body !== null })}`)
    checks.push('204 / 205 / 304 这类无正文响应不会在构造 Response 时抛错')
  }

  // ---- 10. 插件侧接线：AI 对话插件注入宿主实现后确实走宿主，没注入时退回浏览器 fetch ----
  {
    const providers = await import('../desktop-client/src/renderer/src/components/plugins/builtin/ai-chat/core/providers.js')
    // 插件（内置那份）用到的服务商配置。
    const provider = { kind: 'openai', baseUrl: 'https://gateway.example/v1', apiKey: 'sk-smoke' }
    const seen: string[] = []
    // 记下宿主实现收到的 init.headers：插件用普通对象传 headers，这一步必须把鉴权头带过来
    // （对象 → [名, 值] 成对数组的转换在 createHostNetworkFetch 里做，由上面第 3 项覆盖）。
    const seenHeaders: unknown[] = []
    providers.setHostFetch(async (url: string, init?: { headers?: unknown }) => {
      seen.push(String(url))
      seenHeaders.push(JSON.parse(JSON.stringify(init?.headers ?? null)))
      return new Response(JSON.stringify({ data: [{ id: 'smoke-model', name: 'Smoke' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const models = await providers.listProviderModels(provider)
    assert(seen.length === 1 && seen[0].endsWith('/models') && seen[0].includes('gateway.example'), `注入宿主实现后模型列表请求应当走宿主：${JSON.stringify(seen)}`)
    assert(
      JSON.stringify(seenHeaders[0]) === JSON.stringify({ Authorization: 'Bearer sk-smoke' }),
      `插件传的 Authorization 必须原样到达宿主（否则网关会报缺密钥）：${JSON.stringify(seenHeaders[0])}`
    )
    assert(Array.isArray(models) && models.length === 1 && models[0].id === 'smoke-model', `模型列表应当能解析出来：${JSON.stringify(models)}`)
    checks.push('AI 对话插件注入宿主实现后，请求确实走宿主，且对象形式的 Authorization 原样到达')

    // 浏览器直开预览 / 旧宿主没有这个能力：注入被清掉后必须退回浏览器 fetch，行为与改动前一致。
    const browserSeen: string[] = []
    const originalFetch = globalThis.fetch
    ;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
      browserSeen.push(String(url))
      return new Response(JSON.stringify({ data: [{ id: 'browser-model', name: 'Browser' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    providers.setHostFetch(null)
    await providers.listProviderModels(provider)
    ;(globalThis as unknown as { fetch: unknown }).fetch = originalFetch
    assert(browserSeen.length === 1 && browserSeen[0].endsWith('/models'), `没有宿主实现时应当退回浏览器 fetch：${JSON.stringify(browserSeen)}`)
    checks.push('没有宿主实现时（浏览器直开预览 / 旧宿主）自动退回浏览器 fetch，行为与改动前一致')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin network api: 渲染层验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
