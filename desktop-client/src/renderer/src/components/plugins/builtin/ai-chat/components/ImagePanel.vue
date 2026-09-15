<script setup lang="ts">
// @ts-nocheck —— 与插件其它组件一致：实现随插件一起搬来，只要求能被解析与引用。
import { computed, ref, watch } from 'vue'
import { state, goChat, imageModels, refreshPlatformUsage } from '../core/store'
import { loadValue, saveValue } from '../core/storage'
import { toast } from '../core/toast'
import ModelSelect from './ModelSelect.vue'

/**
 * 生图面板。
 *
 * 独立于对话：生图是一次性请求（上游算完才回），结果也不进会话历史——图片是几 MB 的
 * base64，塞进插件的本地存储（localStorage 语义，只有几 MB 额度）两张就满了。
 *
 * 所以历史这么存：主进程把图落成文件，这里只记路径与提示词，一条几十字节。
 * 删历史不会删文件（那要再开一个 IPC，而磁盘比 localStorage 宽裕得多），
 * 真要清就手动删 userData 下的 ai-images 目录。
 */

defineOptions({ name: 'ImagePanel' })

const HISTORY_KEY = 'chat_image_history_v1'
const MAX_HISTORY = 40

/**
 * 把生成的图缩成小图。
 *
 * 历史里只存它：原图是几 MB 的 base64，localStorage 几张就撑满；缩略图 256px 的 JPEG
 * 两三万字节，四十条也就一兆出头。原图另有文件留着，点开看大图时由主进程读回来。
 */
function makeThumb(dataUrl) {
  return new Promise((resolve) => {
    const image = new Image()
    // 用来量尺寸的临时图。
    image.onload = () => {
      const width = image.width || 1
      // 原图宽。
      const height = image.height || 1
      // 原图高。
      const scale = Math.min(1, 256 / Math.max(width, height))
      // 缩放比例。
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      const context = canvas.getContext('2d')
      // 绘制上下文。
      if (!context) {
        resolve('')
        return
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/jpeg', 0.72))
    }
    image.onerror = () => resolve('')
    image.src = dataUrl
  })
}

/** 后台标成生图的那些模型。 */
const models = computed(() => imageModels())

const selectedId = ref('')
// 当前选中的生图模型。
const current = computed(() => models.value.find((item) => item.id === selectedId.value) || models.value[0] || null)

// 选中项要跟着列表走：v-model 绑在空串上时，下拉会「显示」第一项而实际值是空的，
// 用户看到的是 A、发出去的是空——这里一拿到列表就把它落到第一项上。
watch(
  models,
  (list) => {
    if (!list.some((item) => item.id === selectedId.value)) selectedId.value = list.length ? list[0].id : ''
  },
  { immediate: true }
)

const prompt = ref('')
const generating = ref(false)
const error = ref('')
const results = ref([])
// 本次生成的结果；dataUrl 用于立即显示，fileUrl 用于存历史。
const history = ref([])
// 历史记录，最新在前。
const preview = ref(null)
// 正在放大看的那一张。

/** 平台不可用时的原因；可用时为空串。 */
const unavailable = computed(() => (state.platform.enabled ? '' : state.platform.reason || '平台服务暂不可用'))

// 额度是按模型算的：换个模型就是另一份次数，所以下面这几个都跟着 current 走，
// 不存在一个「生图总额度」。
/** 当前选中模型今天的额度；模型对不上就是 null。 */
const quota = computed(() => (current.value ? models.value.find((item) => item.id === current.value.id) || null : null))

/** 当前模型今天是否已经用完。 */
const exhausted = computed(() => {
  const stat = quota.value
  if (!stat || stat.unlimited) return false
  return stat.dailyFreeLimit >= 0 && stat.remaining <= 0
})

/** 额度角标文案；模型对不上就不显示，别摆个 0 让人误会。 */
const quotaText = computed(() => {
  const stat = quota.value
  if (!stat) return ''
  if (stat.unlimited) return '无限量'
  return `剩余 ${stat.remaining}/${stat.dailyFreeLimit}`
})

/**
 * 下拉里每一项右侧那截剩余次数——不标的话用户得逐个切换才知道哪个还能用。
 *
 * 只有一组（平台的生图模型），所以分组标题留空不画。
 */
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
        // 用完了只换颜色不换文案：格式一致才好横向比较。
        noteTone: item.remaining <= 0 ? 'danger' : 'muted',
        title: `「${name}」今日剩余 ${item.remaining} / ${item.dailyFreeLimit} 次，零点重置。`
      }
    })
  }
])

