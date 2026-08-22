import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

/**
 * 「从 GitHub 导入」的端到端冒烟。
 *
 * 验的是这条链路真的把安装包**下载到了服务器磁盘**：客户端拿到的必须是本机发出的 200 字节流，
 * 而不是一个 302 到 GitHub 的跳转。GitHub 那头用一个本地 HTTP 服务冒充，通过 GITHUB_API_BASE_URL
 * 注入（配置项本来就支持环境变量回落），所以整套跑起来不需要真令牌、不碰外网。
 */

let port = Number(process.env.SMOKE_APP_RELEASE_GITHUB_PORT || 3941)
// 冒烟服务端口。
let baseUrl = `http://127.0.0.1:${port}`
// 冒烟服务地址。
let githubPort = 0
// 假 GitHub 服务端口，运行时选。
const timeoutMs = 30000
// 服务启动最长等待时间。
const smokeSqliteFile = resolve(process.cwd(), 'data', 'atoolbox-app-release-github-smoke.db')
// 与真实库隔离的冒烟数据库。
const smokeDataDir = resolve(process.cwd(), 'data', 'smoke-app-release-github')
// 与真实安装包目录隔离的冒烟数据目录。
const releaseRoot = join(smokeDataDir, 'app-releases')
// 冒烟环境里的安装包存储根目录。
const founderUsername = 'release_github_admin'
// 冒烟环境创始人用户名。
const founderPassword = 'releaseGithub123456'
// 冒烟环境创始人密码。
const githubRepo = 'atoolbox-smoke/desktop'
// 假仓库名。
const githubToken = 'ghp_fake_smoke_token'
// 假访问令牌，只有假 GitHub 服务认它。
const releaseNotes = '- 冒烟：修好了几个问题\n- 冒烟：新增了一个工具'
// 假 Release 正文，导入后应该原样成为更新说明。
const wrongDigest = 'sha256:' + '0'.repeat(64)
// 一个必然对不上的摘要，用于验证交叉校验。

/** 造一份看得出是哪个包的假安装包字节。 */
function buildPackageBytes(label) {
  return Buffer.from(`AToolBox smoke installer ${label}\n${'x'.repeat(4096)}`)
}

/** 假 GitHub 上的资产表。digest 为 auto 时按当前字节实时算，模拟 GitHub 如实给出摘要。 */
const githubAssets = new Map([
  [9001, { id: 9001, name: 'AToolBox-Setup-1.2.0-x64.exe', bytes: buildPackageBytes('1.2.0 win32/x64'), digest: 'auto' }],
  [9002, { id: 9002, name: 'AToolBox-1.2.0-arm64.dmg', bytes: buildPackageBytes('1.2.0 darwin/arm64'), digest: 'none' }],
  [9003, { id: 9003, name: 'AToolBox-1.2.0-x86_64.AppImage', bytes: buildPackageBytes('1.2.0 linux/x64'), digest: 'none' }],
  [9004, { id: 9004, name: 'install-unsigned-macos.sh', bytes: Buffer.from('#!/bin/sh\necho smoke\n'), digest: 'none' }],
  [9005, { id: 9005, name: 'AToolBox-Setup-9.9.9-x64.exe', bytes: buildPackageBytes('9.9.9 坏包'), digest: 'wrong' }],
  [9101, { id: 9101, name: 'AToolBox-Setup-1.0.0-x64.exe', bytes: buildPackageBytes('1.0.0 win32/x64'), digest: 'auto' }],
  [9102, { id: 9102, name: 'AToolBox-Setup-1.1.0-x64.exe', bytes: buildPackageBytes('1.1.0 win32/x64'), digest: 'auto' }]
])

/** 假 GitHub 上的 Release 表。 */
const githubReleases = new Map([
  ['v1.2.0', { tag: 'v1.2.0', name: 'AToolBox v1.2.0', prerelease: true, assetIds: [9001, 9002, 9003, 9004] }],
  ['v1.1.0', { tag: 'v1.1.0', name: 'AToolBox v1.1.0', prerelease: false, assetIds: [9102] }],
  ['v1.0.0', { tag: 'v1.0.0', name: 'AToolBox v1.0.0', prerelease: false, assetIds: [9101] }],
  ['v9.9.9-broken', { tag: 'v9.9.9-broken', name: '摘要对不上的构建', prerelease: true, assetIds: [9005] }]
])

