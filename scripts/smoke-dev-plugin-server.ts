import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildDevPluginEntryUrl,
  ensureDevPluginServer,
  getDevPluginServerPort,
  removeDevPluginRoot,
  resolveDevPluginFile,
  setDevPluginRoots,
  stopDevPluginServer
} from '../desktop-client/src/main/devPluginServer'

/**
 * 本地调试插件静态服务的冒烟：只服务已登记目录内的文件。
 *
 * 这个服务把开发者本机的一段目录挂到一个 HTTP 端口上，路径解析是它唯一的安全边界——
 * 一个写错的前缀比对就等于把整块磁盘暴露出去。所以穿越用例是这里的主体，
 * 正常读取只是确认它还能用。
 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const workspace = mkdtempSync(join(tmpdir(), 'atoolbox-dev-plugin-'))
// 冒烟工作目录。
const pluginDir = join(workspace, 'my_plugin')
// 被托管的插件根目录。
const siblingDir = join(workspace, 'my_plugin_evil')
// 与插件目录同前缀的兄弟目录：用来验证前缀比对没有漏掉分隔符。
const secretPath = join(workspace, 'secret.txt')
// 插件目录之外的文件，任何请求都不该拿到它。

async function run(): Promise<void> {
  mkdirSync(join(pluginDir, 'assets'), { recursive: true })
  mkdirSync(siblingDir, { recursive: true })
  writeFileSync(join(pluginDir, 'index.js'), 'export default { name: "smoke" }\n', 'utf8')
  writeFileSync(join(pluginDir, 'manifest.json'), JSON.stringify({ code: 'my_plugin', name: 'Smoke' }), 'utf8')
  writeFileSync(join(pluginDir, 'assets', 'style.css'), '.smoke { color: red }\n', 'utf8')
  writeFileSync(join(siblingDir, 'index.js'), 'export default { name: "evil" }\n', 'utf8')
  writeFileSync(secretPath, 'TOP SECRET\n', 'utf8')
  const linkedOutsideDir = join(pluginDir, 'linked-outside')
  // 指向插件根目录之外的目录链接。
  symlinkSync(workspace, linkedOutsideDir, process.platform === 'win32' ? 'junction' : 'dir')

  setDevPluginRoots([['my_plugin', pluginDir]])
  const concurrentPorts = await Promise.all(Array.from({ length: 8 }, () => ensureDevPluginServer()))
  // 并发首次启动返回的端口列表。
  assert(new Set(concurrentPorts).size === 1, '并发首次启动必须复用同一个服务实例')
  const port = concurrentPorts[0]
  // 实际监听端口。

  try {
    assert(port > 0, '静态服务必须拿到一个真实端口')
    assert(getDevPluginServerPort() === port, 'getDevPluginServerPort 必须回报同一个端口')
    assert(await ensureDevPluginServer() === port, '重复调用必须复用同一个服务，而不是再开一个端口')

    // 1. 登记目录内的文件能正常取到，且 .js 的 MIME 必须让浏览器肯把它当 ESM 执行。
    const entryUrl = buildDevPluginEntryUrl('my_plugin', 'index.js', 3)
    // 入口地址。
    assert(entryUrl.includes(`127.0.0.1:${port}`), '入口地址必须指向当前端口')
    assert(entryUrl.endsWith('?r=3'), '入口地址必须带上 revision，否则改完代码拿不到新模块')

    const entryResponse = await fetch(entryUrl)
    // 入口响应。
    assert(entryResponse.status === 200, '入口文件必须能取到，实际 ' + entryResponse.status)
    assert(
      (entryResponse.headers.get('content-type') || '').startsWith('text/javascript'),
      '.js 必须以 text/javascript 返回，否则浏览器拒绝把它当 ESM 执行'
    )
    assert(entryResponse.headers.get('access-control-allow-origin') === '*', '打包后页面是 file://，必须放开跨源')
    assert((entryResponse.headers.get('cache-control') || '').includes('no-store'), '调试期不能缓存')
    assert((await entryResponse.text()).includes('smoke'), '取到的必须是插件自己的入口内容')

    const nestedResponse = await fetch(`http://127.0.0.1:${port}/my_plugin/assets/style.css`)
    // 子目录资源响应。
    assert(nestedResponse.status === 200, '子目录内的资源必须能取到')
    assert((nestedResponse.headers.get('content-type') || '').startsWith('text/css'), '.css 的 MIME 必须正确')

    // 2. 穿越到插件目录之外：无论用 ../、反斜杠还是编码过的 %2e%2e，都必须落空。
    const traversals = [
      '/my_plugin/../secret.txt',
      '/my_plugin/assets/../../secret.txt',
      '/my_plugin/..%2Fsecret.txt',
      '/my_plugin/%2e%2e/secret.txt',
      '/my_plugin/..\\secret.txt',
      '/my_plugin/....//secret.txt'
    ]
    for (const path of traversals) {
      assert(resolveDevPluginFile(path) === null, `路径解析必须拒绝穿越：${path}`)
      const response = await fetch(`http://127.0.0.1:${port}${path}`)
      // 穿越请求的响应。
      const body = await response.text()
      // 响应正文。
      assert(!body.includes('TOP SECRET'), `穿越请求泄露了目录外的文件：${path}`)
    }

    // 3. 同前缀的兄弟目录不是子目录，必须拒绝。
    assert(resolveDevPluginFile('/my_plugin/../my_plugin_evil/index.js') === null, '同前缀的兄弟目录不得被当成子路径')
    assert(resolveDevPluginFile('/my_plugin/linked-outside/secret.txt') === null, '目录链接不得绕过插件根目录边界')

    // 4. 未登记的编码、不存在的文件、目录本身、坏编码，一律 404。
    assert(resolveDevPluginFile('/other_plugin/index.js') === null, '未登记的插件编码必须拒绝')
    assert(resolveDevPluginFile('/my_plugin/missing.js') === null, '不存在的文件必须拒绝')
    assert(resolveDevPluginFile('/my_plugin/assets') === null, '目录本身不是可返回的文件')
    assert(resolveDevPluginFile('/my_plugin/%ZZ.js') === null, '坏编码必须拒绝而不是抛异常')
    assert(resolveDevPluginFile('/') === null, '空路径必须拒绝')
    assert((await fetch(`http://127.0.0.1:${port}/other_plugin/index.js`)).status === 404, '未登记编码必须返回 404')

    // 5. 取消登记后立刻失效，不留后门。
    removeDevPluginRoot('my_plugin')
    assert(resolveDevPluginFile('/my_plugin/index.js') === null, '取消登记后必须立刻拒绝')
    assert((await fetch(entryUrl)).status === 404, '取消登记后请求必须 404')

    // 6. 重新整体登记覆盖旧表。
    setDevPluginRoots([['my_plugin', pluginDir]])
    assert(resolveDevPluginFile('/my_plugin/index.js') !== null, '重新登记后必须恢复可读')
    setDevPluginRoots([])
    assert(resolveDevPluginFile('/my_plugin/index.js') === null, '整体替换为空表后必须全部失效')

    console.log('smoke-dev-plugin-server: ok')
  } finally {
    await stopDevPluginServer()
    rmSync(workspace, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  // 并发启动缺陷会留下无法引用的监听器，红测必须强制退出，避免测试进程悬挂。
  process.exit(1)
})
