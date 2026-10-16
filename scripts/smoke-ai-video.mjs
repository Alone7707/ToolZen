/**
 * AI 生视频面板的渲染层烟测（不启动主进程，跑构建产物 + browserMock）。
 *
 * 视频是**异步**的：提交拿任务、轮询等结果、再拿代理地址播放。所以这里验的不是「点了有没有反应」，
 * 而是整条交互走完：提交后出进度条 → 轮询推进 → 完成后出现播放器与「另存为」。
 *
 * 平台服务在预览里默认是关的（browserMock 明确那么写），所以进插件前先把
 * `getAiChatConfig` / `getAiChatUsage` 覆盖成一个「开了、且有一个视频模型」的形态——
 * 只改这一次运行时的桩，不动产品代码。
 *
 * 参考图那一档卡在 5 张（上游的免费额度），这条也单独验。
 *
 * 跑法：pnpm run smoke-ai-video
 */
import { app, BrowserWindow } from 'electron'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const rendererIndex = resolve(process.cwd(), 'desktop-client', 'out', 'renderer', 'index.html')
// 构建产物入口。
const shotDir = resolve(process.cwd(), 'data', 'ui-shots')
// 截图输出目录（data/ 已在 .gitignore 里）。
app.setPath('userData', mkdtempSync(resolve(tmpdir(), 'toolzen-smoke-ai-video-')))

/** 断言。 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function settle(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * 把当前窗口拍下来，供肉眼看形态。
 *
 * `show: false` 的窗口里合成器不会自己出帧：没有动画在跑时 requestAnimationFrame 会一直挂着，
 * capturePage 拿回来的是上一次画的那一屏。切视图之后直接抓，抓到的是切走之前的界面——
 * DOM 查得到新面板、断言全过、图是错的。所以这里反复逼帧，直到连续两次抓到的字节完全一样
 * （画面已停下），才算拿到稳定帧。做法与 scripts/shot-site-assets.mjs 同一套。
 */
async function shoot(window, name) {
  mkdirSync(shotDir, { recursive: true })
  await settle(400)
  let previousFrame = null
  let frame = null
  for (let attempt = 0; attempt < 16; attempt += 1) {
    // invalidate 让渲染层重画，capturePage 逼合成器提交一帧。
    window.webContents.invalidate()
    await settle(200)
    const image = await window.webContents.capturePage()
    if (image.isEmpty()) continue
    const current = image.toPNG()
    // 本次抓到的字节。
    if (previousFrame && current.equals(previousFrame)) {
      frame = current
      break
    }
    previousFrame = current
  }
  assert(frame, '截图没能拿到稳定帧：' + name)
  writeFileSync(resolve(shotDir, name + '.png'), frame)
  console.log('已写出 ' + resolve(shotDir, name + '.png'))
}

/** 在搜索框里输入关键词。 */
function searchScript(keyword) {
  return `(() => {
    const input = document.querySelector('.search-box input') || document.querySelector('.search-field input')
    if (!input) return { ok: false, reason: '找不到搜索框' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(keyword)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true }
  })()`
}

/** 点搜索结果里标题命中的那一张。 */
function clickResultScript(title) {
  return `(() => {
    const tiles = Array.from(document.querySelectorAll('.icon-result-grid .icon-result-tile'))
    const tile = tiles.find((item) => (item.textContent || '').trim().indexOf(${JSON.stringify(title)}) >= 0)
    if (!tile) return { ok: false, reason: '没找到 ' + ${JSON.stringify(title)} + '：' + JSON.stringify(tiles.map((item) => (item.textContent || '').trim())) }
    tile.click()
    return { ok: true }
  })()`
}

/** 点侧栏底部文案命中的入口（生图 / 生视频 / 设置）。 */
function clickSidebarScript(label) {
  return `(() => {
    const buttons = Array.from(document.querySelectorAll('.plugin-sessions__setting'))
    const target = buttons.find((item) => (item.textContent || '').trim() === ${JSON.stringify(label)})
    if (!target) return { ok: false, reason: '找不到入口 ' + ${JSON.stringify(label)} + '：' + JSON.stringify(buttons.map((item) => (item.textContent || '').trim())) }
    target.click()
    return { ok: true }
  })()`
}

