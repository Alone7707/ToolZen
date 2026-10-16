<script setup lang="ts">
// @ts-nocheck —— 与插件其它组件一致：实现随插件一起搬来，只要求能被解析与引用。
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { state, goChat, videoModels, refreshPlatformUsage } from '../core/store'
import { loadValue, saveValue } from '../core/storage'
import { toast } from '../core/toast'
import ModelSelect from './ModelSelect.vue'

/**
 * 生视频面板。
 *
 * 与生图最大的不同是**异步**：提交之后要等几十秒到几分钟，中间只能轮询。
 * 所以这里的交互是「提交 → 进度条 → 出片」，而不是生图那种「点一下等一会儿就出图」。
 *
 * 成品视频**不落本地、也不给上游直链**：服务端代理转发（见 server/src/ai-video.ts），
 * 客户端拿到的是本服务器的一条带签名地址。历史里因此只存 videoId 与提示词——
 * 点开旧记录时重新轮询一次，服务端会现签一条新地址，比存一条会过期的链接稳。
 */

defineOptions({ name: 'VideoPanel' })

const HISTORY_KEY = 'chat_video_history_v1'
const MAX_HISTORY = 20

/** 参考图上限。与上游的免费额度一致：超过 5 张就开始按张计费了。 */
const MAX_REFERENCE_IMAGES = 5
/** 参考音频上限（上游 Flash 规则）。 */
const MAX_REFERENCE_AUDIOS = 3

/** 可选的时长与画幅，与上游支持的取值一一对应。 */
const SECONDS_OPTIONS = [4, 5, 6, 8, 10, 12]
const ASPECT_RATIO_OPTIONS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']

/** 生成模式。三种模式能带的素材不一样，切换时要把不相关的素材清掉。 */
const MODE_OPTIONS = [
  { value: 'text', label: '文生视频', hint: '只写描述，不用素材' },
  { value: 'keyframe', label: '首尾帧', hint: '给一张首帧或尾帧，让它动起来' },
  { value: 'reference', label: '参考素材', hint: `最多 ${MAX_REFERENCE_IMAGES} 张参考图` }
]

/** 后台标成生视频的那些模型。 */
const models = computed(() => videoModels())

const selectedId = ref('')
// 当前选中的生视频模型。
const current = computed(() => models.value.find((item) => item.id === selectedId.value) || models.value[0] || null)

// 选中项要跟着列表走：列表换了（后台改了配置）就要落到还在的那一项上，
// 否则下拉显示的是第一项、实际发出去的却是一个已经不存在的 id。
watch(
  models,
  (list) => {
    if (!list.some((item) => item.id === selectedId.value)) selectedId.value = list.length ? list[0].id : ''
  },
  { immediate: true }
)

const prompt = ref('')
const mode = ref('text')
const seconds = ref(5)
const aspectRatio = ref('16:9')

/** 首尾帧的公开地址（上传后由服务端给）。 */
const firstFrame = ref('')
const lastFrame = ref('')
/** 参考图与参考音频的公开地址。 */
const referenceImages = ref([])
const referenceAudios = ref([])
/** 正在上传哪一类素材，用来给按钮转圈。 */
const uploadingSlot = ref('')

const running = ref(false)
// 是否正在跑一轮（提交 + 轮询）。
const progress = ref(0)
const phase = ref('')
// 当前阶段的文案。
const error = ref('')
const resultUrl = ref('')
// 成品视频的代理地址。
const resultPrompt = ref('')
// 成品对应的提示词，给「另存为」起文件名用。
const history = ref([])
// 历史记录，最新在前。只存 videoId 与提示词（见文件头说明）。
const historyBusyId = ref('')

/** 轮询定时器。 */
let pollTimer = null
/** 当前这一轮是否已被取消（组件卸载或用户点了取消）。 */
let cancelled = false

