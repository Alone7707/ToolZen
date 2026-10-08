import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'

/**
 * 本地调试插件的静态托管服务。
 *
 * 插件是 ESM 模块，宿主用 import() 动态加载，而 import() 在打包后的 file:// 页面里
 * 加载本地磁盘路径会被拦下（同源策略把 file:// 视作不透明来源）。所以这里在
 * 127.0.0.1 上开一个只读静态服务，把开发者选中的目录按 /<code>/<包内路径> 暴露成
 * http 入口——URL 一到手，RemotePluginHost 那条现成的加载链路就能原样复用，
 * 不必为调试再写一套加载器。
 *
 * 独立成模块而不是塞进 main：这里没有一行依赖 Electron，拆出来才能被冒烟脚本
 * 直接拉起来验证路径穿越是否真的被挡住——那是这段代码唯一的安全边界。
 */

const MIME_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
}
// 托管文件的 MIME 映射。.js 必须是 text/javascript，否则浏览器拒绝把它当 ESM 执行。

const pluginRoots = new Map<string, string>()
// 已登记的调试插件：编码 → 插件根目录。请求只能落在这张表里的目录内。
let server: Server | null = null
// 当前静态服务实例，null 表示尚未启动。
let serverPort = 0
// 当前监听端口，0 表示未就绪。
let serverStartPromise: Promise<number> | null = null
// 正在进行的启动任务；并发调用共享它，避免创建多个无法回收的监听器。

/** 用登记表整体替换当前托管的插件目录。 */
export function setDevPluginRoots(roots: Iterable<[string, string]>): void {
  pluginRoots.clear()
  for (const [code, directory] of roots) pluginRoots.set(code, directory)
}

/** 取消托管某个插件目录。 */
export function removeDevPluginRoot(code: string): void {
  pluginRoots.delete(code)
}

/** 当前监听端口，0 表示服务尚未启动。 */
export function getDevPluginServerPort(): number {
  return serverPort
}

/**
 * 解析调试插件请求路径，越界或未登记时返回 null。
 *
 * 导出是为了能被单独测试：这是整个模块唯一的安全边界，一个写错的前缀比对就等于
 * 把开发者整块磁盘暴露给了任何能访问这个端口的进程。
 */
export function resolveDevPluginFile(requestPath: string): string | null {
  const rawPath = String(requestPath || '').split('?')[0]
  // 去掉查询串的原始路径。
  let decodedPath: string
  // 解码后的路径。
  try {
    decodedPath = decodeURIComponent(rawPath)
  } catch {
    // %ZZ 这类坏编码解不开；与其猜使用者的意图，不如直接拒掉。
    return null
  }

  const segments = decodedPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment && segment !== '.')
  // 请求路径片段。
  const code = segments.shift()
  // 目标插件编码。
  if (!code) return null
  const root = pluginRoots.get(code)
  // 该插件的根目录。
  if (!root) return null
  // '..' 在这里直接拒绝而不是靠后面的前缀比对兜底：少一层依赖就少一处能写错的地方。
  if (segments.some((segment) => segment === '..')) return null

  const normalizedRoot = resolve(root)
  // 规范化后的根目录。
  const normalizedFile = resolve(join(root, ...segments))
  // 规范化后的目标文件。
  // 前缀比对时补上分隔符，否则 /plugins/foo-evil 会被判成 /plugins/foo 的子路径。
  if (normalizedFile !== normalizedRoot && !normalizedFile.startsWith(normalizedRoot + sep)) return null
  if (!existsSync(normalizedFile) || !statSync(normalizedFile).isFile()) return null
  let realRoot: string
  // 解析目录链接后的插件根目录。
  let realFile: string
  // 解析目录链接后的目标文件。
  try {
    realRoot = realpathSync(normalizedRoot)
    realFile = realpathSync(normalizedFile)
  } catch {
    // 断链、链接循环或无读取权限时拒绝，不能回退到未经实际路径校验的结果。
    return null
  }
  if (realFile !== realRoot && !realFile.startsWith(realRoot + sep)) return null
  return normalizedFile
}

/**
 * 启动静态服务并返回端口；已启动时直接复用。
 *
 * 端口用 listen(0) 让系统随机分配：固定端口在开发机上迟早撞车，而调试插件的入口
 * 本来就不需要跨会话稳定——它每次启动都由 buildDevPluginEntryUrl 现拼。
 */
