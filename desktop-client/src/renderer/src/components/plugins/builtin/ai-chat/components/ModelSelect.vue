<script setup>
/**
 * 模型下拉。
 *
 * 为什么不用原生 `<select>`：原生 `<option>` 的排版由系统画，塞不进「左边模型名、右边剩余
 * 次数」这种两端对齐的行——Chromium 里给 option 加 display:flex / justify-content 是彻底
 * 无效的（背景色之外几乎什么都改不动）。所以这里自己画一层浮层，行内用 flex 两端对齐。
 *
 * 换来的代价是键盘与失焦这些原生白送的行为得自己补：上下键选、回车确认、Esc 关、点外面关。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps({
  modelValue: { type: String, default: '' },
  /**
   * 分组后的选项：
   * `[{ label, refreshable, options: [{ value, label, mark, note, noteTone, title, disabled }] }]`
   * label 留空则不画分组标题（生图那边只有一组，画出来是多余的）。
   * refreshable 为真时，分组标题右侧多一个刷新按钮，点击时抛 refresh 事件。
   */
  groups: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false },
  placeholder: { type: String, default: '选择…' },
  /** 触发器的悬停说明。 */
  hint: { type: String, default: '' },
  /** 触发器最左边加一个状态圆点（生图面板那种大号表单控件的样子）。 */
  dot: { type: Boolean, default: false },
  /** 刷新中：按钮转起来并禁用，免得连点。 */
  refreshing: { type: Boolean, default: false },
  /** 顶部要不要一条搜索框。模型少的地方（生图）不摆，省得空占一行。 */
  searchable: { type: Boolean, default: false },
  /** 搜索框的占位文案。 */
  searchPlaceholder: { type: String, default: '搜索模型…' }
})
const emit = defineEmits(['update:modelValue', 'refresh'])

const open = ref(false)
const rootEl = ref(null)
const panelEl = ref(null)
const listEl = ref(null)
// 选项所在的滚动容器；粘性分组标题、键盘滚动都认它。
const searchEl = ref(null)
// 搜索输入框。
const query = ref('')
// 当前搜索词。
// 键盘高亮的序号，按拉平后的顺序算；-1 表示没有高亮项。
const activeIndex = ref(-1)
const dropUp = ref(true)
// 浮层能占的高度，展开时按当前位置算一次。
const panelMaxHeight = ref(264)

/** 这一项是否命中搜索词。模型显示名与上游模型名都算——用户记得住哪个就搜哪个。 */
function optionMatches(option, keyword) {
  const label = String(option.label || '').toLowerCase()
  // 模型显示名。
  const id = String(option.value || '').split('::').pop().toLowerCase()
  // 上游模型名（值形如 `服务商ID::模型ID`）。
  return label.includes(keyword) || id.includes(keyword)
}

/** 过滤后的分组；没搜时就原样。命不中的整组不画，免得留一串空标题。 */
const visibleGroups = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return props.groups
  return props.groups
    .map((group) => {
      // 分组名（服务商名）命中的话整组留下：搜「平台内置」就该把这组模型全列出来，
      // 而不是一个都不剩——用户记得住服务商名、未必记得住具体模型叫什么。
      if (String(group.label || '').toLowerCase().includes(keyword)) return group
      return { ...group, options: (group.options || []).filter((option) => optionMatches(option, keyword)) }
    })
    .filter((group) => group.options.length > 0)
})

/** 拉平成一维：上下键和高亮都按这个顺序走，不用管它落在哪一组里。 */
const flatOptions = computed(() => visibleGroups.value.flatMap((group) => group.options || []))

/** 当前选中项；值对不上（模型被下架了）就返回 null，触发器显示占位文案。 */
const selected = computed(() => flatOptions.value.find((item) => item.value === props.modelValue) || null)

/** 某个值在拉平列表里的序号。 */
function indexOfValue(value) {
  return flatOptions.value.findIndex((item) => item.value === value)
}

/** 把高亮项滚进可视区，键盘翻到列表外时不至于「没反应」。 */
function scrollActiveIntoView() {
  const list = listEl.value
  if (!list || activeIndex.value < 0) return
  const node = list.querySelector(`[data-index="${activeIndex.value}"]`)
  if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' })
}

