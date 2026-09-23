/**
 * 宿主代发的网络请求（宿主能力 `network:fetch`）。
 *
 * 插件跑在客户端渲染进程的 JS 上下文里（没有 webview / iframe），所以插件里的浏览器 `fetch`
 * 受同源策略约束：目标服务不返回 CORS 头就直接失败（报「Failed to fetch」）。自建网关、
 * 中转站这类服务大多如此。这里把请求交给主进程发出——主进程没有同源策略这层限制，
 * 响应体再逐块推回渲染层，因此流式对话（SSE）的逐字输出与直连时完全一样。
 *
 * 单独成模块是为了让两种插件共用同一份实现：
 * - 远程 / 本地插件经 `api.network.fetch`（见 utils/pluginApi.ts）拿到它；
 * - 内置插件只拿到 `window.toolzen` 这层原始桥接，没有 api.network，于是自己建一个。
 */

import { consumePendingHandoff, registerActiveStream, releaseActiveStream } from './streamHandoff'

/** 桥接能力的可选形态：浏览器预览里这些方法不存在。 */
type HostNetworkBridge = {
  networkFetchStart?: (payload: PluginNetworkFetchPayload) => Promise<PluginNetworkFetchStart>
  networkFetchAbort?: (id: string) => Promise<boolean>
  onNetworkFetchChunk?: (callback: (payload: { id: string; chunk: Uint8Array }) => void) => () => void
  onNetworkFetchEnd?: (callback: (payload: { id: string }) => void) => () => void
  onNetworkFetchError?: (callback: (payload: { id: string; code: string; message: string }) => void) => () => void
  /** 挂回一条正在跑的流（分离独立窗口时用）。 */
  attachPluginStream?: (payload: { id: string }) => Promise<{ ok: boolean; reason?: string; meta?: { status: number; statusText: string; headers: [string, string][] } | null }>
}

/** 取当前窗口上的桥接对象。 */
function bridge(): HostNetworkBridge | null {
  return typeof window === 'undefined' ? null : (window.toolzen as unknown as HostNetworkBridge | null)
}

/**
 * 造一个与浏览器 `fetch` 同名同形的实现：请求由主进程代发，返回真正的 `Response`。
 *
 * @param isAllowed 是否放行。远程插件传「有没有声明 network:fetch」，内置插件是官方随包发的，直接放行。
 */