export async function ensureDevPluginServer(): Promise<number> {
  if (server && serverPort) return serverPort
  if (serverStartPromise) return serverStartPromise

  const instance = createServer((request, response) => {
    const filePath = resolveDevPluginFile(request.url || '')
    // 命中的本地文件。
    if (!filePath) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end('Not Found')
      return
    }
    try {
      const body = readFileSync(filePath)
      // 文件内容。
      response.writeHead(200, {
        'Content-Type': MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream',
        // 渲染进程在打包后是 file:// 页面，发出的请求 Origin 为 null，必须放开跨源才能 import。
        'Access-Control-Allow-Origin': '*',
        // 调试期改完代码要立刻看到效果，任何缓存都是干扰。
        'Cache-Control': 'no-store'
      })
      response.end(body)
    } catch {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end('Read Error')
    }
  })
  // 静态服务实例。

  const startPromise = new Promise<number>((resolveStart, rejectStart) => {
    // 本次唯一的监听启动任务。
    const handleError = (error: Error): void => {
      // 启动失败处理器。
      instance.close()
      rejectStart(error)
    }
    instance.once('error', handleError)
    // 只绑 127.0.0.1：插件源码是开发者本机的私有文件，不该对局域网可见。
    instance.listen(0, '127.0.0.1', () => {
      instance.removeListener('error', handleError)
      const address = instance.address()
      // 实际绑定地址。
      if (!address || typeof address === 'string') {
        instance.close()
        rejectStart(new Error('本地调试服务启动失败'))
        return
      }
      server = instance
      serverPort = address.port
      resolveStart(serverPort)
    })
  })
  // 并发调用共享的启动 Promise。
  serverStartPromise = startPromise
  try {
    return await startPromise
  } finally {
    if (serverStartPromise === startPromise) serverStartPromise = null
  }
}

/** 关闭静态服务。冒烟脚本用它收尾，应用退出时进程一并结束不必显式调用。 */
export async function stopDevPluginServer(): Promise<void> {
  const pendingStart = serverStartPromise
  // 可能尚未完成的监听启动任务。
  if (pendingStart) {
    try {
      await pendingStart
    } catch {
      // 启动失败时没有可关闭实例，继续按空服务收尾。
    }
  }
  const instance = server
  // 待关闭的服务实例。
  server = null
  serverPort = 0
  if (!instance) return
  await new Promise<void>((resolveClose) => instance.close(() => resolveClose()))
}

/**
 * 拼出调试插件的运行时入口地址。服务未就绪时返回空串。
 *
 * 带上 revision：`import()` 按 URL 缓存模块，改完插件源码后地址不变就拿不到新代码，
 * 清宿主那层 Map 也没用——缓存在浏览器的模块注册表里。换个查询参数就等于换个模块。
 */
export function buildDevPluginEntryUrl(code: string, entryFile: string, revision: number): string {
  if (!serverPort) return ''
  const entryPath = entryFile.split('/').map(encodeURIComponent).join('/')
  // 编码后的包内入口路径。
  return `http://127.0.0.1:${serverPort}/${encodeURIComponent(code)}/${entryPath}?r=${revision || 1}`
}

/**
 * 把清单里的图标字段解析成可以真正加载的地址。
 *
 * 服务端商店那条路早就有这一步（`resolvePackageIcon` 会把包内相对路径补成版本静态路径），
 * 但本地调试这条路原先只把 `manifest.icon` 原样透传。于是清单里写 `"icon": "icon.png"`
 * 的插件在商店里图标正常，挂到开发者专区调试时却会被当成**字符图标**渲染——
 * 顶栏上出现「ic」两个字。同一份清单两条路表现不一致，是宿主这边的缺口。
 *
 * 判定口径与服务端 `isIconImagePath` 对齐：带图片扩展名、不含 `://`、不含 `..`。
 * 命中且文件确实存在才转成静态服务地址；文件不存在就原样返回，让渲染层走字符兜底
 * ——比留一个裂图好，作者也能一眼看出是漏把图标打进包里了。
 */
export function resolveDevPluginIconUrl(code: string, icon: string | undefined, directory: string): string {
  const value = String(icon || '').trim().replace(/^\.\//, '')
  if (!value || !serverPort) return value
  // 外链、站内绝对路径、data URL 都不是包内路径，原样返回。
  if (value.includes('://') || value.startsWith('/')) return value
  if (value.includes('..')) return value
  if (!/^[A-Za-z0-9_\-][A-Za-z0-9_\-/.]*\.(png|jpe?g|webp|gif|svg|ico)$/i.test(value)) return value
  // 声明了包内图标却没打进包：退回原值（字符兜底），别给出一个必然 404 的地址。
  try {
    if (!existsSync(join(directory, value))) return value
  } catch {
    return value
  }
  const iconPath = value.split('/').map(encodeURIComponent).join('/')
  // 编码后的包内图标路径。
  return `http://127.0.0.1:${serverPort}/${encodeURIComponent(code)}/${iconPath}`
}
