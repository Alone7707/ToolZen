<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { EditorState, StateEffect, StateField } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { codeFolding, foldAll, foldGutter, foldKeymap, forceParsing, HighlightStyle, syntaxHighlighting, unfoldAll } from '@codemirror/language'
import { json } from '@codemirror/lang-json'
import { Decoration, EditorView, keymap, lineNumbers, placeholder } from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { convertUrlParamsToJson } from '../../../utils/urlParams'
import { buildTypeScript, stripJsonComments } from '../../../utils/jsonText'

type SeededContent = { value: string; status: string; validJson: boolean }

/** 查找命中上限：超长文档上把所有命中都做成装饰会让渲染卡住。 */
const MAX_MATCHES = 2000

const props = withDefaults(defineProps<{ initialText?: string; detached?: boolean }>(), { initialText: '', detached: false })
// 宿主传入的初始文本及窗口形态。

const emit = defineEmits<{
  status: [message: string]
  detach: [options: { featureCode: string; initialText: string }]
}>()
// JSON 工具状态提示与分离事件。

/**
 * 请求把 JSON 插件分离为独立窗口。
 *
 * 入口是双击宿主标题栏（components/plugins/FrameBar.vue），双击落在宿主身上，
 * 但要带走的是编辑器里当下的文本——只有本组件知道，所以由宿主顺着 requestDetach 调下来。
 */
function requestDetach(): void {
  if (!props.detached) emit('detach', { featureCode: 'main', initialText: content.value })
}

defineExpose({ requestDetach })

/**
 * 尝试格式化 JSON，解析失败时返回 null。
 */
function tryPrettyJson(text: string): string | null {
  const raw = String(text || '').trim()
  // 待解析文本。
  if (!raw) return null
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return null
  }
}

/**
 * 尝试压缩 JSON，解析失败时返回 null。
 */
function tryCompressJson(text: string): string | null {
  const raw = String(text || '').trim()
  // 待解析文本。
  if (!raw) return null
  try {
    return JSON.stringify(JSON.parse(raw))
  } catch {
    return null
  }
}

/**
 * 归一化宿主带入内容，优先识别 JSON，其次识别 URL 参数。
 */
function seedContent(text: string): SeededContent {
  const raw = String(text || '').trim()
  // 宿主初始文本。
  if (!raw) return { value: '', status: '', validJson: false }
  const pretty = tryPrettyJson(raw)
  // JSON 格式化结果。
  if (pretty !== null) return { value: pretty, status: '已自动格式化', validJson: true }
  const paramsJson = convertUrlParamsToJson(raw)
  // URL 参数转换结果。
  if (paramsJson !== null) return { value: paramsJson, status: '已自动将 URL Params 转为 JSON', validJson: true }
  return { value: raw, status: '', validJson: false }
}

const initialSeed = seedContent(props.initialText)
// 首次打开时的编辑内容与状态。
const content = ref(initialSeed.value)
// 编辑器内容的唯一真值来源：底部按钮、分离窗口与状态栏都读它，编辑器只是它的视图。
const editorHostRef = ref<HTMLElement | null>(null)
// CodeMirror 挂载点。
const editorRef = shallowRef<EditorView | null>(null)
// 当前编辑器实例。
const contentStats = computed(() => `${Math.max(1, content.value.split('\n').length)} 行 · ${content.value.length} 字符`)
// 当前 JSON 内容的行数与字符数摘要。

// ---------- 编辑器 ----------

/**
 * 查找命中的装饰集。
 *
 * 用 StateField 而不是 ViewPlugin：装饰要跟着文档编辑一起映射（map(transaction.changes)），
 * 否则编辑一次之后高亮就会漂到错误的字符上。
 */