/** 平台不可用时的原因；可用时为空串。 */
const unavailable = computed(() => (state.platform.enabled ? '' : state.platform.reason || '平台服务暂不可用'))

/** 当前选中模型今天的额度。 */
const quota = computed(() => (current.value ? models.value.find((item) => item.id === current.value.id) || null : null))

/** 当前模型今天是否已经用完。 */
const exhausted = computed(() => {
  const stat = quota.value
  if (!stat || stat.unlimited) return false
  return stat.dailyFreeLimit >= 0 && stat.remaining <= 0
})

/** 额度角标文案。 */
const quotaText = computed(() => {
  const stat = quota.value
  if (!stat) return ''
  if (stat.unlimited) return '不限量'
  return `剩余 ${stat.remaining}/${stat.dailyFreeLimit}`
})

/** 角标的悬停说明。 */
const quotaTitle = computed(() => {
  const stat = quota.value
  if (!stat) return ''
  const name = stat.label || stat.id
  if (stat.unlimited) return `「${name}」不限量`
  return `「${name}」今日剩余 ${stat.remaining} / ${stat.dailyFreeLimit} 次，零点重置。额度按模型单独计算。`
})

/** 下拉里每一项右侧那截剩余次数。 */
const modelGroups = computed(() => [
  {
    label: '',
    options: models.value.map((item) => {
      const name = item.label || item.id
      if (item.unlimited || item.dailyFreeLimit < 0) {
        return { value: item.id, label: name, note: '无限量', noteTone: 'free', title: `「${name}」不限量` }
      }
      return {
        value: item.id,
        label: name,
        note: `剩 ${item.remaining}/${item.dailyFreeLimit}`,
        noteTone: item.remaining <= 0 ? 'danger' : 'muted',
        title: `「${name}」今日剩余 ${item.remaining} / ${item.dailyFreeLimit} 次，零点重置。`
      }
    })
  }
])

/** 当前模式下要展示哪些素材槽。 */
const showKeyframes = computed(() => mode.value === 'keyframe')
const showReferences = computed(() => mode.value === 'reference')

/** 参考图还能再加几张。 */
const imageSlotsLeft = computed(() => Math.max(0, MAX_REFERENCE_IMAGES - referenceImages.value.length))
/** 参考音频还能再加几段。 */
const audioSlotsLeft = computed(() => Math.max(0, MAX_REFERENCE_AUDIOS - referenceAudios.value.length))

/** 从插件存储里读历史。 */
function loadHistory() {
  try {
    const raw = loadValue(HISTORY_KEY, [])
    history.value = Array.isArray(raw) ? raw : []
  } catch {
    history.value = []
  }
}

/** 写回历史，顺带裁掉超出上限的旧记录。 */
function persistHistory() {
  try {
    saveValue(HISTORY_KEY, history.value.slice(0, MAX_HISTORY))
  } catch {
    /* 存不下就算了，本轮的结果还在屏幕上 */
  }
}

/** 把本地文件读成 data URL。 */
function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * 上传一张素材，换回上游能公开取到的地址。
 *
 * 上游要求「媒体 URL 可由 Agnes AI 服务公开访问」，data URL 不行，所以必须先传到服务端
 * 托管一次（见 ai-video.ts 的 video-media 路由）。
 */
async function uploadImage(file) {
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.uploadAiVideoMedia !== 'function') {
    throw new Error('宿主还没提供素材上传接口，重启客户端后再试')
  }
  const dataUrl = await readAsDataUrl(file)
  // 本地文件的 data URL。
  const uploaded = await api.uploadAiVideoMedia({ dataUrl })
  const url = String((uploaded && uploaded.url) || '')
  // 服务端给的公开地址。
  if (!url) throw new Error('上传素材失败')
  return url
}

