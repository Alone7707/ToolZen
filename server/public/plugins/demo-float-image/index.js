/**
 * 官方远程 Vue 插件：悬浮图片
 * 带入图片（剪贴板识别 / 粘贴）时直接悬浮到屏幕最上层并关闭工作区；
 * 无图片打开时展示粘贴 / 选择图片面板。
 * 悬浮窗口由宿主主进程创建：可拖动、边角等比缩放、滚轮缩放、右键菜单（复制 / 还原大小 / 关闭）、Esc 关闭。
 */
const { defineComponent, ref, h, onMounted, onUnmounted } = window.Vue

function isImageDataUrl(value) {
  return /^data:image\//i.test(String(value || ''))
}

const FloatImagePlugin = defineComponent({
  name: 'FloatImagePlugin',
  props: {
    config: { type: Object, default: () => ({}) },
    initialText: { type: String, default: '' }
  },
  setup(props) {
    const notice = ref('')
    // 错误 / 环境提示。
    const seededImage = isImageDataUrl(props.initialText)
    // 打开时是否已带入图片（此时不渲染面板，直接悬浮）。
    const fileInput = ref(null)
    // 隐藏的文件选择输入框。

    /** 关闭插件工作区（宿主监听 Escape）。 */
    const closeWorkspace = () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    }

    /** 悬浮图片；成功后隐藏应用窗口并关闭工作区。 */
    const pinImage = async (dataUrl) => {
      if (!window.atoolbox || typeof window.atoolbox.showFloatImage !== 'function') {
        notice.value = '当前环境不支持悬浮图片（需要 AToolBox 桌面端）'
        return
      }
      try {
        const shown = await window.atoolbox.showFloatImage(dataUrl)
        if (!shown) {
          notice.value = '悬浮图片失败'
          return
        }
        if (typeof window.atoolbox.minimizeWindow === 'function') void window.atoolbox.minimizeWindow()
        closeWorkspace()
      } catch (err) {
        notice.value = err instanceof Error ? err.message : '悬浮图片失败'
      }
    }

    /** 把文件读取为 data URL 后悬浮。 */
    const pinFile = (file) => {
      if (!file || !file.type.startsWith('image/')) return false
      const reader = new FileReader()
      // 图片读取器。
      reader.onload = () => {
        const dataUrl = String(reader.result || '')
        if (isImageDataUrl(dataUrl)) void pinImage(dataUrl)
      }
      reader.readAsDataURL(file)
      return true
    }

    /** 面板打开期间监听粘贴图片。 */
    const handlePaste = (event) => {
      const file = Array.from((event.clipboardData && event.clipboardData.files) || []).find((item) => item.type.startsWith('image/'))
      if (file && pinFile(file)) event.preventDefault()
    }

    const handleFileChange = (event) => {
      const file = event.target && event.target.files ? event.target.files[0] : null
      pinFile(file)
      if (event.target) event.target.value = ''
    }

    onMounted(() => {
      if (seededImage) {
        void pinImage(props.initialText)
        return
      }
      window.addEventListener('paste', handlePaste)
    })

    onUnmounted(() => {
      window.removeEventListener('paste', handlePaste)
    })

    const hintStyle = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: '160px',
      fontSize: '13px',
      opacity: '.85'
    }
    // 简单提示布局。

    return () => {
      if (notice.value) return h('div', { style: hintStyle }, notice.value)
      if (seededImage) return h('div', { style: { minHeight: '120px' } })
      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '220px',
          padding: '24px'
        }
      }, [
        h('div', { style: { fontSize: '40px', lineHeight: '1' }, 'aria-hidden': 'true' }, '🖼️'),
        h('p', { style: { margin: '0', fontSize: '14px', opacity: '.9' } }, '按 Ctrl+V 粘贴图片，或选择本地图片'),
        h('p', { style: { margin: '0', fontSize: '12px', opacity: '.6' } }, '悬浮后：拖动移动 · 边角等比缩放 · 滚轮缩放 · 右键菜单 · Esc 关闭'),
        h('button', {
          type: 'button',
          style: {
            padding: '8px 18px',
            color: '#fff',
            fontSize: '13px',
            background: '#4f86ef',
            border: '0',
            borderRadius: '8px',
            cursor: 'pointer'
          },
          onClick: () => { if (fileInput.value) fileInput.value.click() }
        }, '选择图片'),
        h('input', {
          ref: fileInput,
          type: 'file',
          accept: 'image/*',
          style: { display: 'none' },
          onChange: handleFileChange
        })
      ])
    }
  }
})

export default FloatImagePlugin
