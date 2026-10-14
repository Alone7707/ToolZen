/**
 * IPv4 网段扫描（插件侧由 `lan:scan` 权限拦截）。
 *
 * ## 与 index.ts 里 `lan:*` 那一组的区别
 *
 * `advertise` / `discover` / `stop` 那一组是 **ToolZen 认出 ToolZen**：两端都装了客户端，
 * 在组播地址上互发小报文，发现的是「另一台装了 ToolZen 的电脑」。
 * 这一组回答的是另一个问题——**这个网段上此刻有哪些设备**，对方装没装 ToolZen 都无所谓。
 * 两条路各自独立，谁也不依赖谁，能力名也刻意分开（`lan:discover` / `lan:scan`）。
 *
 * ## 为什么是 TCP 而不是 ICMP
 *
 * 「本轮响应证据」要求真的收到对方发来的报文。手上只有几个选择：
 * - ICMP echo 需要 raw socket（Windows 上要管理员权限），Node 没有内置实现；
 *   调系统 ping 则是每台设备一个进程，254 台就是 254 个进程，不可接受。
 * - ARP 表读起来最省事，但它记的是「**上次**见到过」：拔了网线、关了机的机器照样躺在表里，
 *   拿它判在线，插件界面上就会一直挂着一台早就不在的设备。所以这里只在**已经确认在线**之后，
 *   拿它给设备补一个 MAC，绝不拿它当在线依据。
 * - TCP connect 落在用户态、不需要任何特权、跨平台一致，而且**它的失败也是证据**：
 *   `ECONNREFUSED` 意味着对方 TCP/IP 栈亲自回了 RST。
 *
 * 只有 `port-open` 与 `host-rejected` 两种结果算数，超时与不可达一律判为「没听到」。
 *
 * ## 为什么只能扫本机网段
 *
 * `networkId` 必须**逐字命中**本机某块网卡当前的网段。这不是防谁，而是不让这套接口变成
 * 一台任意网段的端口扫描器：插件能扫的范围，与用户这台电脑此刻所在的网络完全重合。
 * 用户换了网络，可扫的网段就跟着变；用户没连的网络，插件一个包也发不出去。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { reverse } from 'node:dns'
import { readFileSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { killProcessTree } from './childProcess'

/** 网卡类型。启发式判定，只影响界面上的图标与提示，不参与任何权限或范围判定。 */
export type LanInterfaceKind = 'wifi' | 'ethernet' | 'virtual' | 'loopback' | 'unknown'

/** 一块网卡上的一个 IPv4 地址。 */
export type LanInterfaceEntry = {
  /** 网卡标识（系统里的网卡名）。选网段真正用的是 `networkId`，这个只是「哪块网卡」的标签。 */
  id: string
  /** 网卡名，如 'WLAN' / '以太网' / 'en0'。 */
  name: string
  address: string
  prefixLength: number
  netmask: string
  kind: LanInterfaceKind
  /** 是否承担默认路由，即「路由器所在的那块网卡」。 */
  isDefault: boolean
  /** 网段标识，如 '192.168.1.0/24'。插件识别「换网了」看的就是它。 */
  networkId: string
  /** 网卡硬件地址；读不到时是空串。 */
  mac: string
}

/** 扫描的归属：哪个窗口里的哪个插件实例。取消时按它校验，插件之间不能互相打断。 */
export type LanScanOwner = { senderId: number; pluginCode: string }

/** 在线证据。三种都代表本轮真的收到了对方的报文。 */
export type LanScanEvidence = 'port-open' | 'host-rejected' | 'arp-reply'

/** 一台被判定在线的设备。 */
export type LanScanDevice = {
  address: string
  /** MAC 地址：ARP 探测到的必然有值；其余来源是扫完之后从系统邻居表补的，读不到时是空串。 */
  mac: string
  /** 设备名：确认在线后尽力解析的本地名称。解析不到是空串（与 `mac` 同一约定），绝不因此丢掉设备。 */
  hostname: string
  /** 名字的来源；与 `hostname` 同时给出，没有名字时两者都是空串。 */
  hostnameSource: LanNameSource
  /** 判定依据。见 `LanScanEvidence`。 */
  evidence: LanScanEvidence
  /** 探测到的开放端口；非 `port-open` 时为空数组。 */
  openPorts: number[]
  /** 是否就是本机地址。 */
  self: boolean
}

/** 扫描的覆盖范围与耗时，用来回答「这一轮到底扫了多大一片」。 */
export type LanScanCoverage = {
  interfaceId: string
  networkId: string
  /** 网段内的主机总数（截断前）。 */
  total: number
  /** 本轮真正探测过的地址数量。 */
  probed: number
  /** 是否因为网段太大只扫了其中一段。 */
  truncated: boolean
  elapsedMs: number
}

export type LanScanResult = {
  /** 是否拿到了完整一轮的结果。被取消时为 false。 */
  ok: boolean
  requestId: string
  devices: LanScanDevice[]
  /** 本轮结束时刻（epoch 毫秒）。 */
  scannedAt: number
  coverage: LanScanCoverage
  /** 'ok' | 'timeout'（超时截断，结果不完整但可用）| 'cancelled' | 'invalid' | 'too-many'。 */
  code?: string
  message?: string
}

/** 探测用的端口。选的是各类设备上最可能默认开放、覆盖面最广的几个。 */
const SCAN_PROBE_PORTS = [445, 135, 80, 443, 22, 3389] as const

/** 单台主机的连接超时。局域网里无论是开放端口还是 RST 都是毫秒级，超时只该由「静默丢弃」触发。 */
const PROBE_TIMEOUT_MS = 1200

/**
 * 拿到第一个确定信号之后，留给同机其它端口的宽限时间。
 *
 * 没有它，一个先回了 RST 的端口会让整台机器立刻以 `host-rejected` 收工，本来开放的 80 / 443
 * 就永远报不出来；有这个窗口，毫秒级的应答仍来得及落袋，而结果不会因此拖满整个超时。
 */
const PROBE_GRACE_MS = 250

/** 同时探测的主机数。乘以端口数就是这一轮最多的并发连接数（128 × 6 = 768）。 */
const SCAN_CONCURRENCY = 128

/** 一轮最多探测的主机数；更大的网段只扫前面这一段，并在 coverage 里标出来。 */
const SCAN_MAX_HOSTS = 1024

/** 同一个插件实例同时允许进行的扫描数。扫描是打网络的活儿，不该让一个插件开一堆。 */
const SCAN_MAX_ACTIVE_PER_OWNER = 2

const SCAN_DEFAULT_TIMEOUT_MS = 20000
const SCAN_MIN_TIMEOUT_MS = 1000
const SCAN_MAX_TIMEOUT_MS = 120000

/** requestId 的长度上限。 */
const SCAN_REQUEST_ID_MAX_LENGTH = 64

/** 网卡名的启发式线索。判定顺序有讲究，见 classifyInterfaceKind。 */
const LOOPBACK_HINTS = ['loopback', '回环', 'lo0']
const VIRTUAL_HINTS = ['virtual', 'vmware', 'vbox', 'hyper-v', 'vethernet', 'docker', 'tailscale', 'zerotier', 'utun', 'tap-', 'vpn', 'bluetooth', '虚拟']
const WIFI_HINTS = ['wi-fi', 'wifi', 'wlan', 'wireless', '无线', 'wlp', 'wl']
const ETHERNET_HINTS = ['ethernet', '以太网', 'eth', 'en', 'eno', 'enp', 'ens']

/** 把一个 IPv4 点分地址转成 32 位无符号整数；非法输入返回 null。 */
function ipv4ToInt(address: string): number | null {
  const parts = String(address || '').split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    const octet = Number(part)
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null
    value = ((value << 8) | octet) >>> 0
  }
  return value
}

/** 32 位无符号整数转回点分地址。 */
function intToIpv4(value: number): string {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.')
}

/** 前缀长度转掩码。 */
function prefixMask(prefixLength: number): number {
  if (prefixLength <= 0) return 0
  if (prefixLength >= 32) return 0xffffffff
  return (0xffffffff << (32 - prefixLength)) >>> 0
}

