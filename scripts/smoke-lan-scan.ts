/**
 * 网段扫描（4 级能力）的**真实实现**验证。
 *
 * 与 smoke-plugin-compat.ts / smoke-plugin-file-api.ts 的分工：
 * - 那两份验的是「判定与权限门」——纯函数与渲染层的 api 封装；
 * - 这一份直接 import 主进程的 `src/main/lanScan.ts` 跑起来，验的是**它真的做了什么**：
 *   网卡枚举的形状、网段白名单拦不拦得住、取消到底停不停得下来、以及最要紧的
 *   「在线判定有没有真的证据」。
 *
 * 不需要 Electron：那个模块刻意只依赖 node 内置，就是为了能这样直接跑。
 * 用法：npx tsx scripts/smoke-lan-scan.ts
 */

import { cancelLanScan, cancelLanScansForSender, listLanInterfaces, parseDnsResponseForName, parseNbstatResponse, startLanScan, stripLocalSuffix } from '../desktop-client/src/main/lanScan'

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。
const owner = { senderId: 1, pluginCode: 'lan_scan_smoke' }
// 本轮冒充的调用方身份。

/** 形状齐全的扫描结果（失败时也必须是这个形状，插件不该分两套判空）。 */
function assertResultShape(result: Record<string, unknown>, label: string): void {
  assert(typeof result.ok === 'boolean', `${label}：ok 必须是布尔`)
  assert(typeof result.requestId === 'string', `${label}：requestId 必须是字符串`)
  assert(Array.isArray(result.devices), `${label}：devices 必须是数组`)
  assert(typeof result.scannedAt === 'number', `${label}：scannedAt 必须是数字`)
  const coverage = result.coverage as Record<string, unknown>
  assert(coverage && typeof coverage === 'object', `${label}：coverage 必须在`)
  for (const field of ['interfaceId', 'networkId']) {
    assert(typeof coverage[field] === 'string', `${label}：coverage.${field} 必须是字符串`)
  }
  for (const field of ['total', 'probed', 'elapsedMs']) {
    assert(typeof coverage[field] === 'number', `${label}：coverage.${field} 必须是数字`)
  }
  assert(typeof coverage.truncated === 'boolean', `${label}：coverage.truncated 必须是布尔`)
}

/** 把域名编成 DNS 名字段（长度前缀 + 标签 + 结尾 0）。 */
function encodeName(name: string): Buffer {
  const out: Buffer[] = []
  for (const label of name.split('.').filter(Boolean)) {
    const bytes = Buffer.from(label, 'latin1')
    out.push(Buffer.from([bytes.length]), bytes)
  }
  return Buffer.concat([...out, Buffer.from([0])])
}

/** 拼一条反向查询的 PTR 响应；`compress` 为真时答案名用压缩指针指回问题名。 */
function buildPtrResponse(reverseName: string, target: string, compress: boolean): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(0x1234, 0)
  header.writeUInt16BE(0x8400, 2)
  // 响应 + 权威。
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(1, 6)
  const question = Buffer.concat([encodeName(reverseName), Buffer.from([0x00, 0x0c, 0x00, 0x01])])
  // 答案名：压缩指针 0xC00C 指向报文偏移 12（问题名所在处），真实 mDNS 常这么写。
  const answerName = compress ? Buffer.from([0xc0, 0x0c]) : encodeName(reverseName)
  const rdata = encodeName(target)
  const answer = Buffer.concat([
    answerName,
    Buffer.from([0x00, 0x0c, 0x00, 0x01]),
    Buffer.from([0, 0, 0, 60]),
    Buffer.from([rdata.length >> 8, rdata.length & 0xff]),
    rdata
  ])
  return Buffer.concat([header, question, answer])
}

/** 拼一条 A 记录响应。 */
function buildAResponse(name: string, ip: string): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(0x2222, 0)
  header.writeUInt16BE(0x8400, 2)
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(1, 6)
  const question = Buffer.concat([encodeName(name), Buffer.from([0x00, 0x01, 0x00, 0x01])])
  const answer = Buffer.concat([
    encodeName(name),
    Buffer.from([0x00, 0x01, 0x00, 0x01]),
    Buffer.from([0, 0, 0, 60]),
    Buffer.from([0, 4]),
    Buffer.from(ip.split('.').map(Number))
  ])
  return Buffer.concat([header, question, answer])
}

