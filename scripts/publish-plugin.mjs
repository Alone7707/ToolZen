#!/usr/bin/env node
/**
 * 把本地插件 dist 构建目录打成 zip 上传到 ToolZen 商店后台（三方插件规格 v2）。
 *
 * 用法:
 *   node scripts/publish-plugin.mjs <pluginDir>/dist \
 *     --api http://localhost:3000 --username dev1 --password secret \
 *     [--register] [--submit] [--publish]
 *
 * 流程: (可选注册) → 登录 → 打包 zip → POST /api/dev/plugins/:code/package → (可选 submit / publish)
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import JSZip from 'jszip'

const allowedExtensions = new Set(['.js', '.mjs', '.json', '.css', '.md', '.svg', '.txt', '.png', '.jpg', '.jpeg', '.webp', '.gif'])
// 上传文件扩展名白名单（与服务端一致）。

/**
 * 解析 CLI 参数。
 */
function parseArgs(argv) {
  const args = { dir: '', api: 'http://localhost:3000', username: '', password: '', register: false, submit: false, publish: false }
  // 默认参数。
  const rest = [...argv]
  // 剩余参数。
  while (rest.length) {
    const token = rest.shift()
    // 当前参数。
    if (token === '--api') args.api = String(rest.shift() || args.api).replace(/\/$/, '')
    else if (token === '--username') args.username = String(rest.shift() || '')
    else if (token === '--password') args.password = String(rest.shift() || '')
    else if (token === '--register') args.register = true
    else if (token === '--submit') args.submit = true
    else if (token === '--publish') args.publish = true
    else if (!args.dir && token && !token.startsWith('-')) args.dir = resolve(token)
  }
  return args
}

/**
 * 递归收集插件目录内的可上传文件。
 */
function collectFiles(rootDir, currentDir = rootDir) {
  const files = []
  // 收集结果。
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const absolute = join(currentDir, entry.name)
    // 绝对路径。
    if (entry.isDirectory()) {
      files.push(...collectFiles(rootDir, absolute))
      continue
    }
    const extension = extname(entry.name).toLowerCase()
    // 扩展名。
    if (!allowedExtensions.has(extension)) {
      console.warn('跳过非白名单文件: ' + relative(rootDir, absolute))
      continue
    }
    files.push({ path: relative(rootDir, absolute).split('\\').join('/'), absolute })
  }
  return files
}

/**
 * 把插件目录打成上传用的 zip：包根直接是 manifest.json，与服务端期望的结构一致。
 */
async function buildPackageZip(files) {
  const zip = new JSZip()
  // 待上传的压缩包。
  for (const file of files) zip.file(file.path, readFileSync(file.absolute))
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/**
 * 调用后台接口并断言成功。
 */
async function request(api, method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' }
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(api + path, { method, headers, body: body == null ? undefined : JSON.stringify(body) })
  // HTTP 响应。
  const payload = await response.json().catch(() => null)
  // 响应体。
  if (!response.ok || payload?.code !== 200) {
    const issues = Array.isArray(payload?.data) ? '\n  - ' + payload.data.join('\n  - ') : ''
    throw new Error(method + ' ' + path + ' 失败(' + response.status + '): ' + (payload?.message || '未知错误') + issues)
  }
  return payload
}

/**
 * 上传插件包 zip（application/zip）。
 */
async function uploadPackage(api, code, zipBuffer, token) {
  const headers = { 'Content-Type': 'application/zip' }
  // 请求头。
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch(api + '/api/dev/plugins/' + encodeURIComponent(code) + '/package', { method: 'POST', headers, body: zipBuffer })
  // HTTP 响应。
  const payload = await response.json().catch(() => null)
  // 响应体。
  if (!response.ok || payload?.code !== 200) {
    const issues = Array.isArray(payload?.data) ? '\n  - ' + payload.data.join('\n  - ') : ''
    throw new Error('上传插件包失败(' + response.status + '): ' + (payload?.message || '未知错误') + issues)
  }
  return payload
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  // CLI 参数。
  if (!args.dir || !args.username || !args.password) {
    console.error('用法: node scripts/publish-plugin.mjs <pluginDir> --username <u> --password <p> [--api url] [--register] [--submit] [--publish]')
    process.exit(1)
  }
  const manifestPath = join(args.dir, 'manifest.json')
  // manifest 路径。
  if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
    throw new Error('目录内缺少 manifest.json: ' + args.dir)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  // 插件 manifest。
  if (!manifest.code) throw new Error('manifest.json 缺少 code 字段')
  const files = collectFiles(args.dir)
  // 待打包文件列表。
  const zipBuffer = await buildPackageZip(files)
  // 打包好的插件包。
  console.log('准备上传 ' + manifest.code + '@' + (manifest.version || '?') + '，' + files.length + ' 个文件打包成 ' + Math.round(zipBuffer.length / 1024) + ' KB 的 zip → ' + args.api)

  if (args.register) {
    await request(args.api, 'POST', '/api/auth/register', { username: args.username, password: args.password, nickname: args.username })
      .then(() => console.log('已注册开发者账号 ' + args.username))
      .catch((error) => console.warn('注册跳过: ' + error.message))
  }
  const login = await request(args.api, 'POST', '/api/auth/login', { username: args.username, password: args.password })
  // 登录响应。
  const token = login.data.token
  // JWT。
  const uploaded = await uploadPackage(args.api, manifest.code, zipBuffer, token)
  console.log(uploaded.message)
  if (args.submit || args.publish) {
    const submitted = await request(args.api, 'POST', '/api/dev/plugins/' + manifest.code + '/submit', null, token)
    console.log(submitted.message)
  }
  if (args.publish) {
    const published = await request(args.api, 'POST', '/api/dev/plugins/' + manifest.code + '/publish', null, token)
    console.log(published.message)
  }
  console.log('完成。商店目录: GET ' + args.api + '/api/store/plugins')
}

main().catch((error) => {
  console.error(error.message || error)
  process.exit(1)
})
