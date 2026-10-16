<script setup lang="ts">
/**
 * AI 翻译：内置插件，与 AI 对话同属「平台替用户垫付」的那条路。
 *
 * 与这个插件早先的独立版本最根本的区别：**上游地址与密钥在服务端**，客户端一个字节都拿不到。
 * 请求由主进程签名转发到 ToolZen 服务端，服务端拿着自己那一份配置去调模型；客户端只负责
 * 「交原文、收译文」。因此这里没有 API Key、没有接口地址、也没有模型选择——模型由后台决定，
 * 界面上只把它显示出来。
 *
 * 额度走「插件每日免费次数」，与内置 AI 对话的额度分开算：翻译跑得多也不会吃掉对话次数。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  LANGUAGES,
  SOURCE_LANGUAGES,
  isValidLanguage,
  isValidSourceLanguage,
  resolveLanguage,
  resolveSourceLanguage
} from './languages'
import {
  buildSystemPrompt,
  isAbortError,
  readTranslateStatus,
  translate,
  type TranslateStatus
} from './translate'

defineOptions({ name: 'ToolZenAiTranslate' })

const props = withDefaults(defineProps<{ initialText?: string; detached?: boolean }>(), { initialText: '', detached: false })
// 宿主带入的初始文本及窗口形态；翻译没有独立窗口，detached 一律为 false。

const emit = defineEmits<{ status: [message: string] }>()
// 状态提示：内置插件统一往上抛，由宿主的状态条显示。

/**
 * 客户端偏好：只存界面自己的选择，服务端配置不在这里。
 *
 * 用 localStorage 而不是宿主存储：内置插件拿到的是原始 window.toolzen，上面没有 db
 * （那是远程插件经 pluginApi 才有的封装）。取色面板的「最近取色」也是这么存的。
 */
const PREFERENCE_KEY = 'toolzen-ai-translate-preference'

const sourceText = ref('')
const targetText = ref('')
const sourceLang = ref('auto')
const targetLang = ref('zh')
// idle | loading | streaming | done | error
const status = ref('idle')
const errorText = ref('')
const copied = ref(false)
const showPrompt = ref(false)
const customPrompt = ref('')
const service = ref<TranslateStatus>({ enabled: false, reason: '正在读取翻译服务…', model: '', loggedIn: false })

const targetRef = ref<HTMLElement | null>(null)

/** 当前请求的中断控制器。 */
let controller: AbortController | null = null
/** 复制提示的复位定时器。 */
let copyTimer: ReturnType<typeof setTimeout> | null = null
/** 流式滚动节流标记。 */
let scrollScheduled = false
/** 最近一次已处理的进入文本，用于去重宿主重复触发的进入回调。 */
let lastHandledText = ''

const isBusy = computed(() => status.value === 'loading' || status.value === 'streaming')
/** 是否可用：服务端配置齐了、也开了开关。 */
const isReady = computed(() => service.value.enabled)

const statusText = computed(() => {
  if (status.value === 'loading') return '正在连接翻译服务…'
  if (status.value === 'streaming') return '正在翻译…'
  if (status.value === 'error') return '翻译失败'
  if (status.value === 'done') return '完成'
  return '待翻译'
})

/** 今日剩余次数。 */
const quotaText = computed(() => {
  const quota = service.value.pluginQuota
  // 服务端下发的插件额度。
  if (!quota) return ''
  if (quota.unlimited) return '不限量'
  return `今日剩余 ${quota.remaining} 次`
})

/** 从本地存储读回上次的语言选择与自定义提示词。 */
function readPreference(): void {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFERENCE_KEY) || 'null')
    // 上次保存的偏好。
    if (!parsed || typeof parsed !== 'object') return
    if (isValidSourceLanguage(parsed.sourceLang)) sourceLang.value = parsed.sourceLang
    if (isValidLanguage(parsed.targetLang)) targetLang.value = parsed.targetLang
    if (typeof parsed.customPrompt === 'string') customPrompt.value = parsed.customPrompt
  } catch {
    // 存坏了就用默认值，别让插件打不开。
  }
}

/** 记住语言选择与自定义提示词。 */
function persistPreference(): void {
  try {
    localStorage.setItem(
      PREFERENCE_KEY,
      JSON.stringify({ sourceLang: sourceLang.value, targetLang: targetLang.value, customPrompt: customPrompt.value })
    )
  } catch {
    // 写不进去只影响下次打开的默认值，本次翻译照常。
  }
}

