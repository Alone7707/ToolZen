/**
 * 官方远程 Vue 插件：悬浮图片
 * 带入图片（剪贴板识别 / 粘贴）时直接悬浮到屏幕最上层并关闭工作区；
 * 无图片打开时展示粘贴 / 拖入 / 选择图片面板。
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
    const isDragOver = ref(false)
    // 是否有文件正被拖到面板上方，用于高亮拖放区。
    const dropError = ref('')
    // 拖放失败提示。与 notice 分开：notice 会整块替换面板，拖错文件不该让用户失去重试入口。
    let dragDepth = 0
    // dragenter/dragleave 会在子元素间反复触发，用进出计数判断是否真的离开了面板。
    let visibilityHeld = false
    // 是否持有主窗口可见性锁，避免重复获取 / 重复释放导致计数错位。

    /**
     * 锁住主窗口，面板期间失焦不隐藏。
     * 去资源管理器里挑图必然让主窗口失焦，不锁住的话窗口会直接消失，拖都没处拖。
     */
    const holdWindow = async () => {
      if (visibilityHeld) return
      if (!window.atoolbox || typeof window.atoolbox.holdWindowVisible !== 'function') return
      visibilityHeld = true
      try {
        await window.atoolbox.holdWindowVisible()
      } catch (err) {
        visibilityHeld = false
      }
    }

    /**
     * 释放可见性锁。
     * 宿主释放锁时会顺带把窗口再显示一次，所以贴图流程必须先释放再最小化，否则窗口会弹回来。
     */
    const releaseWindow = async () => {
      if (!visibilityHeld) return
      visibilityHeld = false
      if (!window.atoolbox || typeof window.atoolbox.releaseWindowVisible !== 'function') return
      try {
        await window.atoolbox.releaseWindowVisible()
      } catch (err) {
        /* 释放失败不阻断贴图 */
      }
    }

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
        await releaseWindow()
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

    /** 从拖放数据里挑出第一张图片文件。 */
    const pickImageFile = (dataTransfer) => {
      const files = Array.from((dataTransfer && dataTransfer.files) || [])
      // 本次拖入的文件列表。
      return files.find((item) => item.type.startsWith('image/')) || null
    }

    const handleDragEnter = (event) => {
      event.preventDefault()
      dragDepth += 1
      isDragOver.value = true
      dropError.value = ''
    }

    /** 必须持续 preventDefault，否则浏览器不会派发 drop。 */
    const handleDragOver = (event) => {
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }

    const handleDragLeave = (event) => {
      event.preventDefault()
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) isDragOver.value = false
    }

    const handleDrop = (event) => {
      event.preventDefault()
      dragDepth = 0
      isDragOver.value = false
      const file = pickImageFile(event.dataTransfer)
      // 拖入的图片文件。
      if (!file) {
        dropError.value = '只支持图片文件，换一张再试'
        return
      }
      pinFile(file)
    }

    /**
     * 拖到面板之外时兜底吞掉事件。
     * 不拦的话 Electron 默认会把窗口导航到被拖入的文件，整个应用就白屏了。
     */
    const swallowWindowDrag = (event) => {
      event.preventDefault()
    }

    onMounted(() => {
      if (seededImage) {
        void pinImage(props.initialText)
        return
      }
      void holdWindow()
      window.addEventListener('paste', handlePaste)
      window.addEventListener('dragover', swallowWindowDrag)
      window.addEventListener('drop', swallowWindowDrag)
    })

    onUnmounted(() => {
      void releaseWindow()
      window.removeEventListener('paste', handlePaste)
      window.removeEventListener('dragover', swallowWindowDrag)
      window.removeEventListener('drop', swallowWindowDrag)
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
          padding: '24px',
          // 拖入时用虚线框 + 主色底把整块面板标成投放区
          border: isDragOver.value ? '2px dashed #4f86ef' : '2px dashed transparent',
          borderRadius: '12px',
          background: isDragOver.value ? 'rgba(79, 134, 239, .08)' : 'transparent',
          transition: 'background .15s ease, border-color .15s ease'
        },
        onDragenter: handleDragEnter,
        onDragover: handleDragOver,
        onDragleave: handleDragLeave,
        onDrop: handleDrop
      }, [
        h('div', { style: { fontSize: '40px', lineHeight: '1' }, 'aria-hidden': 'true' }, '🖼️'),
        h('p', { style: { margin: '0', fontSize: '14px', opacity: '.9' } },
          isDragOver.value ? '松开鼠标即可悬浮这张图片' : '拖入图片，或按 Ctrl+V 粘贴，也可选择本地图片'),
        h('p', { style: { margin: '0', fontSize: '12px', opacity: '.6' } }, '此面板期间窗口不会因失焦隐藏，可放心去别处拖图 · Esc 返回'),
        h('p', { style: { margin: '0', fontSize: '12px', opacity: '.6' } }, '悬浮后：拖动移动 · 边角等比缩放 · 滚轮缩放 · 右键菜单 · Esc 关闭'),
        dropError.value
          ? h('p', { style: { margin: '0', color: '#e5484d', fontSize: '12px' } }, dropError.value)
          : null,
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
