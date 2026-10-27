/**
 * 端口与进程：枚举本机监听端口、结束占用端口的进程。
 *
 * ## 这个模块负责什么
 *
 * 只做两件事：**从系统命令的输出里解析出「谁在听哪个端口」**，以及**按 PID 结束一个进程**。
 * 权限门、IPC、日志都在主进程接线那一层，不在这里。
 *
 * ## 为什么不能依赖 Electron
 *
 * 这里一行 `require('electron')` 都没有：它只调系统命令（netstat / lsof / taskkill）与 node 内置。
 * 好处是烟测能直接 `import` 它跑真命令，不必起整个宿主——而这个模块最容易出错的地方恰恰是
 * 平台分支与输出解析，那正是需要单独测的地方。
 *
 * ## 为什么枚举与结束是两项能力
 *
 * `ports:read` 只读（列出端口、进程名、PID），风险与 `lan:scan` 同级；
 * `ports:kill` **会杀掉用户机器上正在跑的进程**。合成一个名字的话，一个只想看看
 * 「3000 端口被谁占了」的插件也得同时拿到杀进程的权力——用户看到那项授权会直接不敢装。
 */

import { spawn } from 'node:child_process'
import { killProcessTree } from './childProcess'

/** 一条监听端口记录。 */
export type PortEntry = {
  /** 监听地址：'0.0.0.0' / '127.0.0.1' / '::' / '::1' 等。 */
  address: string
  /** 端口号。 */
  port: number
  /** 协议。 */
  protocol: 'tcp' | 'udp'
  /** 占用它的进程 PID；读不到时是 0。 */
  pid: number
  /** 进程名（如 node.exe / chrome.exe）；读不到时是空串。 */
  processName: string
  /** 进程可执行文件的完整路径；读不到时是空串。 */
  processPath: string
}

/** 枚举本机监听端口的结果。 */
export type PortListResult = {
  ok: boolean
  ports: PortEntry[]
  /** 平台不支持或命令不可用时给一句可读说明。 */
  message?: string
}

/** 结束进程的参数。 */
export type PortKillRequest = {
  pid: number
  /** 调用方声明的端口，仅用于结果回报与日志，不参与定位（结束只按 PID）。 */
  port?: number
  protocol?: 'tcp' | 'udp'
  /** 是否强杀（Windows 上是 /F，POSIX 是 SIGKILL）。 */
  force?: boolean
  /**
   * 调用方是否已经向用户确认过。
   *
   * **必须为 true 才执行**：这是这一层唯一的护栏。插件误调一次就可能杀掉用户正在跑的服务
   * （本地数据库、调试中的 dev server），所以把「确认」做成硬性参数，而不是文档里的一句建议。
   */
  confirmed: boolean
}

/** 结束进程的结果。 */
export type PortKillResult = {
  ok: boolean
  /** 失败原因码。 */
  code?: 'not-confirmed' | 'invalid' | 'not-found' | 'denied' | 'failed'
  message?: string
  /** 实际结束的 PID。 */
  pid?: number
}

/** 单条系统命令的超时。netstat / lsof 正常都在几百毫秒内返回，5 秒足够。 */
const COMMAND_TIMEOUT_MS = 5000

/** PID 的合理上界：Linux 默认 pid_max 是 4194304，取它当上界。 */
const MAX_PID = 4194304

/**
 * 跑一条系统命令并收集 stdout。
 *
 * 超时必须**杀进程树**：Windows 上 `spawn('powershell.exe')` 起的是外壳，它会再拉起宿主进程，
 * 只 kill 外壳会留下孤儿（`childProcess.ts` 顶部有详细说明）。
 */
