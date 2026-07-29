/**
 * 官方 Demo 远程 Vue 插件：JSON
 * 带行号的代码编辑器；粘贴自动格式化；支持 URL Params 转 JSON 与 initialText。
 */
import { convertUrlParamsToJson } from './url-params.mjs?v=1.1.0'

const { defineComponent, ref, computed, watch, h, nextTick } = window.Vue

/**
 * 尝试格式化 JSON；失败返回 null。
 */
function tryPrettyJson(text) {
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
 * 尝试压缩 JSON；失败返回 null。
 */
function tryCompressJson(text) {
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
 * 将宿主带入文本填入编辑区（能格式化则先格式化）。
 */
function seedContent(text) {
  const raw = String(text || '').trim()
  // 宿主初始文本。
  if (!raw) return { value: '', status: '' }
  const pretty = tryPrettyJson(raw)
  // 格式化结果。
  if (pretty != null) return { value: pretty, status: '已自动格式化' }
  const paramsJson = convertUrlParamsToJson(raw)
  // URL Params 转换结果。
  if (paramsJson != null) return { value: paramsJson, status: '已自动将 URL Params 转为 JSON' }
  return { value: raw, status: '' }
}

const JsonPlugin = defineComponent({
  name: 'JsonPlugin',
  props: {
    config: { type: Object, default: () => ({}) },
    initialText: { type: String, default: '' }
  },
  setup(props) {
    const seeded = seedContent(props.initialText)
    // 打开时带入内容。
    const content = ref(seeded.value)
    // 编辑区内容。
    const error = ref('')
    // 错误信息。
    const status = ref(seeded.status)
    // 状态提示。
    const textareaRef = ref(null)
    // 编辑区 textarea。
    const gutterRef = ref(null)
    // 行号栏。

    const lineNumbers = computed(() => {
      const count = Math.max(1, String(content.value || '').split('\n').length)
      // 至少显示 1 行。
      return Array.from({ length: count }, (_, index) => index + 1)
    })

    const gutterWidth = computed(() => {
      const digits = String(lineNumbers.value.length).length
      // 行号位数决定行号栏宽度。
      return Math.max(36, 12 + digits * 9)
    })

    watch(
      () => props.initialText,
      (nextText) => {
        if (!nextText || !String(nextText).trim()) return
        const next = seedContent(nextText)
        // 新的宿主带入内容。
        content.value = next.value
        status.value = next.status
        error.value = ''
      }
    )

    const syncGutterScroll = () => {
      const textarea = textareaRef.value
      // 当前编辑区。
      const gutter = gutterRef.value
      // 当前行号栏。
      if (!textarea || !gutter) return
      gutter.scrollTop = textarea.scrollTop
    }

    const setTextareaRef = (element) => {
      textareaRef.value = element
      // 绑定后同步一次滚动。
      nextTick(syncGutterScroll)
    }

    const setGutterRef = (element) => {
      gutterRef.value = element
      nextTick(syncGutterScroll)
    }

    const formatInPlace = () => {
      const pretty = tryPrettyJson(content.value)
      // 格式化结果。
      if (pretty == null) {
        try {
          JSON.parse(String(content.value || '').trim() || 'null')
          error.value = '无法格式化'
        } catch (err) {
          error.value = err instanceof Error ? err.message : String(err)
        }
        status.value = ''
        return
      }
      content.value = pretty
      error.value = ''
      status.value = '已格式化'
    }

    const compressInPlace = () => {
      const compressed = tryCompressJson(content.value)
      // 压缩结果。
      if (compressed == null) {
        try {
          JSON.parse(String(content.value || '').trim() || 'null')
          error.value = '无法压缩'
        } catch (err) {
          error.value = err instanceof Error ? err.message : String(err)
        }
        status.value = ''
        return
      }
      content.value = compressed
      error.value = ''
      status.value = '已压缩'
    }

    const validateOnly = () => {
      try {
        JSON.parse(String(content.value || '').trim() || 'null')
        error.value = ''
        status.value = 'JSON 合法'
      } catch (err) {
        error.value = err instanceof Error ? err.message : String(err)
        status.value = ''
      }
    }

    /**
     * 将编辑区中的 URL Params 转换为格式化 JSON。
     */
    const convertUrlParamsInPlace = () => {
      const converted = convertUrlParamsToJson(content.value)
      // URL Params 转换结果。
      if (converted == null) {
        error.value = '未识别到 URL Params，请输入完整 URL、?a=1&b=2 或 a=1&b=2'
        status.value = ''
        return
      }
      content.value = converted
      error.value = ''
      status.value = '已将 URL Params 转为 JSON'
    }

    const onPaste = (event) => {
      const clipboardText = event.clipboardData?.getData('text') || ''
      // 剪贴板文本。
      if (!clipboardText.trim()) return
      const pretty = tryPrettyJson(clipboardText)
      // 格式化后的粘贴内容。
      const paramsJson = pretty == null ? convertUrlParamsToJson(clipboardText) : null
      // URL Params 粘贴转换结果。
      if (pretty == null && paramsJson == null) return
      event.preventDefault()
      content.value = pretty ?? paramsJson
      error.value = ''
      status.value = pretty != null ? '已粘贴并格式化' : '已粘贴并将 URL Params 转为 JSON'
    }

    const copyContent = async () => {
      if (!content.value) return
      try {
        await navigator.clipboard.writeText(content.value)
        status.value = '已复制'
        error.value = ''
      } catch {
        error.value = '复制失败'
      }
    }

    const clearContent = () => {
      content.value = ''
      error.value = ''
      status.value = ''
    }

    const onKeydown = (event) => {
      if (event.ctrlKey && event.key === 'Enter') {
        event.preventDefault()
        formatInPlace()
        return
      }
      if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return
      event.preventDefault()
      const target = event.target
      // 当前 textarea。
      if (!target || typeof target.selectionStart !== 'number') return
      const start = target.selectionStart
      // 选区起点。
      const end = target.selectionEnd
      // 选区终点。
      const indent = '  '
      // 两空格缩进。
      const value = String(content.value || '')
      // 当前文本。
      content.value = value.slice(0, start) + indent + value.slice(end)
      nextTick(() => {
        target.selectionStart = target.selectionEnd = start + indent.length
      })
    }

    return () =>
      h('div', { class: 'encoding-workspace remote-json-workspace remote-json-single' }, [
        h('header', { class: 'encoding-workspace-head' }, [
          h('div', { class: 'encoding-tabs' }, [
            h('span', { class: 'encoding-parent-tab' }, [
              h('span', { class: 'remote-json-tab-icon', 'aria-hidden': 'true' }, '{}'),
              'JSON'
            ]),
            h('span', { class: 'encoding-current-tab' }, '格式化')
          ]),
          h('div', { class: 'encoding-head-actions' }, [
            h('span', { class: 'encoding-brand-icon remote-json-brand-icon', 'aria-hidden': 'true' }, '{}')
          ])
        ]),
        h('section', { class: 'encoding-input-panel remote-json-single-panel' }, [
          h('div', { class: 'remote-json-editor' }, [
            h(
              'div',
              {
                class: 'remote-json-gutter',
                ref: setGutterRef,
                style: { width: gutterWidth.value + 'px' },
                'aria-hidden': 'true'
              },
              lineNumbers.value.map((line) => h('span', { class: 'remote-json-line-no', key: line }, String(line)))
            ),
            h('textarea', {
              ref: setTextareaRef,
              class: 'remote-json-code',
              value: content.value,
              spellcheck: false,
              wrap: 'off',
              placeholder: '粘贴 JSON 或 URL Params，将自动转换填入…',
              onInput: (event) => {
                content.value = event.target.value
                status.value = ''
                nextTick(syncGutterScroll)
              },
              onScroll: syncGutterScroll,
              onPaste,
              onKeydown
            })
          ]),
          h('div', { class: 'encoding-panel-actions' }, [
            h('button', { type: 'button', onClick: formatInPlace }, '格式化'),
            h('button', { type: 'button', class: 'remote-json-secondary-btn', onClick: convertUrlParamsInPlace }, 'URL Params 转 JSON'),
            h('button', { type: 'button', class: 'remote-json-secondary-btn', onClick: compressInPlace }, '压缩'),
            h('button', { type: 'button', class: 'remote-json-secondary-btn', onClick: validateOnly }, '校验'),
            h('button', { type: 'button', class: 'remote-json-secondary-btn', onClick: copyContent, disabled: !content.value }, '复制'),
            h('button', { type: 'button', class: 'remote-json-secondary-btn', onClick: clearContent, disabled: !content.value }, '清空')
          ]),
          error.value ? h('p', { class: 'remote-json-error' }, error.value) : null,
          status.value && !error.value ? h('p', { class: 'remote-json-status' }, status.value) : null
        ])
      ])
  }
})

export default JsonPlugin
