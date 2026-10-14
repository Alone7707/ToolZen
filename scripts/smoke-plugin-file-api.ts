/**
 * 插件文件能力的渲染层烟测：不启动 Electron，只把 pluginApi 直接跑起来。
 *
 * 主进程那半边（解析、授权集合、扫描与重命名的判定）由桌面烟测的 runPluginFileApiSmoke 负责；
 * 这一份管的是插件真正摸到的那层：权限门挡在 api 上、有权限时如实转发给宿主、以及被拒时
 * 返回的形状能不能让插件直接解构（而不是抛一个插件接不住的错）。
 */

/** 断言失败即中断，并给出可读原因。 */
function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

const checks: string[] = []
// 已通过的检查项。
const calls: string[] = []
// 交给宿主的每一次调用，参数按 JSON 记下来。
let scanResult: unknown = []
// 宿主对下一次 fileScan 的回答。
let existsResult: unknown = []
// 宿主对下一次 fileExists 的回答。
let renameResult: unknown = { dryRun: false, items: [], applied: [] }
// 宿主对下一次 fileRename 的回答。
let grantResult: unknown = { granted: [], rejected: [] }
// 宿主对下一次 fileGrant 的回答。
let writeResult: unknown = { ok: true, path: 'C:\\tmp\\out.bin' }
// 宿主对下一次 writeFileContent 的回答。
let readResult: unknown = { ok: true, data: new ArrayBuffer(0), size: 0, eof: true }
// 宿主对下一次 readFileContent 的回答。
let advertiseResult: unknown = { ok: true, id: 'peer-1', name: 'DESKTOP-A' }
// 宿主对下一次 advertiseLanService 的回答。
let discoverResult: unknown = { ok: true, peers: [] }
// 宿主对下一次 discoverLanService 的回答。
let qrResult: unknown = { ok: true, dataUrl: 'data:image/png;base64,AAAA', size: 320 }
// 宿主对下一次 renderQrCode 的回答。
let clipboardFileResult: unknown = []
// 宿主对下一次 readClipboardFiles 的回答。
let lanInterfacesResult: unknown = [
  { id: 'WLAN', name: 'WLAN', address: '192.168.1.5', prefixLength: 24, netmask: '255.255.255.0', kind: 'wifi', isDefault: true, networkId: '192.168.1.0/24', mac: 'aa:bb:cc:dd:ee:ff' }
]
// 宿主对下一次 getLanInterfaces 的回答。
let lanScanResult: unknown = {
  ok: true,
  requestId: 'scan-1',
  devices: [{ address: '192.168.1.9', mac: '11:22:33:44:55:66', hostname: 'nas-01', hostnameSource: 'netbios', evidence: 'port-open', openPorts: [445], self: false }],
  scannedAt: 0,
  coverage: { interfaceId: 'WLAN', networkId: '192.168.1.0/24', total: 254, probed: 254, truncated: false, elapsedMs: 1200 }
}
// 宿主对下一次 scanLan 的回答。
let lanCancelResult = true
// 宿主对下一次 cancelLanScan 的回答。

/** 记一次宿主调用并回一个预设结果。 */
function record(name: string, payload?: unknown): void {
  calls.push(payload === undefined ? name : `${name}:${JSON.stringify(payload)}`)
}

const bridge = {
  readClipboardFiles: async () => {
    record('readClipboardFiles')
    return clipboardFileResult
  },
  getDroppedPath: (file: { path?: string; name?: string }) => {
    record('getDroppedPath', file?.name)
    return file?.path || ''
  },
  fileScan: async (payload: unknown) => {
    record('fileScan', payload)
    return scanResult
  },
  fileExists: async (payload: unknown) => {
    record('fileExists', payload)
    return existsResult
  },
  fileRename: async (payload: unknown) => {
    record('fileRename', payload)
    return renameResult
  },
  fileGrant: async (payload: unknown) => {
    record('fileGrant', payload)
    return grantResult
  },
  fileReveal: async (payload: unknown) => {
    record('fileReveal', payload)
    return true
  },
  writeFileContent: async (payload: unknown) => {
    // 二进制内容不能直接 JSON 化（会把 ArrayBuffer 变成 {}），只记路径与字节数。
    const body = payload as { path?: string; data?: ArrayBuffer | ArrayBufferView; offset?: number; truncate?: boolean }
    const bytes = body?.data instanceof ArrayBuffer ? body.data.byteLength : (body?.data as ArrayBufferView | undefined)?.byteLength || 0
    record('writeFileContent', { path: body?.path, bytes, offset: body?.offset, truncate: body?.truncate })
    return writeResult
  },
  readFileContent: async (payload: unknown) => {
    record('readFileContent', payload)
    return readResult
  },
  advertiseLanService: async (payload: unknown) => {
    record('advertiseLanService', payload)
    return advertiseResult
  },
  discoverLanService: async (payload: unknown) => {
    record('discoverLanService', payload)
    return discoverResult
  },
  stopLanService: async (payload: unknown) => {
    record('stopLanService', payload)
    return { ok: true }
  },
  getLocalAddresses: async () => {
    record('getLocalAddresses')
    return [
      { interface: 'WLAN', address: '192.168.1.5', family: 'IPv4', internal: false },
      { interface: 'Loopback Pseudo-Interface 1', address: '127.0.0.1', family: 'IPv4', internal: true }
    ]
  },
  renderQrCode: async (payload: unknown) => {
    record('renderQrCode', payload)
    return qrResult
  },
  getLanInterfaces: async () => {
    record('getLanInterfaces')
    return lanInterfacesResult
  },
  scanLan: async (payload: unknown) => {
    record('scanLan', payload)
    return lanScanResult
  },
  cancelLanScan: async (payload: unknown) => {
    record('cancelLanScan', payload)
    return lanCancelResult
  }
}
// 被替换成 bridge 的那部分 window.toolzen。