function execText(command: string, args: string[], timeoutMs = COMMAND_TIMEOUT_MS): Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }> {
  /*
   * 子进程输出按哪个编码解码。
   *
   * **Windows 上的 netstat / taskkill 用的是系统 ANSI 代码页，不是 UTF-8。**
   * 中文 Windows 上是 GBK(936)，用 utf8 解码会得到一串替换字符（`����`）——
   * 后果不只是「错误消息是乱码」，**连 `没有找到` 这类关键词都匹配不上**，
   * 于是「进程不存在」会被误判成 `failed`，插件拿不到准确原因。
   * 简体中文系统是 936，其余按 65001（UTF-8）兜底。
   * 我们自己传给 PowerShell 的脚本开头会设 `[Console]::OutputEncoding = UTF8`，
   * 所以那条路不受影响；但 netstat / taskkill 没有这个开关。
   */
  const decoder = process.platform === 'win32'
    ? new TextDecoder(detectWindowsCodePage())
    : new TextDecoder('utf-8')
  return new Promise((resolveResult) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    /** 只允许出一次结果：超时、出错、正常结束都会走到这里。 */
    const finish = (code: number | null, timedOut: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult({ stdout, stderr, code, timedOut })
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolveResult({ stdout: '', stderr: error instanceof Error ? error.message : String(error), code: null, timedOut: false })
      return
    }
    // 超时兜底：命令卡住时不能让调用方永远悬着。
    const timer = setTimeout(() => {
      killProcessTree(child)
      finish(null, true)
    }, timeoutMs)
    // `stream:true`：一个汉字可能跨两个 chunk，不按流解码会在边界上变成替换字符。
    child.stdout?.on('data', (chunk) => { stdout += decoder.decode(chunk, { stream: true }) })
    child.stderr?.on('data', (chunk) => { stderr += decoder.decode(chunk, { stream: true }) })
    child.on('error', (error) => {
      stderr += error.message
      finish(null, false)
    })
    child.on('close', (code) => finish(code, false))
  })
}

/**
 * 推断 Windows 控制台命令的编码。
 *
 * 只区分「简体中文」与「其它」两档：936 是这一批命令最可能输出非 ASCII 的场景
 * （开发者的机器多半是这个），其它语言用 UTF-8 兜底——即使解错，影响的也只是
 * 错误消息的可读性，判定逻辑另有英文关键词兜着。
 */
function detectWindowsCodePage(): string {
  const locale = `${process.env.LC_ALL || ''}${process.env.LANG || ''}`.toLowerCase()
  // LANG 在 Git Bash / WSL 里常见 zh_CN.GBK 或 zh_CN.UTF-8。
  if (locale.includes('gbk') || locale.includes('gb2312') || locale.includes('gb18030')) return 'gbk'
  // 没有 locale 变量时按中文 Windows 的默认系统代码页猜（这是最常见的情况）。
  return locale ? 'utf-8' : 'gbk'
}

/**
 * 从 netstat / lsof 的地址列里拆出「地址」与「端口」。
 *
 * **不能用 `split(':')`。** IPv6 地址里全是冒号（`[::]:3000`、`[::1]:3000`、
 * `[fe80::1%eth0]:8080`），简单切分会把地址切碎。判据是**最后一个冒号**：
 * 端口永远在末尾，前面的都属于地址。Windows 的 netstat 用 `[::]:3000` 这种方括号写法，
 * 方括号要剥掉；有的系统回 `:::3000`（无括号），同样按最后一个冒号处理。
 */
function splitAddressPort(value: string): { address: string; port: number } | null {
  const raw = value.trim()
  if (!raw) return null
  const lastColon = raw.lastIndexOf(':')
  if (lastColon <= 0) return null
  const addressPart = raw.slice(0, lastColon)
  // 端口部分可能残留方括号或通配符（`3000`、`3000]`）。
  const portPart = raw.slice(lastColon + 1).replace(/[^\d]/g, '')
  const port = Number(portPart)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  // 地址：去掉方括号；`*` 归一化成 0.0.0.0（lsof 在部分系统上用 * 表示全部地址）。
  const address = addressPart.replace(/^\[/, '').replace(/\]$/, '').trim() || '0.0.0.0'
  return { address: address === '*' ? '0.0.0.0' : address, port }
}

/**
 * 解析 Windows `netstat -ano` 的输出。
 *
 * 行形如：
 *   `  TCP    0.0.0.0:135    0.0.0.0:0    LISTENING    1234`
 *   `  UDP    0.0.0.0:5353    *:*                        5678`
 *
 * TCP 只收 `LISTENING`（其它是已建立连接，不是「监听」）；UDP 没有状态列，全收。
 */
function parseWindowsNetstat(stdout: string, protocol: 'tcp' | 'udp'): PortEntry[] {
  const entries: PortEntry[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    // 只处理协议行：开头是 TCP / UDP。
    if (!/^(TCP|UDP)\s/i.test(trimmed)) continue
    const parts = trimmed.split(/\s+/)
    // TCP 行：协议 本地地址 外部地址 状态 PID；UDP 行：协议 本地地址 外部地址 PID。
    if (parts[0].toUpperCase() !== protocol.toUpperCase()) continue
    if (protocol === 'tcp') {
      if (parts.length < 5) continue
      if (parts[3].toUpperCase() !== 'LISTENING') continue
    } else if (parts.length < 4) continue
    const parsed = splitAddressPort(parts[1])
    if (!parsed) continue
    const pid = Number(parts[parts.length - 1])
    entries.push({
      address: parsed.address,
      port: parsed.port,
      protocol,
      pid: Number.isInteger(pid) && pid > 0 ? pid : 0,
      processName: '',
      processPath: ''
    })
  }
  return entries
}

