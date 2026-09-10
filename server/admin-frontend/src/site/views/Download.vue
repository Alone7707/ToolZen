<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import PlatformIcon from '../components/PlatformIcon.vue'
import { fetchReleases } from '../api'
import { ARCH_SHORT_LABELS, formatBytes } from '../format'
import { ARCHITECTURES, PLATFORMS, findPlatform } from '../platforms'
import { siteSettings } from '../settings'
import type { DetectedDevice } from '../detect'
import type { AppRelease, ReleaseArch, ReleasePlatform } from '../types'

/**
 * 下载页。
 *
 * 与首页不同，这页的主体内容来自接口而不是配置。页面先展示三个平台标签页、每个平台两行
 * 架构和等待状态，组件挂载后再补真实版本号与下载地址。
 *
 * 这比改造前是往前一步的：改造前整个版本列表是 JS 拼 innerHTML，禁用脚本或脚本没跑完的时候
 * 页面上是一片空白；现在骨架和系统要求这些静态信息在 HTML 里就有。
 */
const detected = ref<DetectedDevice | null>(null)
// 识别到的设备。组件挂载后才有值。
const releases = ref(new Map<string, AppRelease>())
// 发布目录，键是 `平台:架构`。
const activePlatform = ref<ReleasePlatform>('win32')
// 当前选中的平台标签页。
const macDownloadUrl = ref<string | null>(null)
// 等待用户确认的 macOS 安装包地址。
const MAC_COMMANDS = [
  { key: 'disable', text: 'sudo spctl --master-disable' },
  { key: 'quarantine', text: 'sudo xattr -rd com.apple.quarantine App路径/拖入App' },
] as const
// macOS 安装提示中可直接复制的命令。
const copiedCommand = ref<string | null>(null)
// 最近一次复制成功的命令标识。
let copyResetTimer: number | null = null
// 清理复制状态的定时器；用 window.setTimeout，句柄就是浏览器的数字编号。

/**
 * 首帧默认选中 Windows 而不是「识别出的平台」。
 *
 * 初始默认选中 Windows，组件挂载后再切换到实际平台。Mac / Linux 访客会在设备识别完成后
 * 切换标签页，避免把设备判断阻塞在首屏渲染阶段。
 */
onMounted(async () => {
  const { detectDevice } = await import('../detect')
  // 识别逻辑按需加载：它只在浏览器里有意义，没必要进首屏的包。
  const device = await detectDevice()
  // 识别结果。
  if (!device.mobile) {
    detected.value = device
    activePlatform.value = device.platform
  }
  try {
    const list = await fetchReleases()
    // 后台发布目录。
    const map = new Map<string, AppRelease>()
    // 重建的索引。
    for (const item of list) {
      // downloadUrl 为 null 的是已被清理的历史记录，盘上没有文件，收进来等于给用户一个必然 404 的按钮。
      if (item?.downloadUrl) map.set(`${item.platform}:${item.arch}`, item)
    }
    releases.value = map
  } catch {
    // 接口不可用（比如数据库快照没加载好返回 503）时保持骨架状态，不弹错。
  }
})

/** 取某个平台架构的可下载版本。 */
function releaseFor(platform: string, arch: string): AppRelease | undefined {
  return releases.value.get(`${platform}:${arch}`)
}

const recommended = computed(() =>
  detected.value ? releaseFor(detected.value.platform, detected.value.arch) : undefined
)
// 当前设备对应的推荐版本。

const detectTitle = computed(() => {
  if (!detected.value) return '正在识别...'
  return `${findPlatform(detected.value.platform).name} · ${ARCH_SHORT_LABELS[detected.value.arch]}`
})
// 系统识别卡片的标题。

const detectSub = computed(() => {
  const release = recommended.value
  // 推荐版本。
  return release ? `v${release.version} · ${release.fileName}` : '稍候即可获得推荐版本'
})
// 系统识别卡片的副标题。

const detectMeta = computed(() => {
  if (!detected.value) return '-'
  return recommended.value ? '安装包已准备就绪' : '暂未发布 · 管理员发布后即可下载'
})
// 系统识别卡片的状态行。

const activeDefinition = computed(() => findPlatform(activePlatform.value))
// 选中平台的定义。

/** 一行版本的说明文字。有发布记录就报版本、文件名和体积，没有就报安装包形态。 */
function releaseMeta(platform: ReleasePlatform, arch: ReleaseArch): string {
  const release = releaseFor(platform, arch)
  // 该架构的发布记录。
  if (!release) return `${findPlatform(platform).installer} · 等待发布`
  return `版本 v${release.version} · ${release.fileName} · ${formatBytes(release.sizeBytes)}`
}

