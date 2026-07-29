import { computed, nextTick, reactive, ref, type Ref } from 'vue'
import type { AuthFormState, ProfileFormState } from '../types/ui'

type AvatarUploadTarget = 'profile' | 'register'

type UseAvatarUploadOptions = {
  authForm: AuthFormState
  profileForm: ProfileFormState
  currentUser: Ref<UserProfile | null>
  setStatus: (message: string, durationMs?: number) => void
}

/**
 * 头像选择、裁剪与上传。
 */
export function useAvatarUpload(options: UseAvatarUploadOptions) {
  const avatarUploadTarget = ref<AvatarUploadTarget>('profile')
  // 当前头像上传目标表单。
  const avatarFileInput = ref<HTMLInputElement | null>(null)
  // 头像文件选择器。
  const isAvatarUploading = ref(false)
  // 头像上传中状态。
  const avatarCropOpen = ref(false)
  // 头像裁剪弹层是否打开。
  const avatarCropImageUrl = ref('')
  // 待裁剪头像预览地址。
  const avatarCropNaturalWidth = ref(0)
  // 待裁剪图片自然宽度。
  const avatarCropNaturalHeight = ref(0)
  // 待裁剪图片自然高度。
  const avatarCropZoom = ref(1)
  // 头像裁剪缩放比例。
  const avatarCropOffsetX = ref(0)
  // 头像裁剪水平偏移。
  const avatarCropOffsetY = ref(0)
  // 头像裁剪垂直偏移。
  const avatarCropDragging = ref(false)
  // 裁剪预览是否正在拖动。
  const avatarCropDragStartX = ref(0)
  // 拖动起始鼠标 X。
  const avatarCropDragStartY = ref(0)
  // 拖动起始鼠标 Y。
  const avatarCropOffsetStartX = ref(0)
  // 拖动起始水平偏移。
  const avatarCropOffsetStartY = ref(0)
  // 拖动起始垂直偏移。
  const avatarCropFrameSize = 240
  // 裁剪框边长。
  const avatarOutputSize = 512
  // 导出头像边长。
  let avatarWindowHoldActive = false
  // 头像选择/裁剪期间是否已锁定主窗口可见。
  let avatarPickerOpening = false
  // 是否正在打开文件选择器，防止连点弹出多个系统对话框。

  /**
   * 锁定主窗口可见，避免文件选择/裁剪时失焦隐藏。
   */
  async function holdAvatarWindowVisible(): Promise<void> {
    if (avatarWindowHoldActive) return
    await window.atoolbox.holdWindowVisible()
    avatarWindowHoldActive = true
  }

  /**
   * 释放头像流程占用的主窗口可见锁。
   */
  async function releaseAvatarWindowVisible(): Promise<void> {
    if (!avatarWindowHoldActive) return
    avatarWindowHoldActive = false
    await window.atoolbox.releaseWindowVisible()
  }

  /**
   * 打开头像文件选择器，期间保持窗口不因失焦隐藏。
   */
  async function openAvatarPicker(target: AvatarUploadTarget): Promise<void> {
    if (isAvatarUploading.value || avatarCropOpen.value || avatarPickerOpening) return
    avatarPickerOpening = true
    try {
      avatarUploadTarget.value = target
      await holdAvatarWindowVisible()
      await nextTick()
      avatarFileInput.value?.click()
    } finally {
      avatarPickerOpening = false
    }
  }

  /**
   * 释放头像裁剪预览资源。
   */
  function revokeAvatarCropImageUrl(): void {
    if (avatarCropImageUrl.value.startsWith('blob:')) URL.revokeObjectURL(avatarCropImageUrl.value)
    avatarCropImageUrl.value = ''
  }

  /**
   * 关闭头像裁剪弹层并释放窗口可见锁。
   */
  function closeAvatarCrop(): void {
    avatarCropOpen.value = false
    avatarCropDragging.value = false
    revokeAvatarCropImageUrl()
    void releaseAvatarWindowVisible()
  }

  /**
   * 根据当前缩放重置裁剪偏移边界。
   */
  function clampAvatarCropOffset(): void {
    if (!avatarCropNaturalWidth.value || !avatarCropNaturalHeight.value) return
    const scale = Math.max(avatarCropFrameSize / avatarCropNaturalWidth.value, avatarCropFrameSize / avatarCropNaturalHeight.value) * avatarCropZoom.value
    // 当前预览缩放。
    const displayWidth = avatarCropNaturalWidth.value * scale
    // 预览显示宽度。
    const displayHeight = avatarCropNaturalHeight.value * scale
    // 预览显示高度。
    const maxOffsetX = Math.max(0, (displayWidth - avatarCropFrameSize) / 2)
    // 水平最大偏移。
    const maxOffsetY = Math.max(0, (displayHeight - avatarCropFrameSize) / 2)
    // 垂直最大偏移。
    avatarCropOffsetX.value = Math.min(maxOffsetX, Math.max(-maxOffsetX, avatarCropOffsetX.value))
    avatarCropOffsetY.value = Math.min(maxOffsetY, Math.max(-maxOffsetY, avatarCropOffsetY.value))
  }

  /**
   * 头像裁剪预览样式。
   */
  const avatarCropImageStyle = computed((): Record<string, string> => {
    if (!avatarCropNaturalWidth.value || !avatarCropNaturalHeight.value) {
      return {} as Record<string, string>
    }
    const scale = Math.max(avatarCropFrameSize / avatarCropNaturalWidth.value, avatarCropFrameSize / avatarCropNaturalHeight.value) * avatarCropZoom.value
    // 当前预览缩放。
    return {
      width: `${avatarCropNaturalWidth.value * scale}px`,
      height: `${avatarCropNaturalHeight.value * scale}px`,
      transform: `translate(calc(-50% + ${avatarCropOffsetX.value}px), calc(-50% + ${avatarCropOffsetY.value}px))`
    }
  })

  /**
   * 选择本地图片并打开裁剪弹层。
   */
  function handleAvatarFileChange(event: Event): void {
    const input = event.target as HTMLInputElement
    // 文件选择输入框。
    const file = input.files?.[0]
    // 选中的图片文件。
    input.value = ''
    if (!file) {
      void releaseAvatarWindowVisible()
      return
    }
    if (!file.type.startsWith('image/')) {
      options.setStatus('请选择图片文件作为头像')
      void releaseAvatarWindowVisible()
      return
    }
    if (file.size > 8 * 1024 * 1024) {
      options.setStatus('头像图片不能超过 8MB')
      void releaseAvatarWindowVisible()
      return
    }
    revokeAvatarCropImageUrl()
    const objectUrl = URL.createObjectURL(file)
    // 本地图片预览地址。
    const image = new Image()
    // 用于读取图片尺寸。
    image.onload = () => {
      avatarCropNaturalWidth.value = image.naturalWidth || image.width
      avatarCropNaturalHeight.value = image.naturalHeight || image.height
      avatarCropZoom.value = 1
      avatarCropOffsetX.value = 0
      avatarCropOffsetY.value = 0
      avatarCropImageUrl.value = objectUrl
      avatarCropOpen.value = true
      clampAvatarCropOffset()
    }
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      options.setStatus('无法读取所选图片')
      void releaseAvatarWindowVisible()
    }
    image.src = objectUrl
  }

  /**
   * 开始拖动裁剪预览。
   */
  function startAvatarCropDrag(event: MouseEvent): void {
    event.preventDefault()
    avatarCropDragging.value = true
    avatarCropDragStartX.value = event.clientX
    avatarCropDragStartY.value = event.clientY
    avatarCropOffsetStartX.value = avatarCropOffsetX.value
    avatarCropOffsetStartY.value = avatarCropOffsetY.value
  }

  /**
   * 拖动裁剪预览。
   */
  function moveAvatarCropDrag(event: MouseEvent): void {
    if (!avatarCropDragging.value) return
    avatarCropOffsetX.value = avatarCropOffsetStartX.value + (event.clientX - avatarCropDragStartX.value)
    avatarCropOffsetY.value = avatarCropOffsetStartY.value + (event.clientY - avatarCropDragStartY.value)
    clampAvatarCropOffset()
  }

  /**
   * 结束拖动裁剪预览。
   */
  function endAvatarCropDrag(): void {
    avatarCropDragging.value = false
  }

  /**
   * 调整裁剪缩放。
   */
  function handleAvatarCropZoomChange(): void {
    clampAvatarCropOffset()
  }

  /**
   * 将当前裁剪框导出为 JPEG base64。
   */
  async function exportCroppedAvatarBase64(): Promise<{ dataBase64: string; mimeType: string; fileName: string }> {
    if (!avatarCropImageUrl.value || !avatarCropNaturalWidth.value || !avatarCropNaturalHeight.value) throw new Error('请先选择图片')
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const nextImage = new Image()
      // 用于绘制裁剪结果的图片。
      nextImage.onload = () => resolve(nextImage)
      nextImage.onerror = () => reject(new Error('无法加载裁剪图片'))
      nextImage.src = avatarCropImageUrl.value
    })
    const coverScale = Math.max(avatarCropFrameSize / avatarCropNaturalWidth.value, avatarCropFrameSize / avatarCropNaturalHeight.value)
    // cover 基础缩放。
    const displayScale = coverScale * avatarCropZoom.value
    // 当前预览缩放。
    const displayWidth = avatarCropNaturalWidth.value * displayScale
    // 预览显示宽度。
    const displayHeight = avatarCropNaturalHeight.value * displayScale
    // 预览显示高度。
    const sourceX = ((displayWidth - avatarCropFrameSize) / 2 - avatarCropOffsetX.value) / displayScale
    // 裁剪源 X。
    const sourceY = ((displayHeight - avatarCropFrameSize) / 2 - avatarCropOffsetY.value) / displayScale
    // 裁剪源 Y。
    const sourceSize = avatarCropFrameSize / displayScale
    // 裁剪源边长。
    const canvas = document.createElement('canvas')
    // 导出画布。
    canvas.width = avatarOutputSize
    canvas.height = avatarOutputSize
    const context = canvas.getContext('2d')
    // 2D 画布上下文。
    if (!context) throw new Error('当前环境不支持头像裁剪')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, avatarOutputSize, avatarOutputSize)
    context.drawImage(image, sourceX, sourceY, sourceSize, sourceSize, 0, 0, avatarOutputSize, avatarOutputSize)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92)
    // 导出 JPEG data URL。
    return {
      dataBase64: dataUrl,
      mimeType: 'image/jpeg',
      fileName: `atoolbox-avatar-${Date.now()}.jpg`
    }
  }

  /**
   * 规范化头像来源 URL（去掉历史缓存破坏参数）。
   */
  function normalizeAvatarSourceUrl(url: string): string {
    const trimmed = url.trim()
    // 原始头像地址。
    if (!trimmed) return ''
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('file:')) return trimmed
    try {
      const parsed = new URL(trimmed)
      // 绝对地址。
      parsed.searchParams.delete('t')
      return parsed.toString()
    } catch {
      return trimmed
    }
  }

  /**
   * 确认裁剪并上传头像到图床；已登录时自动保存到本地账号，并走本地磁盘缓存。
   */
  async function confirmAvatarCropUpload(): Promise<void> {
    if (isAvatarUploading.value) return
    isAvatarUploading.value = true
    try {
      const cropped = await exportCroppedAvatarBase64()
      // 裁剪后的头像数据。
      const uploaded = await window.atoolbox.uploadAvatar(cropped)
      // 图床上传结果。
      const remoteUrl = normalizeAvatarSourceUrl(uploaded.url)
      // 稳定远程地址。
      const cachedUrl = await window.atoolbox.resolveAvatar(remoteUrl)
      // 优先使用本地缓存 data URL，避免每次进入个人中心重新加载网络图。
      const avatarUrl = cachedUrl || remoteUrl
      // 最终展示地址。
      if (avatarUploadTarget.value === 'register') {
        options.authForm.avatar = remoteUrl
        closeAvatarCrop()
        options.setStatus('头像已上传，注册后将使用该头像')
        return
      }
      options.profileForm.avatar = avatarUrl
      if (options.currentUser.value) {
        options.currentUser.value = await window.atoolbox.updateUserProfile({
          nickname: options.profileForm.nickname || options.currentUser.value.nickname,
          email: options.profileForm.email || options.currentUser.value.email || undefined,
          avatar: remoteUrl
        })
        options.profileForm.avatar = options.currentUser.value.avatar || avatarUrl
        options.currentUser.value = {
          ...options.currentUser.value,
          avatar: options.profileForm.avatar
        }
        closeAvatarCrop()
        options.setStatus('头像已更新')
        return
      }
      closeAvatarCrop()
      options.setStatus('头像已上传')
    } catch (error) {
      options.setStatus(error instanceof Error ? error.message : '头像上传失败')
    } finally {
      isAvatarUploading.value = false
    }
  }

  return {
    avatarFileInput,
    isAvatarUploading,
    avatarCropOpen,
    avatarCropImageUrl,
    avatarCropZoom,
    avatarCropImageStyle,
    openAvatarPicker,
    closeAvatarCrop,
    handleAvatarFileChange,
    startAvatarCropDrag,
    moveAvatarCropDrag,
    endAvatarCropDrag,
    handleAvatarCropZoomChange,
    confirmAvatarCropUpload
  }
}

/**
 * 创建默认登录注册表单。
 */
export function createAuthForm(): AuthFormState {
  return reactive({ username: '', password: '', nickname: '', email: '', avatar: '' })
}

/**
 * 创建默认个人资料表单。
 */
export function createProfileForm(): ProfileFormState {
  return reactive({ nickname: '', email: '', avatar: '', oldPassword: '', newPassword: '' })
}