/** 假 GitHub 服务的可变状态，用于制造令牌错误并回看服务端发了什么头。 */
const githubState = {
  expectedToken: githubToken,
  // 当前认可的令牌。改掉它就等于令牌配错了。
  assetAuthorizations: new Map(),
  // 资产元数据请求上实际收到的 Authorization 头。
  assetDownloads: 0
  // 字节流被取走的次数。
}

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

/** 从首选端口开始找一个可用端口。 */
async function selectPort(preferred) {
  for (let candidate = preferred; candidate < preferred + 200; candidate += 1) {
    if (await canListen(candidate)) return candidate
  }
  throw new Error(`${preferred} 起连续 200 个端口都不可用`)
}

/**
 * 清理冒烟数据库与安装包目录。
 *
 * Windows 上 taskkill /F 返回时内核还没放开 SQLite 的 -wal 句柄，紧接着删就撞 EBUSY，所以带上
 * 退避重试。真删不掉也只是留几个文件（下一次跑一开始又会重删一遍），绝不该让一次通过的冒烟报红。
 */
function resetSmokeData(tolerant = false) {
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(smokeSqliteFile + suffix, { force: true, maxRetries: 30, retryDelay: 50 })
    }
    rmSync(smokeDataDir, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 })
  } catch (error) {
    if (!tolerant) throw error
    console.warn('smoke-app-release-github: 冒烟数据清理失败，可手动删除 ' + smokeSqliteFile + ' 与 ' + smokeDataDir)
    console.warn(error instanceof Error ? error.message : String(error))
  }
}

/** 取一个资产当前该对外声明的摘要。 */
function resolveAssetDigest(asset) {
  if (asset.digest === 'auto') return 'sha256:' + createHash('sha256').update(asset.bytes).digest('hex')
  if (asset.digest === 'wrong') return wrongDigest
  return ''
}

/** 把一个 Release 组装成 GitHub API 的 JSON 形状。 */
function buildReleasePayload(release) {
  return {
    tag_name: release.tag,
    name: release.name,
    body: releaseNotes,
    prerelease: release.prerelease,
    draft: false,
    published_at: '2026-01-02T03:04:05Z',
    assets: release.assetIds.map((assetId) => {
      const asset = githubAssets.get(assetId)
      // 该 Release 上的一个资产。
      return {
        id: asset.id,
        name: asset.name,
        size: asset.bytes.length,
        content_type: 'application/octet-stream',
        digest: resolveAssetDigest(asset),
        updated_at: '2026-01-02T03:04:05Z'
      }
    })
  }
}

/** 回一段 GitHub 风格的 JSON。 */
function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload))
  // 序列化后的响应体。
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) })
  response.end(body)
}

/**
 * 冒充 GitHub 的 API 与资产主机。
 *
 * 资产请求刻意先回一个 302 再发字节，与真实 GitHub 一致——服务端那边是靠 fetch 自动跟重定向拿到
 * 字节的，这一跳不模拟就等于没验到。
 */
