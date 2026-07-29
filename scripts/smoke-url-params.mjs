import assert from 'node:assert/strict'
import { convertUrlParamsToJson } from '../server/public/plugins/demo-json-toolbox/url-params.mjs'

/**
 * 将转换结果解析为对象，便于断言。
 */
function convertToObject(input) {
  const converted = convertUrlParamsToJson(input)
  // URL Params 转换结果。
  return converted == null ? null : JSON.parse(converted)
}

assert.deepEqual(convertToObject('id=1&name=AToolBox'), { id: '1', name: 'AToolBox' })
assert.deepEqual(convertToObject('?keyword=hello+world&lang=zh-CN'), { keyword: 'hello world', lang: 'zh-CN' })
assert.deepEqual(convertToObject('https://example.com/search?q=%E4%B8%AD%E6%96%87&tag=a&tag=b#result'), { q: '中文', tag: ['a', 'b'] })
assert.deepEqual(convertToObject('/search?empty=&enabled=true'), { empty: '', enabled: 'true' })
assert.equal(convertUrlParamsToJson('ordinary text'), null)
assert.equal(convertUrlParamsToJson('https://example.com/path'), null)

console.log('smoke-url-params: ok')
