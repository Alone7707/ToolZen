#!/usr/bin/env node
/**
 * 从 git 历史生成 Release 更新说明：上一个版本 tag 到 HEAD 之间的提交，按类型归类。
 *
 * 用法:
 *   node scripts/release-notes.mjs [--version 0.0.14] [--run 42] [--sha abc123] [--to HEAD]
 *
 * 结果打到 stdout，首行是 AUTO_MARKER。工作流靠这个标记判断 Release 正文是自动生成的、
 * 可以放心覆盖；人手改过的正文没有标记，就不动它。
 *
 * 任何一步取不到东西都不抛错，只往 stderr 留一句、正文降级成一行提示——
 * 装包是几十分钟换来的，没理由让「生成说明」失败把上传一起拖下水。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const AUTO_MARKER = '<!-- auto-release-notes -->'
// 自动生成标记：只出现在首行，是「这份正文可以被下一轮构建覆盖」的唯一凭据。

const RECORD = '\x1e'
// git log 的记录分隔符，比换行安全：提交标题本身不可能包含它。
const FIELD = '\x1f'
// git log 的字段分隔符。

const BREAKING_TITLE = '不兼容变更'
// 破坏性变更单独一组、排在最前：升级前必须先看见的就是它。

const GROUPS = [
  { title: BREAKING_TITLE, keys: [] },
  { title: '新增', keys: ['feat', 'feature', '功能', '新增'] },
  { title: '修复', keys: ['fix', 'bugfix', 'hotfix', '修复'] },
  { title: '优化', keys: ['perf', 'style', '优化', '界面'] },
  { title: '重构', keys: ['refactor', '重构'] },
  { title: '文档', keys: ['docs', 'doc', '文档'] },
  { title: '其他', keys: [] },
]
// 展示顺序即数组顺序。首尾两组的 keys 都是空的，靠不上 type 匹配、只由代码显式挑中：
// 头一组收 `type!:` 标记的破坏性变更，末一组兜住谁都没认领的提交。

const SKIP_PATTERNS = [
  /版本更新至/,
  /版本更新构建/,
  /bump[-\s]+desktop[-\s]+(?:client[-\s]+)?version/i,
  /^更新\s*v?\.?[\d.]+\s*版本/,
  /^\s*v?\.?[\d.]+\s*版本更新/,
  /版本更新$/,
]
// 版本号提交自己不该出现在更新说明里：它是发版动作，不是这一版的内容。
// 故意列成一串具体写法，而不是「含版本号 + 含『版本』二字」这种模糊判断：这仓库历史里发版提交
// 有 chore: bump desktop client version to 0.0.13、bump-desktop-version-0.0.7、更新v0.0.2版本、
// v0.0.3 版本更新 好几种写法，但模糊判断会顺手吃掉「兼容 xxx 1.2.3 的 version 检查」这类真内容，
// 宁可漏掉一条发版提交，也不能漏掉一条真改动。

const INTERNAL_TYPES = new Set(['chore', 'ci', 'build', 'test', 'deps', 'release'])
// 仓库内务：CI 配置、测试、构建脚本、依赖升级。这些不是这一版的「内容」，不进给人看的更新说明。
// 真要逐条对账，footer 里那句「对比 vX.Y.Z」点进去就是 GitHub 上的完整提交列表。

/**
 * 解析 CLI 参数。
 */
function parseArgs(argv) {
  const args = { version: '', run: '', sha: '', to: 'HEAD' }
  // 默认参数：版本号缺省时回落到 desktop-client/package.json。
  const rest = [...argv]
  // 剩余参数。
  while (rest.length) {
    const token = rest.shift()
    // 当前参数。
    if (token === '--version') args.version = rest.shift() || ''
    else if (token === '--run') args.run = rest.shift() || ''
    else if (token === '--sha') args.sha = rest.shift() || ''
    else if (token === '--to') args.to = rest.shift() || 'HEAD'
  }
  return args
}

/**
 * 跑一条 git 命令，失败返回空串而不抛。
 */