function startFakeGithub() {
  const server = createHttpServer((request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${githubPort}`)
    // 本次请求的完整地址。
    const path = url.pathname
    // 请求路径。

    if (path.startsWith('/signed/')) {
      const asset = githubAssets.get(Number(path.slice('/signed/'.length)))
      // 签名地址指向的资产。
      if (!asset) {
        sendJson(response, 404, { message: 'signed url expired' })
        return
      }
      githubState.assetDownloads += 1
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(asset.bytes.length) })
      response.end(asset.bytes)
      return
    }

    if ((request.headers.authorization || '') !== `Bearer ${githubState.expectedToken}`) {
      sendJson(response, 401, { message: 'Bad credentials' })
      return
    }

    const assetMatch = /^\/repos\/(.+)\/releases\/assets\/(\d+)$/.exec(path)
    // 资产下载请求。
    if (assetMatch) {
      // 仓库名对不上就当资产不存在：这里在 HTTP 回调里，抛异常会绕过 finally 的收尾、把服务端子进程
      // 留在后台占着数据库，回一个 404 让断言在主流程里失败要干净得多。
      const asset = assetMatch[1] === githubRepo ? githubAssets.get(Number(assetMatch[2])) : null
      // 被请求的资产。
      if (!asset) {
        sendJson(response, 404, { message: 'Not Found' })
        return
      }
      githubState.assetAuthorizations.set(asset.id, request.headers.authorization || '')
      // 与真实 GitHub 一致：带 octet-stream 的资产请求 302 到一条短期签名地址。
      response.writeHead(302, { Location: `http://127.0.0.1:${githubPort}/signed/${asset.id}?sig=fake` })
      response.end()
      return
    }

    const tagMatch = /^\/repos\/(.+)\/releases\/tags\/(.+)$/.exec(path)
    // 按标签取 Release。
    if (tagMatch) {
      const release = githubReleases.get(decodeURIComponent(tagMatch[2]))
      // 命中的 Release。
      if (!release) {
        sendJson(response, 404, { message: 'Not Found' })
        return
      }
      sendJson(response, 200, buildReleasePayload(release))
      return
    }

    if (/^\/repos\/(.+)\/releases\/latest$/.test(path)) {
      // 真实 GitHub 的 /releases/latest 会跳过预发布，这里同样回那个非预发布的。
      sendJson(response, 200, buildReleasePayload(githubReleases.get('v1.1.0')))
      return
    }

    sendJson(response, 404, { message: `unexpected path ${path}` })
  })
  // 假 GitHub 服务。
  return new Promise((resolvePromise) => {
    server.listen(githubPort, '127.0.0.1', () => resolvePromise(server))
  })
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
  throw new Error('冒烟服务未在规定时间内启动')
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

/** 导入一个资产并返回服务端回的发布记录。 */
async function importAsset(token, tag, assetId, expectedStatuses = [200]) {
  const result = await requestJson('POST', '/api/admin/app-releases/github/import', { tag, assetId }, token, expectedStatuses)
  // 导入响应。
  return result.payload
}

/** 列出安装包根目录下遗留的导入临时文件。 */
function listImportTemporaries() {
  if (!existsSync(releaseRoot)) return []
  return readdirSync(releaseRoot).filter((entry) => entry.startsWith('.import-'))
}