/** 生视频面板的形态快照。 */
const STATE_SCRIPT = `(() => {
  const panel = document.querySelector('.plugin-video')
  const player = document.querySelector('.plugin-video__player')
  return {
    hasPanel: Boolean(panel),
    // 光是「在 DOM 里」不够：还要真的可见，否则截出来的是别的东西。
    panelVisible: Boolean(panel && panel.getBoundingClientRect().width > 0 && panel.getBoundingClientRect().height > 0),
    chatVisible: Boolean(document.querySelector('.plugin-chat')),
    hasPrompt: Boolean(document.querySelector('.plugin-video__prompt')),
    submitText: (document.querySelector('.plugin-video__submit') || {}).textContent || '',
    modes: Array.from(document.querySelectorAll('.plugin-video__mode')).map((item) => (item.textContent || '').trim()),
    activeMode: (document.querySelector('.plugin-video__mode.is-active') || {}).textContent || '',
    quota: (document.querySelector('.plugin-video__quota') || {}).textContent || '',
    hasProgress: Boolean(document.querySelector('.plugin-video__progress')),
    progressText: (document.querySelector('.plugin-video__progress-text') || {}).textContent || '',
    hasPlayer: Boolean(player),
    playerSrc: player ? player.getAttribute('src') || '' : '',
    resultActions: Array.from(document.querySelectorAll('.plugin-video__result-actions .plugin-video__btn')).map((item) => (item.textContent || '').trim()),
    error: (document.querySelector('.plugin-video__error') || {}).textContent || '',
    refCount: document.querySelectorAll('.plugin-video__ref').length,
    refLimitText: (document.querySelector('.plugin-video__refs-count') || {}).textContent || '',
    refTip: (document.querySelector('.plugin-video__refs .plugin-video__tip') || {}).textContent || '',
    hasKeyframeSlots: Boolean(document.querySelector('.plugin-video__slot')),
    backButton: Boolean(document.querySelector('.plugin-video__back')),
    viewClass: (document.querySelector('.workspace') || {}).className || ''
  }
})()`