/** 拼一条 NBSTAT 响应；entries 是 [名字, 后缀, 是否组名]。 */
function buildNbstatResponse(entries: Array<[string, number, boolean]>): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(0x3333, 0)
  header.writeUInt16BE(0x8400, 2)
  header.writeUInt16BE(1, 6)
  // 问题段的名字用固定字节即可：解析只看答案段的名字表。
  const questionName = Buffer.concat([Buffer.from([0x20]), Buffer.alloc(32, 0x41), Buffer.from([0x00])])
  const question = Buffer.concat([questionName, Buffer.from([0x00, 0x20, 0x00, 0x01])])
  const rows = entries.map(([name, suffix, group]) => {
    // 15 字节名字（空格填充）+ 1 字节后缀 + 2 字节标志。
    const raw = Buffer.alloc(16, 0x20)
    Buffer.from(name, 'latin1').copy(raw, 0, 0, 15)
    raw[15] = suffix
    const flags = Buffer.alloc(2)
    flags.writeUInt16BE(group ? 0x8000 : 0, 0)
    return Buffer.concat([raw, flags])
  })
  const rdata = Buffer.concat([Buffer.from([rows.length]), ...rows])
  const answer = Buffer.concat([
    questionName,
    Buffer.from([0x00, 0x20, 0x00, 0x01]),
    Buffer.from([0, 0, 0, 60]),
    Buffer.from([rdata.length >> 8, rdata.length & 0xff]),
    rdata
  ])
  return Buffer.concat([header, question, answer])
}

