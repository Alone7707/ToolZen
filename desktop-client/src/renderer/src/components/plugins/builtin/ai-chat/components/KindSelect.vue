<script setup>
/**
 * 协议下拉（接口协议）。
 *
 * 为什么不用原生 `<select>`：`<option>` 的排版由系统画，塞不进内联 svg——协议要显示各家的
 * 官方标志（OpenAI 的黑白标、Claude 的橙标、Gemini 的彩色渐变标），原生 option 里只能放纯文本，
 * 之前退而求其次用了 🟦🟠🟢 方块，用户根本看不出是哪家。所以自己画一层浮层，行内用 flex 摆标志。
 *
 * 交互照 ModelSelect.vue 那套补齐原生白送的行为：上下键选、回车确认、Esc 关、点外面关、
 * 展开时按上下剩余空间决定往上还是往下弹。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { KIND_META, KIND_ORDER } from '../core/presets'

const props = defineProps({
  modelValue: { type: String, default: 'openai' },
  disabled: { type: Boolean, default: false },
  /** 触发器下方的悬停说明。 */
  hint: { type: String, default: '' }
})
const emit = defineEmits(['update:modelValue', 'change'])

const open = ref(false)
const rootEl = ref(null)
const listEl = ref(null)
// 键盘高亮的序号；-1 表示没有高亮项。
const activeIndex = ref(-1)
const dropUp = ref(false)
// 浮层能占的高度，展开时按当前位置算一次。
const panelMaxHeight = ref(240)

/** 可选项：只有 KIND_ORDER 里的三种是用户能选的（平台内置不在其中）。 */
const options = computed(() => KIND_ORDER.map((kind) => ({ kind, meta: KIND_META[kind] })))

/** 当前选中的那一项。 */
const selected = computed(() => options.value.find((item) => item.kind === props.modelValue) || options.value[0])

/** 按标志的配置算出内联 svg 要用的属性（颜色 / 渐变）。 */
function logoAttrs(meta, index) {
  const logo = meta.logo || {}
  if (logo.gradient) {
    // 渐变标志（Gemini）需要各自的 defs id，多个下拉同时开着也不能互相串。
    return { fill: `url(#tz-kind-grad-${index})` }
  }
  // 单色标志：给了 color 就用品牌色，没给就跟随文字色（OpenAI 官方就是黑白标）。
  return { fill: logo.color || 'currentColor' }
}

async function openPanel() {
  if (props.disabled) return
  const rect = rootEl.value?.getBoundingClientRect()
  if (rect) {
    const above = rect.top
    const below = window.innerHeight - rect.bottom
    dropUp.value = above > below
    // 插件最外层是 overflow:hidden，探出去的部分会被裁掉；窗口矮时压低浮层高度让它自己滚。
    panelMaxHeight.value = Math.max(120, Math.min(240, (dropUp.value ? above : below) - 14))
  }
  open.value = true
  const current = options.value.findIndex((item) => item.kind === props.modelValue)
  activeIndex.value = current >= 0 ? current : 0
  await nextTick()
  scrollActiveIntoView()
}

function close() {
  open.value = false
  activeIndex.value = -1
}

function toggle() {
  if (open.value) close()
  else void openPanel()
}

function pick(option) {
  if (!option) return
  const changed = option.kind !== props.modelValue
  emit('update:modelValue', option.kind)
  close()
  // 和原生 select 的 change 语义对齐：只有真的换了协议才通知（调用方要清候选模型池）。
  if (changed) emit('change', option.kind)
}

/** 上下键移动高亮，越界停在两端不绕圈。 */
async function move(step) {
  const total = options.value.length
  if (!total) return
  if (!open.value) {
    await openPanel()
    return
  }
  activeIndex.value = Math.max(0, Math.min(total - 1, activeIndex.value + step))
  await nextTick()
  scrollActiveIntoView()
}

/** 把高亮项滚进可视区。 */
function scrollActiveIntoView() {
  const list = listEl.value
  if (!list) return
  const node = list.children[activeIndex.value]
  if (!node) return
  const top = node.offsetTop
  const bottom = top + node.offsetHeight
  if (top < list.scrollTop) list.scrollTop = top
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
}

