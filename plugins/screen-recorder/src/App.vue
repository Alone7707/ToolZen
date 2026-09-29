<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

/**
 * 屏幕录制插件。
 *
 * 这是一个真实可用的插件，同时也是「宿主能力协商」的活样本：
 * manifest 里声明了 minApiLevel: 2 与 requires: ['screen:capture']，
 * 所以 1 级客户端（没有屏幕采集能力的旧版本）会在商店里被标注「需更新客户端」，
 * 即使装上了也会在打开时被版本闸拦在提示页——而不是加载到一半炸出 TypeError。
 *
 * 录制链路：枚举采集源 → 用户选一个 → api.capture.getStream 取流（必须在用户手势里调）
 * → MediaRecorder 录 → 停止后写文件。
 */

defineOptions({ name: 'ToolZenScreenRecorder' })

const props = defineProps({
  /** Manifest 配置与用户覆盖配置。 */
  config: { type: Object, default: () => ({}) },
  /** 打开插件时宿主带入的文本。 */
  initialText: { type: String, default: '' },
  /** 本次进入动作。 */
  enterAction: { type: Object, default: null },
  /** 宿主公开插件 API。 */
  api: { type: Object, default: null }
})
// 宿主传入的插件运行参数。

const sources = ref([])
// 枚举到的采集源。
const selectedSourceId = ref('')
// 当前选中的采集源 id。
const loadingSources = ref(false)
// 是否正在枚举采集源。
const recording = ref(false)
// 是否正在录制。
const elapsedSeconds = ref(0)
// 已录制秒数。
const statusText = ref('选择一个屏幕或窗口，然后点「开始录制」。')
// 状态提示。
const errorText = ref('')
// 错误提示。
const lastSavedPath = ref('')
// 最近一次保存的文件路径。
const mediaAccess = ref('unknown')
// 系统级屏幕录制权限状态。

let mediaRecorder = null
// 当前的录制器。
let recordedChunks = []
// 本次录制的分块。
let timerHandle = null
// 计时器句柄。
let activeStream = null
// 当前采集流，停止时要显式关掉轨道。

const withSystemAudio = computed(() => props.config?.withSystemAudio !== false)
// 是否请求系统声音（默认开）。
const frameRate = computed(() => {
  const value = Number(props.config?.frameRate)
  // 配置里的帧率。
  return Number.isFinite(value) && value > 0 ? Math.min(60, Math.floor(value)) : 30
})

/** 秒数格式化为 mm:ss。 */
const elapsedLabel = computed(() => {
  const minutes = Math.floor(elapsedSeconds.value / 60)
  // 分钟部分。
  const seconds = elapsedSeconds.value % 60
  // 秒数部分。
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
})

/** 当前选中的采集源。 */
const selectedSource = computed(() => sources.value.find((item) => item.id === selectedSourceId.value) || null)

/**
 * 读一眼系统级屏幕录制权限，给用户可操作的提示。
 *
 * 系统没授权时取流会失败，但失败原因（NotAllowedError）对用户不够直白，
 * 所以先查一次状态，把「去系统设置里开」这句话提前说出来。
 */
async function refreshMediaAccess() {
  if (!props.api?.systemPreferences?.getMediaAccessStatus) return
  try {
    mediaAccess.value = await props.api.systemPreferences.getMediaAccessStatus('screen')
  } catch {
    // 平台不支持时宿主回 unknown，这里也保持一致。
    mediaAccess.value = 'unknown'
  }
}

/** 枚举可录制的屏幕与窗口。 */
async function loadSources() {
  if (!props.api?.desktopCapturer?.getSources) {
    errorText.value = '当前宿主没有屏幕采集能力（api.desktopCapturer 不可用）。'
    return
  }
  loadingSources.value = true
  errorText.value = ''
  try {
    // thumbnailSize 给 0：列表只需要名字，不要缩略图，枚举快很多。
    const list = await props.api.desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
    sources.value = Array.isArray(list) ? list : []
    if (!selectedSourceId.value && sources.value.length) selectedSourceId.value = sources.value[0].id
    statusText.value = sources.value.length
      ? `找到 ${sources.value.length} 个可录制目标。`
      : '没有找到可录制的屏幕或窗口。'
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  } finally {
    loadingSources.value = false
  }
}

