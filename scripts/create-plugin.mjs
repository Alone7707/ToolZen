#!/usr/bin/env node
/**
 * 从 plugins/_template 生成新的 AToolBox 远程 Vue 插件目录。
 * 用法: node scripts/create-plugin.mjs <code> [--name "显示名"] [--out server/public/plugins]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
// 脚本目录。
const root = resolve(__dirname, '..')
// 仓库根。
const templateDir = join(root, 'plugins', '_template')
// 模板目录。

/**
 * 解析 CLI 参数。
 */
function parseArgs(argv) {
  const args = { code: '', name: '', out: join(root, 'server', 'public', 'plugins') }
  // 默认输出到官方插件静态目录。
  const rest = [...argv]
  // 剩余参数。
  while (rest.length) {
    const token = rest.shift()
    // 当前参数。
    if (token === '--name') {
      args.name = String(rest.shift() || '').trim()
      continue
    }
    if (token === '--out') {
      args.out = resolve(String(rest.shift() || args.out).trim())
      continue
    }
    if (!args.code && token && !token.startsWith('-')) {
      args.code = token.trim()
    }
  }
  return args
}

/**
 * 校验插件 code。
 */
function assertCode(code) {
  if (!/^[a-z][a-z0-9_]*$/.test(code)) {
    throw new Error('code 须为 snake_case 小写字母开头，如 color_picker')
  }
}

/**
 * 将模板中的占位符替换为实际值。
 */
function applyPlaceholders(text, code, name) {
  return text
    .replaceAll('__CODE__', code)
    .replaceAll('__NAME__', name)
}

/**
 * 递归复制模板并替换占位符。
 */
function copyTemplate(fromDir, toDir, code, name) {
  mkdirSync(toDir, { recursive: true })
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    const from = join(fromDir, entry.name)
    // 源路径。
    const to = join(toDir, entry.name)
    // 目标路径。
    if (entry.isDirectory()) {
      copyTemplate(from, to, code, name)
      continue
    }
    const raw = readFileSync(from, 'utf8')
    // 模板原文。
    writeFileSync(to, applyPlaceholders(raw, code, name), 'utf8')
  }
}

/** 创建插件工程并输出开发提示。 */
function main() {
  const { code, name, out } = parseArgs(process.argv.slice(2))
  // CLI 参数。
  if (!code) {
    console.error('用法: node scripts/create-plugin.mjs <code> [--name "显示名"] [--out dir]')
    process.exit(1)
  }
  assertCode(code)
  if (!existsSync(templateDir)) {
    throw new Error('缺少模板目录: ' + templateDir)
  }
  const folder = code.startsWith('demo_') ? code.replace(/_/g, '-') : `demo-${code.replace(/_/g, '-')}`
  // 默认文件夹名 demo-xxx。
  const targetDir = join(out, folder)
  // 输出目录。
  if (existsSync(targetDir)) {
    throw new Error('目录已存在: ' + targetDir)
  }
  const displayName = name || code
  // 显示名。
  copyTemplate(templateDir, targetDir, code, displayName)
  const manifestPath = join(targetDir, 'manifest.json')
  // manifest 路径。
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    // 已写占位符后的 manifest。
    manifest.code = code
    manifest.name = displayName
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  }
  console.log('已创建插件: ' + targetDir)
  console.log('下一步:')
  console.log('  1. 编辑 src/App.vue / manifest.json')
  console.log('  2. 在插件目录执行 pnpm install 和 pnpm dev')
  console.log('  3. 在客户端开发者专区选择 dist 目录')
  console.log('  4. 开发完成后上传 dist 目录')
}

main()