async function openPanel() {
  if (props.disabled) return
  // 默认往上弹：这个下拉多数时候贴在窗口底部的输入区上，往下弹会被窗口边缘切掉。
  // 只有下方空间明显更充裕时才朝下（生图面板里它在顶部）。
  const rect = rootEl.value ? rootEl.value.getBoundingClientRect() : null
  if (rect) {
    const above = rect.top
    const below = window.innerHeight - rect.bottom
    dropUp.value = above > below
    // 插件最外层是 overflow:hidden，探出去的部分会被直接切掉而不是浮在上面。
    // 所以窗口矮的时候把浮层压到放得下的高度，让它自己滚，而不是被裁掉一半。
    panelMaxHeight.value = Math.max(150, Math.min(264, (dropUp.value ? above : below) - 14))
  }
  query.value = ''
  open.value = true
  const current = indexOfValue(props.modelValue)
  activeIndex.value = current >= 0 ? current : 0
  await nextTick()
  // 有搜索框就把光标放进去：想筛就打字，不想筛直接上下键也行（键盘事件冒泡到根节点统一处理）。
  if (props.searchable && searchEl.value) searchEl.value.focus()
  scrollActiveIntoView()
}

function close() {
  open.value = false
  activeIndex.value = -1
  // 收起时清掉搜索词：下次打开又看到完整清单，而不是上次筛剩下的。
  query.value = ''
}

function toggle() {
  if (open.value) close()
  else void openPanel()
}

function pick(option) {
  if (!option || option.disabled) return
  emit('update:modelValue', option.value)
  close()
}

/** 上下键移动高亮，越界就停在两端，不绕圈——绕圈在长列表里很容易让人找不着自己在哪。 */
async function move(step) {
  const total = flatOptions.value.length
  if (!total) return
  if (!open.value) {
    await openPanel()
    return
  }
  const next = Math.min(total - 1, Math.max(0, activeIndex.value + step))
  activeIndex.value = next
  await nextTick()
  scrollActiveIntoView()
}

function onKeydown(event) {
  if (props.disabled) return
  const key = event.key
  // 焦点在搜索框里时，空格与 Home/End 得留给输入本身（打空格、跳到行首行尾），
  // 上下键和回车则照旧用来在列表里走并选中——这也是各家可搜索下拉的通行做法。
  const typing = event.target instanceof HTMLInputElement
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    void move(key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (key === 'Home' || key === 'End') {
    if (typing || !open.value) return
    event.preventDefault()
    activeIndex.value = key === 'Home' ? 0 : flatOptions.value.length - 1
    void nextTick(scrollActiveIntoView)
    return
  }
  if (key === 'Enter' || key === ' ') {
    if (key === ' ' && typing) return
    event.preventDefault()
    if (!open.value) void openPanel()
    else pick(flatOptions.value[activeIndex.value])
    return
  }
  if (key === 'Escape' && open.value) {
    // 别往上冒：不然聊天界面那层 Esc（停止生成 / 关面板）会跟着一起触发。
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

// 监听只在展开期间挂着：常驻一个 document 级监听没必要，而且这个插件可能同时开好几个实例。
watch(open, (value) => {
  if (value) document.addEventListener('mousedown', onDocumentPointerDown, true)
  else document.removeEventListener('mousedown', onDocumentPointerDown, true)
})

// 选项没了（换了账号 / 后台下架）就把浮层关掉，别留个空壳浮在界面上。
// 认的是原始分组而不是过滤后的：搜索没命中时过滤结果也是空的，那种情况该留在原地提示「没找到」，
// 不能把浮层一起收掉。
watch(
  () => props.groups,
  (list) => {
    if (open.value && !list.length) close()
  }
)

// 换了搜索词就重新从头开始：高亮落在第一条命中项上，列表也滚回顶部，
// 否则上一个词留下的高亮位置在新结果里毫无意义（甚至越界）。
watch(query, async () => {
  if (!open.value) return
  activeIndex.value = 0
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = 0
})

// 展开着的时候被禁用（开始生成回复了），顺手收起来：留在那儿也点不动了。
watch(
  () => props.disabled,
  (value) => {
    if (value && open.value) close()
  }
)

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocumentPointerDown, true)
})
</script>

