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
 *
 * 版式照 Lovable 上的原型走：整页一张卡，页头（返回 + 标题 + 额度角标）、
 * 生成模型、画面描述（生成按钮压在输入框右下角）、历史记录九宫格，最后留一格「继续创作」。
 * 新出的图不再单独摆一块结果区，直接进历史网格最前面——原型就是这么走的。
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

/** 角标的悬停说明。 */
const quotaTitle = computed(() => {
  const stat = quota.value
  if (!stat) return ''
  const name = stat.label || stat.id
  if (stat.unlimited) return `「${name}」不限量`
  return `「${name}」今日剩余 ${stat.remaining} / ${stat.dailyFreeLimit} 次，零点重置。额度按模型单独计算。`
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

/**
 * 取历史里某一条的原图。
 *
 * 历史只留了缩略图，复制、保存、放大都得先问主进程把原图读回来。file:// 在渲染层取不到
 * （dev 下页面是 http://，跨协议会被拦），所以绕这一趟。读不到就退回缩略图，总比什么都没有强。
 */
async function resolveFullSource(item) {
  const api = state.api
  // 宿主桥。
  if (item.fileUrl && api && typeof api.readAiImage === 'function') {
    try {
      const full = await api.readAiImage({ fileUrl: item.fileUrl })
      // 读回的原图 data URL。
      if (full) return full
    } catch {
      /* 原图没了就用缩略图 */
    }
  }
  return item.thumb || ''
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

/** 复制历史里的某一张：先把原图读回来。 */
async function copyHistory(item) {
  const source = await resolveFullSource(item)
  if (!source) {
    toast('这张图已经不在了')
    return
  }
  await copyImage(source)
}

/** 保存历史里的某一张：同样先把原图读回来，别把 256px 的缩略图存出去。 */
async function saveHistory(item, index) {
  const source = await resolveFullSource(item)
  if (!source) {
    toast('这张图已经不在了')
    return
  }
  await saveImage(source, index)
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
  // 先拿缩略图顶上，再去主进程读原图；读不到就将就用缩略图。
  const full = await resolveFullSource(item)
  // 读回的原图 data URL。
  if (full && preview.value && preview.value.id === item.id) preview.value = { ...item, src: full }
}

/**
 * 让滚轮直接横着滚。
 *
 * 这块只有横向溢出，但浏览器不会替你换算：纵向滚轮事件落到一个只横滚的元素上，Chromium
 * 不动它，用户得按住 Shift 才滚得动。而这里压根没有纵向可滚的东西，换算过去不会有歧义，
 * 所以把纵向增量直接接到 scrollLeft 上。
 *
 * 挂在模板的 @wheel 上而不是手动 addEventListener：网格是 v-else 里渲染的，Vue 会跟着
 * 元素出现/消失自动挂载与解绑，不用自己管生命周期。
 */
function onGridWheel(event) {
  const el = event.currentTarget
  // 挂了监听的网格本身。
  if (!el) return
  // 没溢出就什么都别做，把事件让出去。
  if (el.scrollWidth <= el.clientWidth + 1) return
  const raw = event.deltaY || event.deltaX
  // 这一格的滚动增量；纵向优先，触控板的横向手势也认。
  if (!raw) return
  // 行模式与页模式要换算成像素，只有像素模式可以直接用（Windows 上滚轮一格约 100）。
  const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
  const before = el.scrollLeft
  // 赋值会被浏览器夹在合法区间内，所以到头时这里自然就不动了。
  el.scrollLeft = before + raw * step
  // 已经顶到头就别拦，放它继续往上冒，免得滚轮贴边时像卡住。
  if (Math.abs(el.scrollLeft - before) < 1) return
  event.preventDefault()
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
  <div class="plugin-image">
    <header class="plugin-image__head">
      <button class="plugin-icon-btn plugin-image__back" title="返回对话" @click="goChat()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H5" />
          <path d="M12 19l-7-7 7-7" />
        </svg>
      </button>
      <div class="plugin-image__heading">
        <h1 class="plugin-image__title">生成图片</h1>
        <p class="plugin-image__subtitle">把想法变成可见的画面</p>
      </div>
      <span v-if="state.platform.enabled && quotaText" class="plugin-image__badge" :title="quotaTitle">
        {{ quotaText }}
      </span>
    </header>

    <!-- 面板里唯一会滚的地方；其余部分严丝合缝填满插件框架，外层不出滚动条 -->
    <div class="plugin-image__content">
      <p v-if="unavailable" class="plugin-hint plugin-image__note">{{ unavailable }}</p>
      <p v-else-if="!models.length" class="plugin-hint plugin-image__note">
        后台还没有把任何模型标成生图模型。在「AI 服务」页里给生图模型勾上那个开关即可。
      </p>

      <template v-else>
        <div class="plugin-image__form">
          <div class="plugin-image__field">
            <label class="plugin-image__label">生成模型</label>
            <ModelSelect
              v-model="selectedId"
              class="plugin-image__model"
              :groups="modelGroups"
              :disabled="generating"
              placeholder="选择模型…"
              hint="生图模型"
              dot
            />
          </div>

          <div class="plugin-image__compose">
            <textarea
              v-model="prompt"
              class="plugin-image__prompt plugin-scroll"
              rows="4"
              placeholder="描述你想要的画面，越具体越好……"
              :disabled="generating"
            />
            <!-- 生成按钮压在输入框右下角，左边留一句写法提示 -->
            <div class="plugin-image__compose-bar">
              <span class="plugin-image__tip">写清主体、场景、光线与风格，效果会更准确</span>
              <button
                class="plugin-image__submit"
                :disabled="generating || !prompt.trim()"
                @click="generate"
              >
                <svg v-if="!generating" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
                  <path d="M20 3v4" />
                  <path d="M22 5h-4" />
                </svg>
                {{ generating ? '生成中…' : '生成图片' }}
              </button>
            </div>
          </div>

          <p v-if="error" class="plugin-image__error">{{ error }}</p>
        </div>

        <section v-if="history.length" class="plugin-image__history">
          <div class="plugin-image__history-head">
            <h2 class="plugin-image__history-title">历史记录</h2>
            <span class="plugin-image__count">{{ history.length }}</span>
            <button class="plugin-image__clear" @click="clearHistory">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 6h18" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
              清空历史
            </button>
          </div>

          <div class="plugin-image__grid plugin-scroll" @wheel="onGridWheel">
            <figure
              v-for="(item, index) in history"
              :key="item.id"
              class="plugin-image__card"
              :title="`${item.model} · ${formatTime(item.createdAt)}`"
            >
              <img v-if="item.thumb" :src="item.thumb" :alt="item.prompt" @click="openHistory(item)" />
              <span v-else class="plugin-image__missing">图已不在</span>

              <!-- 悬停才从底边升上来的说明条：平时不挡图，要操作时再出来 -->
              <figcaption class="plugin-image__caption">
                <p class="plugin-image__caption-text">{{ item.prompt }}</p>
                <div class="plugin-image__caption-actions">
                  <button class="plugin-image__act" title="复制这张图" @click="copyHistory(item)">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                    </svg>
                  </button>
                  <button class="plugin-image__act" title="保存到文件" @click="saveHistory(item, index)">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <path d="M7 10l5 5 5-5" />
                      <path d="M12 15V3" />
                    </svg>
                  </button>
                  <button class="plugin-image__act plugin-image__act--danger" title="删除这一条" @click="removeFromHistory(item.id)">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M18 6 6 18" />
                      <path d="m6 6 12 12" />
                    </svg>
                  </button>
                </div>
              </figcaption>
            </figure>
          </div>
        </section>
      </template>
    </div>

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
/*
 * 版式跟对话工作台一套：外层是撑满插件框架的纵向 flex，自己绝不滚动，
 * 只有中间那块内容区滚。这样窗口怎么拉都不会出双滚动条，也不会留出卡片式的空白边。
 */
.plugin-image {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--tz-bg);
}

/* ---- 顶栏（与 .plugin-chat__topbar 同款） ---- */
.plugin-image__head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  min-height: 52px;
  padding: 6px 18px 6px 10px;
  border-bottom: 1px solid var(--tz-border);
  background: var(--tz-sidebar);
}

.plugin-image__back {
  flex: none;
}

.plugin-image__back svg {
  width: 17px;
  height: 17px;
}

.plugin-image__heading {
  min-width: 0;
}

.plugin-image__title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--tz-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.plugin-image__subtitle {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--tz-text-2);
}

/* 面板被拖得很窄时把副标题收掉，别挤着标题和额度角标 */
@media (max-width: 560px) {
  .plugin-image__subtitle {
    display: none;
  }
}

/* 额度角标：原型是 brand-deep 的小药丸 */
.plugin-image__badge {
  flex: none;
  margin-left: auto;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--tz-primary-15, rgba(44, 181, 241, 0.15));
  color: var(--tz-brand-deep);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

/*
 * 高度预算按「顶栏 → 表单 → 剩下的全给历史」分。
 *
 * 表单是 flex:none（写完的字数不多，撑死一个固定高度），历史是 flex:1 把余量吃掉，
 * 于是面板总高永远等于容器高，表单也永远不会被挤出去——只有历史多到放不下时，
 * 那张网格自己滚，顶栏和输入框都钉在原地。
 */
.plugin-image__content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* 上下都空的时候，提示语摆正中间 */
.plugin-image__note {
  margin: auto;
  padding: 20px;
  text-align: center;
}

/* ---- 表单 ---- */
/* 不限宽：面板拉多宽就铺多宽，跟顶栏和网格同一条左右边线 */
.plugin-image__form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: none;
  width: 100%;
  padding: 14px 16px 0;
}