/** 流式输出时让译文区跟随到底部；用户手动上滑后不再打断。 */
function scheduleScrollToBottom(): void {
  if (scrollScheduled) return
  scrollScheduled = true
  requestAnimationFrame(() => {
    scrollScheduled = false
    const element = targetRef.value
    // 译文滚动容器。
    if (!element) return
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 80) {
      element.scrollTop = element.scrollHeight
    }
  })
}

/** 中止正在进行的请求。 */
function stopTranslate(): void {
  if (!controller) return
  controller.abort()
  controller = null
}

/** 翻译主流程。 */
async function runTranslate(input?: string): Promise<void> {
  const text = String(input ?? sourceText.value ?? '').trim()
  if (!text) {
    errorText.value = '没有可翻译的内容'
    status.value = 'error'
    return
  }
  if (!isReady.value) {
    errorText.value = service.value.reason || '翻译服务暂不可用'
    status.value = 'error'
    return
  }

  stopTranslate()

  const current = new AbortController()
  controller = current
  const target = resolveLanguage(targetLang.value)
  // 目标语言。
  const source = resolveSourceLanguage(sourceLang.value)
  // 源语言。

  targetText.value = ''
  errorText.value = ''
  status.value = 'loading'

  try {
    const result = await translate({
      systemPrompt: buildSystemPrompt({
        targetPrompt: target.prompt,
        sourcePrompt: source.prompt,
        customPrompt: customPrompt.value
      }),
      text,
      onDelta: (_piece, full) => {
        status.value = 'streaming'
        targetText.value = full
        scheduleScrollToBottom()
      },
      signal: current.signal
    })

    targetText.value = result.text
    status.value = targetText.value ? 'done' : 'error'
    if (!targetText.value) errorText.value = '模型没有返回内容，请重试'
    scheduleScrollToBottom()
  } catch (error) {
    if (isAbortError(error)) {
      // 主动停止时保留已生成的部分译文，按完成态展示。
      status.value = targetText.value ? 'done' : 'idle'
      return
    }
    status.value = 'error'
    errorText.value = error instanceof Error ? error.message : '翻译失败'
  } finally {
    if (controller === current) controller = null
  }
}

/** 复制译文到系统剪贴板。 */
async function copyTarget(): Promise<void> {
  if (!targetText.value) return
  try {
    await window.toolzen.copyClipboard(targetText.value)
    copied.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1400)
    emit('status', '已复制译文')
  } catch {
    errorText.value = '复制失败'
  }
}

/** 把剪贴板文本读进原文框。 */
async function pasteFromClipboard(): Promise<void> {
  try {
    const text = await window.toolzen.readClipboardText()
    if (!text) {
      errorText.value = '剪贴板里没有文本'
      return
    }
    sourceText.value = text
    errorText.value = ''
  } catch {
    errorText.value = '读取剪贴板失败'
  }
}

/** 交换翻译方向，并把当前译文作为下一轮的原文。 */
function swapLanguages(): void {
  const nextSource = targetLang.value
  // 交换后的源语言。
  const nextTarget = sourceLang.value === 'auto'
    ? (targetLang.value === 'zh' ? 'en' : 'zh')
    : sourceLang.value
  // 交换后的目标语言；原来那侧是自动检测时挑一个与当前目标不同的常用语言。
  sourceLang.value = nextSource
  targetLang.value = nextTarget

  if (targetText.value) {
    sourceText.value = targetText.value
    targetText.value = ''
    void runTranslate()
  }
}

/** 快捷键：Ctrl/Cmd + Enter 立即翻译。Esc 交给宿主处理，这里不抢。 */
function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    void runTranslate()
  }
}

watch([sourceLang, targetLang, customPrompt], persistPreference)

// 宿主带着新文本再次进入（例如从搜索结果点一次）时，直接翻译新内容。
watch(
  () => props.initialText,
  (text) => {
    const next = String(text ?? '').trim()
    if (!next || next === lastHandledText) return
    lastHandledText = next
    sourceText.value = next
    void runTranslate(next)
  }
)

onMounted(async () => {
  readPreference()

  // 先拉服务状态再决定能不能翻：未配置时给出原因，而不是让用户点了才报错。
  service.value = await readTranslateStatus()

  const initial = String(props.initialText ?? '').trim()
  // 首次进入带入的文本。
  if (initial) {
    lastHandledText = initial
    sourceText.value = initial
    if (service.value.enabled) void runTranslate(initial)
  }
})

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
  stopTranslate()
})
</script>