const setSearchDecorations = StateEffect.define<DecorationSet>()
const searchDecorationField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    const mapped = decorations.map(transaction.changes)
    // 本次事务若带了新的查找结果，以它为准；否则保留映射后的旧结果。
    for (const effect of transaction.effects) {
      if (effect.is(setSearchDecorations)) return effect.value
    }
    return mapped
  },
  provide: (field) => EditorView.decorations.from(field)
})

/** JSON 值类型着色，与原先树视图用同一套 CSS 变量，明暗主题都能跟着走。 */
const editorHighlight = HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--json-key)' },
  { tag: tags.string, color: 'var(--json-string)' },
  { tag: tags.number, color: 'var(--json-number)' },
  { tag: tags.bool, color: 'var(--json-boolean)' },
  { tag: tags.null, color: 'var(--json-null)' }
])

/**
 * 折叠箭头。
 *
 * 不用 foldGutter 默认的 `⌄` / `›` 字形：那是文本，行高由字体基线决定，在等宽字体里
 * 又细又偏上，看起来又小又歪。这里自绘 SVG 三角，尺寸与居中由 CSS 说了算。
 *
 * open 为 true 表示当前展开（点它会折叠）→ 朝下；false 表示已折叠 → 朝右。
 */
function foldMarkerDom(open: boolean): HTMLElement {
  const namespace = 'http://www.w3.org/2000/svg'
  // 外层 span：markerDOM 的契约是 HTMLElement，SVG 元素不满足，且它也好当 flex 居中的容器。
  const wrapper = document.createElement('span')
  wrapper.className = 'json-fold-marker'
  wrapper.setAttribute('role', 'img')
  wrapper.setAttribute('aria-label', open ? '折叠' : '展开')
  // 箭头画布。
  const svg = document.createElementNS(namespace, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '13')
  svg.setAttribute('height', '13')
  svg.setAttribute('aria-hidden', 'true')
  // 三角路径。
  const path = document.createElementNS(namespace, 'path')
  path.setAttribute('d', open ? 'M4 6.5 L8 11 L12 6.5' : 'M6.5 4 L11 8 L6.5 12')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '2')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(path)
  wrapper.appendChild(svg)
  return wrapper
}

/**
 * 编辑器外观。
 *
 * 行高恒为 24px、字号 13px，与插件里其它代码区一个节奏；gutter 与内容区共用同一个行高，
 * 折叠箭头才会和行号对齐。
 */
const editorTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--plugin-text)', fontSize: '13px', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { overflow: 'auto', fontFamily: '"SFMono-Regular", Consolas, "Cascadia Code", monospace', lineHeight: '24px' },
  '.cm-content': { padding: '18px 18px 18px 14px', caretColor: 'var(--plugin-primary)', userSelect: 'text' },
  '.cm-line': { padding: '0' },
  '.cm-gutters': {
    color: 'var(--plugin-faint)',
    backgroundColor: 'color-mix(in srgb, var(--plugin-control) 52%, transparent)',
    border: '0',
    borderRight: '1px solid var(--plugin-line)',
    // 行号与折叠箭头都是纯文本节点，不挡掉原生选择的话，连点箭头会触发多击选词/选行，
    // 把整片行号选蓝。gutter 本来就不可编辑，禁掉选择没有任何副作用。
    userSelect: 'none'
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '34px', padding: '0 8px 0 10px', textAlign: 'right' },
  // 折叠列：撑成 flex 容器把箭头压到行中线，否则 SVG 会贴着行顶。
  '.cm-foldGutter': { width: '20px' },
  '.cm-foldGutter .cm-gutterElement': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    padding: '0',
    color: 'var(--plugin-muted)',
    cursor: 'pointer'
  },
  '.cm-foldGutter .cm-gutterElement:hover': { color: 'var(--plugin-text)' },
  // 箭头本身是 inline 的 SVG，撑成块级并去掉行内基线带来的那几像素下移。
  '.cm-foldGutter .json-fold-marker': { display: 'flex', alignItems: 'center', justifyContent: 'center' },
  '.cm-foldGutter .json-fold-marker svg': { display: 'block' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--plugin-primary) 6%, transparent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--plugin-primary)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--plugin-primary) 24%, transparent)'
  },
  '.cm-foldPlaceholder': {
    padding: '0 4px',
    color: 'var(--plugin-muted)',
    backgroundColor: 'var(--plugin-control)',
    border: '1px solid var(--plugin-line)',
    borderRadius: '4px'
  },
  '.cm-json-find-hit': { backgroundColor: 'var(--json-find)', borderRadius: '2px' },
  '.cm-json-find-active': { backgroundColor: 'var(--json-find-active)', borderRadius: '2px' },
  '.cm-placeholder': { color: 'var(--plugin-faint)' }
})