/** 往某个槽位里塞素材。slot 取值：first / last / image / audio。 */
async function pickMedia(slot, event) {
  const input = event.target
  // 触发本次选择的输入框。
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return

  const isImage = slot !== 'audio'
  // 本次是不是图片素材。
  const picked = isImage ? [files[0]] : files.slice(0, audioSlotsLeft.value)
  if (!isImage && !picked.length) {
    toast('参考音频已经到上限')
    return
  }

  uploadingSlot.value = slot
  error.value = ''
  try {
    for (const file of picked) {
      const url = await uploadImage(file)
      if (slot === 'first') firstFrame.value = url
      else if (slot === 'last') lastFrame.value = url
      else if (slot === 'image') referenceImages.value = [...referenceImages.value, url]
      else referenceAudios.value = [...referenceAudios.value, url]
    }
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '上传素材失败'
  } finally {
    uploadingSlot.value = ''
  }
}

/** 清掉一个槽位。 */
function clearSlot(slot, index = -1) {
  if (slot === 'first') firstFrame.value = ''
  else if (slot === 'last') lastFrame.value = ''
  else if (slot === 'image') referenceImages.value = referenceImages.value.filter((_, at) => at !== index)
  else if (slot === 'audio') referenceAudios.value = referenceAudios.value.filter((_, at) => at !== index)
}

// 切模式时把不属于该模式的素材清掉：留着它们下一次提交会被上游以「这个模式下不许带某某」拒掉，
// 而用户看到的只是「生成失败」，还得自己去猜是哪个字段惹的。
watch(mode, (next) => {
  if (next !== 'keyframe') {
    firstFrame.value = ''
    lastFrame.value = ''
  }
  if (next !== 'reference') {
    referenceImages.value = []
    referenceAudios.value = []
  }
})

/** 停掉轮询。 */
function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
}

/** 提交一轮生成。 */
async function generate() {
  const model = current.value
  const text = prompt.value.trim()
  if (!model) {
    toast('后台还没有把任何模型标成生视频模型')
    return
  }
  if (!text) {
    toast('请先写提示词')
    return
  }
  if (exhausted.value) {
    toast(`「${model.label || model.id}」今日次数已用完，换个模型试试`)
    return
  }
  if (mode.value === 'keyframe' && !firstFrame.value && !lastFrame.value) {
    toast('首尾帧模式至少要给一张图')
    return
  }
  if (mode.value === 'reference' && !referenceImages.value.length && !referenceAudios.value.length) {
    toast('参考模式至少要给一张参考图或一段音频')
    return
  }
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.createAiVideo !== 'function') {
    // 与生图同一条提示：宿主能力在启动时注入，热更新换不掉它。
    toast('宿主还没提供生视频接口，重启客户端后再试')
    return
  }

  stopPolling()
  cancelled = false
  running.value = true
  error.value = ''
  resultUrl.value = ''
  progress.value = 0
  phase.value = '正在提交任务…'

  try {
    const payload = {
      model: model.id,
      prompt: text,
      mode: mode.value,
      seconds: seconds.value,
      aspectRatio: aspectRatio.value
    }
    // 提交给服务端的参数。
    //
    // 数组必须**展开成普通数组**再放进载荷：`referenceImages.value` 是 Vue 的响应式代理，
    // 而 IPC 走的是结构化克隆，代理过不去——会被序列化成一句
    // 「An object could not be cloned.」抛回来，用户看到的就是这个英文报错。
    // 字符串字段（firstFrame 那些）没这个问题：读 .value 拿到的就是原始值。
    if (mode.value === 'keyframe') {
      if (firstFrame.value) payload.firstFrame = firstFrame.value
      if (lastFrame.value) payload.lastFrame = lastFrame.value
    }
    if (mode.value === 'reference') {
      if (referenceImages.value.length) payload.images = [...referenceImages.value]
      if (referenceAudios.value.length) payload.audios = [...referenceAudios.value]
    }

    const created = await api.createAiVideo(payload)
    const videoId = String((created && created.videoId) || '')
    // 服务端给的任务标识。
    if (!videoId) throw new Error('服务端没有返回任务标识')

    phase.value = '已排队，正在生成…'
    await pollUntilDone(videoId, model.id, text)
  } catch (caught) {
    if (!cancelled) error.value = caught instanceof Error ? caught.message : '生成失败'
  } finally {
    if (!cancelled) {
      running.value = false
      phase.value = ''
    }
  }
}