/**
 * 点分掩码转前缀长度。
 *
 * 逐字节数 1 的个数。真碰上不连续的掩码（现实中不存在）时就当它在那一字节为止——
 * 宁可算小一点，也不要凭空放大插件的可扫范围。
 */
function netmaskToPrefixLength(netmask: string): number {
  const parts = String(netmask || '').split('.')
  if (parts.length !== 4) return 0
  let bits = 0
  for (const part of parts) {
    const octet = Number(part)
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return 0
    bits += octet.toString(2).split('1').length - 1
  }
  return bits
}

/** 地址 + 前缀 → 网段标识。 */
function networkIdOf(address: string, prefixLength: number): string {
  const value = ipv4ToInt(address)
  if (value == null) return ''
  const base = (value & prefixMask(prefixLength)) >>> 0
  return intToIpv4(base) + '/' + prefixLength
}

/**
 * MAC 归一成小写、两位一节的冒号形式；无效或全零返回空串。
 *
 * 单节补零是必需的：macOS 的 `arp -an` 打的是 `0:1c:42:0:0:8` 这种**不带前导零**的形式，
 * 直接按两位校验会把整张邻居表判成空——而它恰恰是唯一能补 MAC 的来源。
 */
function normalizeMac(value: string): string {
  const text = String(value || '').trim().toLowerCase().replace(/-/g, ':')
  const segments = text.split(':')
  if (segments.length !== 6) return ''
  if (!segments.every((segment) => /^[0-9a-f]{1,2}$/.test(segment))) return ''
  const normalized = segments.map((segment) => segment.padStart(2, '0')).join(':')
  if (normalized === '00:00:00:00:00:00') return ''
  return normalized
}

/**
 * 按网卡名猜类型。
 *
 * 判定顺序不可换：`vEthernet` 里含 `ethernet`、`Loopback Pseudo-Interface` 里含 `interface`，
 * 先匹配宽的那些就会把虚拟网卡认成有线网卡。这个值只用于显示，猜不准没有后果，
 * 所以不值得为它起一个 PowerShell 去问系统。
 */
function classifyInterfaceKind(name: string, internal: boolean): LanInterfaceKind {
  const lower = name.toLowerCase()
  if (internal || LOOPBACK_HINTS.some((hint) => lower.includes(hint))) return 'loopback'
  if (VIRTUAL_HINTS.some((hint) => lower.includes(hint))) return 'virtual'
  if (WIFI_HINTS.some((hint) => lower.includes(hint))) return 'wifi'
  if (ETHERNET_HINTS.some((hint) => lower.includes(hint))) return 'ethernet'
  return 'unknown'
}

/**
 * 探测默认路由会用哪块网卡，返回它在本机的源地址。
 *
 * 做法是对着一个公网地址调 UDP `connect()`——**不发任何包**，只让内核按路由表
 * 查出源地址，再用 `address()` 读回来。判断「路由器在哪块网卡上」这件事，
 * 没有比它更准的办法：纯靠网卡名或地址段猜都不可靠，VPN、WSL、Hyper-V、Docker
 * 都会造出额外的私有网段，而它们偏偏常排在真正联网的那块网卡前面。
 *
 * 探不到时（没有默认路由、纯离线、策略限制）回空串，调用方据此不标 isDefault。
 */
async function findDefaultRouteAddress(): Promise<string> {
  // 多个目标只为容错：某个地址被本地策略挡下时换一个再试。
  const probes = ['1.1.1.1', '8.8.8.8', '223.5.5.5']
  for (const host of probes) {
    const socket = createSocket({ type: 'udp4' })
    try {
      const address = await new Promise<string>((resolve) => {
        /** 一次性收尾：connect 回调与超时可能竞争，只认第一个结果。 */
        let settled = false
        const finish = (value: string): void => {
          if (settled) return
          settled = true
          resolve(value)
        }
        socket.on('error', () => finish(''))
        socket.connect(53, host, () => {
          try {
            finish(socket.address().address)
          } catch {
            finish('')
          }
        })
        // 兜底：某些环境下 connect 回调迟迟不来，别让调用一直挂着。
        setTimeout(() => finish(''), 500).unref?.()
      })
      if (address) return address
    } catch {
      // 这个目标探不通，换下一个。
    } finally {
      try { socket.close() } catch { /* 已经关了 */ }
    }
  }
  return ''
}

/**
 * 列出本机当前可扫的网卡地址。
 *
 * 只收 IPv4：IPv6 一个 /64 前缀下有 2^64 个地址，逐台探测不是这套接口能做的事，
 * 把它列出来只会诱使插件去扫一个永远扫不完的网段。回环地址也滤掉——扫自己那条
 * 没有意义，而它在网络列表里永远排在最前面。
 */
export async function listLanInterfaces(): Promise<LanInterfaceEntry[]> {
  const result: LanInterfaceEntry[] = []
  const routeAddress = await findDefaultRouteAddress()
  try {
    const interfaces = networkInterfaces()
    for (const [name, entries] of Object.entries(interfaces)) {
      for (const entry of entries || []) {
        // family 在旧版本 Node 上是字符串，新版本可能给数字，两种都收下。
        const family = String(entry.family) === 'IPv4' || (entry.family as unknown as number) === 4
        if (!family) continue
        if (entry.internal) continue
        const prefixLength = netmaskToPrefixLength(entry.netmask)
        result.push({
          id: String(name),
          name: String(name),
          address: entry.address,
          prefixLength,
          netmask: entry.netmask || '',
          kind: classifyInterfaceKind(String(name), Boolean(entry.internal)),
          isDefault: Boolean(routeAddress) && entry.address === routeAddress,
          networkId: networkIdOf(entry.address, prefixLength),
          mac: normalizeMac(entry.mac)
        })
      }
    }
  } catch {
    // 拿不到网卡信息时回空数组，插件据此显示「读取失败」，不必抛。
  }
  return result
}

/** 一次扫描的取消开关。 */
class ScanCancellation {
  cancelled = false
  private listeners = new Set<() => void>()

  /** 挂一个取消回调；已经取消时立即同步触发。 */
  onCancel(listener: () => void): void {
    if (this.cancelled) {
      listener()
      return
    }
    this.listeners.add(listener)
  }

  /** 摘掉回调，避免跑完的探测还挂在集合里。 */
  offCancel(listener: () => void): void {
    this.listeners.delete(listener)
  }

  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // 单个回调出错不该拦住后续取消。
      }
    }
    this.listeners.clear()
  }
}

/** 正在进行的扫描。 */
type ActiveScan = { owner: LanScanOwner; cancellation: ScanCancellation }

/** 进行中的扫描，key 见 scanKey。 */
const activeScans = new Map<string, ActiveScan>()

/** 扫描的唯一键：窗口 + 插件实例 + 插件自己给的请求 ID。 */
function scanKey(owner: LanScanOwner, requestId: string): string {
  return `${owner.senderId}|${owner.pluginCode}|${requestId}`
}

/**
 * 探测单台主机。
 *
 * 判定「在线」的依据只有两种，**都必须是本轮真的收到了对方的报文**：
 * - `port-open`：某个端口完成了 TCP 三次握手，对端主动应答；
 * - `host-rejected`：某个端口回了 RST（`ECONNREFUSED`）。端口是没开，但这个 RST 是
 *   对端 TCP/IP 栈亲自回的，同样证明它此刻在网段上。
 *
 * `ETIMEDOUT` / `EHOSTUNREACH` 一律不算数——那两种结果与「这台机器根本不在」无法区分。
 */
