import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { formatReleaseNotesForPlainText } from '../desktop-client/src/renderer/src/utils/releaseNotes'

/**
 * 跑一次说明生成脚本，拿到它写给 Release 的原始 Markdown。
 */
function generateNotes(version: string): string {
  return execFileSync('node', ['scripts/release-notes.mjs', '--version', version, '--run', '37', '--sha', 'e6a802fe780efedff9d07d3391df19679aa758f4'], { encoding: 'utf8' })
}

// —— 生成侧：CI 写进 Release 的正文该有的形状。
const generated = generateNotes('0.0.14')
assert.match(generated, /^<!-- auto-release-notes -->/, '首行必须是覆盖标记，工作流靠它判断能不能刷新正文')
assert.match(generated, /run #37 · commit e6a802f/, '末尾要留构建来源，同一版本反复自测靠它分辨装包')
assert.ok(!/桌面端版本更新至|bump desktop client version/.test(generated), '发版提交不该出现在更新说明里')

// —— 拍平侧：确认框里只能出现纯文本。
const flattened = formatReleaseNotesForPlainText(generated)
assert.ok(!flattened.includes('<!--'), 'HTML 注释标记不能露给用户')
assert.ok(!flattened.includes('###'), '标题井号要拍掉')
assert.ok(!/^-{3,}$/m.test(flattened), '分隔线要拍掉')
assert.ok(!/^\s*-\s/m.test(flattened), '列表符号要统一成中点')
assert.match(flattened, /【修复】/, '分组标题要换成方头括号')
assert.match(flattened, /^· /m, '列表项要以中点开头')

// —— 拍平侧的逐条行为。
assert.equal(formatReleaseNotesForPlainText(''), '')
assert.equal(formatReleaseNotesForPlainText('<!-- auto-release-notes -->\n\n---\n'), '')
assert.equal(formatReleaseNotesForPlainText('## 新增\n- **粗体**与 `代码`\n'), '【新增】\n· 粗体与 代码')
assert.equal(formatReleaseNotesForPlainText('- 顶层\n  - 嵌套'), '· 顶层\n  · 嵌套')
assert.equal(formatReleaseNotesForPlainText('1. 第一步\n2. 第二步'), '1. 第一步\n2. 第二步')
assert.equal(formatReleaseNotesForPlainText('> 升级前先备份'), '升级前先备份')
assert.equal(formatReleaseNotesForPlainText('见 [迁移指南](https://example.com/guide)'), '见 迁移指南（https://example.com/guide）')
assert.equal(formatReleaseNotesForPlainText('见 [锚点](#section)'), '见 锚点')
assert.equal(formatReleaseNotesForPlainText('![截图](https://example.com/a.png)'), '截图')
assert.equal(formatReleaseNotesForPlainText('~~废弃~~ 与 *强调*'), '废弃 与 强调')
assert.equal(formatReleaseNotesForPlainText('保留 plugin_id 与 a*b 原样'), '保留 plugin_id 与 a*b 原样')
// 下划线与乘号夹在标识符里比当强调记号常见，拍平不该动它们。
assert.equal(formatReleaseNotesForPlainText('段一\n\n\n\n段二'), '段一\n\n段二')
// 摘掉注释和分隔线留下的连续空行压成一个。

console.log('smoke-release-notes: ok')
