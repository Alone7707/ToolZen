/**
 * 端口与进程能力（9 级 `ports:read` / `ports:kill`）的验证。
 *
 * 验的是 `desktop-client/src/main/portScan.ts` 的真实实现：
 * 真枚举一次本机端口、以及**结束进程那条路的全部拒绝路径**。
 *
 * 为什么重点验拒绝路径：`ports:kill` 是整个插件 API 面里**唯一会杀掉用户机器上正在跑的进程**的能力。
 * 它出错的方式不是「报错」，而是「静默地杀掉了一个不该杀的东西」——用户正在调试的 dev server、
 * 本地数据库、甚至宿主自己。所以这里逐条钉住：没确认的不杀、非法 PID 不杀、宿主自己不杀。
 *
 * 不需要 Electron：那个模块刻意只依赖 node 内置，就是为了能这样直接跑。
 * 用法：npx tsx scripts/smoke-plugin-ports.ts
 */

import { killPortProcess, listListeningPorts, normalizeKillRequest } from '../desktop-client/src/main/portScan'

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。

async function run(): Promise<void> {
  // ---- 1. 真实枚举：本机一定有监听端口（至少宿主/系统服务在听）----
  {
    const result = await listListeningPorts()
    assert(typeof result === 'object' && result !== null, 'listListeningPorts 必须返回对象')
    assert(typeof result.ok === 'boolean', 'ok 必须是布尔')
    assert(Array.isArray(result.ports), 'ports 必须是数组')
    if (!result.ok) {
      // 平台不支持（缺 lsof）是允许的，但必须给出可读原因，不能静默回空。
      assert(typeof result.message === 'string' && result.message.length > 0, 'ok 为 false 时必须给出 message')
      console.log(`  · 当前环境无法枚举端口：${result.message}`)
    } else {
      assert(result.ports.length > 0, '能枚举成功时应当至少有一条监听端口（系统服务总在听点什么）')
      for (const entry of result.ports) {
        assert(typeof entry.address === 'string', 'address 必须是字符串')
        assert(Number.isInteger(entry.port) && entry.port > 0 && entry.port <= 65535, `port 必须是合法端口：${entry.port}`)
        assert(entry.protocol === 'tcp' || entry.protocol === 'udp', `protocol 必须是 tcp/udp：${entry.protocol}`)
        assert(Number.isInteger(entry.pid) && entry.pid >= 0, `pid 必须是非负整数：${entry.pid}`)
        assert(typeof entry.processName === 'string', 'processName 必须是字符串')
        assert(typeof entry.processPath === 'string', 'processPath 必须是字符串')
      }
      // 排序契约：按端口升序。
      const ports = result.ports.map((item) => item.port)
      const sorted = [...ports].sort((left, right) => left - right)
      assert(JSON.stringify(ports) === JSON.stringify(sorted), '结果应当按端口升序排列')
      console.log(`  · 真实枚举到 ${result.ports.length} 条监听端口`)
    }
    checks.push('真实枚举本机监听端口：形状齐全、端口合法、按端口升序')
  }

  // ---- 2. 真实枚举：自己起一个服务，确认能被枚举到 ----
  {
    const { createServer } = await import('node:http')
    const server = createServer()
    // 一个随机高位端口，避免撞上系统服务。
    const targetPort = 38000 + Math.floor(Math.random() * 2000)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(targetPort, '127.0.0.1', () => resolve())
    })
    try {
      const result = await listListeningPorts()
      if (result.ok) {
        const hit = result.ports.find((item) => item.port === targetPort)
        assert(hit, `自己刚起的 ${targetPort} 端口应当能被枚举到`)
        assert(hit.protocol === 'tcp', `应当是 tcp：${hit.protocol}`)
        // 进程名应当是 node（本进程）。
        assert(hit.pid === process.pid, `占用者应当是本进程 ${process.pid}，实际 ${hit.pid}`)
        console.log(`  · 自建服务 ${targetPort} 被正确枚举到（pid=${hit.pid}，进程名=${hit.processName || '(空)'}）`)
      } else {
        console.log('  · 当前环境无法枚举端口，跳过自建服务验证')
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    checks.push('自建一个监听服务后能被枚举到，PID 与实际进程一致')
  }

  // ---- 3. normalizeKillRequest：全部拒绝路径 ----
  {
    // 没带 confirmed。
    const missing = normalizeKillRequest({ pid: 1234 })
    assert('ok' in missing && missing.ok === false && missing.code === 'not-confirmed', `缺 confirmed 必须被拒：${JSON.stringify(missing)}`)
    // confirmed 明确为 false。
    const denied = normalizeKillRequest({ pid: 1234, confirmed: false })
    assert('ok' in denied && denied.ok === false && denied.code === 'not-confirmed', 'confirmed 为 false 必须被拒')
    // pid 缺失 / 非法。
    for (const badPid of [undefined, null, 0, -1, 1.5, '1234', Number.NaN]) {
      const result = normalizeKillRequest({ pid: badPid, confirmed: true })
      assert('ok' in result && result.ok === false && result.code === 'invalid', `非法 pid(${String(badPid)}) 必须被拒：${JSON.stringify(result)}`)
    }
    // 杀宿主自己：必须被拒。
    const self = normalizeKillRequest({ pid: process.pid, confirmed: true })
    assert('ok' in self && self.ok === false && self.code === 'invalid', '结束宿主自身必须被拒')
    // 杀 PID 1（init / launchd）：必须被拒。
    const init = normalizeKillRequest({ pid: 1, confirmed: true })
    assert('ok' in init && init.ok === false && init.code === 'invalid', '结束 PID 1 必须被拒')
    // 非法输入整体。
    for (const bad of [null, undefined, 'x', 42, []]) {
      const result = normalizeKillRequest(bad)
      assert('ok' in result && result.ok === false, `非对象输入必须被拒：${JSON.stringify(bad)}`)
    }
    checks.push('收窄拒绝路径：缺 confirmed / confirmed=false / 非法 PID / 宿主自身 / PID 1 / 非对象输入')
  }

  // ---- 4. normalizeKillRequest：合法请求要放行 ----
  {
    const ok = normalizeKillRequest({ pid: 12345, port: 3000, protocol: 'tcp', force: true, confirmed: true })
    assert(!('ok' in ok), `合法请求应当放行，实际被拒：${JSON.stringify(ok)}`)
    assert(ok.pid === 12345, 'pid 应当保留')
    assert(ok.port === 3000, 'port 应当保留')
    assert(ok.force === true, 'force 应当保留')
    assert(ok.confirmed === true, 'confirmed 应当保留')
    // protocol 非法时应当被丢弃或回落成合法值，而不是原样透出去。
    const badProtocol = normalizeKillRequest({ pid: 12345, protocol: 'sctp', confirmed: true })
    assert(!('ok' in badProtocol), '合法 pid 应当放行')
    assert(badProtocol.protocol == null || badProtocol.protocol === 'tcp' || badProtocol.protocol === 'udp', `非法 protocol 不该原样透出：${String(badProtocol.protocol)}`)
    checks.push('收窄放行路径：合法请求保留字段，非法 protocol 被丢弃或回落')
  }

  // ---- 5. killPortProcess：未确认时绝不执行 ----
  {
    // 用宿主自己的 PID 做靶子：万一真的执行了，测试进程会直接消失——这本身就是最强的断言。
    const result = await killPortProcess({ pid: process.pid, confirmed: false })
    assert(result.ok === false, '未确认时必须回 ok: false')
    assert(result.code === 'not-confirmed', `未确认时 code 应当是 not-confirmed：${result.code}`)
    checks.push('killPortProcess 未确认时拒绝执行（用宿主自身 PID 作靶子验证）')
  }

  // ---- 6. killPortProcess：结束一个不存在的 PID 应当回 not-found 而不是抛 ----
  {
    // 找一个几乎不可能存在的 PID。
    const ghostPid = 4194300
    const result = await killPortProcess({ pid: ghostPid, confirmed: true })
    assert(result.ok === false, '不存在的 PID 应当回 ok: false')
    assert(result.code === 'not-found' || result.code === 'denied' || result.code === 'failed', `code 应当是 not-found（或平台相关的 denied/failed）：${result.code}`)
    checks.push(`结束不存在的 PID 回 ${result.code} 而不是抛异常`)
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin ports: 端口与进程能力验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
