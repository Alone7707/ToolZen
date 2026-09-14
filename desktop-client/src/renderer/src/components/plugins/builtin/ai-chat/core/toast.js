// 宿主级轻提示:优先调用宿主 api.toast(在插件所在窗口内显示),api 缺失时
// (浏览器预览)退化为页内小浮层。
//
// 由 store.init() 注入宿主 api,避免本模块反过来依赖 store(循环引用)。

let hostApi = null

/** 注入宿主 api(仅需其中的 toast 方法)。 */
export function setToastApi(api) {
  hostApi = api || null
}

let fallbackEl = null
let fallbackTimer = null

function showFallback(message, durationMs) {
  try {
    if (!fallbackEl) {
      fallbackEl = document.createElement('div')
      fallbackEl.style.cssText =
        'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;' +
        'background:rgba(24,28,34,.94);color:#fff;padding:7px 16px;border-radius:999px;' +
        'font:13px/1.5 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
        'box-shadow:0 8px 24px rgba(0,0,0,.22);max-width:82%;text-align:center;pointer-events:none;'
      document.body.appendChild(fallbackEl)
    }
    fallbackEl.textContent = String(message)
    fallbackEl.style.opacity = '1'
    if (fallbackTimer) clearTimeout(fallbackTimer)
    fallbackTimer = setTimeout(() => {
      fallbackEl.style.transition = 'opacity .2s'
      fallbackEl.style.opacity = '0'
    }, durationMs || 3000)
  } catch {
    /* 兜底失败忽略 */
  }
}

/** 在宿主窗口显示一条短提示。 */
export function toast(message, durationMs = 3000) {
  const api = hostApi
  if (api && typeof api.toast === 'function') {
    try {
      api.toast(String(message), durationMs)
      return
    } catch {
      /* 落入兜底 */
    }
  }
  showFallback(String(message), durationMs)
}
