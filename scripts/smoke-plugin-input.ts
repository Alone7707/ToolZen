/**
 * 输入模拟的**参数收窄**烟测（纯逻辑，不碰原生模块、不动鼠标键盘）。
 *
 * ## 为什么单独测这一层
 *
 * 插件传来的东西可能是任何形状：不认识的键名、半个坐标、空文本、不存在的路径。
 * 收窄错了的后果不是「少一个功能」，而是**往用户窗口里敲进意料之外的字符、让鼠标自己动一下**。
 * 这是整个插件 API 面里唯一能操作操作系统输入设备的能力，所以每条拒绝路径都要有断言。
 *
 * 收窄全部在 `inputSimulateCore.ts` 里，这个文件不 import electron，烟测能直接跑。
 * 真实输入链路（真的按键、真的拖鼠标）另有一份需要 Electron 的脚本，不放在日常烟测里——
 * 那会移动正在用电脑的人的鼠标。
 *
 * 跑法：pnpm run smoke:plugin-input
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

async function run(): Promise<void> {
  const {
    resolveKeyName,
    resolveModifierNames,
    normalizePoint,
    normalizeMouseAction,
    validateTypeText,
    normalizeExistingPaths,
    MAX_TYPE_LENGTH
  } = await import('../desktop-client/src/main/inputSimulateCore.ts')

  // ---- 1. 按键名映射 ----
  {
    // uTools 风格的短名。
    assert(resolveKeyName('enter') === 'Return', 'enter 应当映射到 Return')
    assert(resolveKeyName('ENTER') === 'Return', '大小写不敏感')
    assert(resolveKeyName('ctrl') === 'LeftControl', 'ctrl 应当映射到 LeftControl')
    assert(resolveKeyName('command') === 'LeftSuper', 'command 应当映射到 LeftSuper')
    assert(resolveKeyName('cmd') === 'LeftSuper', 'cmd 是 command 的别名')
    // 单个字母与数字。
    assert(resolveKeyName('v') === 'V', "小写 v 应当映射到大写键名 V")
    assert(resolveKeyName('5') === 'Num5', "数字 5 应当映射到 Num5")
    // 功能键。
    assert(resolveKeyName('f1') === 'F1', 'f1 应当映射到 F1')
    assert(resolveKeyName('f24') === 'F24', 'f24 是最高一档')
    assert(resolveKeyName('f25') === null, 'f25 不存在，必须拒绝而不是就近取一个')
    // 符号键。
    assert(resolveKeyName('-') === 'Minus', '减号应当有映射')
    assert(resolveKeyName('/') === 'Slash', '斜杠应当有映射')
    // 拒绝路径。
    assert(resolveKeyName('definitely-not-a-key') === null, '不认识的键名必须回 null，绝不猜')
    assert(resolveKeyName('') === null, '空键名必须拒绝')
    assert(resolveKeyName('   ') === null, '纯空白必须拒绝')
    assert(resolveKeyName(null) === null, 'null 必须拒绝')
    assert(resolveKeyName(42) === null, '数字类型必须拒绝（只接受字符串）')
    assert(resolveKeyName({}) === null, '对象必须拒绝')
    checks.push('按键名映射：短名 / 字母 / 数字 / 功能键 / 符号全覆盖，不认识的返回 null')
  }

  // ---- 2. 修饰键：一项坏就整次作废 ----
  {
    assert(JSON.stringify(resolveModifierNames(null)) === '[]', '没给修饰键是合法的，回空数组')
    assert(JSON.stringify(resolveModifierNames(undefined)) === '[]', 'undefined 同样回空数组')
    assert(JSON.stringify(resolveModifierNames(['ctrl', 'shift'])) === '["LeftControl","LeftShift"]', '多项修饰键按顺序解析')
    assert(JSON.stringify(resolveModifierNames('ctrl')) === '["LeftControl"]', '单个字符串也接受')
    // 关键：一项不认识就整组 null，不是跳过坏的那个。
    // 跳过会让「Ctrl+Shift+X」变成「Ctrl+X」——用户以为按了组合键，实际按了另一个。
    assert(resolveModifierNames(['ctrl', 'bogus']) === null, '有坏项必须整组拒绝（不能跳过）')
    assert(resolveModifierNames([null]) === null, 'null 项必须拒绝')
    checks.push('修饰键：一项无法识别就整组作废（半个组合键比不按更糟）')
  }

  // ---- 3. 坐标收窄 ----
  {
    assert(JSON.stringify(normalizePoint(100, 200)) === '{"x":100,"y":200}', '正常坐标原样保留')
    assert(JSON.stringify(normalizePoint(100.6, 200.4)) === '{"x":101,"y":200}', '小数取整')
    assert(JSON.stringify(normalizePoint(-500, -300)) === '{"x":-500,"y":-300}', '负坐标合法（多显示器）')
    // 拒绝路径。
    assert(normalizePoint('100', 200) === null, "字符串数字必须拒绝（Number('') 会变成 0）")
    assert(normalizePoint(100, '200') === null, '只给一个字符串也要拒绝')
    assert(normalizePoint(NaN, 0) === null, 'NaN 必须拒绝')
    assert(normalizePoint(Infinity, 0) === null, 'Infinity 必须拒绝')
    assert(normalizePoint(-Infinity, 0) === null, '-Infinity 必须拒绝')
    assert(normalizePoint(null, 0) === null, 'null 必须拒绝')
    assert(normalizePoint(undefined, 0) === null, 'undefined 必须拒绝')
    assert(normalizePoint([], 0) === null, '数组必须拒绝（Number([]) === 0）')
    assert(normalizePoint(true, 0) === null, '布尔必须拒绝（Number(true) === 1）')
    checks.push('坐标收窄：负坐标合法，字符串 / NaN / Infinity / 布尔 / 数组一律拒绝')
  }

  // ---- 4. 鼠标动作收窄 ----
  {
    assert(normalizeMouseAction('click') === 'click', 'click 应保留')
    assert(normalizeMouseAction('double-click') === 'double-click', '双击应保留')
    assert(normalizeMouseAction('right-click') === 'right-click', '右键应保留')
    // 不认识的当普通点击：这是唯一一处「宽容」，因为点错的后果最小（相比不点，用户至少看到反馈）。
    assert(normalizeMouseAction('triple-click') === 'click', '不认识的动作用普通点击兜底')
    assert(normalizeMouseAction(undefined) === 'click', 'undefined 用普通点击兜底')
    checks.push('鼠标动作收窄：三种动作精确匹配，其余一律退化为普通点击')
  }

  // ---- 5. 逐字输入的字符集限制 ----
  {
    assert(validateTypeText('abc123') === null, '纯 ASCII 应当通过')
    assert(validateTypeText('Hello World!') === null, '含空格与标点的 ASCII 应当通过')
    assert(validateTypeText('line1\nline2') === null, '换行应当通过')
    assert(validateTypeText('a\tb') === null, '制表符应当通过')

    // 中文与 Emoji 必须拒绝：底层打不出来（实测全空），半截内容比不打更糟。
    const chinese = validateTypeText('你好')
    assert(chinese && chinese.code === 'invalid', '中文必须拒绝')
    assert(chinese.message.includes('ASCII'), `中文的提示要说明只支持 ASCII：${chinese.message}`)

    const emoji = validateTypeText('😀')
    assert(emoji && emoji.code === 'invalid', 'Emoji 必须拒绝')

    const mixed = validateTypeText('a中')
    assert(mixed && mixed.code === 'invalid', '混合内容也必须拒绝（不能只打前半截）')

    const empty = validateTypeText('')
    assert(empty && empty.code === 'invalid', '空文本必须拒绝')

    // 控制字符（除换行/制表）也拒绝：它们会让目标程序产生意外行为。
    const control = validateTypeText('a\u0001b')
    assert(control && control.code === 'invalid', '控制字符必须拒绝')

    // 超长拒绝。
    const tooLong = validateTypeText('a'.repeat(MAX_TYPE_LENGTH + 1))
    assert(tooLong && tooLong.code === 'invalid', '超长必须拒绝')
    assert(validateTypeText('a'.repeat(MAX_TYPE_LENGTH)) === null, '上限本身应当通过')
    checks.push(`逐字输入：只放行 ASCII 可打印字符 + 换行/制表，长度上限 ${String(MAX_TYPE_LENGTH)}`)
  }

  // ---- 6. 路径收窄：只留存在的、去重 ----
  {
    const existing = new Set(['/a.txt', '/b.txt'])
    const probe = (path: string): boolean => existing.has(path)

    assert(JSON.stringify(normalizeExistingPaths(['/a.txt'], probe)) === '["/a.txt"]', '存在的路径保留')
    assert(JSON.stringify(normalizeExistingPaths(['/a.txt', '/b.txt'], probe)) === '["/a.txt","/b.txt"]', '多个保留顺序')
    // 不存在的剔除：放进剪贴板只会让目标程序弹一句系统报错。
    assert(JSON.stringify(normalizeExistingPaths(['/a.txt', '/missing.txt'], probe)) === '["/a.txt"]', '不存在的必须剔除')
    // 去重。
    assert(JSON.stringify(normalizeExistingPaths(['/a.txt', '/a.txt'], probe)) === '["/a.txt"]', '重复路径去重')
    // 空白剔除。
    assert(JSON.stringify(normalizeExistingPaths(['', '   ', '/a.txt'], probe)) === '["/a.txt"]', '空白项剔除')
    // 单个值（非数组）也接受。
    assert(JSON.stringify(normalizeExistingPaths('/a.txt', probe)) === '["/a.txt"]', '单个字符串也接受')
    // 全部无效：回空数组，调用方据此判 invalid。
    assert(normalizeExistingPaths(['/missing'], probe).length === 0, '全无效回空数组')
    assert(normalizeExistingPaths([], probe).length === 0, '空数组回空数组')
    // 非字符串项：String() 之后按普通路径处理，不存在的自然被剔除。
    assert(normalizeExistingPaths([null, undefined, 42], probe).length === 0, '非字符串项不该混进结果')
    checks.push('路径收窄：只留存在且非空、去重，全无效时回空数组')
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin input: 参数收窄验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
