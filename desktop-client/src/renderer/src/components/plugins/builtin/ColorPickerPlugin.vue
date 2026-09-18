<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Keyboard, Pipette } from 'lucide-vue-next'

const props = withDefaults(defineProps<{
  detached?: boolean
  /** 本次进入的功能编码：pick_color 是「打开即全屏取色」，其余（main）才是面板本身。 */
  featureCode?: string
  /** 面板上那条全局取色快捷键的展示文案；空串表示没设。 */
  shortcutLabel?: string
  /** 是不是正在录这条全局快捷键（录制归宿主处理，这里只照着状态显示）。 */
  isRecordingShortcut?: boolean
  /** 宿主带下来的初始文本；取色面板用不到，声明出来免得落到根元素上。 */
  initialText?: string
}>(), { detached: false, featureCode: 'main', shortcutLabel: '', isRecordingShortcut: false, initialText: '' })
// 取色面板的进入方式、快捷键状态与窗口形态。

const emit = defineEmits<{
  status: [message: string]
  'start-feature-shortcut-recording': []
  'clear-feature-shortcut': []
}>()
// 状态提示、开始录制取色快捷键、清除取色快捷键。

const historyStorageKey = 'toolzen-color-panel-history'
// 最近取色在渲染层的存放键。
const historyLimit = 12
// 最近取色最多留几条。
const currentHex = ref('')
// 最近一次取到的颜色。
const copiedHex = ref('')
// 刚刚复制过的颜色（用来把按钮文案切成「已复制」）。
const recentColors = ref<string[]>([])
// 最近取色列表。
const pickerUnavailable = ref(false)
// 当前环境有没有屏幕取色能力。
const picking = ref(false)
// 是不是正在取色（挡住连点）。
const showPanel = computed(() => props.featureCode !== 'pick_color')
// 走功能指令进来（pick_color）时不留面板，取完就退回启动器。

/**
 * 规范化取色结果为六位大写 HEX。
 */
function normalizeHex(value: string): string {
  const raw = String(value || '').trim()
  // 原始颜色值。
  if (!raw) return ''
  const withHash = raw.startsWith('#') ? raw : `#${raw}`
  // 带井号的颜色值。
  const body = withHash.slice(1)
  // HEX 主体。
  if (/^[0-9a-fA-F]{3}$/.test(body)) {
    return `#${body.split('').map((character) => character + character).join('').toUpperCase()}`
  }
  return /^[0-9a-fA-F]{6}$/.test(body) ? `#${body.toUpperCase()}` : ''
}

/**
 * 把 HEX 转成 rgb() 文本，取色面板上给开发者看一眼。
 */
function toRgbText(hex: string): string {
  const body = hex.replace('#', '')
  // HEX 主体。
  if (body.length !== 6) return ''
  const red = Number.parseInt(body.slice(0, 2), 16)
  const green = Number.parseInt(body.slice(2, 4), 16)
  const blue = Number.parseInt(body.slice(4, 6), 16)
  return `rgb(${red}, ${green}, ${blue})`
}

/**
 * 关闭当前插件工作区。
 */