async function run() {
  const window = new BrowserWindow({
    width: 1000,
    height: 720,
    show: false,
    // 产物里的 script/link 带 crossorigin，file:// 下 origin 是 null 会被 CORS 拒掉。
    webPreferences: { contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })

  window.webContents.on('did-fail-load', (_event, code, description) => console.error('加载失败', code, description))

  try {
    await window.loadFile(rendererIndex)
    await settle(2200)

    // ---- 0. 把平台桩改成「开着、且带一个生视频模型」 ----
    // 预览里平台服务默认是关的（那样插件会显示不可用），所以这里只改这一次运行时的桩。
    const patched = await window.webContents.executeJavaScript(`(() => {
      const originalConfig = window.toolzen.getAiChatConfig
      const originalUsage = window.toolzen.getAiChatUsage
      window.__patched = { config: originalConfig, usage: originalUsage }
      const models = [
        { id: 'p1:agnes-video-2.5-flash', label: '生视频冒烟模型', kind: 'video', dailyFreeLimit: 5, usedToday: 0, remaining: 5, unlimited: false },
        { id: 'p1:smoke-chat', label: '对话冒烟模型', kind: 'chat', dailyFreeLimit: 20, usedToday: 0, remaining: 20, unlimited: false }
      ]
      window.toolzen.getAiChatConfig = async () => ({
        loggedIn: true,
        enabled: true,
        reason: '',
        models,
        defaultModel: 'p1:smoke-chat',
        pluginQuota: { dailyLimit: 50, usedToday: 0, remaining: 50, unlimited: false }
      })
      window.toolzen.getAiChatUsage = async () => ({ models })
      return { ok: true }
    })()`)
    assert(patched.ok, '覆盖平台桩失败')

    // ---- 1. 进插件：默认还是对话页 ----
    const searched = await window.webContents.executeJavaScript(searchScript('对话'))
    assert(searched.ok, '搜索框输入失败：' + (searched.reason || ''))
    await settle(500)
    const opened = await window.webContents.executeJavaScript(clickResultScript('AI 对话'))
    assert(opened.ok, '点「AI 对话」磁贴失败：' + (opened.reason || ''))
    await settle(1500)

    // ---- 1b. 把真实 IPC 的序列化约束模拟进桥里 ----
    // preload 用 ipcRenderer.invoke 把载荷送进主进程，而那条通道走**结构化克隆**：
    // Vue 的响应式代理（reactive/ref 里的数组）过不去，会被序列化成一句
    // 「An object could not be cloned.」抛回渲染层。
    // 浏览器预览里 window.toolzen 只是个普通对象，没有这层约束——不模拟的话，
    // 「把 response 数组直接塞进载荷」这类 bug 在烟测里永远看不见（真机上一点就报错）。
    const bridged = await window.webContents.executeJavaScript(`(() => {
      window.__videoPayloads = []
      for (const name of ['createAiVideo', 'pollAiVideo', 'uploadAiVideoMedia', 'saveAiVideo']) {
        const original = window.toolzen[name]
        if (typeof original !== 'function') continue
        window.toolzen[name] = async (payload) => {
          // 结构化克隆：过不去就照原样抛，与真实桥的行为一致。
          const cloned = structuredClone(payload)
          window.__videoPayloads.push({ name, payload: cloned })
          return await original(cloned)
        }
      }
      return true
    })()`)
    assert(bridged, '给桥加克隆约束失败')

    // ---- 2. 侧栏里应当出现「生视频」入口（有视频模型才出现） ----
    const sidebar = await window.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('.plugin-sessions__setting')).map((item) => (item.textContent || '').trim())`
    )
    console.log('侧栏入口：', JSON.stringify(sidebar))
    assert(sidebar.indexOf('生视频') >= 0, '有视频模型时侧栏应当出现「生视频」入口，实际 ' + JSON.stringify(sidebar))

    const entered = await window.webContents.executeJavaScript(clickSidebarScript('生视频'))
    assert(entered.ok, '点生视频入口失败：' + (entered.reason || ''))
    await settle(600)

    let state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('生视频面板：', JSON.stringify({ hasPanel: state.hasPanel, modes: state.modes, active: state.activeMode, quota: state.quota }))
    assert(state.hasPanel, '没进到生视频面板')
    assert(state.panelVisible, '生视频面板在 DOM 里但不可见（尺寸为 0）')
    assert(!state.chatVisible, '切到生视频之后不该还留着对话视图')
    assert(state.hasPrompt, '面板里应当有提示词输入框')
    assert(state.activeMode === '文生视频', '默认应当是文生视频，实际 ' + JSON.stringify(state.activeMode))
    assert(state.modes.length === 3, '应当有三种生成方式，实际 ' + JSON.stringify(state.modes))
    assert(state.quota.indexOf('剩余 5/5') >= 0, '应当显示这个模型的剩余次数，实际 ' + JSON.stringify(state.quota))
    assert(state.backButton, '面板应当有返回对话的按钮')
    await shoot(window, 'ai-video-panel')

    // ---- 3. 切到参考模式：出现参考图槽位，上限文案与卡口一致 ----
    const toReference = await window.webContents.executeJavaScript(`(() => {
      const buttons = Array.from(document.querySelectorAll('.plugin-video__mode'))
      const target = buttons.find((item) => (item.textContent || '').trim() === '参考素材')
      if (!target) return { ok: false, reason: '找不到参考素材模式' }
      target.click()
      return { ok: true }
    })()`)
    assert(toReference.ok, '切参考模式失败：' + (toReference.reason || ''))
    await settle(300)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('参考模式：', JSON.stringify({ refLimit: state.refLimitText, tip: state.refTip.slice(0, 40) }))
    assert(state.refLimitText === '0/5', '参考图上限应当是 5，实际 ' + JSON.stringify(state.refLimitText))
    assert(state.refTip.indexOf('5 张') >= 0, '提示里应当写明 5 张的卡口')
    assert(!state.hasKeyframeSlots, '参考模式下不该出现首尾帧槽位')
    await shoot(window, 'ai-video-reference')

    // ---- 4. 切回首尾帧：出两个槽位，且不残留参考图的槽位 ----
    const toKeyframe = await window.webContents.executeJavaScript(`(() => {
      const buttons = Array.from(document.querySelectorAll('.plugin-video__mode'))
      const target = buttons.find((item) => (item.textContent || '').trim() === '首尾帧')
      if (!target) return { ok: false, reason: '找不到首尾帧模式' }
      target.click()
      return { ok: true }
    })()`)
    assert(toKeyframe.ok, '切首尾帧模式失败：' + (toKeyframe.reason || ''))
    await settle(300)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    assert(state.hasKeyframeSlots, '首尾帧模式下应当出现首尾帧槽位')

    // ---- 5. 文生视频：提交 → 进度 → 出播放器 ----
    const toText = await window.webContents.executeJavaScript(`(() => {
      const buttons = Array.from(document.querySelectorAll('.plugin-video__mode'))
      const target = buttons.find((item) => (item.textContent || '').trim() === '文生视频')
      target.click()
      return { ok: true }
    })()`)
    assert(toText.ok, '切回文生视频失败')
    await settle(200)

    // 空提示词时提交按钮是禁用的——防止「点了没反应」被当成 bug。
    const disabledWhenEmpty = await window.webContents.executeJavaScript(
      `Boolean(document.querySelector('.plugin-video__submit').disabled)`
    )
    assert(disabledWhenEmpty, '提示词为空时提交按钮应当禁用')

    const typed = await window.webContents.executeJavaScript(`(() => {
      const area = document.querySelector('.plugin-video__prompt')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(area, '一只猫在月光下的屋顶上走动，镜头缓慢推进')
      area.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    assert(typed, '灌提示词失败')
    await settle(300)

    const submitted = await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('.plugin-video__submit')
      if (button.disabled) return { ok: false, reason: '提交按钮仍是禁用状态' }
      button.click()
      return { ok: true }
    })()`)
    assert(submitted.ok, '提交失败：' + (submitted.reason || ''))

    // 轮询是每 1.5 秒一次、三次走完，先确认中途确实在跑并有进度。
    await settle(1800)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('生成中：', JSON.stringify({ hasProgress: state.hasProgress, text: state.progressText, submit: state.submitText }))
    assert(state.hasProgress, '生成过程中应当显示进度条')
    assert(state.progressText.length > 0, '进度条旁边应当有阶段文案')
    assert(state.submitText.indexOf('生成中') >= 0, '生成中提交按钮应当变成「生成中…」，实际 ' + JSON.stringify(state.submitText))
    await shoot(window, 'ai-video-progress')

    // 等它跑完（假桩三次轮询 ≈ 4.5 秒）。
    await settle(5000)
    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('完成（无地址）：', JSON.stringify({ hasPlayer: state.hasPlayer, error: state.error.slice(0, 30), progress: state.hasProgress }))
    // 预览桩刻意不给 contentUrl（造不出能播的 mp4），面板应当给一句说明而不是留个坏播放器。
    assert(!state.hasPlayer, '预览模式没有可用地址时不该出现播放器')
    assert(state.error.length > 0, '取不到播放地址时应当给出说明，实际 ' + JSON.stringify(state.error))
    assert(!state.hasProgress, '跑完之后不该还留着进度条')

    // ---- 6. 完成路径：给一个地址，播放器与两个按钮都要出来 ----
    // 预览桩给不了可播的 mp4，所以这里直接把 pollAiVideo 换成「立刻完成 + 带地址」，
    // 验的是面板拿到地址之后那一屏——那条链路（播放器、另存为、复制地址）才是生视频的落点。
    const patchedPoll = await window.webContents.executeJavaScript(`(() => {
      window.__videoSrc = 'https://toolzen.test/api/user/ai-chat/videos/video_done/content?model=p1%3Aagnes-video-2.5-flash&exp=99999999999&sig=deadbeef'
      window.toolzen.pollAiVideo = async () => ({
        videoId: 'video_done',
        status: 'completed',
        progress: 100,
        seconds: '5',
        size: '720P',
        contentUrl: window.__videoSrc,
        error: ''
      })
      return true
    })()`)
    assert(patchedPoll, '覆盖轮询桩失败')

    const submittedAgain = await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('.plugin-video__submit')
      if (button.disabled) return { ok: false, reason: '提交按钮是禁用的' }
      button.click()
      return { ok: true }
    })()`)
    assert(submittedAgain.ok, '再次提交失败：' + (submittedAgain.reason || ''))
    await settle(2500)

    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('完成（有地址）：', JSON.stringify({ hasPlayer: state.hasPlayer, src: state.playerSrc.slice(0, 46), actions: state.resultActions }))
    assert(state.hasPlayer, '拿到地址后应当出现播放器')
    assert(state.playerSrc === 'https://toolzen.test/api/user/ai-chat/videos/video_done/content?model=p1%3Aagnes-video-2.5-flash&exp=99999999999&sig=deadbeef', '播放器地址应当就是服务端给的代理地址，实际 ' + state.playerSrc)
    assert(state.resultActions.indexOf('另存为') >= 0 && state.resultActions.indexOf('复制地址') >= 0, '播放器下方应当有另存为与复制地址，实际 ' + JSON.stringify(state.resultActions))
    assert(!state.error, '这一轮不该有错误提示，实际 ' + JSON.stringify(state.error))
    // 历史里应当留下这一条。
    const historyCount = await window.webContents.executeJavaScript(`document.querySelectorAll('.plugin-video__item').length`)
    assert(historyCount === 1, '完成后应当往历史里加一条，实际 ' + historyCount)
    await shoot(window, 'ai-video-done')

    // ---- 7. 参考图提交：载荷必须能被 IPC 结构化克隆 ----
    // 真机上就在这里栽过：`payload.images = referenceImages.value` 交出去的是 Vue 的响应式代理，
    // IPC 的序列化过不去，用户看到的是「An object could not be cloned.」。
    // 这一段走的就是那条路径（参考模式 + 一张图），而桥已经被上面那段加上了克隆约束。
    const toReferenceMode = await window.webContents.executeJavaScript(`(() => {
      const buttons = Array.from(document.querySelectorAll('.plugin-video__mode'))
      const target = buttons.find((item) => (item.textContent || '').trim() === '参考素材')
      if (!target) return { ok: false, reason: '找不到参考素材模式' }
      target.click()
      return { ok: true }
    })()`)
    assert(toReferenceMode.ok, '切参考模式失败：' + (toReferenceMode.reason || ''))

    // 往隐藏的文件输入框塞一个文件，触发面板自己的上传流程。
    const attached = await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('.plugin-video__ref-add input[type="file"]')
      if (!input) return { ok: false, reason: '找不到参考图的文件输入框' }
      const file = new File([new Uint8Array([137, 80, 78, 71])], 'ref.png', { type: 'image/png' })
      const transfer = new DataTransfer()
      transfer.items.add(file)
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return { ok: true }
    })()`)
    assert(attached.ok, '塞入参考图失败：' + (attached.reason || ''))
    await settle(600)

    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('参考图就位：', JSON.stringify({ refCount: state.refCount, refLimit: state.refLimitText }))
    assert(state.refCount === 1, '参考图应当已经加进去，实际 ' + state.refCount + ' 张')

    // 提示词改一下，免得与上一轮混在一起。
    await window.webContents.executeJavaScript(`(() => {
      const area = document.querySelector('.plugin-video__prompt')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(area, '让参考图里的人唱一句')
      area.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await settle(300)

    const submittedWithImage = await window.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('.plugin-video__submit')
      if (button.disabled) return { ok: false, reason: '提交按钮是禁用的' }
      button.click()
      return { ok: true }
    })()`)
    assert(submittedWithImage.ok, '带参考图提交失败：' + (submittedWithImage.reason || ''))
    await settle(700)

    state = await window.webContents.executeJavaScript(STATE_SCRIPT)
    console.log('带参考图提交后：', JSON.stringify({ error: state.error, progress: state.progressText }))
    // 克隆失败会立刻抛回渲染层并显示那句英文报错，所以这里盯的就是它。
    assert(!/could not be cloned/i.test(state.error), '载荷没能通过 IPC 序列化：' + state.error)
    assert(!state.error, '带参考图提交不该报错，实际 ' + JSON.stringify(state.error))

    // 载荷本身也要核对：images 必须是普通数组（不是代理）。
    const sentPayload = await window.webContents.executeJavaScript(`(() => {
      const list = (window.__videoPayloads || []).filter((item) => item.name === 'createAiVideo')
      return list.length ? list[list.length - 1].payload : null
    })()`)
    console.log('参考图提交的载荷：', JSON.stringify(sentPayload))
    assert(sentPayload, '没有捕获到提交载荷')
    assert(Array.isArray(sentPayload.images) && sentPayload.images.length === 1, 'images 应当是长度为 1 的数组，实际 ' + JSON.stringify(sentPayload.images))
    assert(typeof sentPayload.images[0] === 'string', 'images 的元素应当是字符串，实际 ' + JSON.stringify(sentPayload.images[0]))
    assert(sentPayload.mode === 'reference', '模式应当是 reference，实际 ' + JSON.stringify(sentPayload.mode))
    assert(sentPayload.model === 'p1:agnes-video-2.5-flash', '模型标识不对：' + JSON.stringify(sentPayload.model))

    console.log('\nsmoke-ai-video: ok')
  } finally {
    window.destroy()
    app.quit()
  }
}

// GPU 进程在部分机器上会反复退出，取证窗口不在乎渲染性能，直接走软件合成。
app.disableHardwareAcceleration()

app.whenReady().then(() => {
  run().catch((error) => {
    console.error(error)
    process.exitCode = 1
    app.quit()
  })
})