/**
 * 轮询到出结果为止。
 *
 * 用递归 setTimeout 而不是 setInterval：一轮的往返本身要时间，固定间隔会在慢响应时
 * 把请求堆在一起，而这里的间隔本来就是「上一次问完再等 1.5 秒」的意思。
 */
async function pollUntilDone(videoId, model, text) {
  const api = state.api
  // 宿主桥。
  for (;;) {
    if (cancelled) return
    const view = await api.pollAiVideo({ videoId, model })
    // 服务端给的任务视图。
    if (cancelled) return

    if (view && view.status === 'failed') throw new Error(view.error || '生成失败')
    progress.value = Number(view && view.progress) || 0
    phase.value = view && view.status === 'pending' ? '已排队，正在生成…' : `正在生成… ${progress.value}%`

    if (view && view.status === 'completed') {
      const url = String(view.contentUrl || '')
      // 成品视频的代理地址。
      if (!url) throw new Error('视频已生成，但预览模式不提供播放地址')
      resultUrl.value = url
      resultPrompt.value = text
      history.value = [{ id: videoId, prompt: text, model: model, createdAt: Date.now() }, ...history.value.filter((item) => item.id !== videoId)]
      persistHistory()
      // 生成同样占一次每日额度，顺手把数字刷新。
      void refreshPlatformUsage()
      return
    }

    await new Promise((resolve) => {
      pollTimer = setTimeout(resolve, 1500)
    })
  }
}

/** 打开一条历史：重新轮询一次，拿一条新签的播放地址。 */
async function openHistory(item) {
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.pollAiVideo !== 'function') return
  historyBusyId.value = item.id
  error.value = ''
  try {
    const view = await api.pollAiVideo({ videoId: item.id, model: item.modelId || item.model })
    const url = String((view && view.contentUrl) || '')
    // 服务端现签的地址。
    if (!url) throw new Error('这条记录已经取不到视频了（上游通常只保留一段时间）')
    resultUrl.value = url
    resultPrompt.value = item.prompt
    progress.value = 100
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '取视频失败'
  } finally {
    historyBusyId.value = ''
  }
}

/** 把成品视频另存到本地。 */
async function saveVideo() {
  const api = state.api
  // 宿主桥。
  if (!resultUrl.value || !api || typeof api.saveAiVideo !== 'function') return
  try {
    const saved = await api.saveAiVideo({
      contentUrl: resultUrl.value,
      suggestedName: `ai-video-${Date.now()}.mp4`
    })
    if (saved) toast('已保存')
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '保存失败'
  }
}

/** 复制成品视频的地址。 */
async function copyVideoUrl() {
  if (!resultUrl.value) return
  try {
    await navigator.clipboard.writeText(resultUrl.value)
    toast('已复制视频地址')
  } catch {
    toast('复制失败')
  }
}

/** 清空历史。 */
function clearHistory() {
  history.value = []
  persistHistory()
}

/** 时间戳转本地短文本。 */
function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  // 解析后的时间。
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

loadHistory()

onBeforeUnmount(() => {
  cancelled = true
  stopPolling()
})
</script>

