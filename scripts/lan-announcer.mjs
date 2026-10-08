/**
 * 局域网验证用的「对端」进程：一个**独立的、普通的 Node 进程**，发真实的 UDP 组播包。
 *
 * 为什么需要它：宿主刻意不把自己记成对端（否则插件界面上会出现「自己连自己」这种荒唐条目），
 * 所以「单进程回环自发现」验不出 discover 这条链路。要真验，就得有一个**别的进程**在同一组播组里说话。
 *
 * 这个进程做三件事：
 *   1. 加入同一个组播组，周期性播报自己（让宿主的 discover 能搜到它）；
 *   2. 收到宿主的 probe 时单播回一条 announce（真实网络里对端就是这么答的）；
 *   3. 监听宿主的 announce，把它听到的记下来并打到 stdout——
 *      宿主的 advertise 有没有真的把包发出去，靠这个从**外部**证实。
 *
 * 协议字段与宿主实现（desktop-client/src/main/index.ts 的 LAN_* 常量）逐字对齐。
 * 这里刻意**不复用**宿主的代码：验证脚本自己去 import 被测实现，就变成了自己验自己。
 */
import { createSocket } from 'node:dgram'

const GROUP = '239.255.77.90'
// 组播组地址，与宿主一致。
const PORT = 47823
// 组播端口，与宿主一致。
const PROTOCOL = 'toolzen-lan/1'
// 协议标识，认不出的报文一律忽略。
const SERVICE = process.env.LAN_ANNOUNCER_SERVICE || 'lan-verify'
// 要假装提供的服务名。
const PEER_ID = 'announcer-peer-1'
// 本进程的对端 id，验证脚本按它断言。
const PEER_NAME = 'ANNOUNCER'
// 本进程的展示名。

const socket = createSocket({ type: 'udp4', reuseAddr: true })
// 本进程的组播套接字。

/** 本进程听到的宿主播报（时间戳）。 */
const heard = []

/** 往组播组发一条报文。 */
function announce() {
  const body = JSON.stringify({ p: PROTOCOL, t: 'announce', s: SERVICE, i: PEER_ID, n: PEER_NAME, y: 'TZLAN1:from-announcer' })
  socket.send(Buffer.from(body, 'utf8'), 0, Buffer.byteLength(body), PORT, GROUP, () => undefined)
}

socket.on('message', (data, remote) => {
  let message
  try {
    message = JSON.parse(data.toString('utf8'))
  } catch {
    return
  }
  if (message.p !== PROTOCOL || message.s !== SERVICE) return
  if (message.t === 'probe') {
    // 宿主的探测：单播回一条 announce（真实对端也是这么答的，不必再往全网发一遍）。
    const body = JSON.stringify({ p: PROTOCOL, t: 'announce', s: SERVICE, i: PEER_ID, n: PEER_NAME, y: 'TZLAN1:from-announcer' })
    socket.send(Buffer.from(body, 'utf8'), 0, Buffer.byteLength(body), PORT, remote.address, () => undefined)
    console.log('ANNOUNCER_PROBE ' + JSON.stringify({ from: remote.address }))
    return
  }
  if (message.t !== 'announce') return
  // 自己发的会回环回来，不算「听到宿主的」。
  if (message.i === PEER_ID) return
  heard.push(Date.now())
  /*
   * 从外部证实宿主的 advertise 真的发出了包。
   *
   * 这一行是整个验证里最关键的一条：它不是宿主自报「我播报了」，而是**另一个进程**
   * 在网络上真的收到了那个包。
   */
  console.log('ANNOUNCER_HEARD ' + JSON.stringify({ id: message.i, name: message.n, payload: message.y, count: heard.length }))
})

socket.bind(PORT, () => {
  socket.setMulticastTTL(1)
  socket.setMulticastLoopback(true)
  socket.addMembership(GROUP)
  announce()
  setInterval(announce, 800)
  // 验证脚本等这一行。
  console.log('ANNOUNCER_READY')
})

/** 让验证脚本能问「到现在为止听到几次」。 */
process.on('SIGTERM', () => {
  console.log('ANNOUNCER_HEARD_TOTAL ' + JSON.stringify({ count: heard.length, lastAt: heard[heard.length - 1] || 0 }))
  process.exit(0)
})
