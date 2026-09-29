import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

let port = Number(process.env.SMOKE_APP_UPDATE_PORT || 3931)
// 应用更新冒烟服务端口。
let baseUrl = `http://127.0.0.1:${port}`
// 应用更新冒烟服务地址。
const timeoutMs = 30000
// 服务启动最长等待时间。
const smokeSqliteFile = resolve(process.cwd(), 'data', 'toolzen-app-update-smoke.db')
// 与真实库隔离的应用更新冒烟数据库。
const smokeDataDir = resolve(process.cwd(), 'data', 'smoke-app-update')
// 与真实安装包目录隔离的冒烟数据目录。
const founderUsername = 'app_update_admin'
// 冒烟环境创始人用户名。
const founderPassword = 'appUpdate123456'
// 冒烟环境创始人密码。

/** 断言条件成立，否则终止冒烟。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** 等待指定毫秒数。 */
async function delay(ms) {
  await new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

/** 探测指定端口是否可绑定。 */
async function canListen(candidate) {
  return new Promise((resolvePromise) => {
    const tester = createServer()
    // 临时端口探测服务。
    tester.once('error', () => resolvePromise(false))
    tester.once('listening', () => tester.close(() => resolvePromise(true)))
    tester.listen(candidate)
  })
}

/** 从首选端口开始选择一个可用端口。 */
async function selectPort(preferred) {
  for (let candidate = preferred; candidate < preferred + 200; candidate += 1) {
    if (!await canListen(candidate)) continue
    port = candidate
    baseUrl = `http://127.0.0.1:${port}`
    return
  }
  throw new Error(`${preferred} 起连续 200 个端口都不可用`)
}

/** 清理冒烟数据库与应用版本安装包目录。 */
function resetSmokeData() {
  // 用带重试的删除：服务端刚被杀掉时 SQLite 的 -wal / -shm 句柄可能还没放开。
  for (const suffix of ['', '-wal', '-shm']) removeWithRetry(smokeSqliteFile + suffix)
  removeWithRetry(smokeDataDir, { recursive: true })
}

/** 等待服务端数据库探活成功。 */
async function waitForServer() {
  const startedAt = Date.now()
  // 开始等待时间。
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(baseUrl + '/api/health/db')
      // 数据库探活响应。
      if (response.ok) return
    } catch {
      /* 服务尚未监听，继续等待。 */
    }
    await delay(300)
  }
  throw new Error('应用更新冒烟服务未在规定时间内启动')
}

/** 发送 JSON API 请求并校验状态码。 */
async function requestJson(method, path, body, token, expectedStatuses = [200], extraHeaders = null) {
  const headers = { 'Content-Type': 'application/json' }
  // JSON 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  // 额外的请求头（用于模拟客户端自报版本与能力级别）。
  if (extraHeaders) Object.assign(headers, extraHeaders)
  const response = await fetch(baseUrl + path, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body)
  })
  // HTTP 响应。
  const responseText = await response.text()
  // 响应文本。
  const payload = responseText ? JSON.parse(responseText) : null
  // 统一响应体。
  assert(expectedStatuses.includes(response.status), `${method} ${path} 期望 ${expectedStatuses.join('/')}，实际 ${response.status}：${responseText}`)
  return { response, payload }
}

/** 上传一个版本安装包并返回发布后的版本信息。 */
async function publishRelease(token, metadata, packageBuffer) {
  const draftResponse = await requestJson('POST', '/api/admin/app-releases', metadata, token, [201])
  // 版本草稿响应。
  const draft = draftResponse.payload.data
  // 待上传安装包的版本草稿。
  assert(draft.uploadUrl, '版本草稿未返回 uploadUrl')
  const response = await fetch(baseUrl + draft.uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/octet-stream'
    },
    body: packageBuffer
  })
  // 二进制安装包上传响应。
  const responseText = await response.text()
  // 上传响应文本。
  const payload = responseText ? JSON.parse(responseText) : null
  // 上传统一响应体。
  assert(response.status === 200, `安装包上传失败（${response.status}）：${responseText}`)
  return payload.data
}

/**
 * 停止冒烟服务子进程，并等它真正退出。
 *
 * 「等它退出」这一步是必须的：Windows 上强杀之后文件句柄不是立刻释放的，
 * 紧接着删库会撞上 `EBUSY: resource busy or locked`（SQLite 的 -wal / -shm 还开着）。
 * 之前不留等待也能过，只是因为那时测试的最后一个动作恰好是纯读、服务端没有未落盘的写；
 * 一旦最后一步是写库（例如恢复后台配置），这个竞态就必然输。
 */
