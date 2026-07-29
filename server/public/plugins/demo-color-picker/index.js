/**
 * 官方远程 Vue 插件：取色器
 * 无界面模式：打开插件像失焦隐藏一样立即隐藏应用窗口并开始全屏取色，
 * 取到颜色后自动复制 HEX，随后关闭插件工作区；全程不展示插件面板。
 */
const { defineComponent, ref, h, onMounted } = window.Vue

function normalizeHex(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const withHash = raw.startsWith('#') ? raw : '#' + raw
  const body = withHash.slice(1)
  if (/^[0-9a-fA-F]{3}$/.test(body)) {
    return '#' + body.split('').map((ch) => ch + ch).join('').toUpperCase()
  }
  if (/^[0-9a-fA-F]{6}$/.test(body)) return '#' + body.toUpperCase()
  return ''
}

const ColorPickerPlugin = defineComponent({
  name: 'ColorPickerPlugin',
  props: {
    config: { type: Object, default: () => ({}) },
    initialText: { type: String, default: '' }
  },
  setup() {
    const notice = ref('')
    // 仅在环境不支持取色时展示的提示；正常流程不渲染任何面板。

    /** 关闭插件工作区（宿主监听 Escape）。 */
    const closeWorkspace = () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    }

    /** 复制走宿主 IPC；应用窗口隐藏时浏览器剪贴板 API 会因失焦失败。 */
    const copyHex = async (hex) => {
      if (window.atoolbox && typeof window.atoolbox.copyClipboard === 'function') {
        await window.atoolbox.copyClipboard(hex)
        return
      }
      await navigator.clipboard.writeText(hex)
    }

    const pickAndCopy = async () => {
      if (typeof window.EyeDropper !== 'function') {
        notice.value = '当前环境不支持屏幕取色（需要 Chromium 的 EyeDropper）'
        return
      }
      // 像失焦隐藏一样先把应用窗口藏起来，再开始全屏取色。
      if (window.atoolbox && typeof window.atoolbox.minimizeWindow === 'function') {
        void window.atoolbox.minimizeWindow()
      }
      try {
        const result = await new window.EyeDropper().open()
        const hex = normalizeHex(result && result.sRGBHex ? result.sRGBHex : '')
        if (hex) {
          await copyHex(hex)
          // 应用窗口保持隐藏，用系统通知反馈取色结果。
          if (window.atoolbox && typeof window.atoolbox.showNotification === 'function') {
            void window.atoolbox.showNotification({ title: '取色器', body: '已复制 ' + hex + ' 到剪贴板' })
          }
        }
      } catch {
        // 取消或失败均直接收尾，不弹回应用窗口。
      }
      closeWorkspace()
    }

    onMounted(() => {
      void pickAndCopy()
    })

    return () =>
      notice.value
        ? h('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: '160px',
              fontSize: '13px',
              opacity: '.85'
            }
          }, notice.value)
        : h('div', { style: { minHeight: '120px' } })
  }
})

export default ColorPickerPlugin
