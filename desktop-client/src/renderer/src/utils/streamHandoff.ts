/**
 * 跨窗口的流交接（渲染层一侧）。
 *
 * 背景：独立插件窗口是一个全新的渲染进程，插件里那份模块级单例、AbortController、解析到一半的
 * SSE 缓冲都带不过去。而真正在跑的流其实归**主进程**所有（平台对话走 ai:chat-*，插件自备密钥的
 * 请求走 network:fetch-*），窗口只是订阅方。所以分离时只要把「订阅权」换个窗口就行：
 *
 *   发起窗口（老）  ── 分离请求里带上 { kind, id } ──▶  主进程记进目标窗口的上下文
 *   目标窗口（新）  ── plugin-stream:attach(id) ────▶  主进程从头重放已推过的分块 + 改推后续增量
 *   发起窗口（老）  ◀── plugin-stream:handoff-committed ── 收手：本窗口不再管这一轮
 *
 * 老窗口的收手必须由主进程来通知，而不是「分离请求返回 true 就收手」：挂流有可能失败
 * （流已结束、缓冲超限、目标窗口正在生成别的回答），那时老窗口得照旧把这轮跑完，
 * 否则用户看到的是「分离一下，回答没了」。
 *
 * 本模块只负责「登记本窗口正在消费哪条流」与「老/新两侧的交接描述传递」，
 * 具体怎么停、怎么接由各自的流实现决定（见 hostNetworkFetch.ts 与 ai-chat/core/providers.js）。
 */

/** 交接描述：挂哪条流，以及 AI 对话认领会话所需的两样东西。 */
export type StreamHandoffDescriptor = {
  kind: 'ai' | 'fetch'
  id: string
  /** 生成所在的会话编码（AI 对话用）。 */
  sessionId?: string
  /** 还没发出去的排队消息（AI 对话用）；不带走等于把用户已提交的内容丢掉。 */
  queue?: unknown[]
}

/** 本窗口当前正在消费的那条流。 */
type ActiveStream = {
  kind: 'ai' | 'fetch'
  id: string
  /** 就地收手：停止本窗口继续消费，但**不**中止主进程那条流（它要交给新窗口）。 */
  detach: () => void
}

let activeStream: ActiveStream | null = null
// 本窗口正在消费的流；同一时刻只有一条（一轮对话只发一次请求）。

let pendingHandoff: StreamHandoffDescriptor | null = null
// 新窗口侧待消费的交接描述，由插件在挂载时武装、在真正起流时消费掉。

const committedListeners = new Set<(id: string) => void>()
// 本窗口那条流被别人接走时的回调。

let removeCommittedListener: (() => void) | null = null
// 主进程交接通知的退订函数。

/**
 * 登记本窗口正在消费的流。
 *
 * 第一次登记时顺手把「交接已完成」的监听挂上：那一刻本窗口这条流已经归别人了，
 * 得停止消费并把这一轮当作已交出去收尾。
 */
export function registerActiveStream(stream: ActiveStream): void {
  activeStream = stream
  if (removeCommittedListener) return
  const bridge = typeof window === 'undefined' ? null : window.toolzen
  // 宿主桥；浏览器预览里没有它，此时交接整条链路都不存在。
  if (!bridge?.onPluginStreamHandoffCommitted) return
  removeCommittedListener = bridge.onPluginStreamHandoffCommitted((payload) => {
    const id = String(payload?.id || '')
    // 被接走的那条流 id。
    if (!id || !activeStream || activeStream.id !== id) return
    const current = activeStream
    activeStream = null
    // 先收手再通知业务侧：回调里会把这轮标记成交接并重置状态，收手本身不该再触发写入。
    current.detach()
    for (const listener of committedListeners) {
      try {
        listener(id)
      } catch (error) {
        console.error('[stream-handoff] 交接回调异常', error)
      }
    }
  })
}

/** 注销本窗口正在消费的流（正常结束 / 失败时调）。 */
export function releaseActiveStream(id: string): void {
  if (activeStream && activeStream.id === id) activeStream = null
}

/** 取当前可交接的流描述；本窗口没有在跑的流时返回 null。 */
export function peekHandoff(): { kind: 'ai' | 'fetch'; id: string } | null {
  if (!activeStream) return null
  return { kind: activeStream.kind, id: activeStream.id }
}

/** 订阅「本窗口那条流被别的窗口接走了」。 */
export function onStreamHandoffCommitted(listener: (id: string) => void): () => void {
  committedListeners.add(listener)
  return () => committedListeners.delete(listener)
}

/** 新窗口侧：把窗口上下文（或运行时事件）里的交接描述记下来，等起流时消费。 */
export function armPendingHandoff(descriptor: unknown): boolean {
  const value = descriptor as StreamHandoffDescriptor | null | undefined
  if (!value || (value.kind !== 'ai' && value.kind !== 'fetch') || !value.id) return false
  pendingHandoff = { ...value, id: String(value.id) }
  return true
}

/**
 * 消费待接续的交接描述。
 *
 * 只认种类相同的那一份：平台对话与代发请求是两条不同的链路，互相之间不能顶替。
 * 无论成不成，消费一次就清掉——一份描述只对应新窗口起来后的那一次请求，
 * 留着它只会让后面某次无关的请求莫名其妙地挂到别人的流上。
 */
export function consumePendingHandoff(kind: 'ai' | 'fetch'): StreamHandoffDescriptor | null {
  const current = pendingHandoff
  pendingHandoff = null
  if (!current || current.kind !== kind) return null
  return current
}

/** 丢掉待接续的交接描述（插件决定不接续时调）。 */
export function clearPendingHandoff(): void {
  pendingHandoff = null
}

/** 构造一个「这一轮已经交给别的窗口」的哨兵异常。 */
export function createHandoffError(): Error {
  const error = new Error('这一轮回答已经交给独立窗口')
  error.name = 'HandoffError'
  return error
}

/** 判断异常是不是上面那个哨兵。 */
export function isHandoffError(error: unknown): boolean {
  return Boolean(error && (error as { name?: string }).name === 'HandoffError')
}