/**
 * 解析 macOS / Linux `lsof -nP -iTCP -sTCP:LISTEN` 或 `lsof -nP -iUDP` 的输出。
 *
 * 行形如：
 *   `node    1234 alice   23u  IPv4 0x1234  0t0  TCP *:3000 (LISTEN)`
 *   `node    1234 alice   24u  IPv6 0x5678  0t0  TCP [::1]:3000 (LISTEN)`
 *
 * 前两列是进程名与 PID，`NAME` 那一列（倒数第二或倒数第一，取决于有没有 `(LISTEN)`）带地址。
 * 不按列号硬取，而是**找最后一个像 `地址:端口` 的字段**——列数在不同 lsof 版本上会变。
 */
function parseLsof(stdout: string, protocol: 'tcp' | 'udp'): PortEntry[] {
  const entries: PortEntry[] = []
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    // 跳过表头与 lsof 的错误行（它以 "lsof:" 开头，出现在 stderr 更常见，但有的版本也写 stdout）。
    if (/^COMMAND\s/i.test(line) || /^lsof:/i.test(line.trim())) continue
    const parts = line.trim().split(/\s+/)
    if (parts.length < 3) continue
    const processName = parts[0]
    const pid = Number(parts[1])
    // 从末尾往前找第一个能解析成 地址:端口 的字段。
    let parsed: { address: string; port: number } | null = null
    for (let index = parts.length - 1; index >= 2; index -= 1) {
      const candidate = parts[index]
      // `(LISTEN)` / `(ESTABLISHED)` 这类括号说明跳过。
      if (/^\(/.test(candidate)) continue
      parsed = splitAddressPort(candidate)
      if (parsed) break
    }
    if (!parsed) continue
    entries.push({
      address: parsed.address,
      port: parsed.port,
      protocol,
      pid: Number.isInteger(pid) && pid > 0 ? pid : 0,
      processName,
      processPath: ''
    })
  }
  return entries
}

/**
 * 批量取 Windows 进程名与路径。
 *
 * **必须批量。** 逐个 PID 起一次 PowerShell 的话，几十个端口就是几十次进程启动（每次几百毫秒），
 * 用户点一下要等好几秒——这类「一次调用里 N 次串行子进程」是最典型的性能坑。
 *
 * 用 `ConvertTo-Json` 而不是解析表格：进程名里可能有空格、路径里可能有中文，
 * 表格解析在这两种情况下都会错位，JSON 不会。
 */
async function enrichWindowsProcesses(entries: PortEntry[]): Promise<void> {
  const pids = [...new Set(entries.map((item) => item.pid).filter((pid) => pid > 0))]
  if (!pids.length) return
  /*
   * 输出 TSV（制表符分隔），在 JS 侧解析。
   *
   * **为什么不用 ConvertTo-Json。** 两个坑都踩过：
   * 1. `-AsArray` 是 PowerShell 7 才有的参数，Windows 自带的 5.1 上直接报「找不到与参数名
   *    AsArray 匹配的参数」，整条命令失败、进程名全部为空；
   * 2. 5.1 的 ConvertTo-Json 在只有一个元素时输出对象而不是数组，还得在 JS 侧再兜一次；
   * 3. 手工拼 JSON 又要在 PowerShell 字符串里嵌套引号与反斜杠转义，极易写错（实测语法就炸了）。
   *
   * TSV 没有这些问题：制表符不会出现在进程名或路径里，空值就是一个空字段。
   */
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    `$ids = @(${pids.join(',')})`,
    // 取不到的进程（已退出、权限不足）会从结果里消失，这是预期行为。
    'Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, Path | ConvertTo-Csv -NoTypeInformation -Delimiter ([char]9)'
  ].join('; ')
  const { stdout } = await execText('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])
  if (!stdout.trim()) return
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim())
  if (lines.length < 2) return
  // 第一行是表头（CSV 的字段顺序由 Select-Object 决定，按表头取列而不写死下标）。
  const header = lines[0].split('\t').map((item) => item.replace(/^"|"$/g, '').trim().toLowerCase())
  const idIndex = header.indexOf('id')
  const nameIndex = header.indexOf('processname')
  const pathIndex = header.indexOf('path')
  if (idIndex < 0) return
  /** 去掉 ConvertTo-Csv 给每个字段加的双引号。 */
  const unquote = (value: string | undefined): string => String(value ?? '').replace(/^"|"$/g, '')
  const rows = lines.slice(1).map((line) => {
    const cells = line.split('\t')
    return {
      Id: unquote(cells[idIndex]),
      ProcessName: unquote(cells[nameIndex]),
      Path: unquote(cells[pathIndex])
    }
  })
  /** PID → 进程信息。 */
  const byPid = new Map<number, { processName: string; processPath: string }>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const record = row as Record<string, unknown>
    const pid = Number(record.Id)
    if (!Number.isInteger(pid) || pid <= 0) continue
    byPid.set(pid, {
      processName: record.ProcessName != null ? String(record.ProcessName) : '',
      processPath: record.Path != null ? String(record.Path) : ''
    })
  }
  for (const entry of entries) {
    const info = byPid.get(entry.pid)
    if (!info) continue
    // Windows 的 ProcessName 不带扩展名，补上 .exe 更贴近用户的直觉（任务管理器里也是这么显示的）。
    entry.processName = info.processName ? (info.processName.toLowerCase().endsWith('.exe') ? info.processName : info.processName + '.exe') : ''
    entry.processPath = info.processPath
  }
}

