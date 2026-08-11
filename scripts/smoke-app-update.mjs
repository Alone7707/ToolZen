import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

let port = Number(process.env.SMOKE_APP_UPDATE_PORT || 3931)
// 应用更新冒烟服务端口。
let baseUrl = `http://127.0.0.1:${port}`
// 应用更新冒烟服务地址。
const timeoutMs = 30000
// 服务启动最长等待时间。
const smokeSqliteFile = resolve(process.cwd(), 'data', 'atoolbox-app-update-smoke.db')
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
  for (const suffix of ['', '-wal', '-shm']) rmSync(smokeSqliteFile + suffix, { force: true })
  rmSync(smokeDataDir, { recursive: true, force: true })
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
async function requestJson(method, path, body, token, expectedStatuses = [200]) {
  const headers = { 'Content-Type': 'application/json' }
  // JSON 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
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

/** 停止冒烟服务子进程。 */
function stopServer(child) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill('SIGKILL')
  }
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
      fileName: 'AToolBox-Setup-2.0.0.exe'
    }, token, [400])

    const package190 = Buffer.from('AToolBox smoke installer 1.9.0')
    // 1.9.0 模拟安装包。
    await publishRelease(token, {
      version: '1.9.0',
      notes: '较早版本',
      platform: 'win32',
      arch: 'x64',
      fileName: 'AToolBox-Setup-1.9.0-x64.exe'
    }, package190)
    const package1100 = Buffer.from('AToolBox smoke installer 1.10.0')
    // 1.10.0 模拟安装包。
    const published = await publishRelease(token, {
      version: '1.10.0',
      notes: '验证语义版本与下载校验',
      platform: 'win32',
      arch: 'x64',
      fileName: 'AToolBox-Setup-1.10.0-x64.exe'
    }, package1100)
    // 最新已发布版本。
    const expectedSha256 = createHash('sha256').update(package1100).digest('hex')
    // 1.10.0 模拟安装包预期哈希。
    assert(published.status === 'published', '安装包上传后版本状态不是 published')
    assert(published.sizeBytes === package1100.length, '发布记录中的文件大小不正确')
    assert(published.sha256 === expectedSha256, '发布记录中的 SHA-256 不正确')

    const latest = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=x64', null, null)
    // Windows x64 最新版本响应。
    assert(latest.payload.data.version === '1.10.0', `语义版本最高值应为 1.10.0，实际 ${latest.payload.data.version}`)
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
      fileName: 'AToolBox-Setup-1.10.0-x64.exe'
    }, token, [409])
    const records = await requestJson('GET', '/api/admin/app-releases', null, token)
    // 后台发布记录响应。
    assert(records.payload.data.filter((item) => item.status === 'published').length === 2, '后台发布记录数量不正确')

    console.log('smoke-app-update: ok')
  } catch (error) {
    throw new Error((error instanceof Error ? error.message : String(error)) + '\n' + serverOutput)
  } finally {
    stopServer(child)
    resetSmokeData()
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
