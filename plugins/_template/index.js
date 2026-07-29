/**
 * AToolBox 远程 Vue 插件模板。
 * 只用 window.Vue；export default 组件；props: config, initialText, enterAction, api。
 * 详见 docs/plugin-spec.md 与 docs/plugin-dev-guide.md
 */
const { defineComponent, ref, watch, onMounted, h } = window.Vue

export default defineComponent({
  name: 'AToolBoxPluginTemplate',
  props: {
    config: { type: Object, default: () => ({}) },
    initialText: { type: String, default: '' },
    // feature cmds 命中信息：{ code, type: 'open'|'text'|'regex'|'over'|'img', payload }
    enterAction: { type: Object, default: null },
    // 宿主 API（copyText / showNotification / db / outPlugin / redirect …）
    api: { type: Object, default: null }
  },
  setup(props) {
    const text = ref(String(props.initialText || ''))
    // 编辑区内容。
    const status = ref('')
    // 状态提示。
    const enterInfo = ref('')
    // 最近一次进入动作说明。

    watch(
      () => props.initialText,
      (next) => {
        if (next == null) return
        text.value = String(next)
      }
    )

    onMounted(() => {
      // onPluginEnter：首次挂载与再次进入（redirect / 指令）都会触发。
      if (props.api?.onPluginEnter) {
        props.api.onPluginEnter((action) => {
          enterInfo.value = `enter: ${action.code} (${action.type})`
          if (action.payload) text.value = String(action.payload)
        })
      }
    })

    const copyText = async () => {
      if (!text.value) return
      try {
        if (props.api?.copyText) await props.api.copyText(text.value)
        else await navigator.clipboard.writeText(text.value)
        status.value = '已复制'
      } catch {
        status.value = '复制失败'
      }
    }

    const rememberDraft = () => {
      // db：按插件隔离的键值存储（重开插件仍在）。
      if (!props.api?.db) return
      props.api.db.put('draft', { text: text.value, savedAt: Date.now() })
      status.value = '草稿已保存'
    }

    const restoreDraft = () => {
      const draft = props.api?.db?.get('draft')
      // 上次保存的草稿。
      if (!draft || typeof draft.text !== 'string') {
        status.value = '暂无草稿'
        return
      }
      text.value = draft.text
      status.value = '已恢复草稿'
    }

    return () =>
      h('div', { class: 'encoding-workspace remote-json-workspace remote-json-single' }, [
        h('header', { class: 'encoding-workspace-head' }, [
          h('div', { class: 'encoding-tabs' }, [
            h('span', { class: 'encoding-parent-tab' }, '插件模板'),
            h('span', { class: 'encoding-current-tab' }, enterInfo.value || '示例')
          ]),
          h('div', { class: 'encoding-head-actions' }, [
            h('span', { class: 'encoding-brand-icon' }, '◆')
          ])
        ]),
        h('section', { class: 'encoding-input-panel remote-json-single-panel' }, [
          h('textarea', {
            value: text.value,
            placeholder: '输入内容，或由宿主通过 initialText / enterAction.payload 带入…',
            onInput: (event) => {
              text.value = event.target.value
              status.value = ''
            }
          }),
          h('div', { class: 'encoding-panel-actions' }, [
            h('button', { type: 'button', onClick: copyText, disabled: !text.value }, '复制'),
            h('button', { type: 'button', onClick: rememberDraft, disabled: !text.value }, '存草稿'),
            h('button', { type: 'button', onClick: restoreDraft }, '恢复草稿')
          ]),
          status.value ? h('p', { class: 'remote-json-status' }, status.value) : null
        ])
      ])
  }
})
