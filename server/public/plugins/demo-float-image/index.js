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

/**
 * 配色统一取宿主的 CSS 变量，跟着浅色 / 深色主题走；括号里的兜底值供插件在非宿主环境预览时使用。
 */
const palette = {
  primary: 'var(--ps-primary, #4f86ef)',
  onPrimary: 'var(--ps-on-primary, #ffffff)',
  primaryContainer: 'var(--ps-primary-container, #e8efff)',
  onPrimaryContainer: 'var(--ps-on-primary-container, #1a146b)',
  surfaceLow: 'var(--ps-surface-low, #f7f8fd)',
  surfaceContainer: 'var(--ps-surface-container, #e9edff)',
  onSurface: 'var(--ps-on-surface, #141b2b)',
  onSurfaceVariant: 'var(--ps-on-surface-variant, #474651)',
  outlineVariant: 'var(--ps-outline-variant, #c8c5d3)',
  error: 'var(--ps-error, #ba1a1a)'
}

const PIN_HINTS = ['拖动移动', '边角等比缩放', '滚轮缩放', '右键菜单', 'Esc 关闭']
// 悬浮之后的操作说明，逐条渲染成小胶囊。

const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    // 宿主容器是定高的（min-height 510px），不填满下面会空掉一大块
    height: '100%',
    minHeight: '0',
    padding: '4px'
  },
  title: {
    margin: '0',
    color: palette.onSurface,
    fontSize: '15px',
    fontWeight: '600'
  },
  subtitle: {
    margin: '0',
    color: palette.onSurfaceVariant,
    fontSize: '12.5px'
  },
  button: {
    marginTop: '4px',
    padding: '8px 20px',
    color: palette.onPrimary,
    fontSize: '13px',
    fontWeight: '500',
    background: palette.primary,
    border: '0',
    borderRadius: '9px',
    cursor: 'pointer'
  },
  error: {
    margin: '0',
    color: palette.error,
    fontSize: '12px'
  },
  footer: {
    display: 'flex',
    flex: '0 0 auto',
    flexDirection: 'column',
    gap: '10px',
    alignItems: 'center',
    paddingBottom: '2px'
  },
  footerNote: {
    margin: '0',
    color: palette.onSurfaceVariant,
    fontSize: '12px',
    textAlign: 'center'
  },
  hintRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    justifyContent: 'center'
  },
  hintChip: {
    padding: '3px 9px',
    color: palette.onSurfaceVariant,
    fontSize: '11.5px',
    background: palette.surfaceContainer,
    borderRadius: '6px'
  }
}

/** 投放区：拖入时虚线转实色主色 + 淡主色底，给出明确的「可以松手了」信号。 */
function dropZoneStyle(active) {
  return {
    display: 'flex',
    // 吃掉根节点的剩余高度，投放区越大越好放
    flex: '1 1 auto',
    flexDirection: 'column',
    gap: '10px',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '208px',
    padding: '28px 24px',
    background: active ? 'color-mix(in srgb, ' + palette.primary + ' 8%, transparent)' : palette.surfaceLow,
    border: '2px dashed ' + (active ? palette.primary : palette.outlineVariant),
    borderRadius: '14px',
    transition: 'background .15s ease, border-color .15s ease'
  }
}

/** 图标底座，拖入时换成主色实底强化反馈。 */
function badgeStyle(active) {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '52px',
    height: '52px',
    marginBottom: '4px',
    color: active ? palette.onPrimary : palette.onPrimaryContainer,
    background: active ? palette.primary : palette.primaryContainer,
    borderRadius: '14px',
    transition: 'background .15s ease, color .15s ease'
  }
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
      height: '100%',
      minHeight: '160px',
      padding: '24px',
      color: palette.onSurfaceVariant,
      fontSize: '13px',
      textAlign: 'center'
    }
    // 环境不支持 / 悬浮失败时的整块提示布局。

    /** 图片图标，拖入时跟随主色高亮。 */
    const renderIcon = () =>
      h('span', { style: badgeStyle(isDragOver.value), 'aria-hidden': 'true' }, [
        h('svg', {
          xmlns: 'http://www.w3.org/2000/svg',
          width: '26',
          height: '26',
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.7',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round'
        }, [
          h('rect', { x: '3', y: '3', width: '18', height: '18', rx: '2.5' }),
          h('circle', { cx: '8.8', cy: '9', r: '1.9' }),
          h('path', { d: 'm21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21' })
        ])
      ])

    /** 悬浮后的操作说明，拆成小胶囊比堆在一行长文本里易读。 */
    const renderPinHints = () =>
      h('div', { style: styles.hintRow }, PIN_HINTS.map((text) => h('span', { key: text, style: styles.hintChip }, text)))

    return () => {
      if (notice.value) return h('div', { style: hintStyle }, notice.value)
      if (seededImage) return h('div', { style: { minHeight: '120px' } })
      return h('div', { style: styles.root }, [
        h('div', {
          style: dropZoneStyle(isDragOver.value),
          onDragenter: handleDragEnter,
          onDragover: handleDragOver,
          onDragleave: handleDragLeave,
          onDrop: handleDrop
        }, [
          renderIcon(),
          h('p', { style: styles.title }, isDragOver.value ? '松开即可悬浮这张图片' : '把图片拖到这里'),
          h('p', { style: styles.subtitle }, '也可以按 Ctrl+V 粘贴，或从本地选择一张'),
          h('button', {
            type: 'button',
            style: styles.button,
            onClick: () => { if (fileInput.value) fileInput.value.click() }
          }, '选择图片'),
          dropError.value ? h('p', { style: styles.error }, dropError.value) : null,
          h('input', {
            ref: fileInput,
            type: 'file',
            accept: 'image/*',
            style: { display: 'none' },
            onChange: handleFileChange
          })
        ]),
        h('div', { style: styles.footer }, [
          h('p', { style: styles.footerNote }, '面板打开期间窗口不会因失焦隐藏，可放心切到别处拖图 · Esc 返回'),
          renderPinHints()
        ])
      ])
    }
  }
})

export default FloatImagePlugin
