/**
 * 会话重置持有登记表（渲染层）。
 *
 * 为什么渲染层也要有一份：主进程那侧的持有只决定「窗口显示前要不要等渲染层重置」，
 * 而**真正把插件页卸载掉**的是渲染层自己的隐藏定时器（App.vue 的 handleWindowHidden →
 * resetSessionWhileHidden）。两边都要认这份持有，否则插件页照样会被卸载，持有形同虚设。
 *
 * 以「持有者令牌」而不是布尔量记账：同一个插件反复 hold / release 不会互相抵消，
 * 多个插件同时持有也能各release各的。
 */
const holders = new Set<symbol>()

/** 登记一个持有者；同一个令牌重复登记是幂等的。 */
export function acquireSessionHold(token: symbol): void {
  holders.add(token)
}

/** 注销一个持有者；没登记过也无所谓。 */
export function releaseSessionHold(token: symbol): void {
  holders.delete(token)
}

/** 当前是否有插件要求「窗口隐藏后不要做会话重置」。 */
export function isSessionHoldActive(): boolean {
  return holders.size > 0
}

/** 当前持有者数量（烟测与排障用）。 */
export function sessionHoldCount(): number {
  return holders.size
}