function probeHost(address: string, timeoutMs: number, cancellation: ScanCancellation): Promise<{
  online: boolean
  evidence: 'port-open' | 'host-rejected' | null
  openPorts: number[]
}> {
  return new Promise((resolveProbe) => {
    const openPorts: number[] = []
    // 探测到的开放端口。
    const sockets = new Set<Socket>()
    // 还挂着的连接，结束时统一销毁。
    let sawRefusal = false
    // 有没有哪个端口回过 RST。
    let pending = SCAN_PROBE_PORTS.length
    // 还没出结果的端口数。
    let settled = false
    // 是否已经收工。
    let graceTimer: NodeJS.Timeout | null = null
    // 补齐开放端口用的宽限窗口。

    /** 收工：销毁所有连接，回一份确定的结论。 */
    const finish = (): void => {
      if (settled) return
      settled = true
      if (graceTimer) clearTimeout(graceTimer)
      clearTimeout(hardTimer)
      cancellation.offCancel(onCancel)
      for (const socket of sockets) {
        try { socket.destroy() } catch { /* 已经关了 */ }
      }
      sockets.clear()
      resolveProbe({
        online: openPorts.length > 0 || sawRefusal,
        evidence: openPorts.length > 0 ? 'port-open' : sawRefusal ? 'host-rejected' : null,
        openPorts: [...openPorts].sort((left, right) => left - right)
      })
    }

    /** 已经拿到确定信号：再留一小段给同机其它端口，然后收工。 */
    const scheduleGrace = (): void => {
      if (settled || graceTimer) return
      graceTimer = setTimeout(finish, PROBE_GRACE_MS)
      graceTimer.unref?.()
    }

    /** 一个端口出结果了。 */
    const settlePort = (): void => {
      pending -= 1
      if (openPorts.length > 0 || sawRefusal) scheduleGrace()
      else if (pending === 0) finish()
    }

    // 兜底：防火墙静默丢弃时所有端口都会挂到这儿。
    const hardTimer = setTimeout(finish, timeoutMs)
    hardTimer.unref?.()
    const onCancel = (): void => finish()
    cancellation.onCancel(onCancel)

    for (const port of SCAN_PROBE_PORTS) {
      let socket: Socket
      try {
        socket = createConnection({ host: address, port })
      } catch {
        settlePort()
        continue
      }
      sockets.add(socket)
      socket.once('connect', () => {
        openPorts.push(port)
        sockets.delete(socket)
        try { socket.destroy() } catch { /* 已经关了 */ }
        settlePort()
      })
      socket.once('error', (error: NodeJS.ErrnoException) => {
        // 只有「对端明确拒绝」算证据；其余（超时、不可达、DNS 之类）一律不算。
        if (error?.code === 'ECONNREFUSED') sawRefusal = true
        sockets.delete(socket)
        try { socket.destroy() } catch { /* 已经关了 */ }
        settlePort()
      })
    }
  })
}

/**
 * 并发跑一批任务，带一个「该停了」的判据。
 *
 * workers 数固定、按游标取活，所以即便还没跑完也不会有额外的连接被发起——
 * 超时与取消要走的时候，最多只有已经发出去的那一批在等结果。
 */
async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  shouldStop: () => boolean
): Promise<void> {
  let cursor = 0
  /** 下一个待处理项的下标。 */
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      if (shouldStop()) return
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      await worker(items[index])
    }
  })
  await Promise.all(runners)
}

/**
 * 网段内的主机地址；超过 limit 时只取前面一段，并如实回报总数。
 *
 * 掐掉网络地址与广播地址，这是 IPv4 的老规矩（`/31` `/32` 除外，见 RFC 3021：
 * 那两个前缀下每个地址都是主机）。总数按网段算而不是按实际取到的条数算——
 * coverage.total 要回答的是「这一片有多大」，截断与否由 truncated 说。
 */
function hostsInNetwork(base: number, prefixLength: number, limit: number): { hosts: number[]; total: number } {
  const hostBits = 32 - prefixLength
  if (hostBits <= 0) return { hosts: [base], total: 1 }
  if (hostBits === 1) return { hosts: [base, base + 1], total: 2 }
  const total = 2 ** hostBits - 2
  const last = (base + total) >>> 0
  const hosts: number[] = []
  for (let value = base + 1; value <= last && hosts.length < limit; value += 1) hosts.push(value)
  return { hosts, total }
}

/**
 * 跑一段命令并收集 stdout；超时、出错或被取消时回已收到的部分。
 *
 * `stdin` 非空时把内容喂给子进程；`cancellation` 非空时，取消要能立刻掐断子进程——
 * 光靠超时兜底是不够的：ARP 那一批 PowerShell 在大网段上要跑十几秒，
 * 用户点了「停止」却还要等它跑完，取消就等于没做。
 */
function execText(command: string, args: string[], timeoutMs: number, stdin?: string, cancellation?: ScanCancellation): Promise<string> {
  return new Promise<string>((resolveText) => {
    let child: ChildProcess | null = null
    // 子进程句柄；超时或取消收尾时要连它的进程树一起杀。
    let output = ''
    // 累积的输出。
    let settled = false
    // 是否已经给出结果。
    const finish = (text: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cancellation?.offCancel(onCancel)
      resolveText(text)
    }
    const timer = setTimeout(() => {
      // 只有超时才需要动手：正常退出的进程自己会走，这里再去杀一次反而可能误伤
      // 一个 pid 已被复用的新进程。
      killProcessTree(child)
      finish(output)
    }, timeoutMs)
    timer.unref?.()
    const onCancel = (): void => {
      // 取消时同样要杀进程树：PowerShell 会再拉起子 runspace 宿主，只杀外壳会留下孤儿。
      killProcessTree(child)
      finish(output)
    }
    cancellation?.onCancel(onCancel)
    try {
      child = spawn(command, args, { windowsHide: true, stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'ignore'] })
    } catch {
      finish('')
      return
    }
    if (stdin != null && child.stdin) {
      // 写完就关：脚本用 $input 读整个标准输入，不收尾会一直等。
      try { child.stdin.end(stdin) } catch { /* 管道已断，脚本会自己走完 */ }
    }
    child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
    child.once('error', () => finish(''))
    child.once('close', () => finish(output))
  })
}

/**
 * 邻居表里一行的形状：**IPv4 地址在前，MAC 在后**。
 *
 * 系统之间的差异只体现在列的分隔方式上（`arp -a` 用括号包住地址、`/proc/net/arp` 是纯表格、
 * macOS 的 MAC 不带前导零），这几种这一条正则都能吃下；中英文系统的表头文字不同，
 * 所以不认表头只认「这一行前两列长什么样」。
 */
const NEIGHBOR_LINE = /^\s*\(?(\d{1,3}(?:\.\d{1,3}){3})\)?\s+([0-9a-fA-F]{1,2}(?:[:-][0-9a-fA-F]{1,2}){5})\s/

/** 解析 `arp -a` / `arp -an` / `/proc/net/arp` 的输出。 */
function parseNeighborTable(text: string): Map<string, string> {
  const table = new Map<string, string>()
  for (const line of String(text || '').split(/\r?\n/)) {
    const matched = NEIGHBOR_LINE.exec(line)
    if (!matched) continue
    const mac = normalizeMac(matched[2])
    if (!mac) continue
    table.set(matched[1], mac)
  }
  return table
}

/**
 * 读系统邻居表（ARP 缓存）。
 *
 * **只用来给已经确认在线的设备补 MAC，绝不参与在线判定**：这张表里的条目能存活很久，
 * 拔了网线、关了机的机器照样在里面。Linux 直接读 /proc 不开进程，另外两个平台走 arp 命令。
 */
async function readNeighborTable(): Promise<Map<string, string>> {
  if (process.platform === 'linux') {
    try {
      return parseNeighborTable(readFileSync('/proc/net/arp', 'utf8'))
    } catch {
      return new Map()
    }
  }
  // macOS 的 arp 不带 -a 只列单条，-an 才是「全部 + 不解析主机名」。
  const args = process.platform === 'darwin' ? ['-an'] : ['-a']
  try {
    return parseNeighborTable(await execText('arp', args, 5000))
  } catch {
    return new Map()
  }
}

/** 设备名的来源。空串表示这一轮没解析到名字。 */
export type LanNameSource = 'mdns' | 'netbios' | 'llmnr' | 'ssdp' | 'dns' | ''

/** 一次解析的结果；`source` 为空串时 `name` 也一定是空串。 */
type ResolvedName = { name: string; source: LanNameSource }