function onKeydown(event) {
  if (props.disabled) return
  const key = event.key
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    void move(key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (key === 'Home' || key === 'End') {
    if (!open.value) return
    event.preventDefault()
    activeIndex.value = key === 'Home' ? 0 : options.value.length - 1
    void nextTick(scrollActiveIntoView)
    return
  }
  if (key === 'Enter' || key === ' ') {
    event.preventDefault()
    if (!open.value) void openPanel()
    else pick(options.value[activeIndex.value])
    return
  }
  if (key === 'Escape' && open.value) {
    // 别往上冒：聊天界面那层 Esc（停止生成 / 关面板）不该跟着一起触发。
    event.preventDefault()
    event.stopPropagation()
    close()
  }
  if (key === 'Tab' && open.value) close()
}

/** 点到浮层和触发器之外就收起来。 */
function onDocumentPointerDown(event) {
  if (!rootEl.value || rootEl.value.contains(event.target)) return
  close()
}

// 监听只在展开期间挂着。
watch(open, (value) => {
  if (value) document.addEventListener('mousedown', onDocumentPointerDown, true)
  else document.removeEventListener('mousedown', onDocumentPointerDown, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocumentPointerDown, true)
})
</script>

<template>
  <div ref="rootEl" class="tz-kind" :class="{ 'is-open': open, 'is-disabled': disabled }" @keydown="onKeydown">
    <button
      type="button"
      class="tz-kind__trigger"
      :disabled="disabled"
      :title="hint"
      aria-haspopup="listbox"
      :aria-expanded="open ? 'true' : 'false'"
      @click="toggle"
    >
      <svg
        v-if="selected && selected.meta.logo"
        class="tz-kind__logo"
        :viewBox="selected.meta.logo.viewBox"
        aria-hidden="true"
      >
        <defs v-if="selected.meta.logo.gradient">
          <linearGradient :id="`tz-kind-grad-cur`" x1="0" y1="0" x2="1" y2="1">
            <stop v-for="(color, i) in selected.meta.logo.gradient" :key="i" :offset="`${(i / (selected.meta.logo.gradient.length - 1)) * 100}%`" :stop-color="color" />
          </linearGradient>
        </defs>
        <path :d="selected.meta.logo.path" :fill="selected.meta.logo.gradient ? 'url(#tz-kind-grad-cur)' : (selected.meta.logo.color || 'currentColor')" />
      </svg>
      <span class="tz-kind__label">{{ selected ? selected.meta.label : '' }}</span>
      <svg class="tz-kind__caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>

    <div
      v-if="open"
      class="tz-kind__panel"
      :class="dropUp ? 'is-up' : 'is-down'"
      :style="{ maxHeight: `${panelMaxHeight}px` }"
      role="listbox"
    >
      <button
        v-for="(option, index) in options"
        :key="option.kind"
        type="button"
        class="tz-kind__option"
        :class="{ 'is-active': index === activeIndex, 'is-selected': option.kind === modelValue }"
        role="option"
        :aria-selected="option.kind === modelValue ? 'true' : 'false'"
        @click="pick(option)"
        @mousemove="activeIndex = index"
      >
        <svg v-if="option.meta.logo" class="tz-kind__logo" :viewBox="option.meta.logo.viewBox" aria-hidden="true">
          <defs v-if="option.meta.logo.gradient">
            <linearGradient :id="`tz-kind-grad-${index}`" x1="0" y1="0" x2="1" y2="1">
              <stop v-for="(color, i) in option.meta.logo.gradient" :key="i" :offset="`${(i / (option.meta.logo.gradient.length - 1)) * 100}%`" :stop-color="color" />
            </linearGradient>
          </defs>
          <path :d="option.meta.logo.path" :fill="logoAttrs(option.meta, index).fill" />
        </svg>
        <span class="tz-kind__option-label">{{ option.meta.label }}</span>
        <svg v-if="option.kind === modelValue" class="tz-kind__check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="m5 13 4 4L19 7" />
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.tz-kind {
  position: relative;
  display: inline-flex;
  width: 100%;
  min-width: 0;
}
.tz-kind__trigger {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 32px;
  min-width: 0;
  padding: 6px 9px;
  border: 1px solid var(--tz-border);
  border-radius: 7px;
  background: var(--tz-panel);
  color: var(--tz-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s;
}
.tz-kind__trigger:hover:not(:disabled),
.tz-kind.is-open .tz-kind__trigger {
  border-color: var(--tz-accent);
}
.tz-kind__trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.tz-kind__trigger:focus-visible {
  outline: 2px solid var(--tz-accent);
  outline-offset: 1px;
}
.tz-kind__label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tz-kind__caret {
  flex: 0 0 auto;
  width: 13px;
  height: 13px;
  color: var(--tz-text-3);
  transition: transform 0.16s;
}
.tz-kind.is-open .tz-kind__caret {
  transform: rotate(180deg);
}
.tz-kind__logo {
  flex: 0 0 auto;
  width: 15px;
  height: 15px;
  /* 标志用 currentColor 画（OpenAI 官方就是跟随文字色的黑白标），这里把颜色钉在文字色上：
     选中行整体是强调色，不钉住的话官标会被一起染蓝，看着就不像官方标志了。
     选中态靠行背景与右侧对勾表达。 */
  color: var(--tz-text);
}
.tz-kind__panel {
  position: absolute;
  left: 0;
  z-index: 40;
  min-width: 100%;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--tz-border);
  border-radius: 10px;
  background: var(--tz-panel);
  box-shadow: var(--tz-shadow);
}
.tz-kind__panel.is-up {
  bottom: calc(100% + 6px);
}
.tz-kind__panel.is-down {
  top: calc(100% + 6px);
}
.tz-kind__option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--tz-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.tz-kind__option.is-active {
  background: var(--tz-panel-2);
}
.tz-kind__option.is-selected {
  color: var(--tz-accent);
}
.tz-kind__option-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tz-kind__check {
  flex: 0 0 auto;
  width: 13px;
  height: 13px;
}
</style>