.plugin-image__field {
  display: flex;
  flex-direction: column;
}

.plugin-image__label {
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--tz-text-2);
}

/* 模型下拉在这一页是个大号表单控件：整宽、44 高、淡蓝底 */
.plugin-image__model {
  width: 100%;
  height: 44px;
}

.plugin-image__model :deep(.tz-select__trigger) {
  gap: 10px;
  padding: 0 14px;
  border-radius: 8px;
  border-color: color-mix(in srgb, var(--tz-border) 70%, transparent);
  background: color-mix(in srgb, var(--tz-bg) 45%, var(--tz-panel));
  font-size: 14px;
  box-shadow: none;
}

.plugin-image__model :deep(.tz-select__caret) {
  width: 16px;
  height: 16px;
}

/* 下拉跟触发器一样宽（原型那个是系统下拉，本来就跟触发器齐平）；
   模型名再长也只在行内省略，不会把浮层撑得比卡片还宽 */
.plugin-image__model :deep(.tz-select__panel) {
  max-width: 100%;
}

/* 输入区：生成按钮绝对定位压在右下角，所以容器要 relative */
.plugin-image__compose {
  position: relative;
}

.plugin-image__prompt {
  display: block;
  width: 100%;
  /* 高度按「小窗也放得下」定：这块加上顶栏和网格的一行，才是插件框架的最低需求 */
  min-height: 118px;
  /* 底部留出按钮与提示那一条的高度，否则字会钻到按钮底下 */
  padding: 14px 16px 64px;
  border: 1px solid color-mix(in srgb, var(--tz-border) 70%, transparent);
  border-radius: 8px;
  background: var(--tz-panel);
  color: var(--tz-text);
  font-family: inherit;
  font-size: 14px;
  line-height: 26px;
  resize: none;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.plugin-image__prompt::placeholder {
  color: var(--tz-text-3);
}

.plugin-image__prompt:focus {
  border-color: color-mix(in srgb, var(--tz-accent) 70%, transparent);
  box-shadow: 0 0 0 4px var(--tz-primary-15, rgba(44, 181, 241, 0.15));
}

.plugin-image__prompt:disabled {
  opacity: 0.6;
}

.plugin-image__compose-bar {
  position: absolute;
  right: 12px;
  bottom: 12px;
  left: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  pointer-events: none;
}

.plugin-image__tip {
  min-width: 0;
  font-size: 12px;
  color: var(--tz-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-image__submit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  flex: none;
  /* 上面那条定位容器是 pointer-events:none，按钮得自己把点击收回来 */
  pointer-events: auto;
  height: 40px;
  padding: 0 20px;
  border-radius: 8px;
  background: var(--tz-accent);
  color: var(--tz-accent-ink);
  font-size: 13px;
  font-weight: 500;
  box-shadow: var(--tz-shadow-sm);
  transition: filter 0.15s;
}

.plugin-image__submit:not(:disabled):hover {
  filter: brightness(1.06);
}

.plugin-image__submit:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.plugin-image__submit svg {
  width: 16px;
  height: 16px;
}

.plugin-image__error {
  margin: 0;
  padding: 8px 11px;
  border-radius: 8px;
  background: var(--tz-danger-soft);
  color: var(--tz-danger);
  font-size: 12px;
  line-height: 1.6;
}

/* ---- 历史 ---- */
/* 吃掉表单之后的全部余量；分隔线通到面板两边，所以内边距压在这一层 */
.plugin-image__history {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  padding: 14px 16px 16px;
  border-top: 1px solid var(--tz-border);
}

.plugin-image__history-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  margin-bottom: 12px;
}

.plugin-image__history-title {
  margin: 0;
  font-family: var(--tz-font-head, inherit);
  font-size: 14px;
  font-weight: 600;
  color: var(--tz-text);
}

.plugin-image__count {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--tz-primary-15, rgba(44, 181, 241, 0.15));
  color: var(--tz-brand-deep);
  font-size: 11px;
  font-weight: 600;
}