/**
 * 本地名称解析的**总预算**。
 *
 * 名字只是锦上添花，绝不能拖住结果：解析整批设备的时间上限就是这个数，
 * 到点还没回来的协议一律作罢，已经拿到的照用。扫描本身的超时与它是两回事，
 * 这里再慢也不会让 devices 晚交——它跑在扫描之后，且自带收尾。
 */
const NAME_RESOLVE_BUDGET_MS = 2500

/** 单次名称查询的等待时长。局域网里应答都是毫秒级，这么久没回就是不会回了。 */
const NAME_QUERY_TIMEOUT_MS = 700

/** 单个协议一次最多问多少台设备。名字是尽力而为，不必为它把连接数堆上去。 */
const NAME_QUERY_MAX_HOSTS = 64

/** 名字的长度上限，防止对端塞一段超长文本进来。 */
const NAME_MAX_LENGTH = 64

/** 多播地址与端口。 */
const MDNS_GROUP = '224.0.0.251'
const MDNS_PORT = 5353
const LLMNR_GROUP = '224.0.0.252'
const LLMNR_PORT = 5355
const NBNS_PORT = 137
const SSDP_GROUP = '239.255.255.250'
const SSDP_PORT = 1900

/** mDNS 要问的服务类型：hostname 在 PTR 记录里，`_services._dns-sd._udp.local` 太泛，这里问设备名。 */
const MDNS_SERVICE_TYPES = ['_workstation._tcp.local', '_device-info._tcp.local', '_http._tcp.local'] as const

/** 名字里的控制字符与首尾空白一律清掉；纯空白或超长返回空串。 */
function sanitizeName(value: unknown): string {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!text) return ''
  return text.length > NAME_MAX_LENGTH ? text.slice(0, NAME_MAX_LENGTH) : text
}

/** 清掉 mDNS 名字里的 `.local` 后缀与实例名分隔，留下设备名。 */
export function stripLocalSuffix(value: string): string {
  return sanitizeName(String(value || '').replace(/\.local\.?$/i, '').replace(/\\032/g, ' ').split('@')[0])
}

/** 把一串字节按 DNS 名字的规则解出来；带压缩指针，越界就停。 */
function readDnsName(buffer: Buffer, offset: number, depth = 0): { name: string; next: number } {
  const labels: string[] = []
  let cursor = offset
  let next = offset
  let jumped = false
  // 走过多少层压缩指针，防止环状指针把解析拖死。
  let hops = 0
  while (cursor < buffer.length && hops < 32) {
    const length = buffer[cursor]
    if (length === 0) {
      cursor += 1
      if (!jumped) next = cursor
      break
    }
    // 高两位为 11 的是压缩指针，低 14 位是目标偏移。
    if ((length & 0xc0) === 0xc0) {
      if (cursor + 1 >= buffer.length) break
      const pointer = ((length & 0x3f) << 8) | buffer[cursor + 1]
      if (!jumped) next = cursor + 2
      jumped = true
      hops += 1
      if (pointer >= buffer.length || depth + hops > 64) break
      cursor = pointer
      continue
    }
    if (cursor + 1 + length > buffer.length) break
    labels.push(buffer.subarray(cursor + 1, cursor + 1 + length).toString('latin1'))
    cursor += 1 + length
    if (!jumped) next = cursor
  }
  return { name: labels.join('.'), next }
}

/**
 * 发一次 UDP 查询并等回复。
 *
 * 回复可能来自网段里任何一台设备，所以这里**不校验来源**、由调用方按内容判断——
 * 对名字解析来说，多收几条无关应答的代价远小于「因为来源地址对不上而漏掉真应答」。
 *
 * `iface` 是**必须给的**：多网卡机器上组播默认走默认路由那块网卡，而那块往往不是用户在用的
 * 那块——本机实测里默认路由落在 VPN 虚拟网卡（`vgate0`）上，发往 224.0.0.252 的查询一个包
 * 都到不了真正的局域网网卡（192.168.1.x）。不指定接口，名字解析会静默地永远解析不出来。
 */
function queryUdp(options: {
  group?: string
  port: number
  payload: Buffer
  timeoutMs: number
  iface?: string
}): Promise<Array<{ address: string; data: Buffer }>> {
  return new Promise((resolveQuery) => {
    const replies: Array<{ address: string; data: Buffer }> = []
    // 收到的应答。
    let socket: ReturnType<typeof createSocket> | null = null
    // 套接字句柄，收尾时要关。
    let settled = false
    // 是否已经给出结果。
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { socket?.close() } catch { /* 已经关了 */ }
      resolveQuery(replies)
    }
    const timer = setTimeout(finish, options.timeoutMs)
    timer.unref?.()
    try {
      socket = createSocket({ type: 'udp4', reuseAddr: true })
    } catch {
      finish()
      return
    }
    socket.on('error', () => finish())
    socket.on('message', (data: Buffer, remote: { address?: string }) => {
      replies.push({ address: String(remote?.address || ''), data })
    })
    socket.bind({ port: 0, exclusive: true }, () => {
      try {
        if (options.group) {
          socket?.setMulticastTTL(1)
          socket?.setMulticastLoopback(true)
          if (options.iface) {
            // 指定出口网卡：这是这一整条链路能不能通的关键，见函数注释。
            socket?.setMulticastInterface(options.iface)
            // 一并加入组播组，好收到对方用组播方式回的应答。
            socket?.addMembership(options.group, options.iface)
          }
        }
        socket?.send(options.payload, 0, options.payload.byteLength, options.port, options.group || '255.255.255.255', () => undefined)
      } catch {
        finish()
      }
    })
  })
}

/** 拼一条 mDNS / LLMNR 查询报文（标准 DNS 查询格式，单条问题）。 */
function buildDnsQuery(name: string, type: number): Buffer {
  const header = Buffer.alloc(12)
  // 事务 ID 为 0 是 mDNS 的约定；LLMNR 也接受。
  header.writeUInt16BE(0, 0)
  // 标准查询、希望递归。
  header.writeUInt16BE(0x0000, 2)
  header.writeUInt16BE(1, 4)
  // 一条问题。
  header.writeUInt16BE(0, 6)
  header.writeUInt16BE(0, 8)
  header.writeUInt16BE(0, 10)
  const labels: Buffer[] = []
  for (const label of String(name || '').split('.').filter(Boolean)) {
    const bytes = Buffer.from(label, 'latin1')
    labels.push(Buffer.from([bytes.length]), bytes)
  }
  const question = Buffer.concat([...labels, Buffer.from([0]), Buffer.from([type >> 8, type & 0xff, 0x00, 0x01])])
  return Buffer.concat([header, question])
}

/**
 * 从一条 mDNS / LLMNR 应答里抠出主机名。
 *
 * 只认两种记录，判据都要求与这次查询真的对得上：
 * - **PTR（12）**：反向查询（`x.x.x.x.in-addr.arpa`）的答案，记录数据就是设备名；
 *   只在问题段里确实问过反向名时才采用——服务查询的响应里也满是 PTR，但那些指向的是
 *   「某项服务」而不是设备名。
 * - **A（1）**：记录名即设备名，且记录里的 IPv4 必须与应答来源地址一致，否则可能是
 *   同一台机器顺带播报的别的地址。
 *
 * AAAA 不参与：它给的是 IPv6 地址，没法与这次扫的 IPv4 来源做任何比对，
 * 采信它就等于「谁回话都算数」。
 *
 * 导出只为让烟测能拿合成报文直接验它——这是整条名字解析链路里最容易写错的一段
 * （名字压缩指针、记录段边界、`askedReverseName` 这个前提），而真实网络里
 * 未必有设备肯回话，靠端到端跑不出它。
 */