/** 处理官网下载点击：macOS 安装包先展示未签名提示，其他平台保持原生链接跳转。 */
function handleDownload(event: MouseEvent, url?: string | null, platform: ReleasePlatform = activePlatform.value): void {
  if (!url) {
    event.preventDefault()
    return
  }
  if (platform !== 'darwin') return
  event.preventDefault()
  macDownloadUrl.value = url
}

/** 关闭 macOS 下载提示弹窗，不触发安装包下载。 */
function closeMacDownloadModal(): void {
  macDownloadUrl.value = null
}

/** 用户确认已了解 macOS 提示后，继续打开待下载的安装包地址。 */
function confirmMacDownload(): void {
  const url = macDownloadUrl.value
  // 用户确认前暂存的安装包地址。
  macDownloadUrl.value = null
  if (url) window.location.href = url
}

/** 监听弹窗键盘操作，按 Esc 关闭 macOS 下载提示。 */
function handleModalKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && macDownloadUrl.value) closeMacDownloadModal()
}

/** 将文本写入剪贴板，并兼容非安全地址或权限受限环境。 */
async function writeClipboardText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      // Clipboard API 不可用时继续使用浏览器兼容复制方式。
    }
  }

  const fallbackInput = document.createElement('textarea')
  // 兼容复制使用的隐藏文本输入框。
  fallbackInput.value = value
  fallbackInput.setAttribute('readonly', '')
  fallbackInput.style.position = 'fixed'
  fallbackInput.style.opacity = '0'
  document.body.appendChild(fallbackInput)
  try {
    fallbackInput.select()
    const copied = document.execCommand('copy')
    // 浏览器兼容复制命令的执行结果。
    if (!copied) throw new Error('浏览器拒绝访问剪贴板')
  } finally {
    fallbackInput.remove()
  }
}

/** 将 macOS 命令写入剪贴板，并短暂反馈复制成功状态。 */
async function copyCommand(key: string, command: string): Promise<void> {
  try {
    await writeClipboardText(command)
    copiedCommand.value = key
    if (copyResetTimer) window.clearTimeout(copyResetTimer)
    copyResetTimer = window.setTimeout(() => {
      copiedCommand.value = null
      copyResetTimer = null
    }, 1800)
  } catch {
    copiedCommand.value = null
  }
}

onMounted(() => window.addEventListener('keydown', handleModalKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleModalKeydown)
  if (copyResetTimer) window.clearTimeout(copyResetTimer)
})
</script>

