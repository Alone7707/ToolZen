import { nextTick, ref } from 'vue'

type UseFeedbackShotsOptions = {
  setStatus: (message: string, durationMs?: number) => void
}

const MAX_SHOTS = 3
// 与服务端 normalizeAttachments 同一口径：多出来的会被静默丢掉，所以在这里就挡住。
const MAX_SHOT_EDGE = 1600
// 上传前把长边压到这个尺寸。
const MAX_SOURCE_BYTES = 40 * 1024 * 1024
// 原图体积上限。压缩后远小于图床的 8MB，这道闸只是为了不去解码一张离谱大的图。
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
// 图床代理接口的体积上限。

/**
 * 反馈截图的选择、压缩与上传。
 *
 * 服务端的 normalizeAttachments 只收 http(s) 绝对地址、明确拒了 data:，所以截图必须先过一遍
 * 图床拿到 URL，再随反馈正文一起提交——把 base64 塞进 attachments 是存不进库的。
 * 图床通道复用头像那条（服务端代理，密钥只在服务端），桌面端始终不接触令牌。
 */
export function useFeedbackShots(options: UseFeedbackShotsOptions) {
  const shotFileInput = ref<HTMLInputElement | null>(null)
  // 截图文件选择器。
  const shots = ref<string[]>([])
  // 已上传截图的图床地址，随下一次提交带走。
  const isShotUploading = ref(false)
  // 截图上传中状态。
  let windowHoldActive = false
  // 选图期间是否已锁定主窗口可见。
  let pickerOpening = false
  // 是否正在打开文件选择器，防止连点弹出多个系统对话框。

  /** 锁定主窗口可见，避免系统文件对话框把焦点抢走后启动器直接隐藏。 */
  async function holdWindowVisible(): Promise<void> {
    if (windowHoldActive) return
    await window.atoolbox.holdWindowVisible()
    windowHoldActive = true
  }

  /** 释放选图流程占用的主窗口可见锁。 */
  async function releaseWindowVisible(): Promise<void> {
    if (!windowHoldActive) return
    windowHoldActive = false
    await window.atoolbox.releaseWindowVisible()
  }

  /**
   * 压到图床收得下的尺寸，并统一转成 JPEG。
   *
   * 4K 截图导出 PNG 动辄十几 MB，原样上传会被 8MB 上限挡回来；长边 1600 足够看清界面上的
   * 文字与报错，而反馈截图是拿来定位问题的，不是留档原图。
   */
  async function compressShot(file: File, index: number): Promise<{ dataBase64: string; mimeType: string; fileName: string }> {
    const objectUrl = URL.createObjectURL(file)
    // 本地预览地址。
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const nextImage = new Image()
        // 用于读取尺寸并重绘的图片。
        nextImage.onload = () => resolve(nextImage)
        nextImage.onerror = () => reject(new Error('无法读取所选图片'))
        nextImage.src = objectUrl
      })
      const naturalWidth = image.naturalWidth || image.width
      // 原图宽度。
      const naturalHeight = image.naturalHeight || image.height
      // 原图高度。
      if (!naturalWidth || !naturalHeight) throw new Error('无法读取所选图片')
      const scale = Math.min(1, MAX_SHOT_EDGE / Math.max(naturalWidth, naturalHeight))
      // 缩放比例；本来就小于上限时不放大。
      const canvas = document.createElement('canvas')
      // 导出画布。
      canvas.width = Math.max(1, Math.round(naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(naturalHeight * scale))
      const context = canvas.getContext('2d')
      // 2D 画布上下文。
      if (!context) throw new Error('当前环境不支持图片压缩')
      // 截图常带透明区（窗口圆角、局部截取），转 JPEG 时透明会变成黑块，先铺一层白底。
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      return {
        dataBase64: canvas.toDataURL('image/jpeg', 0.9),
        mimeType: 'image/jpeg',
        fileName: `atoolbox-feedback-${Date.now()}-${index}.jpg`
      }
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }

  /** 打开截图选择器，期间保持窗口不因失焦隐藏。 */
  async function openShotPicker(): Promise<void> {
    if (isShotUploading.value || pickerOpening) return
    if (shots.value.length >= MAX_SHOTS) {
      options.setStatus(`最多只能附 ${MAX_SHOTS} 张截图`)
      return
    }
    pickerOpening = true
    try {
      await holdWindowVisible()
      await nextTick()
      shotFileInput.value?.click()
    } finally {
      pickerOpening = false
    }
  }

  /**
   * 逐张压缩并上传选中的截图。
   *
   * 单张失败不打断整批：三张里有一张格式不对，已经传上去的两张不该跟着白费。
   */
  async function handleShotFileChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement
    // 文件选择输入框。
    const files = Array.from(input.files || [])
    // 选中的图片文件。
    input.value = ''
    if (!files.length) {
      void releaseWindowVisible()
      return
    }
    const room = MAX_SHOTS - shots.value.length
    // 还能再放几张。
    if (room <= 0) {
      options.setStatus(`最多只能附 ${MAX_SHOTS} 张截图`)
      void releaseWindowVisible()
      return
    }
    if (files.length > room) options.setStatus(`最多只能附 ${MAX_SHOTS} 张截图，本次只取前 ${room} 张`)
    isShotUploading.value = true
    let failure = ''
    // 最后一次失败的原因，整批结束后统一报一条。
    try {
      for (const [index, file] of files.slice(0, room).entries()) {
        if (!file.type.startsWith('image/')) {
          failure = `「${file.name}」不是图片`
          continue
        }
        if (file.size > MAX_SOURCE_BYTES) {
          failure = `「${file.name}」太大了`
          continue
        }
        try {
          const compressed = await compressShot(file, index)
          // 压缩后的截图数据。
          if (compressed.dataBase64.length * 0.75 > MAX_UPLOAD_BYTES) {
            failure = `「${file.name}」压缩后仍然过大`
            continue
          }
          const uploaded = await window.atoolbox.uploadFeedbackShot(compressed)
          // 图床上传结果。
          if (!shots.value.includes(uploaded.url)) shots.value = [...shots.value, uploaded.url]
        } catch (error) {
          failure = error instanceof Error ? error.message : `「${file.name}」上传失败`
        }
      }
    } finally {
      isShotUploading.value = false
      void releaseWindowVisible()
    }
    if (failure) options.setStatus(failure, 5000)
  }

  /** 移除一张已上传的截图。图床上的文件不删：它可能已经被别处引用。 */
  function removeShot(url: string): void {
    shots.value = shots.value.filter((item) => item !== url)
  }

  /** 清空待提交的截图。提交成功或离开反馈页时调用。 */
  function resetShots(): void {
    shots.value = []
  }

  return { shotFileInput, shots, isShotUploading, openShotPicker, handleShotFileChange, removeShot, resetShots }
}