<template>
  <div class="plugin-video">
    <header class="plugin-video__head">
      <button class="plugin-video__back" title="返回对话" @click="goChat">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H5" />
          <path d="m12 19-7-7 7-7" />
        </svg>
      </button>
      <h1 class="plugin-video__title">生视频</h1>
      <span v-if="quotaText" class="plugin-video__quota" :title="quotaTitle">{{ quotaText }}</span>
    </header>

    <!-- 面板里唯一会滚的地方 -->
    <div class="plugin-video__content">
      <p v-if="unavailable" class="plugin-hint plugin-video__note">{{ unavailable }}</p>
      <p v-else-if="!models.length" class="plugin-hint plugin-video__note">
        后台还没有把任何模型标成生视频模型。在「AI 服务」页里把模型的用途改成「生视频」即可。
      </p>

      <template v-else>
        <div class="plugin-video__form">
          <div class="plugin-video__field">
            <label class="plugin-video__label">生成模型</label>
            <ModelSelect
              v-model="selectedId"
              class="plugin-video__model"
              :groups="modelGroups"
              :disabled="running"
              placeholder="选择模型…"
              hint="生视频模型"
              dot
            />
          </div>

          <div class="plugin-video__row">
            <div class="plugin-video__field">
              <label class="plugin-video__label">生成方式</label>
              <div class="plugin-video__modes">
                <button
                  v-for="option in MODE_OPTIONS"
                  :key="option.value"
                  class="plugin-video__mode"
                  :class="{ 'is-active': mode === option.value }"
                  :disabled="running"
                  :title="option.hint"
                  @click="mode = option.value"
                >
                  {{ option.label }}
                </button>
              </div>
            </div>

            <div class="plugin-video__field plugin-video__field--narrow">
              <label class="plugin-video__label">时长</label>
              <select v-model.number="seconds" class="plugin-video__select" :disabled="running">
                <option v-for="value in SECONDS_OPTIONS" :key="value" :value="value">{{ value }} 秒</option>
              </select>
            </div>

            <div class="plugin-video__field plugin-video__field--narrow">
              <label class="plugin-video__label">画幅</label>
              <select v-model="aspectRatio" class="plugin-video__select" :disabled="running">
                <option v-for="value in ASPECT_RATIO_OPTIONS" :key="value" :value="value">{{ value }}</option>
              </select>
            </div>
          </div>

          <!-- 首尾帧：各一张图，上传后由服务端托管成上游能取到的地址 -->
          <div v-if="showKeyframes" class="plugin-video__media">
            <div class="plugin-video__slot" :class="{ 'is-filled': firstFrame }">
              <span class="plugin-video__slot-label">首帧</span>
              <img v-if="firstFrame" :src="firstFrame" alt="首帧" class="plugin-video__thumb" />
              <span v-else class="plugin-video__slot-empty">未选择</span>
              <div class="plugin-video__slot-actions">
                <label class="plugin-video__slot-btn">
                  {{ uploadingSlot === 'first' ? '上传中…' : firstFrame ? '换一张' : '选择' }}
                  <input type="file" accept="image/png,image/jpeg,image/webp" hidden :disabled="running" @change="pickMedia('first', $event)" />
                </label>
                <button v-if="firstFrame" class="plugin-video__slot-btn" :disabled="running" @click="clearSlot('first')">清除</button>
              </div>
            </div>

            <div class="plugin-video__slot" :class="{ 'is-filled': lastFrame }">
              <span class="plugin-video__slot-label">尾帧</span>
              <img v-if="lastFrame" :src="lastFrame" alt="尾帧" class="plugin-video__thumb" />
              <span v-else class="plugin-video__slot-empty">未选择（可只给首帧）</span>
              <div class="plugin-video__slot-actions">
                <label class="plugin-video__slot-btn">
                  {{ uploadingSlot === 'last' ? '上传中…' : lastFrame ? '换一张' : '选择' }}
                  <input type="file" accept="image/png,image/jpeg,image/webp" hidden :disabled="running" @change="pickMedia('last', $event)" />
                </label>
                <button v-if="lastFrame" class="plugin-video__slot-btn" :disabled="running" @click="clearSlot('last')">清除</button>
              </div>
            </div>
          </div>

          <!-- 参考图：最多 5 张（与上游的免费额度一致） -->
          <div v-if="showReferences" class="plugin-video__refs">
            <div class="plugin-video__refs-head">
              <span class="plugin-video__label">参考图片</span>
              <span class="plugin-video__refs-count">{{ referenceImages.length }}/{{ MAX_REFERENCE_IMAGES }}</span>
            </div>
            <div class="plugin-video__refs-grid">
              <div v-for="(url, index) in referenceImages" :key="url" class="plugin-video__ref">
                <img :src="url" :alt="`参考图 ${index + 1}`" class="plugin-video__thumb" />
                <button class="plugin-video__ref-remove" title="移除" :disabled="running" @click="clearSlot('image', index)">✕</button>
              </div>
              <label v-if="imageSlotsLeft > 0" class="plugin-video__ref-add" :class="{ 'is-busy': uploadingSlot === 'image' }">
                {{ uploadingSlot === 'image' ? '上传中…' : '+ 添加' }}
                <input type="file" accept="image/png,image/jpeg,image/webp" hidden :disabled="running" @change="pickMedia('image', $event)" />
              </label>
            </div>
            <p class="plugin-video__tip">最多 {{ MAX_REFERENCE_IMAGES }} 张；这一档是上游的免费额度，超了要按张另计费，所以卡在这里。</p>
          </div>

          <div class="plugin-video__compose">
            <textarea
              v-model="prompt"
              class="plugin-video__prompt plugin-scroll"
              rows="3"
              placeholder="描述你想要的画面与运镜，越具体越好……"
              :disabled="running"
            />
            <div class="plugin-video__compose-bar">
              <span class="plugin-video__tip">写清主体、动作、镜头运动与氛围，效果会更准</span>
              <button class="plugin-video__submit" :disabled="running || !prompt.trim()" @click="generate">
                {{ running ? '生成中…' : '生成视频' }}
              </button>
            </div>
          </div>

          <p v-if="error" class="plugin-video__error">{{ error }}</p>
        </div>

        <!-- 进度：视频要等几十秒到几分钟，没有进度条用户不知道还在不在跑 -->
        <section v-if="running" class="plugin-video__progress">
          <div class="plugin-video__progress-bar">
            <span class="plugin-video__progress-fill" :style="{ width: `${Math.max(4, progress)}%` }"></span>
          </div>
          <span class="plugin-video__progress-text">{{ phase }}</span>
        </section>

        <section v-if="resultUrl" class="plugin-video__result">
          <video class="plugin-video__player" :src="resultUrl" controls playsinline preload="metadata"></video>
          <div class="plugin-video__result-actions">
            <button class="plugin-video__btn" @click="saveVideo">另存为</button>
            <button class="plugin-video__btn" @click="copyVideoUrl">复制地址</button>
          </div>
        </section>

        <section v-if="history.length" class="plugin-video__history">
          <div class="plugin-video__history-head">
            <h2 class="plugin-video__history-title">历史记录</h2>
            <span class="plugin-video__count">{{ history.length }}</span>
            <button class="plugin-video__clear" @click="clearHistory">清空</button>
          </div>
          <ul class="plugin-video__list plugin-scroll">
            <li v-for="item in history" :key="item.id" class="plugin-video__item">
              <button class="plugin-video__item-main" :disabled="historyBusyId === item.id" @click="openHistory(item)">
                <span class="plugin-video__item-prompt">{{ item.prompt }}</span>
                <span class="plugin-video__item-meta">{{ formatTime(item.createdAt) }}</span>
              </button>
              <span v-if="historyBusyId === item.id" class="plugin-video__item-busy">读取中…</span>
            </li>
          </ul>
          <p class="plugin-video__tip">成品存在上游，通常只保留一段时间；点旧记录会重新取一次地址，取不到就是上游已经清了。</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.plugin-video {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  height: 100%;
  padding: 8px 18px 18px;
}