/**
 * 从插件存储里读历史。
 *
 * 走的是插件自己的 storage 抽象，不用 `state.api.db`——那是**远程插件**专属的能力
 * （由 pluginApi 注入），内置插件拿到的 window.toolzen 上并没有 db 这一项，
 * 写成 `state.api.db.get(...)` 只会静默地什么都读不到、也存不下。
 */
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

/** 生成一张图。 */
async function generate() {
  const model = current.value
  const text = prompt.value.trim()
  if (!model) {
    toast('后台还没有把任何模型标成生图模型')
    return
  }
  if (!text) {
    toast('请先写提示词')
    return
  }
  // 本地先挡一道：服务端也会挡，但先在这里说清是哪个模型用完了，省一趟往返。
  if (exhausted.value) {
    toast(`「${model.label || model.id}」今日次数已用完，换个模型试试`)
    return
  }
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.generateAiImage !== 'function') {
    // 走到这里多半不是「系统不支持」，而是客户端还是旧的：宿主能力由 preload 在**启动时**注入，
    // 改完它要整个重启应用，热更新与刷新窗口都换不掉那份已经注入的 window.toolzen。
    toast('宿主还没提供生图接口，重启客户端后再试')
    return
  }

  generating.value = true
  error.value = ''
  try {
    const result = await api.generateAiImage({ model: model.id, prompt: text })
    const images = result && Array.isArray(result.images) ? result.images : []
    // 服务端回来的图片。
    results.value = images
    if (!images.length) {
      error.value = '没有拿到图片'
      return
    }
    const stamp = Date.now()
    // 本次生成的时间戳，用来给历史记录排先后。
    const thumbs = await Promise.all(images.map((image) => makeThumb(image.dataUrl)))
    // 每条对应的缩略图。
    history.value = [
      ...images.map((image, index) => ({
        id: `${stamp}-${index}`,
        prompt: text,
        model: model.label || model.id,
        thumb: thumbs[index] || '',
        fileUrl: image.fileUrl || '',
        createdAt: stamp
      })),
      ...history.value
    ]
    persistHistory()
    // 生图同样占一次每日额度，顺手把数字刷新。
    void refreshPlatformUsage()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '生成失败'
  } finally {
    generating.value = false
  }
}

/** 把图片复制到系统剪贴板。 */
async function copyImage(source) {
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.copyClipboardImage !== 'function') {
    toast('当前环境不支持复制图片')
    return
  }
  try {
    const done = await api.copyClipboardImage(source)
    toast(done ? '图片已复制' : '复制失败')
  } catch {
    toast('复制失败')
  }
}

/** 把图片保存到用户挑的位置。 */
async function saveImage(source, index) {
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.saveAiImage !== 'function') {
    toast('当前环境不支持保存到文件')
    return
  }
  try {
    const saved = await api.saveAiImage({ dataUrl: source, suggestedName: `ai-image-${Date.now()}-${index + 1}.png` })
    if (saved) toast('已保存')
  } catch (caught) {
    toast(caught instanceof Error ? caught.message : '保存失败')
  }
}

/** 删掉一条历史。 */
function removeFromHistory(id) {
  history.value = history.value.filter((item) => item.id !== id)
  if (preview.value && preview.value.id === id) preview.value = null
  persistHistory()
}

/** 清空历史。 */
function clearHistory() {
  history.value = []
  preview.value = null
  persistHistory()
  toast('已清空生图历史')
}