/** 读一条发布记录落在磁盘上的安装包。 */
function readStoredPackage(releaseId, extension) {
  return readFileSync(join(releaseRoot, String(releaseId), `package${extension}`))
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

/** 执行从 GitHub 导入到客户端下载的端到端冒烟。 */
async function run() {
  port = await selectPort(port)
  baseUrl = `http://127.0.0.1:${port}`
  githubPort = await selectPort(port + 1)
  resetSmokeData()
  const fakeGithub = await startFakeGithub()
  // 假 GitHub 服务实例。
  const child = spawn(process.execPath, [join('server', 'dist', 'main.js')], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      JWT_SECRET: 'app_release_github_smoke_secret',
      DB_SQLITE_FILE: smokeSqliteFile,
      DATA_DIR: smokeDataDir,
      ADMIN_SEED_ENABLED: 'true',
      ADMIN_USERNAME: founderUsername,
      ADMIN_PASSWORD: founderPassword,
      ADMIN_EMAIL: 'app-release-github-smoke@example.com',
      API_RATE_LIMIT_MAX: '500',
      AUTH_RATE_LIMIT_MAX: '100',
      GITHUB_RELEASE_REPO: githubRepo,
      GITHUB_RELEASE_TOKEN: githubToken,
      GITHUB_API_BASE_URL: `http://127.0.0.1:${githubPort}`,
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

    // 1. 列资产：能解出版本平台架构，辅助脚本置灰而不是让整个列表报错。
    await requestJson('GET', '/api/admin/app-releases/github/assets?tag=v1.2.0', null, null, [401])
    const listed = await requestJson('GET', '/api/admin/app-releases/github/assets?tag=v1.2.0', null, token)
    // v1.2.0 的资产列表响应。
    const summary = listed.payload.data
    // Release 概要。
    assert(summary.repo === githubRepo, `资产列表回的仓库不对：${summary.repo}`)
    assert(summary.tag === 'v1.2.0', `资产列表回的标签不对：${summary.tag}`)
    assert(summary.prerelease === true, '预发布标记没有如实带到界面上')
    assert(summary.notes === releaseNotes, '资产列表没有带回 Release 正文')
    assert(summary.assets.length === 4, `v1.2.0 应有 4 个资产，实际 ${summary.assets.length}`)
    const assetById = new Map(summary.assets.map((item) => [item.id, item]))
    // 按 ID 索引的资产判定。
    assert(assetById.get(9001).importable && assetById.get(9001).version === '1.2.0' && assetById.get(9001).platform === 'win32' && assetById.get(9001).arch === 'x64', 'exe 资产没有解析成 win32/x64')
    assert(assetById.get(9002).importable && assetById.get(9002).platform === 'darwin' && assetById.get(9002).arch === 'arm64', 'dmg 资产没有解析成 darwin/arm64')
    assert(assetById.get(9003).importable && assetById.get(9003).platform === 'linux' && assetById.get(9003).arch === 'x64', 'AppImage 资产没有解析成 linux/x64')
    assert(!assetById.get(9004).importable && assetById.get(9004).reason, '辅助脚本应标为不可导入并给出原因')
    const latestListed = await requestJson('GET', '/api/admin/app-releases/github/assets', null, token)
    // 不传标签时取仓库最新正式 Release。
    assert(latestListed.payload.data.tag === 'v1.1.0', `留空标签应取最新正式 Release，实际 ${latestListed.payload.data.tag}`)

    // 2. 导入：字节要真的落到服务器磁盘上，记录里的哈希与大小得跟盘上那份对得上。
    await requestJson('POST', '/api/admin/app-releases/github/import', { tag: 'v1.2.0', assetId: 9001 }, null, [401])
    const importedPayload = await importAsset(token, 'v1.2.0', 9001)
    // 导入 win32/x64 的响应。
    const imported = importedPayload.data
    // 导入后的发布记录。
    const asset9001 = githubAssets.get(9001)
    // 假 GitHub 上的 win32/x64 资产。
    assert(imported.source === 'github', `导入记录的来源应为 github，实际 ${imported.source}`)
    assert(imported.status === 'published' && imported.isLatest === true, '导入的版本没有自动发布并设为最新')
    assert(imported.version === '1.2.0' && imported.platform === 'win32' && imported.arch === 'x64', '导入记录的版本平台架构不对')
    assert(imported.fileName === asset9001.name, '导入记录没有沿用资产原文件名')
    assert(imported.notes === releaseNotes, '导入记录的更新说明没有取自 Release 正文')
    assert(imported.digestMatched === true, 'GitHub 给了摘要，导入结果应标记已核对')
    assert(Array.isArray(imported.prunedReleases) && imported.prunedReleases.length === 0, '首次导入不该清理任何历史版本')
    assert(imported.tag === 'v1.2.0' && imported.prerelease === true, '导入结果没有带回标签与预发布标记')
    const storedPackage = readStoredPackage(imported.id, '.exe')
    // 落到磁盘上的安装包。
    assert(storedPackage.equals(asset9001.bytes), '磁盘上的安装包与假 GitHub 提供的字节不一致')
    assert(imported.sizeBytes === asset9001.bytes.length, `导入记录的大小不对：${imported.sizeBytes}`)
    assert(imported.sha256 === createHash('sha256').update(asset9001.bytes).digest('hex'), '导入记录的 SHA-256 与磁盘文件不一致')
    assert((githubState.assetAuthorizations.get(9001) || '').startsWith('Bearer '), '服务端取资产时没有带上 Authorization 头')
    assert(githubState.assetDownloads === 1, `资产字节应被取走一次，实际 ${githubState.assetDownloads}`)
    assert(!listImportTemporaries().length, '导入成功后仍留有 .import-* 临时文件')

    // 3. 客户端下载：必须是本机发出的 200 字节流，不是 302 跳 GitHub。
    assert(imported.downloadUrl === `/api/app/releases/${imported.id}/download`, `下载地址不对：${imported.downloadUrl}`)
    const download = await fetch(baseUrl + imported.downloadUrl, { redirect: 'manual' })
    // 公开安装包下载响应。
    assert(download.status === 200, `安装包下载应直接回 200，实际 ${download.status}`)
    assert(!download.headers.get('location'), '安装包下载仍在往外跳转，直链没有彻底去掉')
    assert(download.headers.get('cache-control') === 'public, max-age=31536000, immutable', `本地安装包缺少强缓存头：${download.headers.get('cache-control')}`)
    const downloadedBuffer = Buffer.from(await download.arrayBuffer())
    // 下载到的安装包内容。
    assert(downloadedBuffer.equals(asset9001.bytes), '下载内容与服务器磁盘上的安装包不一致')
    assert(githubState.assetDownloads === 1, '客户端下载竟然又去取了一次 GitHub 资产')

    // 4. 幂等 + 探针自检：重复导入不新增记录；改掉源字节再导入，哈希与磁盘文件必须跟着变。
    const repeated = await importAsset(token, 'v1.2.0', 9001)
    // 重复导入同一资产的响应。
    assert(repeated.data.id === imported.id, '重复导入同一版本产生了新记录')
    asset9001.bytes[0] = asset9001.bytes[0] === 0x41 ? 0x42 : 0x41
    const reimported = await importAsset(token, 'v1.2.0', 9001)
    // 源字节被改掉后的再次导入响应。
    assert(reimported.data.id === imported.id, '覆盖导入产生了新记录')
    assert(reimported.data.sha256 !== imported.sha256, '源字节改了但记录的哈希没变，说明哈希不是真下载算出来的')
    assert(reimported.data.sha256 === createHash('sha256').update(asset9001.bytes).digest('hex'), '再次导入后的哈希与新的源字节对不上')
    assert(readStoredPackage(imported.id, '.exe').equals(asset9001.bytes), '磁盘上的安装包没有跟着覆盖')

    // 5. 摘要对不上：报可读中文错误，且不留临时文件。
    const mismatch = await requestJson('POST', '/api/admin/app-releases/github/import', { tag: 'v9.9.9-broken', assetId: 9005 }, token, [502])
    // 摘要不一致的导入响应。
    assert(mismatch.payload.message.includes('摘要'), `摘要不一致应给出可读提示，实际：${mismatch.payload.message}`)
    assert(!listImportTemporaries().length, '导入失败后残留了 .import-* 临时文件')
    const recordsAfterMismatch = await requestJson('GET', '/api/admin/app-releases', null, token)
    // 摘要校验失败后的后台记录。
    assert(!recordsAfterMismatch.payload.data.some((item) => item.version === '9.9.9'), '摘要校验失败的版本竟然入库了')

    // 6. 令牌不对：翻译成能照着改的中文错误，而不是 500。
    githubState.expectedToken = 'ghp_wrong_smoke_token'
    const badToken = await requestJson('POST', '/api/admin/app-releases/github/import', { tag: 'v1.2.0', assetId: 9001 }, token, [400])
    // 令牌错误时的导入响应。
    assert(badToken.payload.message.includes('令牌'), `令牌错误应提示去改令牌，实际：${badToken.payload.message}`)
    githubState.expectedToken = githubToken

    // 7. 只保留最近 2 个版本：v1.0.0 的安装包在 v1.1.0 导入后被回收。
    const imported100 = (await importAsset(token, 'v1.0.0', 9101)).data
    // v1.0.0 的导入记录。
    assert(imported100.prunedReleases.length === 0, '补导旧版本时不该清掉任何东西（保留窗口内只有两版）')
    assert(existsSync(join(releaseRoot, String(imported100.id), 'package.exe')), 'v1.0.0 的安装包没有落盘')
    const imported110 = (await importAsset(token, 'v1.1.0', 9102)).data
    // v1.1.0 的导入记录。
    assert(imported110.prunedReleases.length === 1 && imported110.prunedReleases[0].version === '1.0.0', `导入 v1.1.0 时应清掉 v1.0.0，实际 ${JSON.stringify(imported110.prunedReleases)}`)
    assert(!existsSync(join(releaseRoot, String(imported100.id))), 'v1.0.0 的安装包目录没有被删掉')
    const imported120 = (await importAsset(token, 'v1.2.0', 9001)).data
    // 再导一次 v1.2.0，确认已经清空的记录不会被重复清理。
    assert(imported120.prunedReleases.length === 0, '已经清理过的历史版本被重复清理了')

    const records = await requestJson('GET', '/api/admin/app-releases', null, token)
    // 清理后的后台发布记录。
    const winRecords = records.payload.data.filter((item) => item.platform === 'win32' && item.arch === 'x64')
    // win32/x64 的全部记录。
    assert(winRecords.length === 3, `win32/x64 应保留 3 条记录，实际 ${winRecords.length}`)
    assert(winRecords.filter((item) => item.isLatest).length === 1, 'win32/x64 存在多个最新版本标记')
    const byVersion = new Map(winRecords.map((item) => [item.version, item]))
    // 按版本号索引的记录。
    assert(byVersion.get('1.0.0').downloadUrl === null, '被清理的 v1.0.0 仍在对外宣称下载地址')
    assert(byVersion.get('1.1.0').downloadUrl && byVersion.get('1.2.0').downloadUrl, '保留窗口内的两版应该都还能下载')
    assert(existsSync(join(releaseRoot, String(byVersion.get('1.1.0').id), 'package.exe')), 'v1.1.0 的安装包不该被清掉')
    assert(existsSync(join(releaseRoot, String(byVersion.get('1.2.0').id), 'package.exe')), 'v1.2.0 的安装包不该被清掉')
    const latestRecord = winRecords.find((item) => item.isLatest)
    // 当前的最新版本记录。
    assert(latestRecord.downloadUrl, '最新版本永远不该被清理掉安装包')

    // 8. 安装包已被清理（老直链记录走的也是这条分支）：给可读提示而不是 500。
    const gone = await requestJson('GET', `/api/app/releases/${byVersion.get('1.0.0').id}/download`, null, null, [409])
    // 清理过的版本的下载响应。
    assert(gone.payload.message.includes('重新'), `清理过的版本应提示重新导入，实际：${gone.payload.message}`)

    // 9. 客户端检测更新的返回形状不变。
    const latest = await requestJson('GET', '/api/app/releases/latest?platform=win32&arch=x64', null, null)
    // Windows x64 最新版本响应。
    const latestData = latest.payload.data
    // 客户端拿到的最新版本。
    assert(latestData.version === '1.2.0', `最新版本应为 1.2.0，实际 ${latestData.version}`)
    assert(latestData.downloadUrl === `/api/app/releases/${latestData.id}/download`, '最新版本的下载地址形状变了')
    assert(latestData.sha256.length === 64 && latestData.sizeBytes > 0, '最新版本缺少客户端校验所需的哈希与大小')
    assert(latestData.notes === releaseNotes && latestData.fileName === asset9001.name, '最新版本的说明或文件名不对')
    assert(latestData.source === 'github' && latestData.isLatest === true, '最新版本的来源或最新标记不对')
    const darwinLatest = await requestJson('GET', '/api/app/releases/latest?platform=darwin&arch=arm64', null, null)
    // 尚未导入的 darwin/arm64 响应。
    assert(darwinLatest.payload.data === null, '没有导入过的目标不该复用别的平台的记录')

    console.log('smoke-app-release-github: ok')
  } catch (error) {
    throw new Error((error instanceof Error ? error.message : String(error)) + '\n' + serverOutput)
  } finally {
    stopServer(child)
    await new Promise((resolvePromise) => fakeGithub.close(resolvePromise))
    resetSmokeData(true)
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