export function parseDnsResponseForName(buffer: Buffer, address: string): string {
  if (buffer.length < 12) return ''
  const questionCount = buffer.readUInt16BE(4)
  // 问题数。
  const answerCount = buffer.readUInt16BE(6)
  // 应答数。
  let offset = 12
  let askedReverseName = false
  // 这次查询里问过反向名没有。
  for (let index = 0; index < questionCount && offset < buffer.length; index += 1) {
    const question = readDnsName(buffer, offset)
    if (/\.in-addr\.arpa$/i.test(question.name)) askedReverseName = true
    offset = question.next + 4
    // 跳过 qtype + qclass。
  }
  for (let index = 0; index < answerCount && offset < buffer.length; index += 1) {
    const parsed = readDnsName(buffer, offset)
    offset = parsed.next
    if (offset + 10 > buffer.length) break
    const recordType = buffer.readUInt16BE(offset)
    // 记录类型。
    const dataLength = buffer.readUInt16BE(offset + 8)
    // 记录数据长度。
    offset += 10
    if (offset + dataLength > buffer.length) break
    if (recordType === 12 && askedReverseName) {
      // PTR 的记录数据是域名，可能带压缩指针，仍要按报文整体来解。
      const target = stripLocalSuffix(readDnsName(buffer, offset).name)
      if (target) return target
    }
    if (recordType === 1 && dataLength === 4 && buffer.subarray(offset, offset + 4).join('.') === address) {
      const name = stripLocalSuffix(parsed.name)
      if (name) return name
    }
    offset += dataLength
  }
  return ''
}

/**
 * 用 mDNS 问设备名。
 *
 * 报文里带上**被查地址的反向名**（`x.x.x.x.in-addr.arpa`）与几个常见的服务类型：
 * 前者是「这个 IP 叫什么」，后者能让那些不响应反向查询、但会播报自己服务的设备也回话。
 */
async function resolveNameViaMdns(hosts: readonly string[], deadline: number, iface: string): Promise<Map<string, ResolvedName>> {
  const found = new Map<string, ResolvedName>()
  const queries = [
    ...hosts.map((host) => buildDnsQuery(host.split('.').reverse().join('.') + '.in-addr.arpa', 12)),
    ...MDNS_SERVICE_TYPES.map((service) => buildDnsQuery(service, 12))
  ]
  const replies = await queryUdp({
    group: MDNS_GROUP,
    port: MDNS_PORT,
    payload: Buffer.concat(queries),
    timeoutMs: Math.max(0, Math.min(NAME_QUERY_TIMEOUT_MS, deadline - Date.now())),
    iface
  })
  for (const reply of replies) {
    if (!hosts.includes(reply.address)) continue
    const name = parseDnsResponseForName(reply.data, reply.address)
    if (name && !found.has(reply.address)) found.set(reply.address, { name, source: 'mdns' })
  }
  return found
}

/** 用 LLMNR 问设备名（Windows 上的多播名字解析，覆盖面比 mDNS 广）。 */
async function resolveNameViaLlmnr(hosts: readonly string[], deadline: number, iface: string): Promise<Map<string, ResolvedName>> {
  const found = new Map<string, ResolvedName>()
  const queries = hosts.map((host) => buildDnsQuery(host.split('.').reverse().join('.') + '.in-addr.arpa', 12))
  const replies = await queryUdp({
    group: LLMNR_GROUP,
    port: LLMNR_PORT,
    payload: Buffer.concat(queries),
    timeoutMs: Math.max(0, Math.min(NAME_QUERY_TIMEOUT_MS, deadline - Date.now())),
    iface
  })
  for (const reply of replies) {
    if (!hosts.includes(reply.address)) continue
    const name = parseDnsResponseForName(reply.data, reply.address)
    if (name && !found.has(reply.address)) found.set(reply.address, { name, source: 'llmnr' })
  }
  return found
}

/** 把 IPv4 编成 NBNS 查询用的 NetBIOS 名字（长度前缀 + 每字节拆两个字母）。 */
function encodeNetbiosName(address: string): Buffer {
  // 反着拼：192.168.1.5 → "005001861921"（每段补足三位）。
  const labels = Buffer.from(address.split('.').reverse().map((part) => part.padStart(3, '0')).join(''), 'latin1')
  const encoded = Buffer.alloc(labels.length * 2)
  for (let index = 0; index < labels.length; index += 1) {
    encoded[index * 2] = (labels[index] >> 4) + 0x41
    encoded[index * 2 + 1] = (labels[index] & 0x0f) + 0x41
  }
  return Buffer.concat([Buffer.from([0x20]), encoded, Buffer.from([0x00])])
}

/**
 * 从一条 NBNS 应答里抠出工作站名。
 *
 * NBSTAT 记录的数据段是一张名字表，每条 18 字节：15 字节名字（空格填充）+ 1 字节后缀
 * + 2 字节标志。**工作站名是「唯一名（group 位为 0）且后缀为 0x00」的那一条**——
 * 后缀不是 0x00 的（0x20 是文件服务、0x03 是信使等）都是服务名，不是机器叫什么。
 * 名字后面补的空格要清掉，否则界面上会显示成 `DESKTOP-ABC   `。
 */
export function parseNbstatResponse(buffer: Buffer): string {
  if (buffer.length < 12) return ''
  // 只认「响应 + opcode 0 + rcode 0」。
  if ((buffer[2] & 0x80) === 0 || (buffer[3] & 0x0f) !== 0) return ''
  const answerCount = buffer.readUInt16BE(6)
  // 应答数。
  if (answerCount < 1) return ''
  // 跳过问题段：名字 + qtype(2) + qclass(2)。
  let offset = readDnsName(buffer, 12).next + 4
  for (let index = 0; index < answerCount && offset + 12 <= buffer.length; index += 1) {
    offset = readDnsName(buffer, offset).next
    if (offset + 10 > buffer.length) return ''
    const recordType = buffer.readUInt16BE(offset)
    // 记录类型：0x20 是 NBSTAT（名字表）。
    const dataLength = buffer.readUInt16BE(offset + 8)
    offset += 10
    if (offset + dataLength > buffer.length) return ''
    if (recordType === 0x20 && dataLength > 1) {
      const count = buffer[offset]
      // 名字表里的条目数。
      let entry = offset + 1
      for (let item = 0; item < count && entry + 18 <= buffer.length; item += 1) {
        const raw = buffer.subarray(entry, entry + 15)
        const suffix = buffer[entry + 15]
        const flags = buffer.readUInt16BE(entry + 16)
        entry += 18
        const isGroup = (flags & 0x8000) !== 0
        if (isGroup || suffix !== 0x00) continue
        const name = sanitizeName(raw.toString('latin1').replace(/\s+$/g, ''))
        if (name && name !== '*') return name
      }
    }
    offset += dataLength
  }
  return ''
}

/**
 * 用 NetBIOS 名字服务（NBNS，UDP 137）问设备名。
 *
 * Windows 机器与多数 NAS 都答这个，是纯 Windows 环境里最靠谱的一条。
 * 每台设备一个独立查询（NBNS 的事务 ID 要一一配对），但**并发发出去**——
 * 串行问 60 台设备，每台等 700 毫秒，光这一项就能把整批预算耗光。
 */
async function resolveNameViaNetbios(hosts: readonly string[], deadline: number, iface: string): Promise<Map<string, ResolvedName>> {
  const found = new Map<string, ResolvedName>()
  await Promise.all(hosts.map(async (host) => {
    if (Date.now() >= deadline) return
    const header = Buffer.alloc(12)
    // 事务 ID 随机化：NetBIOS 用它配对请求与应答。
    header.writeUInt16BE(Math.floor(Math.random() * 0xffff), 0)
    header.writeUInt16BE(0x0000, 2)
    header.writeUInt16BE(1, 4)
    // 一条问题。
    const question = Buffer.concat([encodeNetbiosName(host), Buffer.from([0x00, 0x20, 0x00, 0x01])])
    const replies = await queryUdp({
      port: NBNS_PORT,
      payload: Buffer.concat([header, question]),
      timeoutMs: Math.max(0, Math.min(NAME_QUERY_TIMEOUT_MS, deadline - Date.now())),
      iface
    })
    for (const reply of replies) {
      if (reply.address !== host) continue
      const name = parseNbstatResponse(reply.data)
      if (name) {
        found.set(host, { name, source: 'netbios' })
        return
      }
    }
  }))
  return found
}

/**
 * 用 SSDP（UPnP，UDP 1900）问设备名。
 *
 * 只对已经在线的设备单播发 M-SEARCH，从应答的 `SERVER` / `LOCATION` 头里取一个能看的名字。
 * 它给的是型号或服务端标识（如 `Linux/3.14 UPnP/1.0`），比没有强，但排在真名字之后。
 */