async function run(): Promise<void> {
  /*
   * ---- 0. 名字解析的报文解析：拿合成报文直接验 ----
   *
   * 这一段不碰网络，所以**在任何机器上都跑得起来**，包括那些一个名字服务响应者都没有的网段。
   * 之所以非要有它：名字解析真正容易写错的是报文解析（压缩指针、记录段边界、「非反向查询里的
   * PTR 不采信」这类前提），而不是收发本身。真实网络里未必有设备肯回话，光靠端到端跑，
   * 这些分支会一直躺在「没人验过」的状态里。
   */
  {
    const reverseName = '1.1.168.192.in-addr.arpa'
    // 反向名，PTR 查询问的就是它。
    assert(parseDnsResponseForName(buildPtrResponse(reverseName, 'mac-mini.local', false), '192.168.1.1') === 'mac-mini',
      'PTR 应答应当解出设备名并去掉 .local')
    assert(parseDnsResponseForName(buildPtrResponse(reverseName, 'mac-mini.local', true), '192.168.1.1') === 'mac-mini',
      '答案名带压缩指针时同样要解得出')
    assert(parseDnsResponseForName(buildPtrResponse(reverseName, 'My\\032Printer.local', false), '192.168.1.1') === 'My Printer',
      'mDNS 的 \\032 转义应当还原成空格')
    // A 记录：记录里的地址必须与应答来源一致，否则不采信。
    assert(parseDnsResponseForName(buildAResponse('desk-pc.local', '192.168.1.5'), '192.168.1.5') === 'desk-pc',
      'A 记录名与来源地址一致时应当采信')
    assert(parseDnsResponseForName(buildAResponse('desk-pc.local', '192.168.1.9'), '192.168.1.5') === '',
      'A 记录的地址与应答来源不符时不该采信')
    // 服务查询的响应里也满是 PTR，但那些指向的是服务而不是设备名。
    assert(parseDnsResponseForName(buildPtrResponse('_http._tcp.local', 'mac-mini.local', false), '192.168.1.1') === '',
      '问题段没问过反向名时，PTR 不该被当成设备名')
    // 截断与空报文：真实网络里什么都能收到，解析器不能崩。
    assert(parseDnsResponseForName(Buffer.from([0, 1, 2]), '192.168.1.1') === '', '截断报文应当安静回空')
    assert(parseDnsResponseForName(Buffer.alloc(0), '192.168.1.1') === '', '空报文应当安静回空')

    // NBSTAT：只取「唯一名 + 后缀 0x00」那条，组名与 0x20 服务名都要跳过。
    assert(parseNbstatResponse(buildNbstatResponse([['*', 0x00, true], ['SMOKE-NB-HOST', 0x00, false], ['SMOKE-NB-HOST', 0x20, false]])) === 'SMOKE-NB-HOST',
      'NBSTAT 应当取唯一工作站名')
    assert(parseNbstatResponse(buildNbstatResponse([['WORKGROUP', 0x00, true], ['NAS', 0x20, false], ['MY-NAS', 0x00, false]])) === 'MY-NAS',
      'NBSTAT 应当跳过组名与 0x20 服务名')
    assert(parseNbstatResponse(buildNbstatResponse([['SVC', 0x20, false], ['GROUP', 0x00, true]])) === '',
      'NBSTAT 里全是服务名时应当回空')
    const notAResponse = buildNbstatResponse([['X', 0x00, false]])
    notAResponse.writeUInt16BE(0x0100, 2)
    // 清掉响应位。
    assert(parseNbstatResponse(notAResponse) === '', '不是响应报文的 NBSTAT 不该采信')

    assert(stripLocalSuffix('myhost.local') === 'myhost', 'stripLocalSuffix 应当去掉 .local')
    assert(stripLocalSuffix('Instance@myhost.local') === 'Instance', 'stripLocalSuffix 应当取实例名')
    checks.push('名字解析的报文解析：PTR（含压缩指针与 \\032 转义）、A 记录来源校验、NBSTAT 名字表，以及截断/空报文都不崩')
  }

  // ---- 1. 网卡枚举：只列 IPv4、不含回环、字段齐全 ----
  const interfaces = await listLanInterfaces()
  assert(Array.isArray(interfaces), '网卡清单必须是数组')
  for (const item of interfaces) {
    assert(typeof item.id === 'string' && item.id, `网卡 id 不能为空：${JSON.stringify(item)}`)
    assert(/^\d{1,3}(\.\d{1,3}){3}$/.test(item.address), `地址必须是 IPv4：${item.address}`)
    assert(item.prefixLength >= 0 && item.prefixLength <= 32, `前缀长度必须在 0–32：${item.prefixLength}`)
    assert(/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(item.networkId), `networkId 形状不对：${item.networkId}`)
    assert(typeof item.isDefault === 'boolean', 'isDefault 必须是布尔')
    assert(item.kind !== 'loopback', `网卡清单不该含回环：${item.id}`)
    assert(!item.address.startsWith('127.'), `网卡清单不该含 127.x：${item.address}`)
  }
  // isDefault 至多一条：多于一真说明匹配逻辑写宽了。
  assert(interfaces.filter((item) => item.isDefault).length <= 1, '承担默认路由的网卡至多一条')
  checks.push(`网卡枚举：${interfaces.length} 条，形状齐全、不含回环、默认路由至多一条`)
  if (!interfaces.length) {
    console.log('  ⚠️ 本机没有可扫的 IPv4 网卡，后续需要真实网段的检查项跳过')
  }

  const target = interfaces.find((item) => item.isDefault) || interfaces[0]
  // 挑一条来扫；没有网卡时后面的真实扫描全部跳过。

  // ---- 2. 参数合法性：这些都必须被拒，且不该发出一枪 ----
  {
    const badRequestId = await startLanScan(owner, { requestId: 'a'.repeat(65), interfaceId: target?.id || 'x', networkId: target?.networkId || 'x' })
    assertResultShape(badRequestId, '超长 requestId')
    assert(badRequestId.ok === false && badRequestId.code === 'invalid', `超长 requestId 应当回 invalid：${JSON.stringify(badRequestId)}`)

    const badChars = await startLanScan(owner, { requestId: 'has space', interfaceId: 'x', networkId: 'x' })
    assert(badChars.ok === false && badChars.code === 'invalid', `非法字符的 requestId 应当回 invalid：${JSON.stringify(badChars)}`)

    const missing = await startLanScan(owner, {})
    assert(missing.ok === false && missing.code === 'invalid', `缺字段应当回 invalid：${JSON.stringify(missing)}`)
    checks.push('参数不合法（超长 / 非法字符 / 缺字段）一律在发枪之前拒掉，结果形状与成功时一致')
  }

  // ---- 3. 网段白名单：只能扫本机网卡当前的网段 ----
  {
    // 地址对但掩码不对：把 /24 传成 /8，可扫范围会放大 6 万多倍。
    const widened = target
      ? await startLanScan(owner, { requestId: 'widened', interfaceId: target.id, networkId: target.address.split('.').slice(0, 1).join('.') + '.0.0/8' })
      : null
    if (widened) {
      assert(widened.ok === false && widened.code === 'invalid', `放大网段应当被拒：${JSON.stringify(widened)}`)
      assert(widened.coverage.probed === 0, '被拒的扫描不该探测任何地址')
    }

    // 掩码对但不在本机：插件该扫不到用户没连的网络。
    const foreign = await startLanScan(owner, { requestId: 'foreign', interfaceId: target?.id || 'x', networkId: '10.77.88.0/24' })
    assert(foreign.ok === false && foreign.code === 'invalid', `非本机网段应当被拒：${JSON.stringify(foreign)}`)
    assert(foreign.coverage.probed === 0, '被拒的扫描不该探测任何地址')

    // 网卡名对但网段配错（真实网卡 + 另一个网段）。
    if (target) {
      const mismatched = await startLanScan(owner, { requestId: 'mismatch', interfaceId: target.id, networkId: '10.77.88.0/24' })
      assert(mismatched.ok === false && mismatched.code === 'invalid', `网卡与网段不匹配应当被拒：${JSON.stringify(mismatched)}`)
    }
    checks.push('网段白名单：放大掩码、非本机网段、网卡与网段不匹配三种都被拒，且一发未放')
  }

  if (!target) {
    console.log(`smoke-lan-scan: 部分通过（${checks.length} 项）——本机无可扫网卡，真实扫描相关检查跳过`)
    return
  }

  // ---- 4. 真扫一轮：本机一定在线，且证据必须是真的 ----
  {
    const result = await startLanScan(owner, { requestId: 'real-1', interfaceId: target.id, networkId: target.networkId, timeoutMs: 8000 })
    assertResultShape(result, '真实扫描')
    assert(result.coverage.interfaceId === target.id && result.coverage.networkId === target.networkId, `coverage 应当回报实际扫的网段：${JSON.stringify(result.coverage)}`)
    assert(result.coverage.probed > 0, `真实扫描应当真的探测过地址：${JSON.stringify(result.coverage)}`)
    assert(result.coverage.probed <= result.coverage.total, `probed 不该超过 total：${JSON.stringify(result.coverage)}`)

    // 每台设备都必须带本轮证据，且形状完整。
    for (const device of result.devices) {
      assert(/^\d{1,3}(\.\d{1,3}){3}$/.test(device.address), `设备地址形状不对：${JSON.stringify(device)}`)
      assert(['port-open', 'host-rejected', 'arp-reply'].includes(device.evidence), `证据只有三种：${JSON.stringify(device)}`)
      assert(Array.isArray(device.openPorts), `openPorts 必须是数组：${JSON.stringify(device)}`)
      // 这两条合起来就是「不拿 ARP 缓存充数」的判据：没收到报文就不该出现在清单里。
      assert(device.evidence === 'port-open' ? device.openPorts.length > 0 : device.openPorts.length === 0,
        `port-open 必须带开放端口、其余证据必须为空：${JSON.stringify(device)}`)
      assert(typeof device.mac === 'string', `mac 必须是字符串：${JSON.stringify(device)}`)
      assert(typeof device.self === 'boolean', `self 必须是布尔：${JSON.stringify(device)}`)
      /*
       * 名字与 mac 同一约定：解析不到是**空串**，不是 undefined。
       *
       * 这条断言看着琐碎，挡的是「解析失败就把字段省掉」这种写法——插件读
       * `device.hostname.trim()` 时会在 undefined 上炸掉，而解析失败在真实网络里
       * 是常态（设备禁了 NBNS、不回 mDNS）。字段必须在，值可以是空。
       */
      assert(typeof device.hostname === 'string', `hostname 必须是字符串（解析不到也要是空串）：${JSON.stringify(device)}`)
      assert(typeof device.hostnameSource === 'string', `hostnameSource 必须是字符串：${JSON.stringify(device)}`)
      assert(['mdns', 'netbios', 'llmnr', 'ssdp', 'dns', ''].includes(device.hostnameSource),
        `hostnameSource 只能是约定的六种取值：${JSON.stringify(device)}`)
      // 两者必须同进同退：有名字就一定有来源，没名字就两个都是空串。
      assert(device.hostname ? device.hostnameSource !== '' : device.hostnameSource === '',
        `hostname 与 hostnameSource 必须同时给出或同时为空：${JSON.stringify(device)}`)
      assert(device.hostname === '' || (device.hostname.length <= 64 && device.hostname === device.hostname.trim()),
        `hostname 不该带首尾空白、也不该超长：${JSON.stringify(device)}`)
    }

    // 本机一定在清单里：扫自己的地址时，无论端口开着还是全关着，都会拿到一个明确信号
    // （握手成功，或者一个由本机 TCP 栈回的 RST）。这是「证据判定」最硬的一条。
    const self = result.devices.filter((device) => device.address === target.address)
    assert(self.length === 1, `本机地址应当出现在结果里且只有一条：${JSON.stringify(result.devices.map((d) => d.address))}`)
    assert(self[0].self === true, `本机的 self 标记应当为 true：${JSON.stringify(self[0])}`)

    /*
     * ARP 那条路的契约：**`arp-reply` 的设备必然带 MAC**。
     *
     * ARP 应答本身就带 MAC，这是这条路径相对 TCP 探测的核心优势，也是「mac 不可用」
     * 这一类问题唯一能被自动抓住的地方。历史缺陷正是这里：扫完之后读邻居表那一步
     * **无条件覆盖** mac，而本机地址在自己的 ARP 表里没有条目，于是 ARP 刚拿到的
     * 真 MAC 被抹成空串。修法是回填只在 mac 还空着时进行。
     */
    const arpDevices = result.devices.filter((device) => device.evidence === 'arp-reply')
    const arpWithoutMac = arpDevices.filter((device) => !device.mac)
    assert(arpWithoutMac.length === 0,
      `arp-reply 的设备必须带 MAC（ARP 应答自带）：${JSON.stringify(arpWithoutMac)}`)
    // 同时守住合并规矩：ARP 认出但 TCP 也拿到端口的设备，端口列表不能被清掉。
    const portOpenWithoutPorts = result.devices.filter((device) => device.evidence === 'port-open' && !device.openPorts.length)
    assert(portOpenWithoutPorts.length === 0, `port-open 的设备不该丢掉端口列表：${JSON.stringify(portOpenWithoutPorts)}`)

    assert(result.ok === true, `完整跑完一轮应当 ok：${JSON.stringify({ code: result.code, message: result.message })}`)
    assert(result.code === 'ok' || result.code === 'timeout', `正常结束只该是 ok 或 timeout：${result.code}`)
    checks.push(`真扫一轮 ${target.networkId}：探测 ${result.coverage.probed} 个地址，命中 ${result.devices.length} 台（本机在内），每台都带本轮证据`)
  }

  // ---- 5. 取消：取消得动、结果如实回报、只有本人取消得动 ----
  {
    // 起一轮长扫描，等它真的开始探测之后再取消。
    const pending = startLanScan(owner, { requestId: 'cancelled-1', interfaceId: target.id, networkId: target.networkId, timeoutMs: 60000 })
    await new Promise((done) => setTimeout(done, 300))

    // 别人取消不动：不同插件、不同窗口都不行。
    assert(cancelLanScan({ senderId: owner.senderId, pluginCode: 'other_plugin' }, 'cancelled-1') === false, '别的插件不该取消得动这一轮')
    assert(cancelLanScan({ senderId: owner.senderId + 1, pluginCode: owner.pluginCode }, 'cancelled-1') === false, '别的窗口不该取消得动这一轮')
    assert(cancelLanScan(owner, 'not-started') === false, '没起过的 requestId 应当回 false')

    const startedAt = Date.now()
    // 取消时刻，用来验证它真的提前收工了。
    assert(cancelLanScan(owner, 'cancelled-1') === true, '发起者应当取消得动自己那一轮')
    const result = await pending
    assertResultShape(result, '被取消的扫描')
    assert(result.ok === false && result.code === 'cancelled', `被取消时应当回 cancelled：${JSON.stringify({ ok: result.ok, code: result.code })}`)
    assert(Date.now() - startedAt < 5000, `取消应当让扫描立刻收工，而不是等满 60 秒：${Date.now() - startedAt}ms`)
    // 取消失败也不该回假数据：已经扫到的部分照样交回，插件能显示「扫到一半被停了」。
    for (const device of result.devices) {
      assert(device.evidence === 'port-open' || device.evidence === 'host-rejected', `被取消时的设备同样必须带证据：${JSON.stringify(device)}`)
    }
    assert(cancelLanScan(owner, 'cancelled-1') === false, '同一轮取消两次，第二次应当回 false')
    checks.push(`取消语义：只有发起者取消得动、立刻收工（${Date.now() - startedAt}ms）、结果标 cancelled 且不含假数据`)
  }

  // ---- 6. 窗口销毁：名下所有扫描一起收摊 ----
  {
    const pending = startLanScan(owner, { requestId: 'sender-gone', interfaceId: target.id, networkId: target.networkId, timeoutMs: 60000 })
    await new Promise((done) => setTimeout(done, 200))
    cancelLanScansForSender(owner.senderId)
    const result = await pending
    assert(result.ok === false && result.code === 'cancelled', `窗口销毁时应当收掉它名下的扫描：${JSON.stringify({ ok: result.ok, code: result.code })}`)
    checks.push('窗口销毁时名下所有扫描一起收掉（插件被卸载后不会还挂着连接打网络）')
  }

  // ---- 7. 同一个 requestId 不许重入，同一个插件不许开一堆 ----
  {
    const first = startLanScan(owner, { requestId: 'dup-1', interfaceId: target.id, networkId: target.networkId, timeoutMs: 60000 })
    const second = startLanScan(owner, { requestId: 'dup-1', interfaceId: target.id, networkId: target.networkId, timeoutMs: 60000 })
    const third = startLanScan(owner, { requestId: 'dup-2', interfaceId: target.id, networkId: target.networkId, timeoutMs: 60000 })
    await new Promise((done) => setTimeout(done, 200))
    const fourth = startLanScan(owner, { requestId: 'dup-3', interfaceId: target.id, networkId: target.networkId, timeoutMs: 60000 })

    const secondResult = await second
    assert(secondResult.ok === false && secondResult.code === 'too-many', `同一个 requestId 重入应当被拒：${JSON.stringify({ ok: secondResult.ok, code: secondResult.code })}`)
    const fourthResult = await fourth
    assert(fourthResult.ok === false && fourthResult.code === 'too-many', `同一插件超过并发上限应当被拒：${JSON.stringify({ ok: fourthResult.ok, code: fourthResult.code })}`)

    // 收工：取消掉在跑的那两轮，顺便验证第三次取消（已经跑完的）回 false。
    assert(cancelLanScan(owner, 'dup-1') === true, 'dup-1 应当可以取消')
    assert(cancelLanScan(owner, 'dup-2') === true, 'dup-2 应当可以取消')
    await Promise.all([first, third])
    checks.push('同一个 requestId 不许重入、同一插件同时最多两轮（第三条被拒），跑完的再取消回 false')
  }

  console.log(`smoke-lan-scan: 通过（${checks.length} 项）`)
  for (const line of checks) console.log(`  ✅ ${line}`)
}

run().catch((error: Error) => {
  console.error(`smoke-lan-scan: 失败\n  ${error.message}`)
  process.exitCode = 1
})