.plugin-video__head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
}

.plugin-video__back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  color: var(--plugin-muted);
  background: transparent;
  border: 1px solid var(--plugin-line);
  border-radius: 8px;
  cursor: pointer;
}

.plugin-video__back svg {
  width: 15px;
  height: 15px;
}

.plugin-video__back:hover {
  color: var(--plugin-text);
  border-color: var(--plugin-line-strong);
}

.plugin-video__title {
  flex: 1;
  margin: 0;
  color: var(--plugin-text);
  font-size: 14px;
  font-weight: 600;
}

.plugin-video__quota {
  flex: none;
  padding: 3px 10px;
  color: var(--plugin-muted);
  font-size: 11px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 999px;
  white-space: nowrap;
}

.plugin-video__content {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  flex: 1 1 auto;
  overflow-y: auto;
}

.plugin-video__note {
  color: var(--plugin-muted);
  font-size: 12px;
}

.plugin-video__form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.plugin-video__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.plugin-video__field--narrow {
  flex: 0 0 108px;
}

.plugin-video__row {
  display: flex;
  gap: 12px;
  align-items: flex-end;
}

.plugin-video__label {
  color: var(--plugin-muted);
  font-size: 11px;
  font-weight: 600;
}

.plugin-video__modes {
  display: flex;
  gap: 6px;
}