const editorKeymap = keymap.of([
  {
    key: 'Ctrl-Enter',
    mac: 'Cmd-Enter',
    run: () => {
      formatInPlace()
      return true
    }
  },
  ...foldKeymap,
  indentWithTab,
  ...defaultKeymap,
  ...historyKeymap
])

/**
 * 粘贴时识别 JSON 或 URL 参数并整体替换。
 *
 * 返回 true 表示已处理，CodeMirror 就不会再把原文插进文档。
 */
function handleEditorPaste(event: ClipboardEvent, view: EditorView): boolean {
  const clipboardText = event.clipboardData?.getData('text') || ''
  // 剪贴板文本。
  if (!clipboardText.trim()) return false
  const pretty = tryPrettyJson(clipboardText)
  // JSON 粘贴格式化结果。
  const paramsJson = pretty === null ? convertUrlParamsToJson(clipboardText) : null
  // URL 参数粘贴转换结果。
  if (pretty === null && paramsJson === null) return false
  event.preventDefault()
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: pretty ?? paramsJson ?? '' } })
  emit('status', pretty !== null ? '已粘贴并格式化' : '已粘贴并将 URL Params 转为 JSON')
  return true
}

/** 建编辑器。折叠能力由 json() 的 foldNodeProp（对象/数组折叠到花括号内）加上 foldGutter 提供。 */
function createEditor(): void {
  const host = editorHostRef.value
  // 挂载点。
  if (!host) return
  editorRef.value = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: content.value,
      extensions: [
        lineNumbers(),
        // markerDOM 换掉默认字形；open 为 true 是「展开中」，点它会折叠。
        foldGutter({ markerDOM: (open) => foldMarkerDom(open) }),
        codeFolding(),
        history(),
        json(),
        syntaxHighlighting(editorHighlight),
        placeholder('粘贴 JSON 或 URL Params，将自动转换填入…'),
        searchDecorationField,
        EditorState.tabSize.of(2),
        editorKeymap,
        EditorView.domEventHandlers({ paste: handleEditorPaste }),
        // 用户编辑回写 content；外部写入走下面的 watch，两边靠文本比对避免回环。
        EditorView.updateListener.of((update) => {
          if (update.docChanged) content.value = update.state.doc.toString()
        }),
        editorTheme
      ]
    })
  })
}

// 外部改内容（格式化、压缩、清空、宿主带入）时整体换掉文档；文本相同就不动，免得打断光标与折叠状态。
watch(content, (next) => {
  const view = editorRef.value
  // 当前编辑器。
  if (!view || view.state.doc.toString() === next) return
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } })
})

/**
 * 应用新的宿主带入文本。
 */
function applyInitialText(text: string): void {
  if (!String(text || '').trim()) return
  const next = seedContent(text)
  // 新的编辑内容与状态。
  content.value = next.value
  if (next.status) emit('status', next.status)
}

watch(() => props.initialText, applyInitialText)

/** 展开全部折叠。 */
function expandAll(): void {
  const view = editorRef.value
  if (view) unfoldAll(view)
}

