import { ref, type Ref } from 'vue'

type AsyncActionOptions = {
  /** 本次执行结束后的冷却时间（毫秒），用于吞掉按钮连点。 */
  cooldownMs?: number
}

type AsyncAction<T extends unknown[]> = {
  /** 是否正在执行，用于按钮 loading 与禁用。 */
  pending: Ref<boolean>
  /** 带防抖与并发保护的触发入口。 */
  run: (...args: T) => Promise<void>
}

/** 默认连点冷却时间。 */
const DEFAULT_COOLDOWN_MS = 320

/**
 * 包装异步操作：执行期间置 loading，并拦截重复触发（执行中 + 结束后短时间冷却）。
 */
export function useAsyncAction<T extends unknown[]>(
  handler: (...args: T) => Promise<void> | void,
  options: AsyncActionOptions = {}
): AsyncAction<T> {
  const pending = ref(false)
  // 当前是否有一次执行未结束。
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS
  // 结束后的冷却时长。
  let lastFinishedAt = 0
  // 上次执行结束时间戳。

  /**
   * 触发一次执行；执行中或处于冷却期内直接忽略。
   */
  async function run(...args: T): Promise<void> {
    if (pending.value) return
    if (cooldownMs > 0 && Date.now() - lastFinishedAt < cooldownMs) return
    pending.value = true
    try {
      await handler(...args)
    } finally {
      lastFinishedAt = Date.now()
      pending.value = false
    }
  }

  return { pending, run }
}