async function resolveNameViaSsdp(hosts: readonly string[], deadline: number, iface: string): Promise<Map<string, ResolvedName>> {
  const found = new Map<string, ResolvedName>()
  const payload = Buffer.from([
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_GROUP}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    'MX: 1',
    'ST: upnp:rootdevice',
    '', ''
  ].join('\r\n'), 'utf8')
  for (const host of hosts) {
    if (Date.now() >= deadline) break
    const replies = await queryUdp({ port: SSDP_PORT, payload, timeoutMs: Math.max(0, Math.min(NAME_QUERY_TIMEOUT_MS, deadline - Date.now())), iface })
    for (const reply of replies) {
      if (reply.address !== host) continue
      const text = reply.data.toString('utf8')
      const server = /^SERVER:\s*(.+)$/im.exec(text)?.[1]
      // SERVER 头里的标识。
      const location = /^LOCATION:\s*https?:\/\/([^/\s]+)/im.exec(text)?.[1]
      // LOCATION 里的主机部分。
      const name = sanitizeName(server || location || '')
      if (name) {
        found.set(host, { name, source: 'ssdp' })
        break
      }
    }
  }
  return found
}

/** 走系统解析器问名字（`dns.lookup` 的反向查询）。命中缓存时是同步的，但一律按异步用。 */
async function resolveNameViaSystem(hosts: readonly string[], deadline: number): Promise<Map<string, ResolvedName>> {
  const found = new Map<string, ResolvedName>()
  await Promise.all(hosts.map(async (host) => {
    if (Date.now() >= deadline) return
    const name = await new Promise<string>((resolveLookup) => {
      let settled = false
      // 是否已经给出结果。
      const finish = (value: string): void => {
        if (settled) return
        settled = true
        resolveLookup(value)
      }
      const timer = setTimeout(() => finish(''), Math.max(0, Math.min(NAME_QUERY_TIMEOUT_MS, deadline - Date.now())))
      timer.unref?.()
      try {
        reverse(host, (error, hostnames) => {
          clearTimeout(timer)
          finish(error || !hostnames?.length ? '' : String(hostnames[0] || ''))
        })
      } catch {
        clearTimeout(timer)
        finish('')
      }
    })
    const clean = stripLocalSuffix(name)
    if (clean) found.set(host, { name: clean, source: 'dns' })
  }))
  return found
}

/**
 * 尽力解析一批设备的名字。
 *
 * 五个来源**并发**发出、各自收自己的应答：它们覆盖的设备集合并不重合
 * （Apple 系答 mDNS、Windows 系答 NetBIOS/LLMNR、NAS 与路由器答 SSDP、其余靠系统解析器），
 * 串行等下来在慢网络里会白白耗掉好几秒，而名字本来只是锦上添花。
 *
 * 冲突时按**谁给的是真名字**取舍，顺序为 mDNS → LLMNR → NetBIOS → SSDP → 系统解析器：
 * 前三个给的是设备自己登记的名字，SSDP 给的是型号或服务端标识（如 `Linux/3.14 UPnP/1.0`），
 * 系统解析器常依赖 DNS 反而最不可靠——有真名字时不该被一个 `host-192-168-1-5.lan` 顶掉。
 * 这里的顺序是「拿得准的排前面」，与响应的快慢无关，所以是并发跑完之后再按序挑。
 *
 * `iface` 是这次扫描那块网卡的**本机地址**，所有查询都从它出去（见 queryUdp 的注释）。
 *
 * **解析不到就是空串**（与 `mac` 同一约定），且绝不因为解析失败丢掉设备。
 */
async function resolveDeviceNames(hosts: readonly string[], iface: string): Promise<Map<string, ResolvedName>> {
  const targets = hosts.slice(0, NAME_QUERY_MAX_HOSTS)
  const merged = new Map<string, ResolvedName>()
  if (!targets.length) return merged
  const deadline = Date.now() + NAME_RESOLVE_BUDGET_MS
  // 整批解析的时间上限。
  const [mdns, llmnr, netbios, ssdp, system] = await Promise.all([
    resolveNameViaMdns(targets, deadline, iface).catch(() => new Map<string, ResolvedName>()),
    resolveNameViaLlmnr(targets, deadline, iface).catch(() => new Map<string, ResolvedName>()),
    resolveNameViaNetbios(targets, deadline, iface).catch(() => new Map<string, ResolvedName>()),
    resolveNameViaSsdp(targets, deadline, iface).catch(() => new Map<string, ResolvedName>()),
    resolveNameViaSystem(targets, deadline).catch(() => new Map<string, ResolvedName>())
  ])
  for (const source of [mdns, llmnr, netbios, ssdp, system]) {
    for (const [address, resolved] of source) {
      if (!merged.has(address)) merged.set(address, resolved)
    }
  }
  return merged
}

/*
 * ---------------------------------------------------------------------------
 * ARP 探测
 * ---------------------------------------------------------------------------
 */

/** 一批 ARP 探测的结果：地址 → MAC，以及推进到第几台。 */
type ArpProbeOutcome = {
  answers: Map<string, string>
  probed: number
}

/**
 * 解析 ARP 应答文本，只留下**属于目标网段**的那些条目。
 *
 * 必须按网段过滤：邻居表里本来就有别的网段的条目（VPN、Docker、WSL 各占一段），
 * 不滤的话它们会被当成「本轮扫到的设备」。这是 ARP 这条路上唯一容易写错的地方。
 */
function arpAnswersInNetwork(text: string, base: number, prefixLength: number): Map<string, string> {
  const answers = new Map<string, string>()
  const mask = prefixMask(prefixLength)
  for (const [address, mac] of parseNeighborTable(text)) {
    const value = ipv4ToInt(address)
    if (value == null) continue
    if (((value & mask) >>> 0) !== ((base & mask) >>> 0)) continue
    answers.set(address, mac)
  }
  return answers
}

/**
 * 在 Windows 上用 `iphlpapi!SendARP` 做 ARP 请求。
 *
 * 这是三个平台里最干净的一条：`SendARP` 就是「发一个 ARP 请求、等应答、把 MAC 交回来」，
 * 而且**不需要管理员权限**（不像原始套接字），也不需要读 ARP 表——应答直接来自这次请求，
 * 天然满足「本轮响应证据」。
 *
 * 单次调用会阻塞：**在线主机 8–71 毫秒返回，不在线的主机要 3–4 秒**（Windows 在内部重传）。
 * 所以绝不能一台一个进程，也不能在 Node 主线程里同步调——每个 worker 用独立的
 * PowerShell 子进程，内部开 runspace 池并发，取第一个确定信号。
 */
const SENDARP_SCRIPT = `
Add-Type -Namespace TZLanScan -Name Arp -MemberDefinition @'
[DllImport("iphlpapi.dll", ExactSpelling=true)]
public static extern int SendARP(int destIp, int srcIp, byte[] macAddr, ref int phyAddrLen);
'@
$targets = @($input)
$pool = [runspacefactory]::CreateRunspacePool(1, [Math]::Min($targets.Count, 128))
$pool.Open()
$jobs = @()
foreach ($ip in $targets) {
  $ps = [powershell]::Create()
  $ps.RunspacePool = $pool
  [void]$ps.AddScript({
    param($ip)
    $bytes = ([System.Net.IPAddress]::Parse($ip)).GetAddressBytes()
    $dest = [System.BitConverter]::ToInt32($bytes, 0)
    $mac = New-Object byte[] 6
    $len = [int]6
    $rc = [TZLanScan.Arp]::SendARP($dest, 0, $mac, [ref]$len)
    if ($rc -eq 0 -and $len -gt 0) {
      $hex = ($mac[0..($len - 1)] | ForEach-Object { $_.ToString('X2') }) -join ':'
      Write-Output ($ip + ' ' + $hex)
    }
  }).AddArgument($ip)
  $jobs += [pscustomobject]@{ Shell = $ps; Handle = $ps.BeginInvoke() }
}
foreach ($job in $jobs) {
  try { $job.Shell.EndInvoke($job.Handle) } catch { }
  $job.Shell.Dispose()
}
$pool.Close()
`.trim()