<template>
  <div class="download-page">
    <section class="download-hero">
    <div>
      <div class="eyebrow"><i class="eyebrow-dot"></i>适用于你的工作台</div>
      <h1>下载 {{ siteSettings.SITE_NAME }}</h1>
      <p class="intro">选择适合你设备的安装包。我们会自动识别当前系统与架构，并优先推荐最匹配的版本。</p>
      <div class="facts">
        <div class="fact">
          <span class="fact-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="2" />
              <rect x="9" y="9" width="6" height="6" />
              <path d="M9 1v3m6-3v3m-6 16v3m6-3v3M1 9h3m-3 6h3m16-6h3m-3 6h3" />
            </svg>
          </span>
          <strong>双架构</strong>
          <span>x64 / ARM64</span>
        </div>
        <div class="fact">
          <span class="fact-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3v12m0 0 4-4m-4 4-4-4" />
              <path d="M5 19h14" />
            </svg>
          </span>
          <strong>自动更新</strong>
          <span>内置增量</span>
        </div>
      </div>
    </div>
    <section class="detect-card" aria-live="polite">
      <div class="detect-label">系统识别</div>
      <h2 class="detect-title">{{ detectTitle }}</h2>
      <p class="detect-sub">{{ detectSub }}</p>
      <div class="detect-meta">{{ detectMeta }}</div>
      <a
        class="detect-button"
        :href="recommended?.downloadUrl || '#'"
        :aria-disabled="!recommended"
        :tabindex="recommended ? undefined : -1"
        @click="handleDownload($event, recommended?.downloadUrl, detected?.platform)"
      >
        {{ recommended ? '立即下载' : '暂未发布' }}
      </a>
    </section>
    </section>

    <section class="panel" aria-live="polite">
    <div class="platform-tabs" role="tablist">
      <button
        v-for="platform in PLATFORMS"
        :key="platform.key"
        class="platform-tab"
        type="button"
        role="tab"
        :aria-label="platform.name"
        :aria-selected="platform.key === activePlatform"
        :title="platform.name"
        @click="activePlatform = platform.key"
      >
        <PlatformIcon :platform="platform.key" />
        <span class="platform-tab-label">{{ platform.name }}</span>
      </button>
    </div>
    <div class="panel-heading">
      <h2>{{ activeDefinition.name }}<span>桌面端</span></h2>
      <span class="requirements">{{ activeDefinition.requirement }}</span>
    </div>
    <aside v-if="activePlatform === 'darwin'" class="mac-notice" aria-label="macOS 安装提示">
      <span class="mac-notice-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 10v6" />
          <path d="M12 7h.01" />
        </svg>
      </span>
      <div class="mac-notice-content">
        <strong>macOS 温馨提示</strong>
        <p>
          当前安装包暂未配置 Apple 开发者证书。首次打开前，请在终端执行以下任一操作；建议优先使用第二种，仅解除当前应用的隔离属性。
        </p>
        <div class="mac-commands">
          <div v-for="command in MAC_COMMANDS" :key="command.key" class="mac-command">
            <code>{{ command.text }}</code>
            <button
              class="mac-command-copy"
              type="button"
              :aria-label="copiedCommand === command.key ? '已复制命令' : '复制命令'"
              :title="copiedCommand === command.key ? '已复制' : '复制命令'"
              @click="copyCommand(command.key, command.text)"
            >
              <svg v-if="copiedCommand === command.key" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m5 12 4 4L19 6" />
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <rect x="8" y="8" width="11" height="12" rx="2" />
                <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2" />
              </svg>
              <span>{{ copiedCommand === command.key ? '已复制' : '复制' }}</span>
            </button>
          </div>
        </div>
      </div>
    </aside>
    <div class="release-box">
      <article
        v-for="arch in ARCHITECTURES"
        :key="arch.key"
        class="release"
        :class="{ 'is-detected': detected?.platform === activePlatform && detected?.arch === arch.key }"
      >
        <div>
          <div class="release-name">
            {{ arch.name }}
            <span v-if="detected?.platform === activePlatform && detected?.arch === arch.key" class="recommend">
              推荐
            </span>
          </div>
          <div class="release-meta">{{ releaseMeta(activePlatform, arch.key) }}</div>
          <div class="release-status">
            {{ releaseFor(activePlatform, arch.key) ? '可直接下载 · 已由后台发布' : '暂未发布 · 管理员发布后即可下载' }}
          </div>
        </div>
        <a
          class="release-download"
          :class="{ available: Boolean(releaseFor(activePlatform, arch.key)) }"
          :href="releaseFor(activePlatform, arch.key)?.downloadUrl || '#'"
          :aria-disabled="!releaseFor(activePlatform, arch.key)"
          :tabindex="releaseFor(activePlatform, arch.key) ? undefined : -1"
          @click="handleDownload($event, releaseFor(activePlatform, arch.key)?.downloadUrl)"
        >
          {{ releaseFor(activePlatform, arch.key) ? '下载' : '暂未发布' }}
        </a>
      </article>
    </div>
    </section>

    <Transition name="download-modal">
      <div
    v-if="macDownloadUrl"
    class="download-modal-backdrop"
    role="presentation"
    @click.self="closeMacDownloadModal"
      >
        <section class="download-modal" role="dialog" aria-modal="true" aria-labelledby="mac-download-title">
          <button class="download-modal-close" type="button" aria-label="关闭提示" title="关闭提示" @click="closeMacDownloadModal">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
          <span class="download-modal-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 10v6" />
              <path d="M12 7h.01" />
            </svg>
          </span>
          <h2 id="mac-download-title">下载前请先处理 macOS 提示</h2>
          <p>当前安装包暂未配置 Apple 开发者证书。请先在终端执行以下任一命令，再打开下载的应用。</p>
          <div class="mac-commands">
            <div v-for="command in MAC_COMMANDS" :key="command.key" class="mac-command">
              <code>{{ command.text }}</code>
              <button
                class="mac-command-copy"
                type="button"
                :aria-label="copiedCommand === command.key ? '已复制命令' : '复制命令'"
                :title="copiedCommand === command.key ? '已复制' : '复制命令'"
                @click="copyCommand(command.key, command.text)"
              >
                <svg v-if="copiedCommand === command.key" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m5 12 4 4L19 6" />
                </svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="8" y="8" width="11" height="12" rx="2" />
                  <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2" />
                </svg>
                <span>{{ copiedCommand === command.key ? '已复制' : '复制' }}</span>
              </button>
            </div>
          </div>
          <div class="download-modal-actions">
            <button class="download-modal-cancel" type="button" @click="closeMacDownloadModal">取消</button>
            <button class="download-modal-confirm" type="button" @click="confirmMacDownload">我已了解，继续下载</button>
          </div>
        </section>
      </div>
    </Transition>
  </div>
</template>