/** 折叠全部对象与数组。 */
function collapseAll(): void {
  const view = editorRef.value
  // 当前编辑器。
  if (!view) return
  // foldAll 读语法树；刚灌入的大文档可能还没解析完，先逼它解析一段，否则折不动。
  forceParsing(view, view.state.doc.length, 200)
  foldAll(view)
}

/**
 * 将编辑区内容格式化为缩进 JSON。
 */
function formatInPlace(): void {
  const pretty = tryPrettyJson(content.value)
  // 格式化结果。
  if (pretty === null) {
    validateOnly()
    return
  }
  content.value = pretty
  emit('status', '已格式化')
}

/**
 * 去掉 JSONC 风格的注释后回填。
 *
 * 允许带注释是为了兼容 VS Code 的 settings.json 这类文本——它们本身不是合法 JSON，
 * 直接格式化只会报解析错误。
 */
function stripCommentsInPlace(): void {
  const stripped = stripJsonComments(content.value)
  // 去注释结果。
  if (stripped === content.value) {
    emit('status', '没有可去除的注释')
    return
  }
  const pretty = tryPrettyJson(stripped)
  // 顺手格式化，去注释之后本来就是要看的。
  content.value = pretty ?? stripped
  emit('status', pretty === null ? '已去除注释（内容仍不是合法 JSON）' : '已去除注释')
}

/**
 * 压缩为单行 JSON 并复制到剪贴板。
 */
async function compressAndCopy(): Promise<void> {
  const compressed = tryCompressJson(content.value)
  // 压缩结果。
  if (compressed === null) {
    validateOnly()
    return
  }
  await copyText(compressed, '已压缩并复制')
}

/**
 * 压缩并把非 ASCII 字符转成 \uXXXX 转义后复制。
 *
 * 结果只进剪贴板、不回填编辑区：转义后的文本人眼几乎没法读，回填等于把工作区弄脏。
 * 用途是把 JSON 塞进只认 ASCII 的配置、命令行或旧系统。
 */
async function compressEscapedAndCopy(): Promise<void> {
  const compressed = tryCompressJson(content.value)
  // 压缩结果。
  if (compressed === null) {
    validateOnly()
    return
  }
  // 逐字符转义，只动非 ASCII——ASCII 部分保持原样，结果才是最短的。
  const escaped = compressed.replace(/[\u007f-\uffff]/g, (char) => {
    return '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')
  })
  await copyText(escaped, '已压缩转义并复制')
}

/**
 * 推导 TypeScript interface 并复制。
 */
async function copyTypeScript(): Promise<void> {
  const raw = String(content.value || '').trim()
  // 待解析文本。
  if (!raw) {
    emit('status', '内容为空，没有可推导的类型')
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    validateOnly()
    return
  }
  await copyText(buildTypeScript(parsed), '已复制 TypeScript 类型')
}

/**
 * 校验编辑区 JSON 并显示解析结果。
 */
function validateOnly(): void {
  try {
    JSON.parse(String(content.value || '').trim() || 'null')
    emit('status', 'JSON 合法')
  } catch (caught) {
    emit('status', caught instanceof Error ? caught.message : String(caught))
  }
}

/**
 * 把文本送进系统剪贴板并报状态。
 *
 * 四个「并复制」动作共用：只有成功提示不同，失败一律报复制失败。
 */
async function copyText(text: string, successStatus: string): Promise<void> {
  try {
    await window.toolzen.copyClipboard(text)
    emit('status', successStatus)
  } catch {
    emit('status', '复制失败')
  }
}

/**
 * 清空编辑区与状态。
 */
function clearContent(): void {
  content.value = ''
}

// ---------- 查找 ----------
const findOpen = ref(false)
const findQuery = ref('')
const findInputRef = ref<HTMLInputElement | null>(null)
const matchIndex = ref(0)
// 当前命中项在命中集里的序号。

/**
 * 全部命中区间。
 *
 * 大小写不敏感：JSON 里键名与字符串值的大小写经常对不上搜索词，逐字比对太苛刻。
 */