<template>
  <div
    ref="rootEl"
    class="tz-select"
    :class="{ 'is-open': open, 'is-disabled': disabled }"
    @keydown="onKeydown"
  >
    <button
      type="button"
      class="tz-select__trigger"
      :disabled="disabled"
      :title="hint"
      aria-haspopup="listbox"
      :aria-expanded="open ? 'true' : 'false'"
      @click="toggle"
    >
      <span v-if="dot" class="tz-select__dot" aria-hidden="true"></span>
      <span class="tz-select__current">
        {{ selected ? `${selected.label}${selected.mark || ''}` : placeholder }}
      </span>
      <svg class="tz-select__caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>

    <div
      v-if="open"
      ref="panelEl"
      class="tz-select__panel"
      :class="dropUp ? 'is-up' : 'is-down'"
      :style="{ maxHeight: `${panelMaxHeight}px` }"
      role="listbox"
    >
      <!-- 搜索框摆在滚动区之外：列表滚到底也还看得见、点得到 -->
      <div v-if="searchable" class="tz-select__search">
        <svg class="tz-select__search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          ref="searchEl"
          v-model="query"
          class="tz-select__search-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          :placeholder="searchPlaceholder"
          aria-label="搜索模型"
        />
        <button v-if="query" type="button" class="tz-select__search-clear" title="清空" @click="query = ''">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      </div>

      <div ref="listEl" class="tz-select__list plugin-scroll">
        <template v-for="(group, gi) in visibleGroups" :key="group.label || `g${gi}`">
          <div v-if="group.label || group.refreshable" class="tz-select__group">
            <span class="tz-select__group-label">{{ group.label }}</span>
            <!-- 平台那组的模型由后台维护，可能在你开着的时候被改动，给个就地重拉的口子 -->
            <button
              v-if="group.refreshable"
              type="button"
              class="tz-select__group-refresh"
              :class="{ 'is-busy': refreshing }"
              :disabled="refreshing"
              :title="refreshing ? '正在拉取…' : '重新拉取后台的模型清单'"
              @click.stop="emit('refresh')"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
          </div>
          <div
            v-for="option in group.options"
            :key="option.value"
            class="tz-select__option"
            :class="{
              'is-active': indexOfValue(option.value) === activeIndex,
              'is-selected': option.value === modelValue,
              'is-disabled': option.disabled
            }"
            :data-index="indexOfValue(option.value)"
            role="option"
            :aria-selected="option.value === modelValue ? 'true' : 'false'"
            :title="option.title || ''"
            @mouseenter="activeIndex = indexOfValue(option.value)"
            @click="pick(option)"
          >
            <span class="tz-select__label">{{ option.label }}{{ option.mark || '' }}</span>
            <span
              v-if="option.note"
              class="tz-select__note"
              :class="`is-${option.noteTone || 'muted'}`"
            >
              {{ option.note }}
            </span>
          </div>
        </template>
        <!-- 搜不到和真没有是两回事，文案分开说，免得让人以为模型被删了 -->
        <div v-if="!flatOptions.length" class="tz-select__empty">
          {{ query.trim() ? `没有匹配「${query.trim()}」的模型` : '没有可用的模型' }}
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tz-select {
  position: relative;
  display: inline-flex;
  min-width: 0;
}
.tz-select__trigger {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 100%;
  /* 父级没给高度时的兜底，别缩成一行字那么扁 */
  min-height: 28px;
  min-width: 0;
  padding: 0 7px 0 9px;
  border: 1px solid var(--tz-border);
  border-radius: 7px;
  background: var(--tz-panel);
  color: var(--tz-text);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s;
}
.tz-select__trigger:hover:not(:disabled),
.tz-select.is-open .tz-select__trigger {
  border-color: var(--tz-accent);
}
.tz-select__trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.tz-select__trigger:focus-visible {
  outline: none;
  border-color: var(--tz-accent);
}
.tz-select__current {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
/* 「当前有这个模型」的小圆点，外面再套一圈同色淡光 */
.tz-select__dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--tz-accent);
  box-shadow: 0 0 0 4px var(--tz-primary-15, rgba(44, 181, 241, 0.15));
}
.tz-select__caret {
  flex: none;
  width: 13px;
  height: 13px;
  color: var(--tz-text-3);
  transition: transform 0.15s;
}
.tz-select.is-open .tz-select__caret {
  transform: rotate(180deg);
}

