<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import PlatformIcon from '../components/PlatformIcon.vue'
import { fetchReleases } from '../api'
import { ARCH_SHORT_LABELS, formatBytes } from '../format'
import { ARCHITECTURES, PLATFORMS, findPlatform } from '../platforms'
import { siteSettings } from '../settings'
import type { AppRelease, ReleaseArch, ReleasePlatform } from '../types'

/**
 * 下载页。
 *
 * 与首页不同，这页的主体内容来自接口而不是配置，预渲染时拿不到——构建期没有数据库。所以
 * 预渲染出的是「结构齐全、数据待填」的骨架：三个平台标签页、每个平台两行架构、状态一律
 * 「等待发布」。浏览器拿到 HTML 后再补真实版本号和下载地址。
 *
 * 这比改造前是往前一步的：改造前整个版本列表是 JS 拼 innerHTML，禁用脚本或脚本没跑完的时候
 * 页面上是一片空白；现在骨架和系统要求这些静态信息在 HTML 里就有。
 */
const detected = ref<{ platform: ReleasePlatform; arch: ReleaseArch } | null>(null)
// 识别到的设备。预渲染与首帧都是 null，onMounted 之后才有值。
const releases = ref(new Map<string, AppRelease>())
// 发布目录，键是 `平台:架构`。
const activePlatform = ref<ReleasePlatform>('win32')
// 当前选中的平台标签页。

/**
 * 首帧默认选中 Windows 而不是「识别出的平台」。
 *
 * 预渲染在 Node 里跑，那时候不知道访客用什么系统，只能挑一个；挑覆盖面最大的 Windows。
 * onMounted 识别完会切到真实平台，Mac / Linux 访客会看到标签页跳一次。要消掉这一跳，
 * 就得在服务端按 User-Agent 分别渲染三份 HTML 再按请求挑，代价远大于收益。
 */
onMounted(async () => {
  const { detectDevice } = await import('../detect')
  // 识别逻辑按需加载：它只在浏览器里有意义，没必要进首屏的包。
  const device = await detectDevice()
  // 识别结果。
  detected.value = device
  activePlatform.value = device.platform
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
</script>

<template>
  <section class="download-hero">
    <div>
      <div class="eyebrow"><i class="eyebrow-dot"></i>适用于你的工作台</div>
      <h1>下载 {{ siteSettings.SITE_NAME }}</h1>
      <p class="intro">选择适合你设备的安装包。我们会自动识别当前系统与架构，并优先推荐最匹配的版本。</p>
      <div class="facts">
        <div class="fact">
          <span class="fact-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3 5 6v5c0 4.7 2.9 8.8 7 10 4.1-1.2 7-5.3 7-10V6l-7-3Z" />
              <path d="m9 12 2 2 4-4" />
            </svg>
          </span>
          <strong>签名校验</strong>
          <span>官方证书</span>
        </div>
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
      >
        {{ recommended ? '立即下载' : '敬请期待' }}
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
        :aria-selected="platform.key === activePlatform"
        @click="activePlatform = platform.key"
      >
        <PlatformIcon :platform="platform.key" />
        <span>{{ platform.name }}</span>
      </button>
    </div>
    <div class="panel-heading">
      <h2>{{ activeDefinition.name }}<span>桌面端</span></h2>
      <span class="requirements">{{ activeDefinition.requirement }}</span>
    </div>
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
        >
          {{ releaseFor(activePlatform, arch.key) ? '下载' : '敬请期待' }}
        </a>
      </article>
    </div>
  </section>

  <div class="verify">所有安装包均经过官方签名。若下载后校验失败，请勿运行并重新从本页面获取。</div>
</template>