<template>
  <div class="plugin-tool-workspace at-workspace" tabindex="-1" @keydown="handleKeydown">
    <header class="at-bar">
      <div class="at-langs">
        <select v-model="sourceLang" class="at-select" title="源语言" aria-label="源语言">
          <option v-for="item in SOURCE_LANGUAGES" :key="item.code" :value="item.code">{{ item.label }}</option>
        </select>
        <button class="at-icon-btn" type="button" title="交换翻译方向" @click="swapLanguages">⇄</button>
        <select v-model="targetLang" class="at-select" title="目标语言" aria-label="目标语言">
          <option v-for="item in LANGUAGES" :key="item.code" :value="item.code">{{ item.label }}</option>
        </select>
      </div>

      <div class="at-meta">
        <span v-if="service.model" class="at-model" :title="`当前模型：${service.model}（由后台配置）`">{{ service.model }}</span>
        <span v-if="quotaText" class="at-quota">{{ quotaText }}</span>
        <button
          class="at-icon-btn"
          type="button"
          :class="{ 'is-on': showPrompt }"
          title="自定义系统提示词"
          @click="showPrompt = !showPrompt"
        >✎</button>
      </div>
    </header>

    <!-- 自定义提示词：折叠在工具栏下面，不占常驻空间 -->
    <section v-if="showPrompt" class="at-prompt">
      <textarea
        v-model="customPrompt"
        rows="3"
        spellcheck="false"
        placeholder="留空则使用内置提示词。可用 {target} 代表目标语言，例如：把下面的内容翻译成{target}，只输出译文。"
      ></textarea>
    </section>

    <div class="at-panes">
      <section class="at-pane">
        <div class="at-pane-head">
          <span>原文</span>
          <span class="at-tools">
            <button type="button" @click="pasteFromClipboard">粘贴</button>
            <em>{{ sourceText.length }}</em>
          </span>
        </div>
        <textarea
          v-model="sourceText"
          class="at-input"
          placeholder="输入或粘贴要翻译的内容，Ctrl + Enter 立即翻译"
          spellcheck="false"
        />
      </section>

      <section class="at-pane">
        <div class="at-pane-head">
          <span>译文</span>
          <span class="at-tools"><em>{{ targetText.length }}</em></span>
        </div>
        <div ref="targetRef" class="at-output" :class="{ 'is-empty': !targetText }">
          <template v-if="targetText">{{ targetText }}<span v-if="status === 'streaming'" class="at-caret" /></template>
          <span v-else-if="isBusy" class="at-placeholder">正在翻译…</span>
          <span v-else class="at-placeholder">译文会逐字出现在这里</span>
        </div>
      </section>
    </div>

    <footer class="at-foot">
      <div class="at-status">
        <span class="at-dot" :class="`is-${status}`" />
        <span>{{ statusText }}</span>
        <span v-if="errorText" class="at-note is-error">{{ errorText }}</span>
        <span v-else-if="!service.enabled && service.reason" class="at-note">{{ service.reason }}</span>
      </div>

      <div class="at-actions">
        <button v-if="isBusy" type="button" @click="stopTranslate">停止</button>
        <button v-else type="button" :disabled="!isReady" @click="runTranslate()">重新翻译</button>
        <button class="is-primary" type="button" :disabled="!targetText" @click="copyTarget">
          {{ copied ? '已复制' : '复制译文' }}
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
/* 纵向四段：工具栏 / 提示词（可折叠）/ 双栏 / 状态条。
   用 flex 而不是固定行数的 grid：提示词那一段是条件渲染的，写死 grid-template-rows
   会在它隐藏时让双栏落到 auto 行上、由状态条去吃掉剩余高度（双栏被压成内容高）。 */
.at-workspace {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px 18px 18px;
  color: var(--plugin-text);
  outline: none;
}

.at-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 34px;
}

.at-langs {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.at-select {
  max-width: 132px;
  height: 32px;
  padding: 0 8px;
  color: var(--plugin-text);
  font-family: inherit;
  font-size: 12px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 9px;
  outline: none;
  cursor: pointer;
}

.at-select:focus {
  border-color: var(--plugin-primary);
}

.at-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  color: var(--plugin-muted);
  font-family: inherit;
  font-size: 13px;
  line-height: 1;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 9px;
  cursor: pointer;
  transition: color 140ms ease, border-color 140ms ease, background-color 140ms ease;
}

.at-icon-btn:hover,
.at-icon-btn.is-on {
  color: var(--plugin-primary);
  border-color: color-mix(in srgb, var(--plugin-primary) 45%, transparent);
}