/** 把一批地址跑一次 SendARP 脚本，返回应答与推进台数。 */
async function probeArpWindows(hosts: readonly string[], timeoutMs: number, cancellation: ScanCancellation): Promise<ArpProbeOutcome> {
  const answers = new Map<string, string>()
  if (!hosts.length) return { answers, probed: 0 }
  // 走标准输入把地址喂给脚本，避免命令行长度上限。
  const output = await execText('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SENDARP_SCRIPT], timeoutMs, hosts.join('\n'), cancellation)
  for (const line of output.split(/\r?\n/)) {
    const matched = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F:]{17})\s*$/.exec(line)
    if (!matched) continue
    const mac = normalizeMac(matched[2])
    if (mac) answers.set(matched[1], mac)
  }
  // 脚本是整批一起跑的，超时被砍掉时无法知道具体推进到哪；有应答就说明确实发了请求。
  return { answers, probed: answers.size ? hosts.length : 0 }
}

/**
 * macOS 上的 ARP 探测：先用系统 `ping` 并发把邻居表填出来，再读表。
 *
 * macOS 没有 SendARP 那样的直接调用，而 BSD `arp` 只能**读**表、不能主动发请求，
 * 所以要靠 ping 触发系统的 ARP 解析。ping 的 ICMP 应答在这里只当触发器用，
 * **不作为在线证据**——证据是随后 ARP 表里那个条目，它的 MAC 是二层应答带来的。
 */
async function probeArpDarwin(hosts: readonly string[], deadline: number, cancellation: ScanCancellation): Promise<ArpProbeOutcome> {
  const answers = new Map<string, string>()
  if (!hosts.length) return { answers, probed: 0 }
  let probed = 0
  await runPool(hosts, SCAN_CONCURRENCY, async (host) => {
    // -c 1 一个包，-W 800 毫秒超时，-n 不解析主机名。
    await execText('ping', ['-c', '1', '-W', '800', '-n', host], Math.max(300, Math.min(1500, deadline - Date.now())), undefined, cancellation)
    probed += 1
  }, () => cancellation.cancelled || Date.now() >= deadline)
  const table = await execText('arp', ['-an'], 5000)
  return { answers: parseNeighborTable(table), probed }
}

/**
 * Linux 上的 ARP 探测：并发 ping 触发邻居表，再读 `/proc/net/arp`。
 *
 * 与 macOS 同一思路。`/proc/net/arp` 里本来就混着别的网段的条目，交给调用方按网段过滤。
 */
async function probeArpLinux(hosts: readonly string[], deadline: number, cancellation: ScanCancellation): Promise<ArpProbeOutcome> {
  const answers = new Map<string, string>()
  if (!hosts.length) return { answers, probed: 0 }
  let probed = 0
  await runPool(hosts, SCAN_CONCURRENCY, async (host) => {
    // -c 1 一个包，-W 1 一秒超时，-n 不解析主机名。
    await execText('ping', ['-c', '1', '-W', '1', '-n', host], Math.max(300, Math.min(1500, deadline - Date.now())), undefined, cancellation)
    probed += 1
  }, () => cancellation.cancelled || Date.now() >= deadline)
  try {
    return { answers: parseNeighborTable(readFileSync('/proc/net/arp', 'utf8')), probed }
  } catch {
    return { answers, probed }
  }
}

/**
 * 对一批主机做 ARP 探测。
 *
 * **只对本机所在网段发**：`hosts` 由调用方从 `networkId` 算出来，本身就已经限定在网段内，
 * 这里的 ARP 请求按定义不会跨路由（ARP 是二层协议，跨不过路由器）。
 *
 * 三个平台各走各的路：Windows 用 `SendARP`（应答直接来自这次请求，最干净）；
 * macOS 与 Linux 靠 ping 触发系统 ARP 解析再读表（表里的条目可能来自别的时刻，
 * 所以调用方要按网段过滤，而且这两个平台上「本轮」的强度弱于 Windows 那条）。
 */
async function probeArpBatch(hosts: readonly number[], deadline: number, cancellation: ScanCancellation): Promise<ArpProbeOutcome> {
  const addresses = hosts.map(intToIpv4)
  if (!addresses.length) return { answers: new Map(), probed: 0 }
  const budget = deadline - Date.now()
  // 没有剩余时间就不发。
  if (budget <= 0) return { answers: new Map(), probed: 0 }
  try {
    if (process.platform === 'win32') return await probeArpWindows(addresses, budget, cancellation)
    if (process.platform === 'darwin') return await probeArpDarwin(addresses, deadline, cancellation)
    return await probeArpLinux(addresses, deadline, cancellation)
  } catch {
    // ARP 这条路整条失败不该影响扫描：TCP 的结果照样交回。
    return { answers: new Map(), probed: 0 }
  }
}

/** 参数不合法之类的失败结果，形状与成功时一致，插件不必分两套判空。 */
function failScan(
  requestId: string,
  code: string,
  message: string,
  coverage: Partial<LanScanCoverage> = {}
): LanScanResult {
  return {
    ok: false,
    requestId,
    devices: [],
    scannedAt: Date.now(),
    coverage: {
      interfaceId: '',
      networkId: '',
      total: 0,
      probed: 0,
      truncated: false,
      elapsedMs: 0,
      ...coverage
    },
    code,
    message
  }
}

/**
 * 起一轮扫描，等它出结果（或被取消、或撞上超时）。
 *
 * 语义与 `lan.discover` 一致：**探一轮、等一会儿、把这一轮的结果给你**，不是持续订阅。
 * 要长期盯着网段就自己隔几秒调一次；一次调用只占一个短窗口，不会在插件被卸载后还留着监听。
 */