const matches = computed<Array<{ from: number; to: number }>>(() => {
  const keyword = findQuery.value
  // 当前搜索词。
  if (!keyword) return []
  const text = content.value.toLowerCase()
  // 待搜索的全文。
  const needle = keyword.toLowerCase()
  // 归一化后的搜索词。
  const hits: Array<{ from: number; to: number }> = []
  let from = 0
  for (;;) {
    const at = text.indexOf(needle, from)
    if (at < 0 || hits.length >= MAX_MATCHES) break
    hits.push({ from: at, to: at + keyword.length })
    from = at + needle.length
  }
  return hits
})

/** 命中总数。 */
const matchTotal = computed(() => matches.value.length)

/** 钳制后的当前命中下标：内容变短时 matchIndex 可能越界。 */
const activeMatchIndex = computed(() => Math.min(matchIndex.value, Math.max(0, matchTotal.value - 1)))

/** 把命中集写成编辑器装饰。 */
watch(
  [matches, activeMatchIndex],
  () => {
    const view = editorRef.value
    // 当前编辑器。
    if (!view) return
    const ranges = matches.value.map((hit, index) =>
      Decoration.mark({ class: index === activeMatchIndex.value ? 'cm-json-find-active' : 'cm-json-find-hit' }).range(hit.from, hit.to)
    )
    view.dispatch({ effects: setSearchDecorations.of(Decoration.set(ranges, true)) })
  },
  { immediate: true }
)

// 查找栏打开时把当前命中滚到视野中间。
watch([activeMatchIndex, matches, findOpen], () => {
  const view = editorRef.value
  // 当前编辑器。
  const hit = matches.value[activeMatchIndex.value]
  // 当前命中区间。
  if (!view || !findOpen.value || !hit) return
  view.dispatch({ effects: EditorView.scrollIntoView(hit.from, { y: 'center' }) })
})

/** 打开查找栏并把光标放进去。 */
function openFind(): void {
  findOpen.value = true
  void nextTick(() => {
    findInputRef.value?.focus()
    findInputRef.value?.select()
  })
}

/** 关闭查找栏，焦点交还给编辑器。 */
function closeFind(): void {
  findOpen.value = false
  void nextTick(() => editorRef.value?.focus())
}

/** 切到下一个/上一个命中项。 */
function stepMatch(step: number): void {
  const total = matchTotal.value
  if (!total) return
  matchIndex.value = (matchIndex.value + step + total) % total
}

/** 输入框里的键盘：Enter 下一个、Shift+Enter 上一个。 */
function handleFindInputKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  event.preventDefault()
  stepMatch(event.shiftKey ? -1 : 1)
}

/**
 * Ctrl+F：开查找栏。
 *
 * 挂在 window 上（而不是根元素）是为了覆盖「焦点掉到 body」的情况——点了卡片空白处之后焦点不在
 * 插件内，根元素根本不在事件路径上。宿主不处理 Ctrl+F，没有顺序冲突。
 * preventDefault 拦的是 Chromium 内置的 find-in-page。
 */
function handleGlobalFindKeydown(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.key !== 'f') return
  event.preventDefault()
  if (findOpen.value) {
    findInputRef.value?.focus()
    findInputRef.value?.select()
    return
  }
  openFind()
}

/**
 * Escape：关查找栏。
 *
 * **必须挂在捕获阶段，而且只在查找栏打开期间挂。**
 * 宿主 App.vue 在 window 冒泡阶段有个全局 keydown，它对 Escape 无条件接管，并且
 * `activeView !== 'search'` 时会切回启动器——也就是说 Esc 会把插件页整个关掉。
 * 捕获阶段跑在冒泡之前，能抢在宿主前把事件吃掉；冒泡阶段的 stopPropagation 挡不住
 * 同元素上已注册的其它监听，所以不能靠它。
 * 只在打开期间挂：平时按 Esc 该由宿主正常处理（关插件、退个人中心等）。
 */
function handleFindEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  closeFind()
}

watch(findOpen, (open) => {
  if (open) window.addEventListener('keydown', handleFindEscape, true)
  else window.removeEventListener('keydown', handleFindEscape, true)
})

// 搜索词或内容变了就把当前位置归零，否则序号可能越界。
watch([findQuery, content], () => {
  matchIndex.value = 0
})

onMounted(() => {
  createEditor()
  window.addEventListener('keydown', handleGlobalFindKeydown)
  if (initialSeed.status) emit('status', initialSeed.status)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalFindKeydown)
  window.removeEventListener('keydown', handleFindEscape, true)
  editorRef.value?.destroy()
  editorRef.value = null
})
</script>

<template>
  <div class="plugin-tool-workspace remote-json-workspace remote-json-single json-tool-workspace">
    <!-- 操作栏：全部动作按用途分成四组收在一行，右侧挂内容统计；查找栏跟在下面，不单独占栅格行。
         组内连成一体、组间用细分隔线：九个按钮散成九颗独立胶囊会显得又长又乱。 -->
    <div class="json-toolbar">
      <div class="json-toolbar-row">
        <div class="json-toolbar-actions">
          <!-- 主操作单独一组，保持最显眼 -->
          <div class="json-action-group">
            <button type="button" class="plugin-tool-button plugin-tool-button-primary" @click="formatInPlace">格式化</button>
          </div>

          <!-- 视图：折叠与展开成对 -->
          <div class="json-action-group">
            <button type="button" class="plugin-tool-button" @click="collapseAll">折叠全部</button>
            <button type="button" class="plugin-tool-button" @click="expandAll">展开全部</button>
          </div>

          <!-- 清洗 -->
          <div class="json-action-group">
            <button type="button" class="plugin-tool-button" @click="stripCommentsInPlace">去除注释</button>
          </div>

          <!-- 导出：三个「并复制」放一起 -->
          <div class="json-action-group">
            <button type="button" class="plugin-tool-button" @click="compressAndCopy">压缩JSON并复制</button>
            <button type="button" class="plugin-tool-button" @click="compressEscapedAndCopy">压缩转义JSON并复制</button>
            <button type="button" class="plugin-tool-button" @click="copyTypeScript">转TS并复制</button>
          </div>

          <!-- 辅助 -->
          <div class="json-action-group">
            <button type="button" class="plugin-tool-button" @click="validateOnly">校验</button>
            <button type="button" class="plugin-tool-button" :disabled="!content" @click="clearContent">清空</button>
          </div>
        </div>
        <span class="plugin-tool-status">{{ contentStats }}</span>
      </div>

      <div v-if="findOpen" class="json-find-bar">
        <input
          ref="findInputRef"
          v-model="findQuery"
          class="json-find-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="查找…"
          aria-label="查找"
          @keydown="handleFindInputKeydown"
        />
        <span class="json-find-count">
          {{ findQuery ? (matchTotal ? `${activeMatchIndex + 1}/${matchTotal}` : '无匹配') : '' }}
        </span>
        <button type="button" class="json-find-button" :disabled="!matchTotal" title="上一个 (Shift+Enter)" @click="stepMatch(-1)">↑</button>
        <button type="button" class="json-find-button" :disabled="!matchTotal" title="下一个 (Enter)" @click="stepMatch(1)">↓</button>
        <button type="button" class="json-find-button" title="关闭 (Esc)" @click="closeFind">✕</button>
      </div>
    </div>

    <!-- 单一 JSON 代码视图：行号、语法着色与行内折叠都由编辑器自己画 -->
    <section class="plugin-code-card remote-json-single-panel">
      <div ref="editorHostRef" class="json-editor-host"></div>
    </section>
  </div>
</template>
