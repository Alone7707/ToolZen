import { readFileSync, writeFileSync } from 'node:fs'

const path = 'server/src/main.ts'
// 目标文件。
const original = readFileSync(path, 'utf8')
// 原始内容。
let lines = original.split('\n')
// 按行拆分。

/** 删除从 startLine 起、到其后首个顶层 `}` 为止的整段（含前一行文档注释与后续空行）。 */
function dropFunctions(startPredicate, endPredicate) {
  const start = lines.findIndex(startPredicate)
  if (start < 0) return false
  const tail = lines.findIndex((line, index) => index > start && endPredicate(line, index))
  if (tail < 0) return false
  const close = lines.findIndex((line, index) => index >= tail && line === '}')
  if (close < 0) return false
  let from = start
  // 起始行，若上一行是文档注释则一并删除。
  if (from > 0 && lines[from - 1].trimStart().startsWith('/**')) from -= 1
  let to = close
  // 结束行，连带其后的空行。
  while (lines[to + 1] === '') to += 1
  lines.splice(from, to - from + 1)
  return true
}

/** 删除某个声明行及其紧随的单行注释。 */
function dropDeclaration(prefix) {
  const index = lines.findIndex((line) => line.startsWith(prefix))
  if (index < 0) return false
  const count = lines[index + 1] && lines[index + 1].startsWith('//') ? 2 : 1
  lines.splice(index, count)
  return true
}

/** 替换某个声明行上方的文档注释。 */
function retitle(prefix, comment) {
  const index = lines.findIndex((line) => line.startsWith(prefix))
  if (index < 1) return false
  if (!lines[index - 1].trimStart().startsWith('/**')) return false
  lines[index - 1] = comment
  return true
}

const dropped = dropFunctions(
  (line) => line.startsWith('function readLocalDatabase('),
  (line) => line.startsWith('function writeLocalDatabase(')
)
console.log('删除 readLocalDatabase / writeLocalDatabase：' + (dropped ? '成功' : '未找到'))
console.log('删除 dataPath：' + (dropDeclaration('const dataPath = ') ? '成功' : '未找到'))
console.log('删除 storageMode：' + (dropDeclaration("let storageMode: 'mysql' | 'json'") ? '成功' : '未找到'))
console.log('替换 readDatabase 注释：' + (retitle('function readDatabase(): Database {', '/** 读取当前请求周期内的数据库快照。 */') ? '成功' : '未找到'))
console.log('替换 writeDatabase 注释：' + (retitle('async function writeDatabase(', '/** 写入快照并全量持久化到 MySQL。 */') ? '成功' : '未找到'))
console.log('替换 initializeStorage 注释：' + (retitle('async function initializeStorage(', '/** 初始化存储层：连接 MySQL，失败则终止进程。 */') ? '成功' : '未找到'))
console.log('替换 readDatabaseFromMysql 注释：' + (retitle('async function readDatabaseFromMysql(', '/** 从 MySQL 读取完整数据快照。 */') ? '成功' : '未找到'))
console.log('替换 persistDatabaseToMysql 注释：' + (retitle('async function persistDatabaseToMysql(', '/** 将完整数据快照持久化到 MySQL。 */') ? '成功' : '未找到'))

let content = lines.join('\n')
// 删除后的内容。

const fsImport = content.match(/^import \{[^}]*\} from 'node:fs'\n/m)
// node:fs 导入语句。
if (fsImport) {
  const body = content.slice(fsImport.index + fsImport[0].length)
  // 导入之后的正文。
  const used = ['existsSync', 'mkdirSync', 'readFileSync', 'writeFileSync'].filter((name) => new RegExp(`\\b${name}\\b`).test(body))
  // 正文中仍在使用的 fs 方法。
  if (!used.length) {
    content = content.replace(fsImport[0], '')
    console.log('删除未使用的 node:fs 导入：成功')
  } else {
    content = content.replace(fsImport[0], `import { ${used.join(', ')} } from 'node:fs'\n`)
    console.log('收敛 node:fs 导入为：' + used.join(', '))
  }
}

if (content !== original) writeFileSync(path, content, 'utf8')
console.log('完成。')