/**
 * 枚举本机监听端口。
 *
 * 失败一律**不抛**：平台不支持、命令不存在（精简系统可能没有 lsof）、超时、权限不足，
 * 都回 `{ ok: false, ports: [], message }`。插件据此走降级分支，而不是让界面卡在「加载中」。
 */
export async function listListeningPorts(): Promise<PortListResult> {
  const entries: PortEntry[] = []
  if (process.platform === 'win32') {
    const tcp = await execText('netstat', ['-ano', '-p', 'tcp'])
    // TCP 与 UDP 分两次跑：合在一个命令里的输出没法区分协议，解析反而更绕。
    const udp = await execText('netstat', ['-ano', '-p', 'udp'])
    if (tcp.timedOut || tcp.code !== 0) {
      return { ok: false, ports: [], message: tcp.timedOut ? 'netstat 超时' : `netstat 执行失败：${tcp.stderr.trim() || `退出码 ${String(tcp.code)}`}` }
    }
    entries.push(...parseWindowsNetstat(tcp.stdout, 'tcp'))
    // UDP 失败不影响整体：至少 TCP 那半是有效的。
    if (!udp.timedOut && udp.code === 0) entries.push(...parseWindowsNetstat(udp.stdout, 'udp'))
    await enrichWindowsProcesses(entries)
  } else {
    const tcp = await execText('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'])
    if (tcp.timedOut) return { ok: false, ports: [], message: 'lsof 超时' }
    // lsof 在「没找到任何结果」时退出码是 1，那不算失败；命令不存在时是 127 且 stderr 有提示。
    if (tcp.code === 127 || /command not found|No such file/i.test(tcp.stderr)) {
      return { ok: false, ports: [], message: '当前系统没有 lsof（精简过的 Linux 镜像常见），无法枚举监听端口' }
    }
    entries.push(...parseLsof(tcp.stdout, 'tcp'))
    const udp = await execText('lsof', ['-nP', '-iUDP'])
    if (!udp.timedOut && udp.code !== 127) entries.push(...parseLsof(udp.stdout, 'udp'))
  }
  // 按端口升序；同端口的多条（不同地址 / 协议）全保留——它们是不同的绑定，插件要能看见。
  entries.sort((left, right) => left.port - right.port || left.protocol.localeCompare(right.protocol) || left.address.localeCompare(right.address))
  return { ok: true, ports: entries }
}

/**
 * 收窄插件交来的结束请求。
 *
 * 返回 `PortKillResult`（带 `ok: false`）表示被拒，返回 `PortKillRequest` 表示通过。
 * 调用方用 `'ok' in result` 区分——两个类型的字段集不重叠（成功路径没有 `ok`）。
 */
