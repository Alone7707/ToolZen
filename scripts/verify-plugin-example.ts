import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as Vue from 'vue'
import { renderToString } from '@vue/server-renderer'
import {
  buildDevPluginEntryUrl,
  ensureDevPluginServer,
  setDevPluginRoots,
  stopDevPluginServer
} from '../desktop-client/src/main/devPluginServer'

/** 临时验证脚本：确认 plugin-example 能被本地调试链路真实加载并渲染。 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const pluginDir = resolve('plugin-example')
// 模板目录。
const checks: string[] = []
// 已通过的检查项。

async function run(): Promise<void> {
  // ---- 1. 清单层：复刻 buildDevPluginRecord 的校验口径 ----
  const manifest = JSON.parse(readFileSync(join(pluginDir, 'manifest.json'), 'utf8'))
  assert(manifest.name && manifest.code, 'manifest 必须有 name 与 code')
  assert(/^[a-z][a-z0-9_]{1,49}$/.test(manifest.code), `code 不符合 snake_case 规则：${manifest.code}`)
  const entryFile = String(manifest.entry || 'index.js')
  assert(/\.(js|mjs)$/i.test(entryFile), '入口必须是 .js 或 .mjs')
  assert(!entryFile.split('/').some((s) => s === '..'), '入口路径不能跳出目录')
  assert(/^\d+\.\d+\.\d+$/.test(manifest.version), `version 必须是 semver 三段式：${manifest.version}`)
  assert(['开发工具', '效率办公', '媒体处理', '系统工具'].includes(manifest.category), `category 必须四选一：${manifest.category}`)
  assert(manifest.runtime === 'vue', 'runtime 必须是 vue')
  const allowedPermissions = ['clipboard:read', 'clipboard:write', 'network:fetch', 'file:dialog']
  for (const p of manifest.permissions || []) assert(allowedPermissions.includes(p), `权限不在白名单内：${p}`)
  assert((manifest.keywords || []).length <= 10, 'keywords 最多 10 项')
  for (const [k, v] of Object.entries(manifest.config || {})) {
    assert(['string', 'number', 'boolean'].includes(typeof v), `config.${k} 必须是 string/number/boolean`)
  }
  assert(String(manifest.icon).length <= 8, 'icon 字符图标不得超过 8 字符')
  checks.push('manifest 通过本地调试与 spec v2 的字段校验')

  // ---- 2. HTTP 层：真实托管并取回入口 ----
  setDevPluginRoots([[manifest.code, pluginDir]])
  const port = await ensureDevPluginServer()
  assert(port > 0, '静态服务未拿到端口')
  const entryUrl = buildDevPluginEntryUrl(manifest.code, entryFile, 1)
  const response = await fetch(entryUrl)
  assert(response.status === 200, `入口取回失败：HTTP ${response.status}`)
  assert((response.headers.get('content-type') || '').startsWith('text/javascript'), '入口 MIME 必须是 text/javascript')
  const source = await response.text()
  assert(source.includes('export default'), '入口必须有 default 导出')
  checks.push(`入口经 127.0.0.1:${port} 取回，MIME 与内容正确`)

  // ---- 3. 模块层：按宿主的方式加载（window.Vue + import） ----
  ;(globalThis as unknown as { window: unknown }).window = { Vue }
  const module = await import(pathToFileURL(join(pluginDir, entryFile)).href)
  const component = module.default || module.Plugin
  assert(component && typeof component === 'object', '未按规范导出 Vue 组件')
  assert(component.name, '组件应声明 name')
  checks.push(`模块加载成功，导出组件 ${component.name}`)

  // ---- 4. 渲染层：api 为 null（浏览器预览）与 api 齐全（宿主内）两条路径都要能渲染 ----
  const withoutApi = await renderToString(
    Vue.createSSRApp(component, { config: manifest.config, initialText: '', enterAction: null, api: null })
  )
  assert(withoutApi.includes('重新加载'), 'api 为 null 时应正常渲染说明文案')
  assert(withoutApi.includes('code=main'), '应展示默认进入动作')
  checks.push('api=null 时渲染正常（判空路径没有崩）')

  const mockApi = {
    copyText: async () => true,
    showNotification: async () => true,
    db: { get: () => null, put: () => true, remove: () => true },
    dbStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    onPluginEnter: () => () => {},
    onPluginOut: () => () => {},
    isDarkColors: () => true,
    isDetachedWindow: () => false,
    detachWindow: async () => true,
    setSubtitle: () => {},
    setDetachPayload: () => {},
    outPlugin: () => {},
    getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
  }
  const hostProps = {
    config: manifest.config,
    initialText: 'hello 世界\n第二行',
    enterAction: { code: 'main', type: 'text', payload: 'hello 世界' },
    api: mockApi
  }
  // 宿主内的一整套 props，独立窗口那次对照渲染要用同一份。
  const withApi = await renderToString(Vue.createSSRApp(component, hostProps))
  assert(withApi.includes('is-dark'), 'isDarkColors() 为 true 时应挂上深色 class')
  assert(withApi.includes('type=text'), '应展示传入的进入动作类型')
  // 'hello 世界\n第二行' = 5 + 1 + 2 + 1 + 3 = 12，中文与换行都按单个字符计。
  assert(withApi.includes('字符 12'), `字符统计应为 12，实际渲染：${withApi.match(/字符 \d+/)?.[0]}`)
  assert(withApi.includes('行数 2'), '行数统计应为 2')
  checks.push('api 齐全时渲染正常，统计值与进入动作均正确')

  // ---- 5. 顶栏契约：标题栏归宿主，插件不许自绘 ----
  assert(!withApi.includes('返回启动器'), '返回启动器归宿主顶栏，插件不该自己摆这个按钮')
  assert(!withApi.includes('分离为独立窗口'), '分离归宿主顶栏（双击），插件不该自己摆这个按钮')
  // 注释里提到这个属性是在警告别用，不算违规，所以先把注释剥掉再查真实声明。
  const codeWithoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  // 去掉块注释与整行行注释后的源码。
  assert(!codeWithoutComments.includes('-webkit-app-region'), '窗口拖动归宿主顶栏，插件不该再自己声明拖动区')
  assert(source.includes('setSubtitle('), '模板应演示 api.setSubtitle 写顶栏副标题')
  assert(source.includes('setDetachPayload('), '模板应演示 api.setDetachPayload 交出分离载荷')
  // 插件不再关心自己跑在哪种窗口里，同一份 props 换成独立窗口形态应当渲染出完全一样的内容。
  const detached = await renderToString(
    Vue.createSSRApp(component, { ...hostProps, api: { ...mockApi, isDetachedWindow: () => true } })
  )
  assert(detached === withApi, '标题栏归宿主后，插件内容不该再随窗口形态变化')
  checks.push('顶栏契约正确：不自绘标题栏，改用 setSubtitle / setDetachPayload')

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin-example: 端到端验证通过')
}

run()
  .catch((error) => {
    for (const item of checks) console.log(`  ✅ ${item}`)
    console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
  .finally(() => stopDevPluginServer())