.plugin-image__clear {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  margin-left: auto;
  padding: 0 12px;
  border-radius: 8px;
  color: var(--tz-text-2);
  font-size: 12px;
  transition: background 0.15s, color 0.15s;
}

.plugin-image__clear:hover {
  background: var(--tz-accent-tint, var(--tz-panel-2));
  color: var(--tz-accent-tint-ink, var(--tz-text));
}

.plugin-image__clear svg {
  width: 14px;
  height: 14px;
}

/*
 * 只摆一行，往左右滚。
 *
 * 之前是换行的网格：列数由宽度算，行数由图片数量决定，一屏放不下就往下长——第二行露个头
 * 又被窗口底边裁掉，看着像几张图叠在一起。改成单行横排之后，高度只跟容器有关、跟图片数量无关，
 * 永远是一排铺满，多的往右排、拖横向滚动条看。
 *
 * 格子是正方形，高度撑满余量，宽度由高度推出来，所以窗口怎么拉都合适。
 */
.plugin-image__grid {
  display: flex;
  align-items: stretch;
  gap: 12px;
  flex: 1;
  min-height: 0;
  overflow-x: auto;
  overflow-y: hidden;
  /* 给横向滚动条让出位置，免得它压住图片下沿 */
  padding-bottom: 2px;
}

