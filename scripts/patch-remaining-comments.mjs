import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 收尾修复：极少数注释同时含乱码与已被误替换的中文，字节流从中间断开，
 * 通用还原逻辑无法处理。这里按 ASCII 锚点（函数签名）定位，直接改写其上方的文档注释。
 */

const FIXES = [
  { path: 'server/src/main.ts', anchor: 'function withUserPluginConfigs(', comment: '/** 生成带当前用户配置的插件列表。*/' }
]

for (const fix of FIXES) {
  const lines = readFileSync(fix.path, 'utf8').split('\n')
  // 文件内容按行。
  const index = lines.findIndex((line) => line.startsWith(fix.anchor))
  // 锚点行下标。
  if (index < 1) {
    console.log(`${fix.path}: 未找到锚点 ${fix.anchor}`)
    continue
  }
  if (!lines[index - 1].trimStart().startsWith('/**')) {
    console.log(`${fix.path}: 锚点上方不是文档注释，跳过`)
    continue
  }

  console.log(`${fix.path}:${index}`)
  console.log(`  旧: ${lines[index - 1]}`)
  console.log(`  新: ${fix.comment}`)
  lines[index - 1] = fix.comment
  writeFileSync(fix.path, lines.join('\n'), 'utf8')
}