export async function startLanScan(owner: LanScanOwner, payload: unknown): Promise<LanScanResult> {
  const body = (payload && typeof payload === 'object' ? payload : {}) as {
    requestId?: unknown
    interfaceId?: unknown
    networkId?: unknown
    timeoutMs?: unknown
  }
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : ''
  // 插件自己给的请求 ID。
  if (!requestId || requestId.length > SCAN_REQUEST_ID_MAX_LENGTH || !/^[A-Za-z0-9_.:-]+$/.test(requestId)) {
    return failScan(requestId, 'invalid', `requestId 必须是 1–${SCAN_REQUEST_ID_MAX_LENGTH} 个字母、数字或 _.:- 组成的字符串`)
  }

  const interfaceId = typeof body.interfaceId === 'string' ? body.interfaceId.trim() : ''
  // 目标网卡。
  const networkId = typeof body.networkId === 'string' ? body.networkId.trim() : ''
  // 目标网段。
  if (!interfaceId || !networkId) return failScan(requestId, 'invalid', '需要 interfaceId 与 networkId')

  /*
   * 网段必须逐字命中本机某块网卡当前的地址与掩码。
   *
   * 这是整套接口唯一的安全边界，两条都不可省：只比地址不比掩码，插件把 /24 传成 /8
   * 就能把可扫范围放大 65536 倍；只比掩码不比地址，插件能扫到用户根本没连的网络上去。
   */
  const interfaces = await listLanInterfaces()
  const target = interfaces.find((item) => item.id === interfaceId && item.networkId === networkId)
  if (!target) return failScan(requestId, 'invalid', '只能扫描本机网卡当前所在的网段')

  const key = scanKey(owner, requestId)
  if (activeScans.has(key)) return failScan(requestId, 'too-many', '这个 requestId 的扫描还在进行中')
  // 同一个插件实例已经在跑的扫描数。
  let owned = 0
  for (const active of activeScans.values()) {
    if (active.owner.senderId === owner.senderId && active.owner.pluginCode === owner.pluginCode) owned += 1
  }
  if (owned >= SCAN_MAX_ACTIVE_PER_OWNER) return failScan(requestId, 'too-many', `同时最多进行 ${SCAN_MAX_ACTIVE_PER_OWNER} 轮扫描`)

  const requested = Number(body.timeoutMs)
  // 插件要求的时长。
  const timeoutMs = Number.isFinite(requested) && requested > 0
    ? Math.max(SCAN_MIN_TIMEOUT_MS, Math.min(Math.floor(requested), SCAN_MAX_TIMEOUT_MS))
    : SCAN_DEFAULT_TIMEOUT_MS

  const base = ipv4ToInt(networkId.split('/')[0])
  // 网段起始地址。
  if (base == null) return failScan(requestId, 'invalid', 'networkId 格式应为 192.168.1.0/24')

  const { hosts, total } = hostsInNetwork(base, target.prefixLength, SCAN_MAX_HOSTS)
  // 本轮的目标地址（超过上限时是网段里前面一段）与网段主机总数。
  const truncated = total > SCAN_MAX_HOSTS
  // 网段太大，只扫了前面一段。

  const cancellation = new ScanCancellation()
  const record: ActiveScan = { owner, cancellation }
  activeScans.set(key, record)

  const startedAt = Date.now()
  // 扫描起点，用来算 deadline 与耗时。
  const deadline = startedAt + timeoutMs
  // 这一轮的时间上限。
  const devices: LanScanDevice[] = []
  let tcpProbed = 0
  // TCP 那条路推进到第几台；与 ARP 那条取较大者作为 coverage.probed。
  let probed = 0
  // 真正探测过的地址数（两条路的较大者）。
  let timedOut = false
  // 是否因为撞上 deadline 提前收工。

  try {
    /*
     * TCP 与 ARP **并发**跑同一批主机。
     *
     * 两者互补，缺一都不完整：只开高位端口的设备（嵌入式、自研服务）TCP 探测发现不了，
     * 但它在二层一定答 ARP；而 ARP 也有覆盖不到的情况（跨 VLAN、代理 ARP 的网络），
     * 那些主机仍要靠 TCP 认出来。
     *
     * 并发而不是串行，是因为两条路各自都要等超时：串行等于把最坏耗时翻倍。
     */
    const [arp] = await Promise.all([
      probeArpBatch(hosts, deadline, cancellation),
      runPool(hosts, SCAN_CONCURRENCY, async (value) => {
        const address = intToIpv4(value)
        // 剩余时间不够时把单机超时一起压低，别让最后一台拖过 deadline。
        const budget = Math.max(300, Math.min(PROBE_TIMEOUT_MS, deadline - Date.now()))
        const probe = await probeHost(address, budget, cancellation)
        tcpProbed += 1
        if (!probe.online || !probe.evidence) return
        devices.push({
          address,
          mac: '',
          hostname: '',
          hostnameSource: '',
          evidence: probe.evidence,
          openPorts: probe.openPorts,
          self: address === target.address
        })
      }, () => {
        if (cancellation.cancelled) return true
        if (Date.now() >= deadline) {
          timedOut = true
          return true
        }
        return false
      })
    ])
    /*
     * 「探测过多少台」取两条路里走得较远的那个。
     *
     * 两条路走的是同一份有序列表、撞的是同一个 deadline，所以谁都不会比另一条落后很多；
     * 取较大者报的是「至少推进到了这里」，比只数 TCP 那条更贴近实际。
     */
    probed = Math.max(tcpProbed, arp.probed)
    /*
     * ARP 命中的主机并入结果。
     *
     * ARP 补上了 TCP 探不到的那一类：**端口全关但在线**的设备（嵌入式、自研服务、
     * 关了文件共享的机器）。实测同一个 /24 上，TCP 单跑认出 22 台，加上 ARP 是 42 台。
     *
     * 已经有结果的地址按下面的规矩合：
     * - **已经拿到开放端口就保留 `port-open` 与端口列表**。端口是插件真正想看的东西，
     *   为了「统一证据标签」把它抹掉，等于用更少的信息换一个更好看的字段。
     * - 否则改判为 `arp-reply`：`host-rejected` 与它都只说明「在线」，但 ARP 那条附带 MAC。
     * - `mac` 只在还空着时补，绝不覆盖已有的值。
     */
    for (const [address, mac] of arp.answers) {
      const existing = devices.find((device) => device.address === address)
      if (existing) {
        if (existing.evidence !== 'port-open') {
          existing.evidence = 'arp-reply'
          existing.openPorts = []
        }
        if (!existing.mac) existing.mac = mac
        continue
      }
      devices.push({
        address,
        mac,
        hostname: '',
        hostnameSource: '',
        evidence: 'arp-reply',
        openPorts: [],
        self: address === target.address
      })
    }
  } finally {
    // 只有还挂在表上的才是自己这条记录：cancel 与窗口销毁都会先把键删掉。
    if (activeScans.get(key) === record) activeScans.delete(key)
  }

  /*
   * 扫完再读邻居表补 MAC：**只补还空着的**。
   *
   * 顺序不能反：探测过程本身会促使系统解析 ARP，先读会漏掉一大半刚被唤醒的条目。
   * 而且只给已经确认在线的设备补——表里那些陈年条目不参与在线判定。
   *
   * 「只补空着的」是硬要求，不是优化：ARP 探测拿到的 MAC 直接来自这次应答，比邻居表权威，
   * 覆盖它是**信息倒退**。本机地址就是最明显的例子——它在自己的 ARP 表里没有条目
   * （系统不会给自己建邻居表项），无条件覆盖会把 ARP 刚拿到的真 MAC 抹成空串，
   * 正好破坏「ARP 探测到的设备 mac 必然可用」这条契约。
   */
  const neighbors = await readNeighborTable()
  for (const device of devices) {
    if (device.mac) continue
    device.mac = neighbors.get(device.address) || ''
  }

  /*
   * 给确认在线的设备尽力解析一个本地名称。
   *
   * 排在 MAC 之后、排序之前：只对**已经确认在线**的那些地址发查询（`devices` 就是这份名单），
   * 所以名字不会成为「这台机器在不在」的判据，只是给在线设备补一个更好认的标签。
   * 解析不到就保持空串——与 mac 同一约定，插件判「有没有名字」不必区分 undefined 与 ''。
   * 这一步自带总预算（NAME_RESOLVE_BUDGET_MS），再慢也不会让结果晚交多少。
   */
  const names = await resolveDeviceNames(devices.map((device) => device.address), target.address)
  for (const device of devices) {
    const resolved = names.get(device.address)
    device.hostname = resolved?.name || ''
    device.hostnameSource = resolved?.source || ''
  }

  devices.sort((left, right) => (ipv4ToInt(left.address) || 0) - (ipv4ToInt(right.address) || 0))
  const elapsedMs = Date.now() - startedAt
  const code = cancellation.cancelled ? 'cancelled' : timedOut ? 'timeout' : 'ok'
  return {
    ok: code !== 'cancelled',
    requestId,
    devices,
    scannedAt: Date.now(),
    coverage: {
      interfaceId: target.id,
      networkId: target.networkId,
      total,
      probed,
      truncated,
      elapsedMs
    },
    code,
    message: cancellation.cancelled ? '扫描已取消' : ''
  }
}

/**
 * 取消一轮扫描。
 *
 * 只有发起它的那个窗口里的那个插件实例才取消得动——插件之间不该能互相打断。
 * 返回 false 表示这个 requestId 已经不在跑了（结束、被取消过、或压根不是它发起的）。
 */
export function cancelLanScan(owner: LanScanOwner, requestId: string): boolean {
  const key = scanKey(owner, requestId)
  const active = activeScans.get(key)
  if (!active) return false
  // 先摘再取消：插件「cancel 后立刻用同一个 id 重开」是常见写法，
  // 不摘的话新一轮会被自己上一次的残留挡住。
  activeScans.delete(key)
  active.cancellation.cancel()
  return true
}

/**
 * 某个窗口没了：把它名下所有扫描一起收掉。
 *
 * 插件在跑扫描的过程中被卸载（用户切走、窗口关掉），它已经没有代码在等结果了，
 * 但连接还挂在那里打网络。这条由 ipcMain 在 webContents 销毁时兜底。
 */
export function cancelLanScansForSender(senderId: number): void {
  for (const [key, active] of activeScans) {
    if (active.owner.senderId !== senderId) continue
    activeScans.delete(key)
    active.cancellation.cancel()
  }
}

export { findDefaultRouteAddress }