.plugin-image__card {
  position: relative;
  margin: 0;
  /* 不参与收缩：横向排不下时该出现滚动条，而不是把每张图压扁 */
  flex: none;
  height: 100%;
  aspect-ratio: 1;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--tz-border) 70%, transparent);
  border-radius: 8px;
  background: var(--tz-panel-2);
  box-shadow: var(--tz-shadow-sm);
}

.plugin-image__card img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  cursor: zoom-in;
  transition: transform 0.5s;
}

.plugin-image__card:hover img {
  transform: scale(1.03);
}

.plugin-image__missing {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 11px;
  color: var(--tz-text-3);
}

/* 说明条默认缩在卡片下沿之外（被 overflow 裁掉），悬停或键盘聚焦时升上来 */
.plugin-image__caption {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  padding: 12px;
  background: color-mix(in srgb, var(--tz-panel) 90%, transparent);
  backdrop-filter: blur(8px);
  transform: translateY(100%);
  transition: transform 0.2s;
}

.plugin-image__card:hover .plugin-image__caption,
.plugin-image__card:focus-within .plugin-image__caption {
  transform: translateY(0);
}

.plugin-image__caption-text {
  margin: 0;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.6;
  color: var(--tz-text);
}

.plugin-image__caption-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.plugin-image__act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--tz-user-bubble);
  color: var(--tz-text-2);
  box-shadow: var(--tz-shadow-sm);
  transition: background 0.15s, color 0.15s;
}

.plugin-image__act:hover {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}

.plugin-image__act--danger:hover {
  background: var(--tz-danger-soft);
  color: var(--tz-danger);
}

.plugin-image__act svg {
  width: 15px;
  height: 15px;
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