/* 浮层：宽度至少贴齐触发器，但允许被内容撑开——模型名后面还要放剩余次数 */
.tz-select__panel {
  position: absolute;
  left: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  min-width: 100%;
  max-width: 340px;
  /* 滚动交给里面那层：搜索框要一直看得见，分组标题要能粘在它的正下方 */
  overflow: hidden;
  padding: 4px;
  border: 1px solid var(--tz-border);
  border-radius: 10px;
  background: var(--tz-panel);
  box-shadow: var(--tz-shadow);
}
.tz-select__panel.is-up {
  bottom: calc(100% + 6px);
}
.tz-select__panel.is-down {
  top: calc(100% + 6px);
}
/* 搜索框固定在滚动区之外：列表滚到底它还在 */
.tz-select__search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  /* 负外边距抵消面板的 padding，让下面那条分隔线通到浮层两边 */
  margin: -4px -4px 4px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--tz-border);
  color: var(--tz-text-3);
}
.tz-select__search-icon {
  flex: none;
  width: 13px;
  height: 13px;
}
.tz-select__search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--tz-text);
  font-size: 12px;
  line-height: 1.6;
}
.tz-select__search-input::placeholder {
  color: var(--tz-text-3);
}
.tz-select__search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: var(--tz-text-3);
}
.tz-select__search-clear:hover {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.tz-select__search-clear svg {
  width: 11px;
  height: 11px;
}
/* 选项区：唯一滚动的地方 */
.tz-select__list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
/* 分组标题：粘在列表顶部。模型一多就得滚，滚下去之后得知道自己在哪个服务商底下 */
.tz-select__group {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 3px;
  /* 粘住时必须是不透明底，不然下面的行会透上来 */
  background: var(--tz-panel);
  color: var(--tz-text-3);
  font-size: 11px;
  letter-spacing: 0.02em;
}
.tz-select__group-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tz-select__group-refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  margin: -3px -2px -3px 0;
  border-radius: 6px;
  /* 比分组标题稍深一档：它是个能点的控件，不该读起来像标题的一部分 */
  color: var(--tz-text-2);
}
.tz-select__group-refresh:hover:not(:disabled) {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.tz-select__group-refresh:disabled {
  cursor: default;
}
.tz-select__group-refresh svg {
  width: 13px;
  height: 13px;
}
/* 拉取中让图标转着，用户才知道点到了、正在等 */
.tz-select__group-refresh.is-busy svg {
  animation: tz-select-spin 0.8s linear infinite;
}
@keyframes tz-select-spin {
  to {
    transform: rotate(360deg);
  }
}
/* 关键的一行：模型名靠左、剩余次数靠右 */
.tz-select__option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 6px 8px;
  border-radius: 7px;
  color: var(--tz-text);
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
  white-space: nowrap;
}
.tz-select__option.is-active {
  background: var(--tz-panel-2);
}
.tz-select__option.is-selected {
  color: var(--tz-accent);
}
.tz-select__option.is-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.tz-select__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 次数不参与收缩：被挤掉一半的「剩 3/5」不如让左边的模型名先省略 */
.tz-select__note {
  flex: none;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.tz-select__note.is-muted {
  color: var(--tz-text-3);
}
.tz-select__note.is-danger {
  color: var(--tz-danger);
}
.tz-select__note.is-free {
  color: var(--tz-success);
}
.tz-select__empty {
  padding: 10px 8px;
  color: var(--tz-text-3);
  font-size: 12px;
  text-align: center;
}
</style>