/** 挑选录制用的 MIME 类型（不同平台支持的编码不同）。 */
function pickMimeType() {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ]
  // 候选类型，从好到差。
  for (const type of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

/** 开始录制。必须在用户手势里调用（取流需要 transient user activation）。 */
async function startRecording() {
  if (recording.value) return
  errorText.value = ''
  lastSavedPath.value = ''
  const source = selectedSource.value
  // 当前选中的采集源。
  if (!source) {
    errorText.value = '请先选择一个屏幕或窗口。'
    return
  }
  try {
    // 录制期间别让插件页被会话重置卸载掉，否则录到一半页面没了。
    await props.api?.holdSessionReset?.(true)
    const stream = await props.api.capture.getStream({
      sourceId: source.id,
      kind: source.kind,
      audio: withSystemAudio.value ? { speaker: true } : undefined,
      fps: frameRate.value
    })
    activeStream = stream
    recordedChunks = []
    const mimeType = pickMimeType()
    // 选中的编码类型。
    mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
    mediaRecorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size > 0) recordedChunks.push(event.data)
    })
    mediaRecorder.addEventListener('error', (event) => {
      errorText.value = '录制出错：' + (event?.error?.message || '未知错误')
    })
    mediaRecorder.start(1000)
    recording.value = true
    elapsedSeconds.value = 0
    timerHandle = window.setInterval(() => { elapsedSeconds.value += 1 }, 1000)
    statusText.value = '正在录制…'
  } catch (error) {
    // 取流失败通常是两类：系统没授权（NotAllowedError），或调用不在用户手势里。
    await props.api?.holdSessionReset?.(false)
    const name = error?.name || ''
    // 浏览器抛出的错误名。
    errorText.value = name === 'NotAllowedError'
      ? '系统未授权屏幕录制，请到系统设置的隐私与安全性里开启后重试。'
      : (error instanceof Error ? error.message : String(error))
  }
}

/** 停止录制并保存。 */
async function stopRecording() {
  if (!recording.value || !mediaRecorder) return
  const recorder = mediaRecorder
  // 本次录制器。
  const stopped = new Promise((resolve) => recorder.addEventListener('stop', resolve, { once: true }))
  try {
    recorder.stop()
  } catch {
    // 已经停了就当它停过。
  }
  await stopped
  recording.value = false
  if (timerHandle !== null) {
    window.clearInterval(timerHandle)
    timerHandle = null
  }
  // 显式关掉轨道：不关的话系统那个「正在录制」的指示不会消失。
  for (const track of activeStream?.getTracks?.() || []) track.stop()
  activeStream = null
  await props.api?.holdSessionReset?.(false)

  const blob = new Blob(recordedChunks, { type: recorder.mimeType || 'video/webm' })
  // 录制结果。
  recordedChunks = []
  if (!blob.size) {
    errorText.value = '没有录到任何内容。'
    statusText.value = '录制已停止。'
    return
  }
  await saveBlob(blob)
}

/** 让用户选个位置把录制结果写下去。 */
async function saveBlob(blob) {
  if (!props.api?.showSaveDialog || !props.api?.file?.write) {
    errorText.value = '当前宿主缺少保存文件的能力（file:dialog / file:write）。'
    return
  }
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    // 文件名里的时间戳。
    const target = await props.api.showSaveDialog({
      title: '保存录屏',
      defaultPath: `ToolZen-录屏-${stamp}.webm`,
      filters: [{ name: 'WebM 视频', extensions: ['webm'] }]
    })
    if (!target) {
      statusText.value = '已取消保存，录制内容未落盘。'
      return
    }
    const buffer = new Uint8Array(await blob.arrayBuffer())
    // 待写入的字节。
    // 先登记授权路径：宿主只肯写用户确实交出来的位置。
    await props.api.file.grant([target])
    const result = await props.api.file.write(target, buffer)
    if (result?.ok) {
      lastSavedPath.value = target
      statusText.value = `已保存（${(blob.size / 1024 / 1024).toFixed(1)} MB）。`
    } else {
      errorText.value = result?.message || '写入文件失败。'
    }
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  }
}

/** 取消录制并丢弃。 */
async function cancelRecording() {
  if (!recording.value || !mediaRecorder) return
  const recorder = mediaRecorder
  // 本次录制器。
  const stopped = new Promise((resolve) => recorder.addEventListener('stop', resolve, { once: true }))
  try {
    recorder.stop()
  } catch {
    // 同上。
  }
  await stopped
  recording.value = false
  recordedChunks = []
  if (timerHandle !== null) {
    window.clearInterval(timerHandle)
    timerHandle = null
  }
  for (const track of activeStream?.getTracks?.() || []) track.stop()
  activeStream = null
  await props.api?.holdSessionReset?.(false)
  statusText.value = '已取消，录制内容已丢弃。'
}

onMounted(() => {
  void refreshMediaAccess()
  void loadSources()
  props.api?.onPluginOut?.(() => {
    // 插件被切走时把录制收干净：否则麦克风/屏幕的占用会一直挂着。
    if (recording.value) void cancelRecording()
  })
})

onBeforeUnmount(() => {
  if (timerHandle !== null) window.clearInterval(timerHandle)
  timerHandle = null
  for (const track of activeStream?.getTracks?.() || []) track.stop()
  activeStream = null
})
</script>