const windowStub = {
  toolzen: bridge,
  matchMedia: () => ({ matches: false }),
  dispatchEvent: () => true
}
// 插件 API 在宿主里会看到的 window。

const storage = new Map<string, string>()
// localStorage 替身。
;(globalThis as unknown as { window: unknown }).window = windowStub
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, String(value)),
  removeItem: (key: string) => storage.delete(key)
}

/** 取最近一次宿主调用的名字（去掉参数部分）。 */
function lastCall(): string {
  return String(calls[calls.length - 1] || '').split(':')[0]
}

async function run(): Promise<void> {
  const { createPluginApiContext } = await import('../desktop-client/src/renderer/src/utils/pluginApi.ts')

  // ---- 1. 没有任何声明时：读接口给空结果，写接口给逐项 permission-denied，一个都不许漏到宿主 ----
  const bare = createPluginApiContext({
    pluginCode: 'file_smoke_bare',
    pluginName: '文件烟测（无权限）',
    permissions: [],
    getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
  })
  calls.length = 0
  const bareFiles = await bare.api.readClipboardFiles()
  const bareScan = await bare.api.file.scan(['C:\\tmp\\a.txt'])
  const bareExists = await bare.api.file.exists(['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt'])
  const bareReveal = await bare.api.file.reveal('C:\\tmp\\a.txt')
  const bareGrant = await bare.api.file.grant(['C:\\tmp\\a.txt'])
  const bareRename = await bare.api.file.rename({ items: [{ from: 'C:\\tmp\\a.txt', to: 'C:\\tmp\\a2.txt' }] })
  const bareWrite = await bare.api.file.write({ path: 'C:\\tmp\\out.bin', data: new Uint8Array([1, 2, 3]).buffer })
  assert(Array.isArray(bareFiles) && bareFiles.length === 0, `没声明 clipboard:read 时应当返回空数组：${JSON.stringify(bareFiles)}`)
  assert(bareScan.ok === false && bareScan.code === 'NOT_SUPPORTED' && bareScan.entries.length === 0 && bareScan.truncated === false, `没声明 file:read 时应当回 NOT_SUPPORTED 空信封：${JSON.stringify(bareScan)}`)
  assert(bareExists.ok === false && bareExists.code === 'NOT_SUPPORTED' && JSON.stringify(bareExists.exists) === '[false,false]', `没声明 file:read 时应当回等长的 false 数组 + NOT_SUPPORTED：${JSON.stringify(bareExists)}`)
  assert(bareReveal === false, `没声明 file:read 时 reveal 应当返回 false：${JSON.stringify(bareReveal)}`)
  assert(bareGrant.ok === false && bareGrant.granted.length === 0 && bareGrant.rejected.length === 1 && bareGrant.rejected[0].reason === 'permission-denied', `没声明 file:write 时 grant 应当逐项拒绝：${JSON.stringify(bareGrant)}`)
  assert(bareRename.ok === false && bareRename.code === 'NOT_SUPPORTED' && bareRename.results.length === 1 && bareRename.results[0].ok === false && bareRename.applied.length === 0 && bareRename.items.length === 1 && bareRename.items[0].status === 'failed' && bareRename.items[0].reason === 'permission-denied', `没声明 file:write 时 rename 应当给逐项 permission-denied 与 NOT_SUPPORTED 信封：${JSON.stringify(bareRename)}`)
  assert(bareWrite.ok === false && bareWrite.code === 'not-granted', `没声明 file:write 时 write 应当回 not-granted：${JSON.stringify(bareWrite)}`)
  assert(calls.length === 0, `没有权限时不该有任何一次宿主调用：${JSON.stringify(calls)}`)
  checks.push('未声明的权限全部拦在 api 层，读接口给空结果、写接口给逐项 permission-denied，宿主一次都没被打扰')

  // ---- 2. 拖进来的文件反查本地路径不需要权限 ----
  const dropped = bare.api.getPathForFile({ name: 'a.txt', path: 'C:\\tmp\\a.txt' } as unknown as File)
  assert(dropped === 'C:\\tmp\\a.txt', `getPathForFile 应当把 File 反查成路径：${JSON.stringify(dropped)}`)
  assert(lastCall() === 'getDroppedPath', `getPathForFile 应当走 getDroppedPath：${JSON.stringify(calls[calls.length - 1])}`)
  const noFile = bare.api.getPathForFile(null as unknown as File)
  assert(noFile === '', `拿不到文件时应当返回空串：${JSON.stringify(noFile)}`)
  checks.push('getPathForFile 不需要权限，交给宿主的 getDroppedPath 反查，拿不到时返回空串')

  // ---- 3. 只声明 clipboard:read：剪贴板文件放行，文件能力仍然全拦住 ----
  const clipboardOnly = createPluginApiContext({
    pluginCode: 'file_smoke_clipboard',
    pluginName: '文件烟测（剪贴板）',
    permissions: ['clipboard:read'],
    getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
  })
  calls.length = 0
  clipboardFileResult = ['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt']
  scanResult = { ok: true, entries: [{ path: 'C:\\tmp\\a.txt', directory: 'C:\\tmp', name: 'a.txt', stem: 'a', extension: '.txt', isDirectory: false, size: 1, modifiedAt: 1, createdAt: 1, hidden: false, exists: true }], errors: [], truncated: false }
  const clipboardFiles = await clipboardOnly.api.readClipboardFiles()
  const clipboardScan = await clipboardOnly.api.file.scan(['C:\\tmp\\a.txt'])
  assert(JSON.stringify(clipboardFiles) === '["C:\\\\tmp\\\\a.txt","C:\\\\tmp\\\\b.txt"]', `声明 clipboard:read 后应当转发宿主的路径：${JSON.stringify(clipboardFiles)}`)
  assert(clipboardScan.ok === false && clipboardScan.code === 'NOT_SUPPORTED' && clipboardScan.entries.length === 0, `只声明 clipboard:read 时 scan 仍应被拦住：${JSON.stringify(clipboardScan)}`)
  assert(calls.length === 1 && lastCall() === 'readClipboardFiles', `只该有一次 readClipboardFiles 调用：${JSON.stringify(calls)}`)
  checks.push('clipboard:read 单独放开 readClipboardFiles，file:read 不会被它顺带放开')

  // ---- 4. 声明 file:read：扫描按 { paths, options } 转发，exists 按下标对应，reveal 转发 ----
  const reader = createPluginApiContext({
    pluginCode: 'file_smoke_reader',
    pluginName: '文件烟测（读）',
    permissions: ['file:read'],
    getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
  })
  calls.length = 0
  scanResult = { ok: true, entries: [{ path: 'C:\\tmp\\a.txt', directory: 'C:\\tmp', name: 'a.txt', stem: 'a', extension: '.txt', isDirectory: false, size: 5, modifiedAt: 1, createdAt: 1, hidden: false, exists: true }], errors: [], truncated: false }
  existsResult = { ok: true, exists: [true, false] }
  const scanOptions = { recursive: true, match: '*.txt', limit: 10 }
  const scanned = await reader.api.file.scan(['C:\\tmp\\a.txt'], scanOptions)
  const exists = await reader.api.file.exists(['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt'])
  const revealed = await reader.api.file.reveal('C:\\tmp\\a.txt')
  assert(scanned.ok === true && scanned.entries.length === 1 && scanned.entries[0].name === 'a.txt' && scanned.entries[0].size === 5, `有 file:read 时应当回元数据信封：${JSON.stringify(scanned)}`)
  assert(calls[0] === `fileScan:${JSON.stringify({ paths: ['C:\\tmp\\a.txt'], options: scanOptions })}`, `scan 应当把 options 原样转发：${calls[0]}`)
  assert(exists.ok === true && JSON.stringify(exists.exists) === '[true,false]', `exists 应当带信封并与入参一一对应：${JSON.stringify(exists)}`)
  assert(revealed === true, `reveal 应当转发给宿主：${JSON.stringify(revealed)}`)
  assert(lastCall() === 'fileReveal', `reveal 应当走 fileReveal：${JSON.stringify(calls[calls.length - 1])}`)
  const stillDenied = await reader.api.file.rename({ items: [{ from: 'C:\\tmp\\a.txt', to: 'C:\\tmp\\a2.txt' }] })
  const stillGrantDenied = await reader.api.file.grant(['C:\\tmp\\a.txt'])
  assert(stillDenied.items[0]?.reason === 'permission-denied', `file:read 不该放开 rename：${JSON.stringify(stillDenied)}`)
  assert(stillGrantDenied.rejected[0]?.reason === 'permission-denied', `file:read 不该放开 grant：${JSON.stringify(stillGrantDenied)}`)
  checks.push('file:read 放开 scan / exists / reveal（options 原样转发），rename / grant 仍然拦住')

  // ---- 5. 宿主回的数组长度对不上时按下标安全处理，不让插件拿到错位结果 ----
  calls.length = 0
  existsResult = { ok: true, exists: [true] }
  const misaligned = await reader.api.file.exists(['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt'])
  assert(JSON.stringify(misaligned.exists) === '[false,false]', `宿主回的数组长度对不上时应当退化成都不存在：${JSON.stringify(misaligned)}`)
  assert(lastCall() === 'fileExists', `这条仍然应当问过宿主：${JSON.stringify(calls[calls.length - 1])}`)
  calls.length = 0
  const emptyScan = await reader.api.file.scan([])
  assert(emptyScan.ok === true && emptyScan.entries.length === 0 && calls.length === 0, `空路径列表不该打扰宿主：${JSON.stringify({ emptyScan, calls })}`)
  checks.push('宿主回错长度时退化成「都不存在」，空入参直接短路不问宿主')

  // ---- 6. 声明 file:write：rename / grant 转发，条目按 from/to 收窄且保留 dryRun ----
  const writer = createPluginApiContext({
    pluginCode: 'file_smoke_writer',
    pluginName: '文件烟测（写）',
    permissions: ['file:write'],
    getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
  })
  calls.length = 0
  renameResult = { ok: true, dryRun: true, results: [{ from: 'C:\\tmp\\a.txt', to: 'C:\\tmp\\a2.txt', ok: true }], succeeded: 1, failed: 0, items: [{ from: 'C:\\tmp\\a.txt', to: 'C:\\tmp\\a2.txt', status: 'planned' }], applied: [] }
  grantResult = { ok: true, granted: ['C:\\tmp\\a.txt'], rejected: [{ path: 'relative.txt', reason: 'invalid' }] }
  const renamed = await writer.api.file.rename({
    items: [
      { from: 'C:\\tmp\\a.txt', to: 'C:\\tmp\\a2.txt' },
      { from: '  ', to: 'C:\\tmp\\c.txt' }
    ],
    dryRun: true,
    onConflict: 'overwrite'
  })
  assert(JSON.stringify(renamed) === JSON.stringify(renameResult), `rename 应当把宿主结果原样交回插件：${JSON.stringify(renamed)}`)
  assert(calls[0] === `fileRename:${JSON.stringify({ items: [{ from: 'C:\\tmp\\a.txt', to: 'C:\\tmp\\a2.txt' }], dryRun: true, onConflict: 'overwrite' })}`, `rename 应当收窄条目并保留 dryRun / onConflict：${calls[0]}`)
  const granted = await writer.api.file.grant([' C:\\tmp\\a.txt ', ''])
  assert(granted.granted.length === 1 && granted.rejected[0]?.reason === 'invalid', `grant 应当把宿主结果原样交回插件：${JSON.stringify(granted)}`)
  assert(calls[1] === `fileGrant:${JSON.stringify(['C:\\tmp\\a.txt'])}`, `grant 应当去空白并丢掉空项：${calls[1]}`)
  const writerScan = await writer.api.file.scan(['C:\\tmp\\a.txt'])
  assert(writerScan.ok === false && writerScan.entries.length === 0, `file:write 不该放开 scan：${JSON.stringify(writerScan)}`)
  checks.push('file:write 放开 rename / grant（条目收窄、dryRun 与冲突策略原样转发），不放开读接口')

  // ---- 6.1 file.write：权限放行后转发二进制，并把真实路径交回插件 ----
  calls.length = 0
  const bytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x01])
  const written = await writer.api.file.write({ path: ' C:\\tmp\\out.webm ', name: 'out.webm', data: bytes.buffer, mimeType: 'video/webm' })
  assert(written.ok === true && written.path === 'C:\\tmp\\out.bin', `write 应当把宿主结果原样交回插件（含真实路径）：${JSON.stringify(written)}`)
  assert(calls[0] === `writeFileContent:${JSON.stringify({ path: 'C:\\tmp\\out.webm', bytes: 6 })}`, `write 应当去空白并原样转发字节数：${calls[0]}`)
  // 非二进制内容要在渲染层就被挡掉，不要打扰宿主。
  calls.length = 0
  const badData = await writer.api.file.write({ path: 'C:\\tmp\\out.webm', data: 'not-binary' as unknown as ArrayBuffer })
  assert(badData.ok === false && badData.code === 'invalid', `data 不是二进制时应当回 invalid：${JSON.stringify(badData)}`)
  // 空路径同样在渲染层短路。
  const emptyPath = await writer.api.file.write({ path: '   ', data: bytes.buffer })
  assert(emptyPath.ok === false && emptyPath.code === 'invalid', `空路径应当回 invalid：${JSON.stringify(emptyPath)}`)
  assert(calls.length === 0, `参数不合法时不该打扰宿主：${JSON.stringify(calls)}`)
  // 未授权路径的判定在主进程，渲染层只负责原样把结果交回去。
  writeResult = { ok: false, code: 'not-granted', message: '不在授权范围内' }
  const notGranted = await writer.api.file.write({ path: 'C:\\tmp\\out.webm', data: bytes.buffer })
  assert(notGranted.ok === false && notGranted.code === 'not-granted', `宿主回 not-granted 时应当原样交回：${JSON.stringify(notGranted)}`)
  writeResult = { ok: true, path: 'C:\\tmp\\out.bin' }
  checks.push('file.write 转发二进制与真实路径，非二进制 / 空路径在渲染层短路，宿主拒绝时原样透传')

  // ---- 7. 进入动作带着文件列表时原样交到插件手上 ----
  const enterAction = { code: 'batch_rename', type: 'file', payload: 'C:\\tmp\\a.txt\nC:\\tmp\\b.txt', files: ['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt'] }
  const withAction = createPluginApiContext({
    pluginCode: 'file_smoke_action',
    pluginName: '文件烟测（进入动作）',
    permissions: ['file:read'],
    getEnterAction: () => enterAction
  })
  const seen = withAction.api.getEnterAction()
  assert(seen?.type === 'file' && Array.isArray(seen.files) && seen.files.length === 2 && seen.payload.includes('\n'), `进入动作的文件列表应当原样交给插件：${JSON.stringify(seen)}`)
  checks.push('enterAction 的 type=file 与 files 数组原样透传给插件')

  // ---- 8. file.read 的权限门：file:read 不放开它，file:read-content 才放开 ----
  {
    // 只有 file:read（元信息）：读内容必须被拦住，且一次宿主调用都不能发生。
    calls.length = 0
    const metadataOnly = await reader.api.file.read({ path: 'C:\\tmp\\a.txt' })
    assert(metadataOnly.ok === false && metadataOnly.code === 'invalid', `只有 file:read 时 read 应当被拦住：${JSON.stringify(metadataOnly)}`)
    assert(calls.length === 0, `没声明 file:read-content 时不该打扰宿主：${JSON.stringify(calls)}`)

    // 只有 file:write：同样不该放开读内容。
    calls.length = 0
    const writerOnly = await writer.api.file.read({ path: 'C:\\tmp\\a.txt' })
    assert(writerOnly.ok === false, `只有 file:write 时 read 应当被拦住：${JSON.stringify(writerOnly)}`)
    assert(calls.length === 0, `file:write 不该顺带放开读内容：${JSON.stringify(calls)}`)
    checks.push('file.read 由 file:read-content 单独把门：file:read / file:write 都不会顺带放开它')
  }

  // ---- 8.1 file:read-content 放行：偏移与长度原样转发，空路径在渲染层短路 ----
  {
    const contentReader = createPluginApiContext({
      pluginCode: 'file_smoke_content',
      pluginName: '文件烟测（读内容）',
      permissions: ['file:read-content'],
      getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
    })
    calls.length = 0
    // 4 字节的假内容。
    readResult = { ok: true, data: new Uint8Array([1, 2, 3, 4]).buffer, size: 100, eof: false }
    const chunk = await contentReader.api.file.read({ path: ' C:\\tmp\\a.bin ', offset: 8, length: 4 })
    assert(chunk.ok === true && chunk.size === 100 && chunk.eof === false && chunk.data?.byteLength === 4, `read 应当把宿主结果原样交回：${JSON.stringify({ ok: chunk.ok, size: chunk.size, eof: chunk.eof, bytes: chunk.data?.byteLength })}`)
    assert(calls[0] === `readFileContent:${JSON.stringify({ path: 'C:\\tmp\\a.bin', offset: 8, length: 4 })}`, `read 应当去空白并原样转发 offset / length：${calls[0]}`)

    // 不传 offset / length 时不该塞进 payload（主进程据此走默认值）。
    calls.length = 0
    await contentReader.api.file.read({ path: 'C:\\tmp\\a.bin' })
    assert(calls[0] === `readFileContent:${JSON.stringify({ path: 'C:\\tmp\\a.bin' })}`, `不传偏移时不该凭空补 0：${calls[0]}`)

    // 非法偏移 / 长度在渲染层就挡掉。
    calls.length = 0
    const badOffset = await contentReader.api.file.read({ path: 'C:\\tmp\\a.bin', offset: -1 })
    const badLength = await contentReader.api.file.read({ path: 'C:\\tmp\\a.bin', length: -5 })
    const emptyTarget = await contentReader.api.file.read({ path: '   ' })
    assert(badOffset.ok === false && badOffset.code === 'invalid', `负偏移应当回 invalid：${JSON.stringify(badOffset)}`)
    assert(badLength.ok === false && badLength.code === 'invalid', `负长度应当回 invalid：${JSON.stringify(badLength)}`)
    assert(emptyTarget.ok === false && emptyTarget.code === 'invalid', `空路径应当回 invalid：${JSON.stringify(emptyTarget)}`)
    assert(calls.length === 0, `参数不合法时不该打扰宿主：${JSON.stringify(calls)}`)

    // 宿主拒绝（未授权）时原样透传。
    readResult = { ok: false, code: 'not-granted', message: '不在授权范围内' }
    const denied = await contentReader.api.file.read({ path: 'C:\\tmp\\a.bin' })
    assert(denied.ok === false && denied.code === 'not-granted', `宿主回 not-granted 时应当原样交回：${JSON.stringify(denied)}`)
    checks.push('file.read 转发 offset / length，非法参数与空路径在渲染层短路，宿主拒绝时原样透传')
  }

  // ---- 8.2 file.write 的 offset / truncate：续写字段按需带上，不传时保持老语义 ----
  {
    calls.length = 0
    writeResult = { ok: true, path: 'C:\\tmp\\out.bin' }
    await writer.api.file.write({ path: 'C:\\tmp\\out.bin', data: new Uint8Array([1, 2]).buffer, offset: 16, truncate: true })
    assert(calls[0] === `writeFileContent:${JSON.stringify({ path: 'C:\\tmp\\out.bin', bytes: 2, offset: 16, truncate: true })}`, `续写字段应当原样转发：${calls[0]}`)

    // 不传 offset / truncate：payload 里就不该出现这两个键（主进程据此走「从 0 整份覆盖」）。
    calls.length = 0
    await writer.api.file.write({ path: 'C:\\tmp\\out.bin', data: new Uint8Array([1, 2]).buffer })
    assert(calls[0] === `writeFileContent:${JSON.stringify({ path: 'C:\\tmp\\out.bin', bytes: 2 })}`, `不传续写字段时不该凭空补键（会改变老语义）：${calls[0]}`)

    // 非法 offset 归零处理，而不是把一个 NaN 交给主进程。
    calls.length = 0
    await writer.api.file.write({ path: 'C:\\tmp\\out.bin', data: new Uint8Array([1]).buffer, offset: Number.NaN as unknown as number })
    assert(calls[0] === `writeFileContent:${JSON.stringify({ path: 'C:\\tmp\\out.bin', bytes: 1 })}`, `非法 offset 应当被丢掉：${calls[0]}`)
    checks.push('file.write 按需带上 offset / truncate，不传时保持「从 0 整份覆盖」的老语义')
  }

  // ---- 9. 局域网能力：权限门 + 转发形状 + 对端清单兜底 ----
  {
    // 没声明 lan:discover：三条调用全部拦住，宿主零调用。
    calls.length = 0
    const lanDenied = await bare.api.lan.advertise({ service: 'lan-file-transfer' })
    const lanDiscoverDenied = await bare.api.lan.discover({ service: 'lan-file-transfer' })
    const lanStopDenied = await bare.api.lan.stop('peer-1')
    assert(lanDenied.ok === false && lanDiscoverDenied.ok === false && lanDiscoverDenied.peers.length === 0 && lanStopDenied === false, `没声明 lan:discover 时局域网能力应当全部拦住：${JSON.stringify({ lanDenied, lanDiscoverDenied, lanStopDenied })}`)
    assert(calls.length === 0, `没声明权限时不该打扰宿主：${JSON.stringify(calls)}`)

    const lanUser = createPluginApiContext({
      pluginCode: 'lan_smoke',
      pluginName: '局域网烟测',
      permissions: ['lan:discover'],
      getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
    })
    calls.length = 0
    advertiseResult = { ok: true, id: 'peer-1', name: 'DESKTOP-A' }
    const advertised = await lanUser.api.lan.advertise({ service: 'lan-file-transfer', name: 'DESKTOP-A', payload: 'TZLAN1:xxx' })
    assert(advertised.ok === true && advertised.id === 'peer-1', `播报应当把 id 交回插件：${JSON.stringify(advertised)}`)
    assert(calls[0] === `advertiseLanService:${JSON.stringify({ service: 'lan-file-transfer', name: 'DESKTOP-A', payload: 'TZLAN1:xxx' })}`, `播报应当原样转发三个字段：${calls[0]}`)

    // 空 service 在渲染层短路。
    calls.length = 0
    const emptyService = await lanUser.api.lan.advertise({ service: '  ' })
    assert(emptyService.ok === false && emptyService.code === 'invalid', `空 service 应当回 invalid：${JSON.stringify(emptyService)}`)
    assert(calls.length === 0, `空 service 不该打扰宿主：${JSON.stringify(calls)}`)

    // 发现：对端清单原样交回。
    calls.length = 0
    discoverResult = { ok: true, peers: [{ id: 'p1', service: 'lan-file-transfer', name: 'DESKTOP-B', address: '192.168.1.9', payload: 'TZLAN1:yyy' }] }
    const found = await lanUser.api.lan.discover({ service: 'lan-file-transfer', timeoutMs: 2000 })
    assert(found.ok === true && found.peers.length === 1 && found.peers[0].address === '192.168.1.9', `发现结果应当原样交回：${JSON.stringify(found)}`)
    assert(calls[0] === `discoverLanService:${JSON.stringify({ service: 'lan-file-transfer', timeoutMs: 2000 })}`, `发现应当原样转发 timeoutMs：${calls[0]}`)

    // 宿主回错形状（peers 不是数组）时退化成空清单，不让插件拿到 undefined 去 .length。
    discoverResult = { ok: true }
    const malformed = await lanUser.api.lan.discover({ service: 'lan-file-transfer' })
    assert(Array.isArray(malformed.peers) && malformed.peers.length === 0, `宿主回的 peers 不是数组时应当退化成空：${JSON.stringify(malformed)}`)

    // 局域网不可用（组播被禁）时如实交回，插件据此退回手工交换连接码。
    discoverResult = { ok: false, code: 'unavailable', message: '组播被网络屏蔽', peers: [] }
    const unavailable = await lanUser.api.lan.discover({ service: 'lan-file-transfer' })
    assert(unavailable.ok === false && unavailable.code === 'unavailable', `局域网不可用时应当如实回报：${JSON.stringify(unavailable)}`)

    // 停止播报：带 id 与不带 id 的两种形状。
    calls.length = 0
    await lanUser.api.lan.stop('peer-1')
    await lanUser.api.lan.stop()
    assert(calls[0] === `stopLanService:${JSON.stringify({ id: 'peer-1' })}`, `带 id 的停止应当原样转发：${calls[0]}`)
    assert(calls[1] === `stopLanService:${JSON.stringify({})}`, `不带 id 的停止应当传空对象（停全部）：${calls[1]}`)
    checks.push('lan.advertise / discover / stop 由 lan:discover 把门，转发形状正确，对端清单与不可用状态都如实交回')
  }

  // ---- 9.2 网段扫描：另一项权限（lan:scan），与 lan:discover 互不顶替 ----
  {
    /*
     * 这是两项能力分开的核心断言：**拿 lan:discover 的插件不该因此拿到扫描**。
     * 反过来也一样（下面第二条）。若哪天有人把它们并成一个权限名，这一对会立刻响。
     */
    calls.length = 0
    const discoverOnly = createPluginApiContext({
      pluginCode: 'lan_discover_smoke',
      pluginName: '只声明发现',
      permissions: ['lan:discover'],
      getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
    })
    const interfacesDenied = await discoverOnly.api.lan.getInterfaces()
    const scanDenied = await discoverOnly.api.lan.scan({ requestId: 'scan-1', interfaceId: 'WLAN', networkId: '192.168.1.0/24' })
    const cancelDenied = await discoverOnly.api.lan.cancelScan('scan-1')
    assert(Array.isArray(interfacesDenied) && interfacesDenied.length === 0, `只有 lan:discover 时不该拿到网卡清单：${JSON.stringify(interfacesDenied)}`)
    assert(scanDenied.ok === false && scanDenied.code === 'invalid' && scanDenied.devices.length === 0, `只有 lan:discover 时扫描应当被拦下：${JSON.stringify(scanDenied)}`)
    assert(cancelDenied === false, '只有 lan:discover 时取消应当回 false')
    assert(calls.length === 0, `没有 lan:scan 时不该打扰宿主：${JSON.stringify(calls)}`)

    // 只声明 lan:scan 的插件：扫描能用，但播报/发现/停止仍然被 lan:discover 挡着。
    const scanOnly = createPluginApiContext({
      pluginCode: 'lan_scan_smoke',
      pluginName: '只声明扫描',
      permissions: ['lan:scan'],
      getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
    })
    calls.length = 0
    const advertisedDenied = await scanOnly.api.lan.advertise({ service: 'lan-scan' })
    const discoveredDenied = await scanOnly.api.lan.discover({ service: 'lan-scan' })
    assert(advertisedDenied.ok === false && discoveredDenied.ok === false && discoveredDenied.peers.length === 0, `只有 lan:scan 时播报与发现应当被拦下：${JSON.stringify({ advertisedDenied, discoveredDenied })}`)
    assert(calls.length === 0, `只有 lan:scan 时不该打扰宿主：${JSON.stringify(calls)}`)

    // 网卡清单：原样交回。
    calls.length = 0
    const interfaces = await scanOnly.api.lan.getInterfaces()
    assert(interfaces.length === 1 && interfaces[0].networkId === '192.168.1.0/24' && interfaces[0].isDefault === true, `网卡清单应当原样交回：${JSON.stringify(interfaces)}`)
    assert(calls[0] === 'getLanInterfaces', `网卡清单应当转发：${calls[0]}`)

    // 扫描：三个字段必须原样转发，并且**带上宿主注入的 pluginCode**（主进程按它归属）。
    calls.length = 0
    const scanned = await scanOnly.api.lan.scan({ requestId: 'scan-1', interfaceId: 'WLAN', networkId: '192.168.1.0/24', timeoutMs: 5000 })
    assert(scanned.ok === true && scanned.devices.length === 1 && scanned.devices[0].evidence === 'port-open', `扫描结果应当原样交回：${JSON.stringify(scanned)}`)
    // 名字与来源是「原样交回」的一部分：渲染层不该动宿主给的字段，插件读到什么就是宿主给的什么。
    assert(scanned.devices[0].hostname === 'nas-01' && scanned.devices[0].hostnameSource === 'netbios',
      `设备名与来源应当原样交回：${JSON.stringify(scanned.devices[0])}`)
    assert(calls[0] === `scanLan:${JSON.stringify({ requestId: 'scan-1', interfaceId: 'WLAN', networkId: '192.168.1.0/24', timeoutMs: 5000, pluginCode: 'lan_scan_smoke' })}`, `扫描应当原样转发并带上注入的 pluginCode：${calls[0]}`)

    // 非法时长（NaN / 0 / 负数）不转发，交给主进程走默认值。
    calls.length = 0
    await scanOnly.api.lan.scan({ requestId: 'scan-2', interfaceId: 'WLAN', networkId: '192.168.1.0/24', timeoutMs: Number.NaN })
    await scanOnly.api.lan.scan({ requestId: 'scan-3', interfaceId: 'WLAN', networkId: '192.168.1.0/24', timeoutMs: -1 })
    assert(calls[0] === `scanLan:${JSON.stringify({ requestId: 'scan-2', interfaceId: 'WLAN', networkId: '192.168.1.0/24', pluginCode: 'lan_scan_smoke' })}`, `非法 timeoutMs 应当被丢掉：${calls[0]}`)
    assert(calls[1] === `scanLan:${JSON.stringify({ requestId: 'scan-3', interfaceId: 'WLAN', networkId: '192.168.1.0/24', pluginCode: 'lan_scan_smoke' })}`, `非正 timeoutMs 应当被丢掉：${calls[1]}`)

    // 形状不全的请求在渲染层就挡掉。
    calls.length = 0
    const missing = await scanOnly.api.lan.scan({ requestId: '', interfaceId: 'WLAN', networkId: '192.168.1.0/24' })
    assert(missing.ok === false && missing.code === 'invalid' && missing.devices.length === 0, `缺 requestId 应当回 invalid：${JSON.stringify(missing)}`)
    const partial = await scanOnly.api.lan.scan({ requestId: 'scan-4', interfaceId: '', networkId: '' })
    assert(partial.ok === false && partial.code === 'invalid', `缺网段字段应当回 invalid：${JSON.stringify(partial)}`)
    assert(calls.length === 0, `形状不全的请求不该打扰宿主：${JSON.stringify(calls)}`)

    // 宿主回错形状（devices 不是数组）时退化成空，不让插件拿到 undefined 去 .length。
    lanScanResult = { ok: true, requestId: 'scan-5', scannedAt: 0, coverage: {} }
    const malformedScan = await scanOnly.api.lan.scan({ requestId: 'scan-5', interfaceId: 'WLAN', networkId: '192.168.1.0/24' })
    assert(Array.isArray(malformedScan.devices) && malformedScan.devices.length === 0, `宿主回的 devices 不是数组时应当退化成空：${JSON.stringify(malformedScan)}`)

    // 取消：成功回 true，带上注入的 pluginCode；失败回 false。
    calls.length = 0
    lanCancelResult = true
    const cancelled = await scanOnly.api.lan.cancelScan('scan-1')
    assert(cancelled === true, '取消成功应当回 true')
    assert(calls[0] === `cancelLanScan:${JSON.stringify({ requestId: 'scan-1', pluginCode: 'lan_scan_smoke' })}`, `取消应当原样转发并带上注入的 pluginCode：${calls[0]}`)
    lanCancelResult = false
    const notFound = await scanOnly.api.lan.cancelScan('scan-404')
    assert(notFound === false, '取消不存在的扫描应当回 false')

    // 空 requestId 在渲染层短路。
    calls.length = 0
    assert(await scanOnly.api.lan.cancelScan('   ') === false, '空 requestId 应当回 false')
    assert(calls.length === 0, `空 requestId 不该打扰宿主：${JSON.stringify(calls)}`)

    // 老宿主：没有这三条通道时安全降级（空清单 / invalid / false），而不是抛。
    lanScanResult = { ok: true, requestId: 'scan-1', devices: [], scannedAt: 0, coverage: {} }
    const legacy = {
      toolzen: { ...bridge, getLanInterfaces: undefined, scanLan: undefined, cancelLanScan: undefined },
      matchMedia: () => ({ matches: false }),
      dispatchEvent: () => true
    }
    ;(globalThis as unknown as { window: unknown }).window = legacy
    const legacyApi = createPluginApiContext({
      pluginCode: 'legacy_host',
      pluginName: '老宿主',
      permissions: ['lan:scan'],
      getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
    })
    const legacyInterfaces = await legacyApi.api.lan.getInterfaces()
    const legacyScan = await legacyApi.api.lan.scan({ requestId: 'scan-1', interfaceId: 'WLAN', networkId: '192.168.1.0/24' })
    const legacyCancel = await legacyApi.api.lan.cancelScan('scan-1')
    assert(Array.isArray(legacyInterfaces) && legacyInterfaces.length === 0, '老宿主应当回空网卡清单')
    assert(legacyScan.ok === false && legacyScan.code === 'invalid' && Array.isArray(legacyScan.devices), `老宿主上扫描应当安全拒掉：${JSON.stringify(legacyScan)}`)
    assert(legacyCancel === false, '老宿主上取消应当回 false')
    ;(globalThis as unknown as { window: unknown }).window = windowStub

    checks.push('lan.getInterfaces / scan / cancelScan 由 lan:scan 把门，与 lan:discover 互不顶替，转发形状与降级路径都正确')
  }

  // ---- 9.1 getLocalAddresses / renderQrCode：不需要权限，老宿主缺接口时安全降级 ----
  {
    calls.length = 0
    const addresses = await bare.api.getLocalAddresses()
    assert(Array.isArray(addresses) && addresses.length === 2 && addresses[0].address === '192.168.1.5' && addresses[1].internal === true, `网卡地址应当原样交回（含回环标记）：${JSON.stringify(addresses)}`)

    calls.length = 0
    qrResult = { ok: true, dataUrl: 'data:image/png;base64,AAAA', size: 320 }
    const qr = await bare.api.renderQrCode({ text: 'TZLAN1:hello', size: 320 })
    assert(qr.ok === true && String(qr.dataUrl).startsWith('data:image/png;base64,'), `二维码应当交回 Data URL：${JSON.stringify(qr)}`)
    assert(calls[0] === `renderQrCode:${JSON.stringify({ text: 'TZLAN1:hello', size: 320 })}`, `二维码请求应当原样转发：${calls[0]}`)

    // 空文本在渲染层短路。
    calls.length = 0
    const emptyQr = await bare.api.renderQrCode({ text: '' })
    assert(emptyQr.ok === false && emptyQr.code === 'invalid', `空文本应当回 invalid：${JSON.stringify(emptyQr)}`)
    assert(calls.length === 0, `空文本不该打扰宿主：${JSON.stringify(calls)}`)
    checks.push('getLocalAddresses / renderQrCode 不需要权限即可调用，空文本在渲染层短路')
  }

  // ---- 9.2 老宿主缺这些桥接方法时：一律安全降级，不抛 TypeError ----
  {
    // 只保留老宿主那几样，新接口全部拿掉。
    const legacyWindow = {
      toolzen: {
        readClipboardFiles: async () => [],
        getDroppedPath: () => '',
        fileScan: async () => ({ ok: true, entries: [], errors: [], truncated: false }),
        fileExists: async () => ({ ok: true, exists: [] }),
        fileRename: async () => ({ ok: true, dryRun: false, results: [], succeeded: 0, failed: 0, items: [], applied: [] }),
        fileGrant: async () => ({ ok: true, granted: [], rejected: [] }),
        fileReveal: async () => true,
        writeFileContent: async () => ({ ok: true, path: 'C:\\tmp\\out.bin' })
      },
      matchMedia: () => ({ matches: false }),
      dispatchEvent: () => true
    }
    const originalWindow = (globalThis as unknown as { window: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = legacyWindow
    try {
      const legacy = createPluginApiContext({
        pluginCode: 'legacy_host_smoke',
        pluginName: '老宿主烟测',
        permissions: ['file:read-content', 'lan:discover'],
        getEnterAction: () => ({ code: 'main', type: 'open', payload: '' })
      })
      // 声明了权限，但宿主没有对应通道：必须回可读的失败，而不是 TypeError。
      const legacyRead = await legacy.api.file.read({ path: 'C:\\tmp\\a.bin' })
      const legacyAdvertise = await legacy.api.lan.advertise({ service: 'lan-file-transfer' })
      const legacyDiscover = await legacy.api.lan.discover({ service: 'lan-file-transfer' })
      const legacyStop = await legacy.api.lan.stop('peer-1')
      const legacyAddresses = await legacy.api.getLocalAddresses()
      const legacyQr = await legacy.api.renderQrCode({ text: 'x' })
      assert(legacyRead.ok === false, `老宿主上 file.read 应当回失败：${JSON.stringify(legacyRead)}`)
      assert(legacyAdvertise.ok === false && legacyDiscover.ok === false && legacyDiscover.peers.length === 0 && legacyStop === false, `老宿主上局域网能力应当安全降级：${JSON.stringify({ legacyAdvertise, legacyDiscover, legacyStop })}`)
      assert(Array.isArray(legacyAddresses) && legacyAddresses.length === 0, `老宿主上应当回空网卡清单：${JSON.stringify(legacyAddresses)}`)
      assert(legacyQr.ok === false, `老宿主上 renderQrCode 应当回失败：${JSON.stringify(legacyQr)}`)
      checks.push('老宿主缺新通道时全部安全降级（回可读失败而不是 TypeError），插件不必写 try/catch 兜底')
    } finally {
      ;(globalThis as unknown as { window: unknown }).window = originalWindow
    }
  }

  for (const item of checks) console.log(`  ✅ ${item}`)
  console.log('\nplugin file api: 渲染层验证通过')
}

run().catch((error) => {
  for (const item of checks) console.log(`  ✅ ${item}`)
  console.error(`\n  ❌ ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