function closeWorkspace(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

/**
 * 读取最近取色。
 */
function loadHistory(): void {
  try {
    const parsed = JSON.parse(localStorage.getItem(historyStorageKey) || '[]')
    // 本地存的历史记录。
    recentColors.value = Array.isArray(parsed)
      ? parsed.map((item) => normalizeHex(String(item))).filter(Boolean).slice(0, historyLimit)
      : []
  } catch {
    // 存坏了就当没有历史，别让面板打不开。
    recentColors.value = []
  }
}

/**
 * 写入最近取色。
 */
function saveHistory(): void {
  try {
    localStorage.setItem(historyStorageKey, JSON.stringify(recentColors.value))
  } catch {
    // 写不进去只影响下次打开时的历史，面板本身还能用。
  }
}

/**
 * 记住一次取色结果：更新当前颜色并置顶历史。
 */
function rememberColor(hex: string): void {
  currentHex.value = hex
  recentColors.value = [hex, ...recentColors.value.filter((item) => item !== hex)].slice(0, historyLimit)
  saveHistory()
}

/**
 * 复制颜色并提示。
 */
async function copyHex(hex: string): Promise<void> {
  const copied = await window.toolzen.copyClipboard(hex)
  // 剪贴板有没有写进去。
  if (!copied) {
    emit('status', '复制失败，剪贴板不可用')
    return
  }
  copiedHex.value = hex
  emit('status', `已复制 ${hex} 到剪贴板`)
  window.setTimeout(() => {
    if (copiedHex.value === hex) copiedHex.value = ''
  }, 1600)
}

/**
 * 拉起全屏取色；用户取消时什么都不做。
 */
async function pickColor(): Promise<void> {
  if (picking.value) return
  picking.value = true
  try {
    const result = await window.toolzen.pickScreenColor()
    // 本次取色结果（null 表示取消）。
    const hex = normalizeHex(result?.sRGBHex || '')
    if (!hex) return
    rememberColor(hex)
    await copyHex(hex)
  } catch {
    emit('status', '屏幕取色失败，请检查系统屏幕录制权限')
  } finally {
    picking.value = false
  }
}

/**
 * 从搜索里的「全屏取色」进来：取完就退回启动器，把屏幕让给用户去粘贴。
 */
async function pickFromEntry(): Promise<void> {
  if (typeof window.toolzen.pickScreenColor !== 'function') {
    pickerUnavailable.value = true
    emit('status', '当前环境不支持屏幕取色')
    return
  }
  await pickColor()
  closeWorkspace()
}

onMounted(() => {
  loadHistory()
  if (!showPanel.value) void pickFromEntry()
})
</script>

<template>
  <div class="plugin-tool-workspace color-picker-workspace">
    <!-- 走「全屏取色」功能指令进来：不留面板，取完就走。 -->
    <section v-if="!showPanel" class="plugin-code-card color-picker-launch-state" role="status">
      <span class="color-picker-launch-icon" aria-hidden="true"><Pipette :size="24" /></span>
      <strong>{{ pickerUnavailable ? '无法启动屏幕取色' : '正在启动屏幕取色…' }}</strong>
    </section>
    <section v-else class="color-panel" aria-label="取色面板">
      <header class="color-panel-hero">
        <div class="color-panel-hero-copy">
          <h2>取色面板</h2>
          <p>点一下按钮，屏幕任意位置取色；取完自动复制 HEX 色值。</p>
        </div>
        <button type="button" class="plugin-tool-button plugin-tool-button-primary color-panel-pick" :disabled="picking" @click="pickColor">
          <Pipette :size="15" aria-hidden="true" />{{ picking ? '取色中…' : '全屏取色' }}
        </button>
      </header>

      <section class="color-panel-row color-panel-shortcut-row">
        <div class="color-panel-row-copy">
          <strong>取色快捷键</strong>
          <span>任意应用里按下即开始取色并复制；至少要带一个修饰键。</span>
        </div>
        <button
          type="button"
          class="color-panel-shortcut-chip"
          :class="{ recording: isRecordingShortcut }"
          @click="emit('start-feature-shortcut-recording')"
        >
          <Keyboard :size="14" aria-hidden="true" />
          <span>{{ isRecordingShortcut ? '请按下组合键...' : (shortcutLabel || '未设置') }}</span>
        </button>
        <button
          v-if="shortcutLabel && !isRecordingShortcut"
          type="button"
          class="plugin-tool-button color-panel-clear-shortcut"
          @click="emit('clear-feature-shortcut')"
        >清除</button>
      </section>

      <section class="color-panel-row color-panel-current" :class="{ 'is-empty': !currentHex }">
        <span class="color-panel-swatch color-panel-current-swatch" :style="currentHex ? { background: currentHex } : undefined" aria-hidden="true"></span>
        <div class="color-panel-row-copy">
          <strong class="color-panel-hex">{{ currentHex || '还没有取过色' }}</strong>
          <span class="color-panel-rgb">{{ currentHex ? toRgbText(currentHex) : '取一次颜色就会出现在这里' }}</span>
        </div>
        <button v-if="currentHex" type="button" class="plugin-tool-button" @click="copyHex(currentHex)">{{ copiedHex === currentHex ? '已复制' : '复制' }}</button>
      </section>

      <section v-if="recentColors.length" class="color-panel-recent">
        <span class="color-panel-recent-title">最近取色</span>
        <div class="color-panel-recent-list">
          <button
            v-for="hex in recentColors"
            :key="hex"
            type="button"
            class="color-panel-recent-item"
            :title="hex + '（点击复制）'"
            @click="copyHex(hex)"
          >
            <span class="color-panel-swatch" :style="{ background: hex }" aria-hidden="true"></span>
            <span>{{ hex }}</span>
          </button>
        </div>
      </section>
    </section>
  </div>
</template>
