import { spawn, spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const port = Number(process.env.SMOKE_PORT || 3911)
// Smoke server port.
const baseUrl = 'http://127.0.0.1:' + port
// Smoke server base URL.
const dataPath = join(process.cwd(), 'data', 'server-data.json')
// JSON fallback data path.
const timeoutMs = 30000
// Server startup timeout.

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function request(method, path, body, token, expectedStatuses = [200]) {
  const headers = { 'Content-Type': 'application/json' }
  // Request headers.
  if (token) headers.Authorization = 'Bearer ' + token
  const controller = new AbortController()
  // Per-request timeout controller.
  const timer = setTimeout(() => controller.abort(), Number(process.env.SMOKE_REQUEST_TIMEOUT || 15000))
  // Per-request timeout handle.
  let response
  try {
    response = await fetch(baseUrl + path, { method, headers, body: body == null ? undefined : JSON.stringify(body), signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
  // HTTP response.
  const text = await response.text()
  // Response text.
  const payload = text ? JSON.parse(text) : null
  // Parsed response payload.
  assert(expectedStatuses.includes(response.status), method + ' ' + path + ' expected ' + expectedStatuses.join('/') + ' but got ' + response.status + ': ' + text)
  return { status: response.status, payload }
}

async function waitForServer() {
  const startedAt = Date.now()
  // Wait start time.
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(baseUrl + '/api/health/db')
      // Health response.
      if (response.ok) return
    } catch {
      await delay(500)
    }
  }
  throw new Error('server did not become ready')
}

async function run() {
  if (existsSync(dataPath)) rmSync(dataPath, { force: true })

  const child = spawn(process.execPath, ['server/dist/main.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), DB_CONNECT_RETRIES: '0', JWT_SECRET: 'smoke_secret', DB_DATABASE: process.env.SMOKE_DB_DATABASE || 'personal_tools_smoke', STORAGE_MODE: process.env.STORAGE_MODE || 'json' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // Server child process.

  child.stdout.on('data', (chunk) => process.stdout.write('[server] ' + chunk.toString()))
  child.stderr.on('data', (chunk) => process.stderr.write('[server] ' + chunk.toString()))

  try {
    await waitForServer()
    const suffix = String(Date.now())
    // Unique test suffix.
    const userA = 'smoke_a_' + suffix
    // First smoke user.
    const userB = 'smoke_b_' + suffix
    // Second smoke user.
    const emailA = userA + '@demo.local'
    // First smoke email.
    const emailB = userB + '@demo.local'
    // Second smoke email.

    const registerA = await request('POST', '/api/auth/register', { username: userA, password: '123456', nickname: 'A', email: emailA, avatar: 'https://example.com/a.png' })
    assert(registerA.payload.data.avatar === 'https://example.com/a.png', 'register A avatar missing')
    const loginTokenA = await request('POST', '/api/auth/login', { username: userA, password: '123456' })
    const tokenA = loginTokenA.payload.data.token
    assert(tokenA, 'login after register A did not return token')
    await request('GET', '/api/user/profile', null, 'invalid.jwt.token', [401])

    const duplicateEmail = await request('POST', '/api/auth/register', { username: userB + '_duplicate', password: '123456', email: emailA }, null, [409])
    assert(duplicateEmail.status === 409, 'duplicate email did not fail')

    await request('POST', '/api/auth/register', { username: userB, password: '123456', nickname: 'B', email: emailB })
    const loginTokenB = await request('POST', '/api/auth/login', { username: userB, password: '123456' })
    const tokenB = loginTokenB.payload.data.token
    assert(tokenB, 'login after register B did not return token')

    const loginA = await request('POST', '/api/auth/login', { username: userA, password: '123456' })
    assert(loginA.payload.data.token, 'login A did not return token')

    const nextEmailA = userA + '.next@demo.local'
    // Updated first user email.
    const profileA = await request('PUT', '/api/user/profile', { nickname: 'A2', email: nextEmailA, avatar: 'https://example.com/a2.png' }, tokenA)
    assert(profileA.payload.data.email === nextEmailA, 'profile email update failed')
    assert(profileA.payload.data.avatar === 'https://example.com/a2.png', 'profile avatar update failed')

    await request('PUT', '/api/user/profile', { nickname: 'A3', email: emailB }, tokenA, [409])
    await request('PUT', '/api/user/password', { oldPassword: 'bad', newPassword: 'abcdef' }, tokenA, [400])
    await request('PUT', '/api/user/password', { oldPassword: '123456', newPassword: 'abcdef' }, tokenA)
    await request('POST', '/api/auth/login', { username: userA, password: 'abcdef' })

    const createdLink = await request('POST', '/api/quick-links', { title: 'Smoke Link', url: 'https://example.com/smoke', keywords: 'smoke,link', category: 'Test' }, tokenA)
    const linkId = createdLink.payload.data.id
    // Created quick link id.
    const linksA = await request('GET', '/api/quick-links?keyword=smoke', null, tokenA)
    assert(linksA.payload.data.some((item) => item.id === linkId), 'quick link search did not include created link')
    const linksB = await request('GET', '/api/quick-links?keyword=smoke', null, tokenB)
    assert(!linksB.payload.data.some((item) => item.id === linkId), 'quick link leaked to user B')
    await request('POST', '/api/quick-links/' + linkId + '/open', null, tokenA)
    const openedLinks = await request('GET', '/api/quick-links?keyword=smoke', null, tokenA)
    assert(openedLinks.payload.data.find((item) => item.id === linkId).openCount === 1, 'quick link open count failed')

    const createdClipboard = await request('POST', '/api/clipboard', { contentType: 'text', content: 'smoke clipboard text', sourceApp: 'smoke' }, tokenA)
    const clipboardId = createdClipboard.payload.data.id
    // Created clipboard id.
    await request('POST', '/api/clipboard', { contentType: 'text', content: 'password=secret-token', sourceApp: 'smoke' }, tokenA, [400])
    await request('POST', '/api/clipboard/' + clipboardId + '/favorite', null, tokenA)
    const clipboardA = await request('GET', '/api/clipboard?keyword=clipboard', null, tokenA)
    assert(clipboardA.payload.data.some((item) => item.id === clipboardId), 'clipboard search missing item')
    const clipboardB = await request('GET', '/api/clipboard?keyword=clipboard', null, tokenB)
    assert(!clipboardB.payload.data.some((item) => item.id === clipboardId), 'clipboard leaked to user B')

    const command = await request('POST', '/api/commands', { commandName: 'Smoke Command', commandKey: 'smoke', commandType: 'open_url', commandValue: 'https://example.com/cmd' }, tokenA)
    const commandId = command.payload.data.id
    // Created command id.
    await request('POST', '/api/commands/' + commandId + '/run', null, tokenA)
    const commandsA = await request('GET', '/api/commands', null, tokenA)
    assert(commandsA.payload.data.find((item) => item.id === commandId).runCount === 1, 'command run count failed')
    const scriptCommand = await request('POST', '/api/commands', { commandName: 'Script Command', commandKey: 'script', commandType: 'script', commandValue: 'echo unsafe' }, tokenA)
    await request('POST', '/api/commands/' + scriptCommand.payload.data.id + '/run', null, tokenA, [403])

    const pluginsA = await request('GET', '/api/plugins?keyword=json', null, tokenA)
    assert(pluginsA.payload.data.some((item) => item.code === 'json_formatter'), 'builtin plugin missing')
    const localPluginCode = 'smoke_plugin_' + suffix
    // Local smoke plugin code.
    const localPlugin = await request('POST', '/api/plugins', { name: 'Smoke Plugin', code: localPluginCode, description: 'Smoke plugin', keywords: ['smoke'], pluginType: 'builtin', permissions: ['clipboard:read'] }, tokenA)
    assert(localPlugin.payload.data.pluginType !== 'builtin', 'user-created plugin escalated to builtin')
    const userPluginsA = await request('GET', '/api/user/plugins', null, tokenA)
    assert(userPluginsA.payload.data.some((item) => item.code === localPlugin.payload.data.code), 'local plugin missing for user A')
    const userPluginsB = await request('GET', '/api/user/plugins', null, tokenB)
    assert(!userPluginsB.payload.data.some((item) => item.code === localPlugin.payload.data.code), 'local plugin leaked to user B')
    await request('POST', '/api/plugins/' + localPlugin.payload.data.id + '/settings', { settings: [{ key: 'auto_copy', value: 'true', type: 'boolean' }] }, tokenA)
    await request('POST', '/api/user/plugins/' + localPlugin.payload.data.id + '/disable', null, tokenA)
    await request('POST', '/api/user/plugins/' + localPlugin.payload.data.id + '/enable', null, tokenA)

    const search = await request('GET', '/api/search?keyword=smoke', null, tokenA)
    assert(search.payload.data.length > 0, 'search returned no smoke results')
    const history = await request('GET', '/api/search-history', null, tokenA)
    assert(history.payload.data.some((item) => item.keyword === 'smoke'), 'search history missing smoke keyword')
    const logs = await request('GET', '/api/logs', null, tokenA)
    assert(logs.payload.data.length > 0, 'logs are empty')

    console.log('smoke-server: ok')
  } finally {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
    child.unref()
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})



