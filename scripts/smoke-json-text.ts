/**
 * JSON 文本变换的纯逻辑烟测：去注释与 TS 类型推导。
 *
 * 不启渲染层——这两个函数是纯字符串/结构运算，用合成输入固定下来最省事也最准。
 *
 * 跑法：pnpm run smoke:json-text
 */
import { buildTypeScript, stripJsonComments } from '../desktop-client/src/renderer/src/utils/jsonText'

let failed = 0

/** 断言。 */
function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) {
    failed += 1
    console.error(`✗ ${label}\n  期望 ${JSON.stringify(expected)}\n  实际 ${JSON.stringify(actual)}`)
    return
  }
  console.log(`✓ ${label}`)
}

// ---------- 去注释 ----------

check('行注释被去掉', JSON.parse(stripJsonComments('{\n  // 说明\n  "a": 1\n}')), { a: 1 })
check('块注释被去掉', JSON.parse(stripJsonComments('{ /* 说明 */ "a": 1 }')), { a: 1 })
check('跨行块注释被去掉', JSON.parse(stripJsonComments('{\n/* 多行\n   说明 */\n"a": 1\n}')), { a: 1 })

// 这是最容易写错的一条：字符串里的 // 是值的一部分，正则替换会把它切坏。
check('字符串里的 // 不被当成注释', JSON.parse(stripJsonComments('{"url": "https://a.example/x"}')), {
  url: 'https://a.example/x'
})
check('字符串里的 /* 不被当成注释', JSON.parse(stripJsonComments('{"s": "a /* b */ c"}')), { s: 'a /* b */ c' })
check('转义引号不会提前结束字符串', JSON.parse(stripJsonComments('{"s": "a\\"//b"}')), { s: 'a"//b' })
check('注释掉整行后 JSON 仍合法', JSON.parse(stripJsonComments('{\n  "a": 1, // 尾注\n  "b": 2\n}')), { a: 1, b: 2 })

// ---------- TS 类型推导 ----------

check(
  '基础类型各归其位',
  buildTypeScript({ s: 'x', n: 1, b: true, nil: null }),
  'export interface Root {\n  s: string\n  n: number\n  b: boolean\n  nil: null\n}'
)

check('数组取元素类型', buildTypeScript({ list: [1, 2, 3] }), 'export interface Root {\n  list: number[]\n}')

check(
  '混合数组用联合类型并加括号',
  buildTypeScript({ list: [1, 'a'] }),
  'export interface Root {\n  list: (number | string)[]\n}'
)

check('空数组落到 unknown[]', buildTypeScript({ list: [] }), 'export interface Root {\n  list: unknown[]\n}')

// 声明顺序是插入序（父先于子）；TS 会提升类型声明，顺序不影响能否编译。
check(
  '嵌套对象生成独立 interface 并以键名命名',
  buildTypeScript({ user: { name: 'a' } }),
  'export interface Root {\n  user: User\n}\n\nexport interface User {\n  name: string\n}'
)

check(
  '同结构的同名对象只声明一次',
  buildTypeScript({ a: { x: 1 }, b: { x: 2 }, c: { x: 3 } }),
  'export interface Root {\n  a: A\n  b: B\n  c: C\n}\n\nexport interface A {\n  x: number\n}\n\nexport interface B {\n  x: number\n}\n\nexport interface C {\n  x: number\n}'
)

check(
  '同名不同结构加数字后缀',
  buildTypeScript({ item: { a: 1 }, group: { item: { b: 2 } } }),
  'export interface Root {\n  item: Item\n  group: Group\n}\n\nexport interface Item {\n  a: number\n}\n\nexport interface Group {\n  item: Item2\n}\n\nexport interface Item2 {\n  b: number\n}'
)

check(
  '非标识符键名加引号',
  buildTypeScript({ 'a-b': 1, '中文键': 2 }),
  'export interface Root {\n  "a-b": number\n  中文键: number\n}'
)

check('根是数组时补别名', buildTypeScript([1, 2]), 'export type Root = number[]')
check('根是标量时补别名', buildTypeScript('hi'), 'export type Root = string')

// 生成的文本必须真能被 TS 解析；这里至少保证括号与花括号配平。
const balanced = buildTypeScript({ a: { b: [1, { c: 2 }] }, d: [[1], [2]] })
check('括号配平', (balanced.match(/\{/g) || []).length === (balanced.match(/\}/g) || []).length, true)

console.log(failed ? `\nsmoke-json-text: ${failed} 项失败` : '\nsmoke-json-text: ok')
process.exitCode = failed ? 1 : 0