<template>
  <div class="recorder">
    <header class="recorder-head">
      <h2>屏幕录制</h2>
      <p class="recorder-sub">
        选择一个屏幕或窗口开始录制<template v-if="withSystemAudio">（含系统声音）</template>。
      </p>
    </header>

    <p v-if="mediaAccess === 'denied' || mediaAccess === 'restricted'" class="recorder-alert">
      系统未授权屏幕录制，请到系统设置的「隐私与安全性」里开启后重试。
    </p>
    <p v-else-if="mediaAccess === 'not-determined'" class="recorder-alert">
      首次录制时系统会弹出授权请求，请允许。
    </p>

    <section class="recorder-panel">
      <div class="recorder-row">
        <label class="recorder-label" for="recorder-source">录制目标</label>
        <div class="recorder-control">
          <select id="recorder-source" v-model="selectedSourceId" :disabled="recording || loadingSources">
            <option v-if="!sources.length" value="">（没有可录制目标）</option>
            <option v-for="source in sources" :key="source.id" :value="source.id">
              {{ source.kind === 'screen' ? '屏幕' : '窗口' }} · {{ source.name }}
            </option>
          </select>
          <button type="button" class="recorder-ghost" :disabled="recording || loadingSources" @click="loadSources">
            {{ loadingSources ? '枚举中…' : '刷新列表' }}
          </button>
        </div>
      </div>
    </section>

    <section class="recorder-actions">
      <button v-if="!recording" type="button" class="recorder-primary" :disabled="!selectedSourceId" @click="startRecording">
        开始录制
      </button>
      <template v-else>
        <span class="recorder-timer"><i class="recorder-dot"></i>{{ elapsedLabel }}</span>
        <button type="button" class="recorder-primary" @click="stopRecording">停止并保存</button>
        <button type="button" class="recorder-ghost" @click="cancelRecording">取消</button>
      </template>
    </section>

    <p class="recorder-status">{{ statusText }}</p>
    <p v-if="errorText" class="recorder-error">{{ errorText }}</p>
    <p v-if="lastSavedPath" class="recorder-saved">已保存到：<code>{{ lastSavedPath }}</code></p>
  </div>
</template>

<style>
.recorder {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 22px;
  color: var(--plugin-text, #1c1c1e);
  font-size: 13px;
}

.recorder-head h2 {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 600;
}

.recorder-sub {
  margin: 0;
  color: var(--plugin-muted, #6b7280);
  font-size: 12px;
}

.recorder-alert {
  margin: 0;
  padding: 10px 12px;
  color: #8a5300;
  font-size: 12px;
  line-height: 1.6;
  background: rgba(255, 159, 10, 0.12);
  border: 1px solid rgba(255, 159, 10, 0.32);
  border-radius: 10px;
}

.recorder-panel {
  padding: 14px 16px;
  background: var(--plugin-editor, #fff);
  border: 1px solid var(--plugin-line, #e5e7eb);
  border-radius: 12px;
}

.recorder-row {
  display: flex;
  gap: 12px;
  align-items: center;
}

.recorder-label {
  flex: 0 0 auto;
  color: var(--plugin-muted, #6b7280);
}

.recorder-control {
  display: flex;
  flex: 1 1 auto;
  gap: 8px;
  min-width: 0;
}

.recorder-control select {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  color: inherit;
  font-family: inherit;
  font-size: 12px;
  background: var(--plugin-control, #f3f4f6);
  border: 1px solid var(--plugin-line, #e5e7eb);
  border-radius: 8px;
}

.recorder-actions {
  display: flex;
  gap: 10px;
  align-items: center;
}

.recorder-primary {
  height: 34px;
  padding: 0 18px;
  color: #fff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  background: var(--plugin-primary, #0a84ff);
  border: none;
  border-radius: 999px;
  cursor: pointer;
}

.recorder-primary:disabled {
  opacity: 0.5;
  cursor: default;
}

.recorder-ghost {
  height: 32px;
  padding: 0 14px;
  color: inherit;
  font-family: inherit;
  font-size: 12px;
  background: transparent;
  border: 1px solid var(--plugin-line, #e5e7eb);
  border-radius: 999px;
  cursor: pointer;
}

.recorder-ghost:disabled {
  opacity: 0.5;
  cursor: default;
}

.recorder-timer {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  font-weight: 600;
}

.recorder-dot {
  width: 8px;
  height: 8px;
  background: #ff3b30;
  border-radius: 50%;
  animation: recorder-pulse 1.2s ease-in-out infinite;
}

@keyframes recorder-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}

.recorder-status {
  margin: 0;
  color: var(--plugin-muted, #6b7280);
  font-size: 12px;
}

.recorder-error {
  margin: 0;
  color: #d70015;
  font-size: 12px;
  line-height: 1.6;
}

.recorder-saved {
  margin: 0;
  font-size: 12px;
  word-break: break-all;
}

.recorder-saved code {
  font-size: 11px;
}
</style>