async function stopServer(child) {
  if (!child?.pid) return
  const exited = new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) { done(); return }
    child.once('exit', () => done())
    // 兜底：进程若因故不触发 exit，也不能把烟测永久挂住。
    setTimeout(done, 5000)
  })
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill('SIGKILL')
  }
  await exited
}

/** 同步等一小会儿（这个清理函数在 finally 里被同步调用，没法用 await）。 */
function sleepSync(ms) {
  // Atomics.wait 是 Node 里做同步等待的标准做法，不需要额外进程或忙等。
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** 删一个路径，遇到句柄未释放时重试。 */
function removeWithRetry(target, options = {}) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(target, { force: true, ...options })
      return
    } catch (error) {
      const code = error?.code
      // 只对「句柄还没放开」这类瞬时错误重试；别的错误照旧抛出去。
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') throw error
      sleepSync(120)
    }
  }
  rmSync(target, { force: true, ...options })
}

/** 执行应用版本发布与下载的端到端冒烟。 */
async function run() {
  await selectPort(port)
  resetSmokeData()
  const child = spawn(process.execPath, [join('server', 'dist', 'main.js')], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      JWT_SECRET: 'app_update_smoke_secret',
      DB_SQLITE_FILE: smokeSqliteFile,
      DATA_DIR: smokeDataDir,
      ADMIN_SEED_ENABLED: 'true',
      ADMIN_USERNAME: founderUsername,
      ADMIN_PASSWORD: founderPassword,
      ADMIN_EMAIL: 'app-update-smoke@example.com',
      API_RATE_LIMIT_MAX: '500',
      AUTH_RATE_LIMIT_MAX: '100',
      SMTP_HOST: '',
      SMTP_USERNAME: '',
      SMTP_PASSWORD: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // 隔离环境中的服务端子进程。
  let serverOutput = ''
  // 服务端输出，失败时附带定位信息。
  child.stdout.on('data', (chunk) => { serverOutput += chunk.toString() })
  child.stderr.on('data', (chunk) => { serverOutput += chunk.toString() })

  try {
    await waitForServer()
    const login = await requestJson('POST', '/api/auth/login', { username: founderUsername, password: founderPassword })
    // 创始人登录响应。
    const token = login.payload.data.token
    // 管理员 Bearer 令牌。
    assert(token, '创始人登录未返回令牌')

    await requestJson('GET', '/api/admin/app-releases', null, null, [401])
    const emptyLatest = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=x64', null, null)
    // 尚未发布时的最新版本响应。
    assert(emptyLatest.payload.data === null, '空库查询最新版本应返回 null')
    await requestJson('POST', '/api/admin/app-releases', {
      version: '2.0.0',
      notes: '错误扩展名',
      platform: 'darwin',
      arch: 'x64',
      fileName: 'ToolZen-Setup-2.0.0.exe'
    }, token, [400])

    const package190 = Buffer.from('ToolZen smoke installer 1.9.0')
    // 1.9.0 模拟安装包。
    const published190 = await publishRelease(token, {
      version: '1.9.0',
      notes: '较早版本',
      platform: 'win32',
      arch: 'x64',
      fileName: 'ToolZen-Setup-1.9.0-x64.exe'
    }, package190)
    // 首个发布并自动设为最新的 1.9.0 记录。
    assert(published190.isLatest === true, '首个上传发布的版本没有自动设为最新')
    const package1100 = Buffer.from('ToolZen smoke installer 1.10.0')
    // 1.10.0 模拟安装包。
    const published = await publishRelease(token, {
      version: '1.10.0',
      notes: '验证语义版本与下载校验',
      platform: 'win32',
      arch: 'x64',
      fileName: 'ToolZen-Setup-1.10.0-x64.exe'
    }, package1100)
    // 最新已发布版本。
    const expectedSha256 = createHash('sha256').update(package1100).digest('hex')
    // 1.10.0 模拟安装包预期哈希。
    assert(published.status === 'published', '安装包上传后版本状态不是 published')
    assert(published.isLatest === true, '新上传发布的版本没有自动设为最新')
    assert(published.sizeBytes === package1100.length, '发布记录中的文件大小不正确')
    assert(published.sha256 === expectedSha256, '发布记录中的 SHA-256 不正确')

    const latest = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=x64', null, null)
    // Windows x64 最新版本响应。
    assert(latest.payload.data.version === '1.10.0', `上传发布后推送版本应为 1.10.0，实际 ${latest.payload.data.version}`)

    // ---- 最低支持门槛：更新通道自己不能坏（它正是把旧用户拉上来的那条路） ----
    {
      // 1. 不带门槛（默认）：不该判任何人需要升级。
      assert(latest.payload.data.upgradeRequired === false, '未配置门槛时不该要求升级')
      assert(latest.payload.data.minSupportedApiLevel === 0, `默认最低级别应为 0，实际 ${latest.payload.data.minSupportedApiLevel}`)

      // 2. 老客户端最容易踩的地方：旧响应体读的是 data.version / data.downloadUrl，
      //    门槛字段必须是"追加"而不是把响应包一层，否则所有已发布客户端的更新检查会当场失效——
      //    而那条通道恰恰是我们修复问题的手段。
      assert(typeof latest.payload.data.downloadUrl === 'string', '响应必须仍是一份扁平的版本信息（downloadUrl 在顶层）')
      assert(typeof latest.payload.data.notes === 'string', '响应必须仍带 notes（老客户端读它展示更新说明）')
      assert(latest.payload.data.release === undefined, '不该把版本信息包进 release 字段里：那会让老客户端读到 undefined')

      // 3. 客户端自报能力级别：低于门槛时判为必须升级。
      const legacyClient = await requestJson(
        'GET',
        '/api/app/releases/latest?platform=win32&arch=x64',
        null,
        null,
        [200],
        { 'X-ToolZen-Api-Level': '1', 'X-ToolZen-App-Version': '0.0.20' }
      )
      // 低级别客户端拿到的响应。
      assert(legacyClient.payload.data.clientApiLevel === 1, `应当回显客户端自报的级别，实际 ${legacyClient.payload.data.clientApiLevel}`)
      // 默认门槛为 0，所以此时仍不该要求升级——门槛没配就不拦人。
      assert(legacyClient.payload.data.upgradeRequired === false, '门槛未配置时，即使客户端级别为 1 也不该要求升级')

      // 4. 配置门槛后再看同一个客户端。设置走后台接口（PUT /api/admin/system/settings），
      //    与我们刚测的版本接口无关，这里只是用它把门槛打开。
      await requestJson('PUT', '/api/admin/system/settings', { settings: { MIN_SUPPORTED_API_LEVEL: '2' } }, token)
      const afterThreshold = await requestJson(
        'GET',
        '/api/app/releases/latest?platform=win32&arch=x64',
        null,
        null,
        [200],
        { 'X-ToolZen-Api-Level': '1', 'X-ToolZen-App-Version': '0.0.20' }
      )
      // 门槛生效后低级别客户端的响应。
      assert(afterThreshold.payload.data.upgradeRequired === true, '配置门槛后，级别不足的客户端应当被要求升级')
      assert(String(afterThreshold.payload.data.upgradeReason).includes('1'), `升级原因里应当点明当前级别：${afterThreshold.payload.data.upgradeReason}`)

      // 5. 级别达标的客户端不该被要求升级。
      const capableClient = await requestJson(
        'GET',
        '/api/app/releases/latest?platform=win32&arch=x64',
        null,
        null,
        [200],
        { 'X-ToolZen-Api-Level': '2', 'X-ToolZen-App-Version': '0.0.20' }
      )
      // 达标客户端拿到的响应。
      assert(capableClient.payload.data.upgradeRequired === false, '级别达标时不该要求升级')

      // 6. 版本号门槛：与级别门槛取严，任一不满足就要求升级。
      await requestJson('PUT', '/api/admin/system/settings', { settings: { MIN_SUPPORTED_API_LEVEL: '0', MIN_SUPPORTED_VERSION: '1.0.0' } }, token)
      const tooOld = await requestJson(
        'GET',
        '/api/app/releases/latest?platform=win32&arch=x64',
        null,
        null,
        [200],
        { 'X-ToolZen-Api-Level': '2', 'X-ToolZen-App-Version': '0.0.20' }
      )
      // 版本号低于门槛的客户端响应。
      assert(tooOld.payload.data.upgradeRequired === true, '版本号低于门槛时应当要求升级')
      assert(String(tooOld.payload.data.upgradeReason).includes('0.0.20'), `升级原因里应当点明当前版本：${tooOld.payload.data.upgradeReason}`)

      // 7. 不带身份头（老客户端、官网）：一律不判升级——把"没说"当"太旧"会误伤所有人。
      const anonymous = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=x64', null, null)
      // 匿名请求响应。
      assert(anonymous.payload.data.upgradeRequired === false, '没报身份的请求不该被判为需要升级')

      // 收尾：把门槛清掉，避免影响后面复用的断言。
      await requestJson('PUT', '/api/admin/system/settings', { settings: { MIN_SUPPORTED_API_LEVEL: '0', MIN_SUPPORTED_VERSION: '' } }, token)
      console.log('  ✅ 最低支持门槛：未配置时不拦人；配置后按客户端自报的级别与版本判定（取严），升级原因点明当前值')
      console.log('  ✅ 响应体保持扁平（version / notes / downloadUrl 都在顶层），老客户端的更新通道不受影响')
    }
    const otherArch = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=arm64', null, null)
    // 无发布记录的其他架构响应。
    assert(otherArch.payload.data === null, '不同架构不应复用 x64 发布记录')

    const download = await fetch(baseUrl + latest.payload.data.downloadUrl)
    // 公开安装包下载响应。
    assert(download.ok, `安装包下载失败（${download.status}）`)
    const downloadedBuffer = Buffer.from(await download.arrayBuffer())
    // 下载后的安装包内容。
    assert(downloadedBuffer.equals(package1100), '下载内容与上传安装包不一致')
    assert(createHash('sha256').update(downloadedBuffer).digest('hex') === expectedSha256, '下载文件 SHA-256 与发布记录不一致')

    await requestJson('POST', '/api/admin/app-releases', {
      version: '1.10.0',
      notes: '重复发布',
      platform: 'win32',
      arch: 'x64',
      fileName: 'ToolZen-Setup-1.10.0-x64.exe'
    }, token, [409])
    const records = await requestJson('GET', '/api/admin/app-releases', null, token)
    // 后台发布记录响应。
    assert(records.payload.data.filter((item) => item.status === 'published').length === 2, '后台发布记录数量不正确')
    assert(records.payload.data.filter((item) => item.isLatest).length === 1, '同平台与架构存在多个最新版本标记')

    await requestJson('PUT', `/api/admin/app-releases/${published190.id}/latest`, null, null, [401])
    const selected190 = await requestJson('PUT', `/api/admin/app-releases/${published190.id}/latest`, null, token)
    // 手动将较早版本设为最新的响应。
    assert(selected190.payload.data.isLatest === true, '手动设置最新版本后接口未返回最新标记')
    const manuallySelectedLatest = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=x64', null, null)
    // 手动设置后的客户端检测版本响应。
    assert(manuallySelectedLatest.payload.data.version === '1.9.0', '客户端检测更新没有返回手动设置的最新版本')
    const selected1100 = await requestJson('PUT', `/api/admin/app-releases/${published.id}/latest`, null, token)
    // 将 1.10.0 重新设为最新，以覆盖删除当前最新版本后的自动接任。
    assert(selected1100.payload.data.isLatest === true, '重新设置 1.10.0 为最新版本失败')

    await requestJson('DELETE', `/api/admin/app-releases/${published.id}`, null, null, [401])
    const removed = await requestJson('DELETE', `/api/admin/app-releases/${published.id}`, null, token)
    // 删除最新应用版本的响应。
    assert(removed.payload.data.id === published.id, '删除接口未返回被删除的版本记录')
    const releaseDirectory = join(smokeDataDir, 'app-releases', String(published.id))
    // 被删除版本原本关联的安装包目录。
    assert(!existsSync(releaseDirectory), '删除发布记录后关联安装包目录仍然存在')
    await requestJson('GET', published.downloadUrl, null, null, [404])
    const latestAfterDelete = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=x64', null, null)
    // 删除最高版本后的最新版本响应。
    assert(latestAfterDelete.payload.data.version === '1.9.0', '删除当前最新版本后没有自动接任下一个已发布版本')
    assert(latestAfterDelete.payload.data.isLatest === true, '自动接任的发布记录没有最新版本标记')
    const recordsAfterDelete = await requestJson('GET', '/api/admin/app-releases', null, token)
    // 删除后的后台发布记录响应。
    assert(recordsAfterDelete.payload.data.length === 1, '删除后后台发布记录数量不正确')
    await requestJson('DELETE', `/api/admin/app-releases/${published.id}`, null, token, [404])

    console.log('smoke-app-update: ok')
  } catch (error) {
    throw new Error((error instanceof Error ? error.message : String(error)) + '\n' + serverOutput)
  } finally {
    // 先等进程真的退出，再删库：顺序反了就是那个 EBUSY 竞态。
    await stopServer(child)
    resetSmokeData()
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