/** 点历史项：放大看，并把它的提示词填回输入框方便再改一版。 */
async function openHistory(item) {
  prompt.value = item.prompt
  preview.value = { ...item, src: item.thumb }
  // 先拿缩略图顶上，再去主进程读原图：file:// 在渲染层取不到（dev 下页面是 http://，
  // 跨协议会被拦），只能绕这一趟。
  const api = state.api
  // 宿主桥。
  if (!item.fileUrl || !api || typeof api.readAiImage !== 'function') return
  try {
    const full = await api.readAiImage({ fileUrl: item.fileUrl })
    // 读回的原图 data URL。
    if (full && preview.value && preview.value.id === item.id) preview.value = { ...item, src: full }
  } catch {
    /* 原图读不到就用缩略图，不打扰用户 */
  }
}

/** 把时间戳转成简短的本机时间。 */
function formatTime(value) {
  const date = new Date(Number(value) || 0)
  // 记录时间。
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

// 等宿主桥就绪后再读历史，而不是在 onMounted 里直接读：存储后端是 init(host) 的时候定的，
// 而子组件的 onMounted 早于父组件，首次挂载时它还是 'none'，那一次会什么都读不到。
watch(
  () => state.api,
  (api) => {
    if (api) loadHistory()
  },
  { immediate: true }
)
</script>

<template>
  <div class="plugin-image plugin-scroll">
    <header class="plugin-image__top">
      <button class="plugin-icon-btn" title="返回对话" @click="goChat()">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H5" />
          <path d="M12 19l-7-7 7-7" />
        </svg>
      </button>
      <h1 class="plugin-image__title">生成图片</h1>
      <span
        v-if="state.platform.enabled && quotaText"
        class="plugin-image__quota"
        :title="quota?.unlimited ? '这个模型不限量' : '额度按模型单独计算，每天零点重置'"
      >
        {{ quotaText }}
      </span>
    </header>

    <p v-if="unavailable" class="plugin-hint plugin-image__note">{{ unavailable }}</p>
    <p v-else-if="!models.length" class="plugin-hint plugin-image__note">
      后台还没有把任何模型标成生图模型。在「AI 服务」页里给生图模型勾上那个开关即可。
    </p>

    <template v-else>
      <div class="plugin-image__form">
        <ModelSelect
          v-model="selectedId"
          class="plugin-image__model"
          :groups="modelGroups"
          :disabled="generating"
          placeholder="选择模型…"
          hint="生图模型"
        />
        <textarea
          v-model="prompt"
          class="plugin-textarea plugin-image__prompt plugin-scroll"
          rows="4"
          placeholder="描述你想要的画面，越具体越好"
          :disabled="generating"
        />
        <div class="plugin-image__actions">
          <button
            class="plugin-btn plugin-btn--primary"
            :disabled="generating || !prompt.trim()"
            @click="generate"
          >
            {{ generating ? '生成中…' : '生成图片' }}
          </button>
          <span v-if="generating" class="plugin-hint">出图通常要十几秒到一分钟</span>
        </div>
      </div>

      <p v-if="error" class="plugin-image__error">{{ error }}</p>

      <div v-if="results.length" class="plugin-image__results">
        <div v-for="(item, index) in results" :key="index" class="plugin-image__card">
          <img :src="item.dataUrl" alt="生成结果" class="plugin-image__img" @click="preview = null" />
          <div class="plugin-image__card-actions">
            <button class="plugin-btn plugin-btn--sm plugin-btn--ghost" @click="copyImage(item.dataUrl)">复制</button>
            <button class="plugin-btn plugin-btn--sm plugin-btn--ghost" @click="saveImage(item.dataUrl, index)">保存</button>
          </div>
        </div>
      </div>

      <section v-if="history.length" class="plugin-image__history">
        <div class="plugin-image__history-head">
          <span class="plugin-image__history-title">历史记录 · {{ history.length }}</span>
          <button class="plugin-btn plugin-btn--xs plugin-btn--ghost" @click="clearHistory">清空</button>
        </div>
        <div class="plugin-image__grid">
          <div v-for="item in history" :key="item.id" class="plugin-image__thumb" :title="item.prompt">
            <img v-if="item.thumb" :src="item.thumb" :alt="item.prompt" @click="openHistory(item)" />
            <span v-else class="plugin-image__thumb-missing">图已不在</span>
            <button class="plugin-image__thumb-del" title="删除这一条" @click.stop="removeFromHistory(item.id)">×</button>
          </div>
        </div>
      </section>
    </template>

    <!-- 放大预览 -->
    <div v-if="preview" class="plugin-image__preview" @click="preview = null">
      <img :src="preview.src" :alt="preview.prompt" />
      <div class="plugin-image__preview-foot">
        <span class="plugin-image__preview-prompt">{{ preview.prompt }}</span>
        <span class="plugin-image__preview-meta">{{ preview.model }} · {{ formatTime(preview.createdAt) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.plugin-image {
  height: 100%;
  overflow-y: auto;
  padding: 14px 18px 24px;
}

.plugin-image__top {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.plugin-image__title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  font-family: var(--tz-font-head, inherit);
}

.plugin-image__quota {
  margin-left: auto;
  font-size: 12px;
  color: var(--tz-text-3);
  white-space: nowrap;
}

.plugin-image__note {
  margin: 24px 0 0;
  text-align: center;
}

.plugin-image__form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 640px;
}

.plugin-image__model {
  width: auto;
  min-width: 180px;
  max-width: 280px;
  /* 高度要在这儿定死：下拉的触发器是撑满父级的，父级不给高度它就缩成一行字的样子 */
  height: 32px;
}

.plugin-image__prompt {
  width: 100%;
  min-height: 92px;
  resize: vertical;
}

.plugin-image__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.plugin-image__error {
  margin: 12px 0 0;
  padding: 8px 11px;
  border-radius: 8px;
  background: var(--tz-danger-soft);
  color: var(--tz-danger);
  font-size: 12px;
  line-height: 1.6;
  max-width: 640px;
}

.plugin-image__results {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 16px;
}

.plugin-image__card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.plugin-image__img {
  max-width: 320px;
  max-height: 320px;
  border-radius: 10px;
  border: 1px solid var(--tz-border);
  background: var(--tz-panel-2);
}

.plugin-image__card-actions {
  display: flex;
  gap: 8px;
}

/* ---- 历史 ---- */
.plugin-image__history {
  margin-top: 22px;
  padding-top: 14px;
  border-top: 1px solid var(--tz-border);
}

.plugin-image__history-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.plugin-image__history-title {
  font-size: 12px;
  color: var(--tz-text-2);
}

.plugin-image__history-head .plugin-btn {
  margin-left: auto;
}

.plugin-image__grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.plugin-image__thumb {
  position: relative;
  width: 92px;
  height: 92px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--tz-border);
  background: var(--tz-panel-2);
}

.plugin-image__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  cursor: zoom-in;
  display: block;
}

/* 原图文件被删掉时（历史只存缩略图，理论上不会走到，留个兜底） */
.plugin-image__thumb-missing {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 11px;
  color: var(--tz-text-3);
}

.plugin-image__thumb-del {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 13px;
  line-height: 1;
  display: none;
}

.plugin-image__thumb:hover .plugin-image__thumb-del {
  display: block;
}

/* ---- 放大预览 ---- */
.plugin-image__preview {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 28px;
  background: rgba(6, 12, 22, 0.82);
  cursor: zoom-out;
}

.plugin-image__preview img {
  max-width: 100%;
  max-height: calc(100% - 70px);
  border-radius: 10px;
}

.plugin-image__preview-foot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  max-width: 640px;
  text-align: center;
}

.plugin-image__preview-prompt {
  color: #eef4fb;
  font-size: 13px;
  line-height: 1.6;
}

.plugin-image__preview-meta {
  color: rgba(238, 244, 251, 0.6);
  font-size: 11px;
}
</style>