function git(...cliArgs) {
  try {
    return execFileSync('git', cliArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return ''
  }
}

/**
 * git 命令是否成功（用于只看退出码、不看输出的场景）。
 */
function gitOk(...cliArgs) {
  try {
    execFileSync('git', cliArgs, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * 读桌面端当前版本号，用于排除「当前版本自己的 tag」。
 */
function readDesktopVersion() {
  try {
    return String(JSON.parse(readFileSync('desktop-client/package.json', 'utf8')).version || '')
  } catch {
    return ''
  }
}

/**
 * 把版本号规成可比较的三元组，非法值返回 null。
 */
function parseSemver(value) {
  const matched = /^(\d+)\.(\d+)\.(\d+)/.exec(value)
  // 只取主次修订三段，预发布后缀不参与比较。
  return matched ? [Number(matched[1]), Number(matched[2]), Number(matched[3])] : null
}

/**
 * a 是否严格小于 b。
 */
function isOlder(a, b) {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index]
  }
  return false
}

/**
 * 找上一个版本 tag：按版本号降序，跳过当前版本自己的 tag，取第一个确实在 HEAD 祖先链上的。
 *
 * 「在祖先链上」这个条件不能省：手动构建建 Release 时会顺带造 tag，那个 tag 可能落在别的提交上，
 * 拿它当区间起点会算出一堆无关提交、或者直接算成空区间。
 */
function findPreviousTag(currentVersion, to) {
  const currentParsed = parseSemver(currentVersion)
  // 当前版本号。
  const candidates = git('tag', '--list', 'v*').split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((tag) => ({ tag, parsed: parseSemver(tag.replace(/^v\.?/, '')) }))
    // tag 上的版本号，兼容 v0.0.7 与 v.0.0.7 两种命名。
    .filter((item) => item.parsed)
    .filter((item) => !currentParsed || isOlder(item.parsed, currentParsed))
    // 严格小于当前版本：等于的那个是本版自己的 tag。
    .sort((left, right) => (isOlder(left.parsed, right.parsed) ? 1 : -1))
  // 顺序自己排，不用 git 的 --sort=-v:refname：v.0.0.7 这种带点的命名在它眼里未必排得对，
  // 而排错的后果是起点选成了更早的版本、说明里多出一整版无关提交。
  for (const item of candidates) {
    if (gitOk('merge-base', '--is-ancestor', `${item.tag}^{commit}`, to)) return item.tag
  }
  return ''
}

/**
 * 取区间内的提交，返回 { subject, hash } 数组。
 */
function readCommits(fromTag, to) {
  const range = fromTag ? `${fromTag}..${to}` : to
  // 没有上一个 tag 时退化成「到 HEAD 的全部历史」，靠 --max-count 截断。
  const raw = git('log', range, '--no-merges', '--max-count=200', `--pretty=format:%s${FIELD}%h${RECORD}`)
  if (!raw) return []
  return raw.split(RECORD).map((record) => record.trim()).filter(Boolean).map((record) => {
    const [subject = '', hash = ''] = record.split(FIELD)
    return { subject: subject.trim(), hash: hash.trim() }
  }).filter((commit) => commit.subject)
}

/**
 * 拆出提交类型与描述：兼容 `fix(desktop): x`、`fix: x`、`fix-x`、`修复 x` 四种写法。
 */
function classify(subject) {
  const conventional = /^([A-Za-z一-龥]+)(?:\(([^)]*)\))?(!?)\s*[:：]\s*(.+)$/.exec(subject)
  // 带冒号的常规写法，冒号兼容中英文；类型后那个 ! 是 conventional commits 的破坏性变更标记。
  if (conventional) {
    return {
      type: conventional[1].toLowerCase(),
      scope: conventional[2] || '',
      breaking: conventional[3] === '!',
      text: conventional[4].trim(),
    }
  }
  const dashed = /^(feat|fix|perf|refactor|docs|chore|build|ci|test|style)-(.+)$/i.exec(subject)
  // 早期那批 fix-xxx-yyy 的写法。
  if (dashed) return { type: dashed[1].toLowerCase(), scope: '', breaking: false, text: dashed[2].replace(/-/g, ' ').trim() }
  const chinese = /^(修复|新增|功能|优化|重构|文档|界面)\s*[:：]?\s*(.+)$/.exec(subject)
  // 纯中文开头、不带冒号的写法。
  if (chinese) return { type: chinese[1], scope: '', breaking: false, text: chinese[2].trim() }
  return { type: '', scope: '', breaking: false, text: subject }
}

/**
 * 生成正文。
 */
function buildNotes({ version, run, sha, to }) {
  const currentVersion = version || readDesktopVersion()
  // 当前版本号。
  const previousTag = findPreviousTag(currentVersion, to)
  // 区间起点。
  const commits = readCommits(previousTag, to)
  // 区间内提交。

  const buckets = new Map(GROUPS.map((group) => [group.title, []]))
  // 分组容器，键就是展示标题。
  const seen = new Set()
  // 已收录的描述，用于去重：改完又改、cherry-pick 都会出现同名标题。

  for (const commit of commits) {
    if (SKIP_PATTERNS.some((pattern) => pattern.test(commit.subject))) continue
    const { type, scope, text, breaking } = classify(commit.subject)
    if (type && INTERNAL_TYPES.has(type)) continue
    // 内务提交（CI/测试/构建/依赖）不进给人看的说明；认不出类型的不算内务，照样进「其他」。
    const label = scope ? `${scope}：${text}` : text
    // 带 scope 的提交把 scope 前置，看得出改的是哪一块。
    const dedupeKey = label.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const group = breaking
      ? GROUPS[0]
      : GROUPS.find((item) => item.keys.length && item.keys.includes(type)) || GROUPS[GROUPS.length - 1]
    // 破坏性变更优先进「不兼容变更」，哪怕它同时是 feat 或 refactor；
    // 认不出类型的一律进「其他」，不丢内容。
    buckets.get(group.title).push(`- ${label}（${commit.hash}）`)
  }

  const sections = GROUPS
    .filter((group) => buckets.get(group.title).length > 0)
    .map((group) => `### ${group.title}\n${buckets.get(group.title).join('\n')}`)
  // 空分组不出现，免得正文里一堆光秃秃的标题。

  const lines = [AUTO_MARKER, '']
  if (sections.length) lines.push(sections.join('\n\n'))
  else lines.push('- 本次仅重新构建安装包，没有代码变更。')

  const footer = [previousTag ? `对比 ${previousTag}` : '首个记录版本']
  // 构建来源留在末尾：同一个版本反复自测时，靠它分辨当前挂着的装包是哪一轮产的。
  if (run) footer.push(`run #${run}`)
  if (sha) footer.push(`commit ${sha.slice(0, 7)}`)
  lines.push('', '---', footer.join(' · '))

  return lines.join('\n')
}

const args = parseArgs(process.argv.slice(2))
// CLI 参数。
if (!gitOk('rev-parse', '--git-dir')) {
  process.stderr.write('release-notes: 不在 git 仓库里，输出降级正文。\n')
  process.stdout.write(`${AUTO_MARKER}\n\n- 自动构建的安装包。\n`)
} else {
  process.stdout.write(`${buildNotes(args)}\n`)
}
