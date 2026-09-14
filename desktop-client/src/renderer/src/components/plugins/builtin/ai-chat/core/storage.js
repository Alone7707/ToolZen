// 持久化适配:优先宿主 api.db(JSON,插件隔离),其次 dbStorage(localStorage 语义),浏览器预览退 localStorage。
//
// api.db 的 put/get 为同步调用。此处统一为同步接口。

const KEYS = {
  settings: 'chat_settings_v1',
  sessions: 'chat_sessions_v1',
  active: 'chat_active_v1',
  draft: 'chat_draft_v1'
}

export { KEYS }

let _api = null
// 'db' | 'dbstr' | 'local' | 'none'
let _backend = 'none'

/** 记录宿主 api 并选定后端。没有 api(如浏览器预览)时用 localStorage。 */
export function initStorage(api) {
  _api = api || null
  if (api && api.db && typeof api.db.put === 'function') {
    _backend = 'db'
  } else if (api && api.dbStorage && typeof api.dbStorage.setItem === 'function') {
    _backend = 'dbstr'
  } else if (typeof localStorage !== 'undefined') {
    _backend = 'local'
  } else {
    _backend = 'none'
  }
}

function readRaw(key) {
  try {
    if (_backend === 'db') return _api.db.get(key)
    let raw = null
    if (_backend === 'dbstr') raw = _api.dbStorage.getItem(key)
    else if (_backend === 'local') raw = localStorage.getItem(key)
    if (raw == null) return null
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  } catch {
    return null
  }
}

function writeRaw(key, value) {
  try {
    if (_backend === 'db') return Boolean(_api.db.put(key, value))
    const raw = JSON.stringify(value)
    if (_backend === 'dbstr') {
      _api.dbStorage.setItem(key, raw)
      return true
    }
    if (_backend === 'local') {
      localStorage.setItem(key, raw)
      return true
    }
  } catch {
    /* 忽略写失败 */
  }
  return false
}

function deleteRaw(key) {
  try {
    if (_backend === 'db') return Boolean(_api.db.remove(key))
    if (_backend === 'dbstr') {
      _api.dbStorage.removeItem(key)
      return true
    }
    if (_backend === 'local') {
      localStorage.removeItem(key)
      return true
    }
  } catch {
    /* 忽略 */
  }
  return false
}

/** 读取一个 JSON 值;缺失或损坏返回 fallback。 */
export function loadValue(key, fallback) {
  const v = readRaw(key)
  return v === null || v === undefined ? fallback : v
}

/** 写入一个 JSON 值。 */
export function saveValue(key, value) {
  return writeRaw(key, value)
}

/** 删除一个键。 */
export function removeValue(key) {
  return deleteRaw(key)
}