export function createHostNetworkFetch(isAllowed: () => boolean): (input: string | Request, init?: RequestInit) => Promise<Response> {
  return async (input, init = {}) => {
    const host = bridge()
    // 桥接方法一个都不能少：浏览器预览里这一整套都不存在。
    if (!isAllowed() || !host?.networkFetchStart || !host.networkFetchAbort || !host.onNetworkFetchChunk || !host.onNetworkFetchEnd || !host.onNetworkFetchError) {
      // 没声明权限就按 fetch 的约定抛：插件把它当网络失败显示，而不是拿到一个假的 200。
      throw new TypeError('当前插件没有声明 network:fetch，宿主拒绝代发请求')
    }
    // 收成局部常量：下面的回调是稍后才跑的，那时 TS 已经不再记得 host 上的收窄结果。
    const startFetch = host.networkFetchStart
    const abortFetch = host.networkFetchAbort
    const onChunk = host.onNetworkFetchChunk
    const onEnd = host.onNetworkFetchEnd
    const onError = host.onNetworkFetchError
    const request = typeof input === 'string' ? null : input
    // 目标地址。
    const url = String(typeof input === 'string' ? input : request?.url || '')
    if (!url) throw new TypeError('fetch 需要一个请求地址')
    const method = String(init.method || request?.method || 'GET').toUpperCase()
    // 请求头：init 优先，其次是 Request 自带的那份。
    const headers: Array<[string, string]> = []
    const rawHeaders: unknown = init.headers || (request ? request.headers : undefined)
    // 三分支都必须带大括号：写成不带大括号的 if-else 链时，最后一个 else if 会绑定到内层 if 上，
    // 于是传「普通对象」（插件最常用的写法）时一个分支都不执行，请求头静默变成空数组——
    // 请求裸奔出去，上游只回 missing or invalid API key，极难定位（真踩过）。
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, name) => headers.push([name, value]))
    } else if (Array.isArray(rawHeaders)) {
      for (const entry of rawHeaders) {
        if (Array.isArray(entry) && entry.length >= 2) headers.push([String(entry[0]), String(entry[1])])
      }
    } else if (rawHeaders && typeof rawHeaders === 'object') {
      for (const [name, value] of Object.entries(rawHeaders as unknown as Record<string, unknown>)) headers.push([name, String(value)])
    }
    // 请求体：宿主只代发字符串，怎么序列化由插件决定（不猜 FormData / Blob 的意图）。
    if (init.body != null && typeof init.body !== 'string') throw new TypeError('api.network.fetch 的 body 只支持字符串，请先自行序列化')

    /*
     * 订阅必须早于「起流」那一步，而且要在知道 id 之前就挂上。
     *
     * 分离过来的窗口是**挂回**一条已经在跑的流：主进程在 attach 返回之前就把这条流已经推过的
     * 分块整段重放回来了，等拿到 id 再去挂监听，重放的那一段早就过去了——新窗口会只看到后半句。
     * 所以这里用 activeId 做「先挂监听、后认领」：分块先到就落进 backlog，流建好之后再倒进去。
     */
    let activeId = ''
    // 本窗口正在消费的流 id；挂回时在 attach 之前就填好，普通请求等 startFetch 回来再填。
    const backlog: Uint8Array[] = []
    // 流还没建好之前先到的分块。
    let settledState: 'open' | 'ended' | 'failed' = 'open'
    // 流自身的终态；建流之前就到了也要记下来，建好之后立刻收尾。
    let failure: { code: string; message: string } | null = null
    let sink: { chunk: (data: Uint8Array) => void; end: () => void; fail: (code: string, message: string) => void } | null = null
    // 流建好之后的写入端。
    const disposers: Array<() => void> = []
    let closed = false
    /** 退订三个事件，别让流结束后还挂着监听。 */
    const dispose = (): void => {
      while (disposers.length) {
        const off = disposers.pop()
        try {
          off?.()
        } catch {
          /* 退订失败不影响结果 */
        }
      }
    }
    disposers.push(onChunk((payload) => {
      if (!activeId || payload.id !== activeId || settledState !== 'open') return
      const data = payload.chunk instanceof Uint8Array ? payload.chunk : new Uint8Array(payload.chunk)
      if (sink) sink.chunk(data)
      else backlog.push(data)
    }))
    disposers.push(onEnd((payload) => {
      if (!activeId || payload.id !== activeId || settledState !== 'open') return
      settledState = 'ended'
      if (sink) sink.end()
    }))
    disposers.push(onError((payload) => {
      if (!activeId || payload.id !== activeId || settledState !== 'open') return
      settledState = 'failed'
      failure = { code: payload.code, message: payload.message }
      if (sink) sink.fail(payload.code, payload.message)
    }))

    // 分离过来的窗口：这条请求其实是「接着原来那条流往下读」，不再向服务商发第二次。
    const handoff = consumePendingHandoff('fetch')
    let meta: { status: number; statusText: string; headers: [string, string][] } | null = null
    if (handoff && typeof host.attachPluginStream === 'function') {
      activeId = handoff.id
      try {
        const attached = await host.attachPluginStream({ id: handoff.id })
        if (attached?.ok === true) meta = attached.meta || null
        else activeId = ''
      } catch {
        activeId = ''
      }
      // 挂不上（流已经结束 / 缓冲超限）就退回普通请求：宁可多发一次，也不能让用户对着半句话。
    }
    if (!activeId) {
      const started = await startFetch({ url, method, headers, body: typeof init.body === 'string' ? init.body : '' })
      if (!started || started.ok !== true) {
        dispose()
        const startFailure = new TypeError(started?.message || '网络请求失败')
        // 主进程给的错误码，插件按需判断（例如 ENOTFOUND / ETIMEDOUT）。
        ;(startFailure as { code?: string }).code = started?.code || 'EIO'
        throw startFailure
      }
      // 本次请求 id，用来把推来的分块认回这条流。
      activeId = started.id
      meta = { status: started.status, statusText: started.statusText, headers: started.headers }
    }
    // 认领之后 id 不再变，收成局部常量给下面用。
    const id = activeId
    const resolved = meta || { status: 200, statusText: '', headers: [] as [string, string][] }

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        /** 正常收尾。 */
        const finish = (): void => {
          if (closed) return
          closed = true
          dispose()
          releaseActiveStream(id)
          try {
            controller.close()
          } catch {
            /* 已经关掉了 */
          }
        }
        /** 出错收尾：中断给 AbortError，其余给带 code 的 TypeError。 */
        const failStream = (code: string, message: string): void => {
          if (closed) return
          closed = true
          dispose()
          releaseActiveStream(id)
          try {
            if (code === 'ABORT_ERR') controller.error(new DOMException(message || '请求已中断', 'AbortError'))
            else controller.error(Object.assign(new TypeError(message || '读取响应失败'), { code }))
          } catch {
            /* 已经关掉了 */
          }
        }
        sink = {
          chunk: (data) => {
            try {
              controller.enqueue(data)
            } catch {
              /* 已经关掉了 */
            }
          },
          end: finish,
          fail: failStream
        }
        // 建流之前先到的分块（挂回时的重放）现在补进去。
        while (backlog.length) {
          const item = backlog.shift()
          if (item) sink.chunk(item)
        }
        if (settledState === 'ended') finish()
        else if (settledState === 'failed' && failure) failStream(failure.code, failure.message)
        // 登记给交接用：分离时老窗口靠它把「正在读哪条流」交出去，并就地收手而不中止上游。
        registerActiveStream({
          kind: 'fetch',
          id,
          detach: () => {
            // 只关本窗口这一侧：主进程那条流要继续跑给新窗口。
            if (sink) sink.end()
          }
        })
        // 调用方的 signal：中断时通知主进程掐掉上游，同时让这条流以 AbortError 结束。
        const signal = init.signal
        if (signal) {
          if (signal.aborted) {
            void abortFetch(id)
            failStream('ABORT_ERR', '请求已中断')
            return
          }
          signal.addEventListener('abort', () => {
            void abortFetch(id)
            failStream('ABORT_ERR', '请求已中断')
          }, { once: true })
        }
      },
      cancel: () => {
        dispose()
        releaseActiveStream(id)
        void abortFetch(id)
      }
    })
    const status = Number(resolved.status) || 200
    // statusText 只允许 ISO-8859-1：上游给了别的字符就丢掉，否则 Response 构造会抛。
    const statusText = String(resolved.statusText || '').replace(/[^\t\x20-\x7e\x80-\xff]/g, '')
    // 响应头与状态立刻可用，body 随后由主进程推来。
    const responseInit: ResponseInit = { status, statusText, headers: new Headers(resolved.headers) }
    // 204 / 205 / 304 不允许有响应体，Response 构造会直接抛。
    if (status === 204 || status === 205 || status === 304) return new Response(null, responseInit)
    return new Response(stream, responseInit)
  }
}