.plugin-video__mode {
  padding: 6px 12px;
  color: var(--plugin-muted);
  font-family: inherit;
  font-size: 12px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 8px;
  cursor: pointer;
}

.plugin-video__mode.is-active {
  color: var(--plugin-primary-text);
  background: var(--plugin-primary);
  border-color: var(--plugin-primary);
}

.plugin-video__select {
  height: 32px;
  padding: 0 8px;
  color: var(--plugin-text);
  font-family: inherit;
  font-size: 12px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 8px;
  outline: none;
}

.plugin-video__media {
  display: flex;
  gap: 12px;
}

.plugin-video__slot {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 10px;
  background: var(--plugin-editor);
  border: 1px dashed var(--plugin-line-strong);
  border-radius: 12px;
}

.plugin-video__slot.is-filled {
  border-style: solid;
}

.plugin-video__slot-label {
  color: var(--plugin-muted);
  font-size: 11px;
  font-weight: 600;
}

.plugin-video__slot-empty {
  color: var(--plugin-faint);
  font-size: 11px;
}

.plugin-video__thumb {
  width: 100%;
  max-height: 120px;
  object-fit: contain;
  background: var(--plugin-control);
  border-radius: 8px;
}

.plugin-video__slot-actions {
  display: flex;
  gap: 6px;
}

.plugin-video__slot-btn {
  padding: 4px 10px;
  color: var(--plugin-muted);
  font-family: inherit;
  font-size: 11px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 7px;
  cursor: pointer;
}

.plugin-video__slot-btn:hover {
  color: var(--plugin-primary);
  border-color: color-mix(in srgb, var(--plugin-primary) 45%, transparent);
}

.plugin-video__refs {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.plugin-video__refs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.plugin-video__refs-count {
  color: var(--plugin-faint);
  font-family: "SFMono-Regular", Consolas, "Cascadia Code", monospace;
  font-size: 11px;
}

.plugin-video__refs-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.plugin-video__ref {
  position: relative;
  width: 88px;
  height: 66px;
}

.plugin-video__ref .plugin-video__thumb {
  width: 100%;
  height: 100%;
  max-height: none;
  object-fit: cover;
}

.plugin-video__ref-remove {
  position: absolute;
  top: -6px;
  right: -6px;
  width: 18px;
  height: 18px;
  color: var(--plugin-primary-text);
  font-size: 10px;
  line-height: 1;
  background: rgba(0, 0, 0, 0.62);
  border: 0;
  border-radius: 50%;
  cursor: pointer;
}

.plugin-video__ref-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 88px;
  height: 66px;
  color: var(--plugin-muted);
  font-size: 12px;
  background: var(--plugin-control);
  border: 1px dashed var(--plugin-line-strong);
  border-radius: 10px;
  cursor: pointer;
}