.at-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.at-model {
  overflow: hidden;
  max-width: 180px;
  color: var(--plugin-faint);
  font-family: "SFMono-Regular", Consolas, "Cascadia Code", monospace;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.at-quota {
  flex: none;
  color: var(--plugin-muted);
  font-size: 11px;
  white-space: nowrap;
}

.at-prompt textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 9px 11px;
  color: var(--plugin-text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.6;
  resize: vertical;
  background: var(--plugin-editor);
  border: 1px solid var(--plugin-line);
  border-radius: 12px;
  outline: none;
}

.at-prompt textarea:focus {
  border-color: var(--plugin-primary);
}

.at-prompt textarea::placeholder {
  color: var(--plugin-faint);
}

.at-panes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  /* 吃掉工具栏与状态条之外的全部高度；min-height: 0 是让内部的滚动容器真的能缩。 */
  flex: 1 1 auto;
  min-height: 0;
}

.at-pane {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  overflow: hidden;
  background: var(--plugin-editor);
  border: 1px solid var(--plugin-line);
  border-radius: 18px;
  box-shadow: var(--plugin-shadow), var(--plugin-inner-shadow);
  backdrop-filter: saturate(145%) blur(20px);
  -webkit-backdrop-filter: saturate(145%) blur(20px);
}

.at-pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  color: var(--plugin-muted);
  font-size: 11px;
  font-weight: 600;
  border-bottom: 1px solid var(--plugin-line);
}

.at-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.at-tools em {
  color: var(--plugin-faint);
  font-family: "SFMono-Regular", Consolas, "Cascadia Code", monospace;
  font-style: normal;
  font-weight: 400;
}

.at-tools button {
  padding: 3px 9px;
  color: var(--plugin-muted);
  font-family: inherit;
  font-size: 11px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 7px;
  cursor: pointer;
}

.at-tools button:hover {
  color: var(--plugin-primary);
  border-color: color-mix(in srgb, var(--plugin-primary) 45%, transparent);
}

.at-input,
.at-output {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 12px 14px;
  color: var(--plugin-text);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.8;
  background: transparent;
  border: 0;
  outline: none;
}

.at-input {
  resize: none;
}

.at-input::placeholder {
  color: var(--plugin-faint);
}

.at-output {
  overflow-y: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  /* 宿主给整个桌面端设了 user-select: none，译文区要能选中复制，只在这里放开。 */
  user-select: text;
}

.at-placeholder {
  color: var(--plugin-faint);
  font-size: 12px;
}

.at-caret {
  display: inline-block;
  width: 2px;
  height: 14px;
  margin-left: 2px;
  vertical-align: -2px;
  background: var(--plugin-primary);
  animation: at-blink 1s steps(2, start) infinite;
}

@keyframes at-blink {
  to { visibility: hidden; }
}

.at-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
}

.at-status {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--plugin-muted);
  font-size: 11.5px;
}

.at-dot {
  flex: none;
  width: 7px;
  height: 7px;
  background: var(--plugin-line-strong);
  border-radius: 50%;
}

.at-dot.is-loading,
.at-dot.is-streaming {
  background: var(--plugin-primary);
  animation: at-pulse 1.1s ease-in-out infinite;
}

.at-dot.is-done { background: var(--plugin-primary); }
.at-dot.is-error { background: #ff453a; }

@keyframes at-pulse {
  50% { opacity: 0.25; }
}

.at-note {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.at-note.is-error {
  color: #ff453a;
}

.at-actions {
  display: flex;
  flex: none;
  gap: 8px;
}

.at-actions button {
  height: 32px;
  padding: 0 14px;
  color: var(--plugin-text);
  font-family: inherit;
  font-size: 12px;
  background: var(--plugin-control);
  border: 1px solid var(--plugin-line);
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.at-actions button:hover:not(:disabled) {
  background: var(--plugin-control-hover);
  border-color: var(--plugin-line-strong);
}

.at-actions button.is-primary {
  color: var(--plugin-primary-text);
  background: var(--plugin-primary);
  border-color: color-mix(in srgb, var(--plugin-primary) 88%, #000000);
}

.at-actions button.is-primary:hover:not(:disabled) {
  background: var(--plugin-primary-hover);
  border-color: var(--plugin-primary-hover);
}

.at-actions button:disabled {
  cursor: default;
  opacity: 0.42;
}

/* 窄窗口：双栏改上下排，免得两栏都窄到读不下去。 */
@media (max-width: 640px) {
  .at-panes {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
  }

  .at-model {
    display: none;
  }
}
</style>