export function normalizeKillRequest(input: unknown): PortKillResult | PortKillRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'invalid', message: '请求必须是一个对象' }
  }
  const record = input as Record<string, unknown>
  // 确认是硬门槛，放在最前面：没确认的请求连参数都不用细看。
  if (record.confirmed !== true) {
    return { ok: false, code: 'not-confirmed', message: '需要 confirmed: true —— 先向用户确认要结束哪个进程' }
  }
  /*
   * pid 必须是**数字类型**的正整数，不接受字符串。
   *
   * 早先这里用 `Number(record.pid)`，于是 `'1234'` 会被转成 1234 而放行——一个收窄漏洞：
   * 传入的是字符串说明调用方没按契约走，与其猜它的意图，不如直接拒掉让它暴露出来。
   * 这类「宽容转换」在破坏性 API 上尤其危险，因为它会把一个写错的调用变成一次真的删除。
   */
  if (typeof record.pid !== 'number' || !Number.isInteger(record.pid) || record.pid <= 0 || record.pid > MAX_PID) {
    return { ok: false, code: 'invalid', message: 'pid 必须是正整数' }
  }
  const pid = record.pid
  /*
   * 保护宿主自身与 PID 1。
   *
   * 杀宿主会让整个客户端直接消失（用户什么都点不了了）；PID 1 是 init / launchd，
   * 在容器里杀掉它等于把系统停掉。这两个不属于「用户想结束的那个进程」，一律拒。
   */
  if (pid === process.pid) return { ok: false, code: 'invalid', message: '不能结束宿主自身' }
  if (pid === 1) return { ok: false, code: 'invalid', message: '不能结束 PID 1（系统初始进程）' }

  const request: PortKillRequest = { pid, confirmed: true }
  const port = Number(record.port)
  if (Number.isInteger(port) && port > 0 && port <= 65535) request.port = port
  // 非法协议静默丢弃而不是拒掉整个请求：protocol 只影响结果可读性，不影响安全性。
  if (record.protocol === 'tcp' || record.protocol === 'udp') request.protocol = record.protocol
  if (record.force === true) request.force = true
  return request
}

/**
 * 按 PID 结束一个进程。
 *
 * **只按 PID 定位，不支持按端口找进程再杀。** 一个端口可能同时被多个进程共享
 * （SO_REUSEADDR、多个地址上的监听），端口号也会被系统快速复用给新进程——
 * 按端口杀很容易杀掉用户没预期的那一个。要杀谁，先 `list()` 拿到 PID。
 */
export async function killPortProcess(request: PortKillRequest): Promise<PortKillResult> {
  // 再挡一次：调用方可能绕过 normalizeKillRequest 直接调这个函数。
  if (request?.confirmed !== true) {
    return { ok: false, code: 'not-confirmed', message: '需要 confirmed: true' }
  }
  const pid = Number(request.pid)
  if (!Number.isInteger(pid) || pid <= 0 || pid > MAX_PID) {
    return { ok: false, code: 'invalid', message: 'pid 必须是正整数' }
  }
  if (pid === process.pid) return { ok: false, code: 'invalid', message: '不能结束宿主自身' }
  if (pid === 1) return { ok: false, code: 'invalid', message: '不能结束 PID 1（系统初始进程）' }

  if (process.platform === 'win32') {
    const args = ['/PID', String(pid)]
    // /T 一定带上：子进程树不一起结束会留下孤儿，端口仍然被占着——用户会以为「没杀掉」。
    args.push('/T')
    if (request.force) args.push('/F')
    const { stdout, stderr, code, timedOut } = await execText('taskkill', args)
    if (timedOut) return { ok: false, code: 'failed', message: 'taskkill 超时' }
    if (code === 0) return { ok: true, pid }
    const detail = (stderr || stdout).trim()
    // taskkill 的报错文案是本地化的，「找不到」在中文系统上是「没有找到」，所以按码 + 关键词双判。
    if (/not found|没有找到|不存在|не найден/i.test(detail)) return { ok: false, code: 'not-found', message: detail }
    if (/access is denied|拒绝访问|access denied/i.test(detail)) return { ok: false, code: 'denied', message: detail }
    return { ok: false, code: 'failed', message: detail || `taskkill 退出码 ${String(code)}` }
  }

  try {
    process.kill(pid, request.force ? 'SIGKILL' : 'SIGTERM')
    return { ok: true, pid }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    // ESRCH：进程不存在；EPERM：权限不足（进程属于别的用户或受保护）。
    if (code === 'ESRCH') return { ok: false, code: 'not-found', message: '该 PID 不存在或进程已退出' }
    if (code === 'EPERM') return { ok: false, code: 'denied', message: '系统拒绝：权限不足或进程受保护' }
    return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}