.plugin-video__ref-add.is-busy {
  opacity: 0.6;
}

.plugin-video__compose {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 10px;
  background: var(--plugin-editor);
  border: 1px solid var(--plugin-line);
  border-radius: 14px;
}

.plugin-video__prompt {
  width: 100%;
  min-height: 64px;
  color: var(--plugin-text);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.7;
  resize: vertical;
  background: transparent;
  border: 0;
  outline: none;
}

.plugin-video__prompt::placeholder {
  color: var(--plugin-faint);
}

.plugin-video__compose-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.plugin-video__tip {
  color: var(--plugin-faint);
  font-size: 11px;
  line-height: 1.5;
}

.plugin-video__submit {
  flex: none;
  height: 32px;
  padding: 0 16px;
  color: var(--plugin-primary-text);
  font-family: inherit;
  font-size: 12px;
  background: var(--plugin-primary);
  border: 1px solid color-mix(in srgb, var(--plugin-primary) 88%, #000000);
  border-radius: 999px;
  cursor: pointer;
}

.plugin-video__submit:disabled {
  cursor: default;
  opacity: 0.45;
}

.plugin-video__error {
  margin: 0;
  color: #ff453a;
  font-size: 12px;
  line-height: 1.6;
}

.plugin-video__progress {
  display: flex;
  align-items: center;
  gap: 10px;
}

.plugin-video__progress-bar {
  flex: 1 1 auto;
  height: 6px;
  overflow: hidden;
  background: var(--plugin-control);
  border-radius: 999px;
}

.plugin-video__progress-fill {
  display: block;
  height: 100%;
  background: var(--plugin-primary);
  border-radius: 999px;
  transition: width 240ms ease;
}

.plugin-video__progress-text {
  flex: none;
  color: var(--plugin-muted);
  font-size: 11.5px;
  white-space: nowrap;
}

.plugin-video__result {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.plugin-video__player {
  width: 100%;
  max-height: 420px;
  background: #000;
  border-radius: 14px;
}

.plugin-video__result-actions {
  display: flex;
  gap: 8px;
}

.plugin-video__btn {
  height: 30px;
  padding: 0 12px;
  color: var(--plugin-text);
  font-family: inherit;
  font-size: 12px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 8px;
  cursor: pointer;
}

.plugin-video__btn:hover {
  border-color: var(--plugin-line-strong);
}

.plugin-video__history {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.plugin-video__history-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.plugin-video__history-title {
  margin: 0;
  color: var(--plugin-text);
  font-size: 12.5px;
  font-weight: 600;
}

.plugin-video__count {
  color: var(--plugin-faint);
  font-size: 11px;
}

.plugin-video__clear {
  margin-left: auto;
  padding: 3px 10px;
  color: var(--plugin-muted);
  font-family: inherit;
  font-size: 11px;
  background: transparent;
  border: 1px solid var(--plugin-line);
  border-radius: 7px;
  cursor: pointer;
}

.plugin-video__list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.plugin-video__item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.plugin-video__item-main {
  display: flex;
  flex: 1;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  padding: 7px 10px;
  text-align: left;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 8px;
  cursor: pointer;
}

.plugin-video__item-main:hover:not(:disabled) {
  border-color: var(--plugin-line-strong);
}

.plugin-video__item-prompt {
  overflow: hidden;
  flex: 1 1 auto;
  color: var(--plugin-text);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-video__item-meta {
  flex: none;
  color: var(--plugin-faint);
  font-size: 11px;
}

.plugin-video__item-busy {
  flex: none;
  color: var(--plugin-muted);
  font-size: 11px;
}
</style>
