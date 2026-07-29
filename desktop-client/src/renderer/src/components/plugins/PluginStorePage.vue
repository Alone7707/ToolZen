<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, ClipboardList, Clock, Compass, Download, ExternalLink, History, Images, ListChecks, Monitor, Package, Search, ShieldCheck, Sparkles, Star, Store, TrendingUp, UploadCloud, X } from 'lucide-vue-next'
import { resolvePluginIconSource } from '../../utils/pluginIcon'

/** 商店展示用插件条目（接口 + 本地安装态）。 */
export type StorePluginItem = StoreCatalogItem & {
  installed: boolean
  /** 官方插件：默认安装，不提供安装/卸载入口，仅可查看详情。 */
  isOfficial: boolean
}

/** 侧栏导航模式：发现（含精选）/ 全部 / 已安装。 */
type StoreNavMode = 'discover' | 'all' | 'installed'

const props = defineProps<{
  open: boolean
  themeClass: string
  installedPlugins: PluginRecord[]
}>()

const emit = defineEmits<{
  close: []
  download: [item: StoreCatalogItem]
  openInstalled: [code: string]
  uninstall: [code: string]
}>()

const keyword = ref('')
// 商店搜索关键词。
const navMode = ref<StoreNavMode>('discover')
// 当前侧栏导航模式。
const activeCategory = ref('全部')
// 当前分类（顶部 pill 行）。
const activeSort = ref<'recommended' | 'newest' | 'hottest'>('recommended')
// 当前排序方式。
const selectedCode = ref<string | null>(null)
// 详情页当前插件编码。
const catalog = ref<StoreCatalogItem[]>([])
// 接口返回的商店目录。
const loading = ref(false)
// 目录加载中。
const loadError = ref('')
// 目录加载错误。
const ctaCopied = ref(false)
// 发布 CTA 的“已复制”瞬时态。

let ctaCopyTimer: number | null = null
// CTA 复制提示的复位定时器。

/** 侧栏导航项（对齐原型的 商店 / 发现 / 我的插件 三段式）。 */
const navItems = [
  { mode: 'discover', label: '发现', icon: Compass },
  { mode: 'all', label: '全部插件', icon: Store },
  { mode: 'installed', label: '已安装', icon: Package }
] as const
/** 顶部分类 pill（'全部' 展示为“所有分类”）。 */
const navCategories = ['全部', '开发工具', '效率办公', '媒体处理', '系统工具'] as const
/** 排序标签（对齐 uTools：推荐 / 最新 / 热门）。 */
const sortTabs = [
  { key: 'recommended', label: '推荐', icon: Sparkles },
  { key: 'newest', label: '最新', icon: Clock },
  { key: 'hottest', label: '热门', icon: TrendingUp }
] as const

/** 平台编码 → 展示名。 */
const platformNames: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

/**
 * 平台展示名（未知平台原样返回）。
 */
function platformLabel(platform: string): string {
  return platformNames[platform] || platform
}

/**
 * 分类 pill 展示名（'全部' 对齐原型文案）。
 */
function categoryLabel(category: string): string {
  return category === '全部' ? '所有分类' : category
}

/**
 * 插件图标地址（图标与底色一体；图片图标透明底原样使用）。
 */
function iconSource(item: StoreCatalogItem): string {
  return resolvePluginIconSource(item.icon, item.tone, item.name)
}

/**
 * 下载量展示：数值优先（万 / k 归一），否则回退到接口的展示字符串（内置 / 官方）。
 */
function formatDownloads(item: StoreCatalogItem): string {
  const count = item.downloadCount || 0
  // 数值下载量。
  if (count <= 0) return item.downloads
  if (count >= 10000) return (count / 10000).toFixed(1).replace(/\.0$/, '') + '万'
  if (count >= 1000) return (count / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return String(count)
}

/**
 * ISO 时间取日期部分（YYYY-MM-DD）。
 */
function formatDate(iso?: string): string {
  return String(iso || '').slice(0, 10)
}

/**
 * 从后端拉取商店目录。
 */
async function loadCatalog(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    catalog.value = await window.atoolbox.listStorePlugins()
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '商店目录加载失败'
    catalog.value = []
  } finally {
    loading.value = false
  }
}

const storeItems = computed<StorePluginItem[]>(() => {
  const installedCodes = new Set(props.installedPlugins.map((item) => item.code))
  // 已安装插件编码集合。
  const officialCodes = new Set(props.installedPlugins.filter((item) => item.official).map((item) => item.code))
  // 本机识别为官方（默认安装）的插件编码。
  return catalog.value.map((item) => {
    const isOfficial = Boolean(item.official || item.builtin || officialCodes.has(item.code))
    // 官方插件：默认安装，不可安装/卸载。
    return {
      ...item,
      isOfficial,
      installed: isOfficial || installedCodes.has(item.code)
    }
  })
})

/** 已安装数量（侧栏角标）。 */
const installedCount = computed(() => storeItems.value.filter((item) => item.installed).length)

const filteredPlugins = computed(() => {
  const word = keyword.value.trim().toLowerCase()
  // 搜索词。
  return storeItems.value.filter((item) => {
    if (navMode.value === 'installed' && !item.installed) return false
    if (activeCategory.value !== '全部' && item.category !== activeCategory.value) return false
    if (!word) return true
    return [item.name, item.description, item.author, item.code, item.packageHint, ...item.tags].join(' ').toLowerCase().includes(word)
  })
})

/** 官方优先权重（推荐排序用）。 */
function officialWeight(item: StorePluginItem): number {
  return item.isOfficial || /official/i.test(item.author) ? 1 : 0
}

/** 按当前排序方式排序后的列表（客户端排序，切换即时生效）。 */
const sortedPlugins = computed<StorePluginItem[]>(() => {
  const list = [...filteredPlugins.value]
  // 过滤后的副本。
  if (activeSort.value === 'newest') {
    return list.sort((a, b) => String(b.updatedAt || b.publishedAt || '').localeCompare(String(a.updatedAt || a.publishedAt || '')))
  }
  if (activeSort.value === 'hottest') {
    return list.sort((a, b) => (b.downloadCount || 0) - (a.downloadCount || 0))
  }
  return list.sort((a, b) => {
    if (officialWeight(a) !== officialWeight(b)) return officialWeight(b) - officialWeight(a)
    return (b.rating || 0) * 1000 + (b.downloadCount || 0) - ((a.rating || 0) * 1000 + (a.downloadCount || 0))
  })
})

/** 精选区：仅在“发现”默认态展示；优先未安装官方远程插件，不足时补位。 */
const featuredPlugins = computed(() => {
  if (navMode.value !== 'discover') return []
  if (keyword.value.trim() || activeCategory.value !== '全部' || activeSort.value !== 'recommended') return []
  const items = storeItems.value
  // 全量商店项。
  const remote = items.filter((item) => item.runtime === 'vue' && !item.installed)
  // 未安装远程插件。
  const rest = items.filter((item) => !remote.some((entry) => entry.code === item.code))
  // 其余补位。
  return [...remote, ...rest].slice(0, 6)
})

const selectedPlugin = computed(() => {
  if (!selectedCode.value) return null
  return storeItems.value.find((item) => item.code === selectedCode.value) || null
})

const showFeatured = computed(() => featuredPlugins.value.length > 0 && !loading.value && !loadError.value)

const listTitle = computed(() => {
  if (navMode.value === 'installed') return '已安装'
  if (activeCategory.value !== '全部') return activeCategory.value
  return '全部插件'
})

const listSubtitle = computed(() => {
  if (navMode.value === 'installed') return '本机已安装的插件，可直接打开或卸载。'
  if (activeCategory.value !== '全部') return '该分类下的全部插件，点击卡片查看详情与权限声明。'
  return '浏览全部可安装插件，点击卡片查看详情与权限声明。'
})

watch(
  () => props.open,
  (open) => {
    if (!open) {
      selectedCode.value = null
      keyword.value = ''
      navMode.value = 'discover'
      activeCategory.value = '全部'
      activeSort.value = 'recommended'
      loadError.value = ''
      return
    }
    void loadCatalog()
  },
  { immediate: true }
)

/**
 * 切换侧栏导航；离开“发现”时不再保留精选区。
 */
function selectNavMode(mode: StoreNavMode): void {
  navMode.value = mode
  if (mode === 'discover') {
    activeCategory.value = '全部'
    activeSort.value = 'recommended'
  }
}

/**
 * 打开插件详情。
 */
function openDetail(item: StorePluginItem): void {
  selectedCode.value = item.code
}

/**
 * 返回商店列表。
 */
function backToList(): void {
  selectedCode.value = null
}

/**
 * 在系统默认浏览器打开插件主页（window.open 交由 Electron 处理；被拒也不会破坏 SPA）。
 */
function openHomepage(url?: string): void {
  const target = String(url || '').trim()
  // 主页地址。
  if (target) window.open(target, '_blank', 'noopener,noreferrer')
}

/**
 * 发布 CTA：把插件脚手架命令复制到剪贴板（对应 scripts/create-plugin.mjs）。
 */
async function copyCreateCommand(): Promise<void> {
  await window.atoolbox.copyClipboard('npm run create-plugin')
  ctaCopied.value = true
  if (ctaCopyTimer !== null) window.clearTimeout(ctaCopyTimer)
  ctaCopyTimer = window.setTimeout(() => {
    ctaCopied.value = false
    ctaCopyTimer = null
  }, 1600)
}

/**
 * Esc：详情打开时仅关闭详情（捕获阶段拦截，避免关闭整个商店）。
 */
function handleStoreEscape(event: KeyboardEvent): void {
  if (!props.open || event.key !== 'Escape') return
  if (!selectedCode.value) return
  event.preventDefault()
  event.stopPropagation()
  backToList()
}

onMounted(() => {
  window.addEventListener('keydown', handleStoreEscape, true)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleStoreEscape, true)
  if (ctaCopyTimer !== null) window.clearTimeout(ctaCopyTimer)
})

/**
 * 详情/卡片主按钮：已安装打开，未安装下载官方远程包。
 */
function handlePrimaryAction(item: StorePluginItem): void {
  if (item.installed || item.builtin) {
    emit('openInstalled', item.code)
    return
  }
  emit('download', item)
}

/**
 * 主按钮文案。
 */
function primaryLabel(item: StorePluginItem): string {
  if (item.builtin) return '打开'
  if (item.installed) return '打开'
  return '安装'
}

/**
 * 是否可卸载（第三方且本地已安装；官方插件默认安装不可卸载）。
 */
function canUninstall(item: StorePluginItem): boolean {
  return Boolean(item.installed && !item.builtin && !item.isOfficial)
}

/**
 * 卸载已安装插件。
 */
function handleUninstall(item: StorePluginItem): void {
  if (!canUninstall(item)) return
  emit('uninstall', item.code)
}

/** 权限编码 → 用户可读说明。 */
const permissionDescriptions: Record<string, string> = {
  'clipboard:read': '读取系统剪贴板内容',
  'clipboard:write': '写入系统剪贴板（复制结果）',
  'network:fetch': '访问网络接口（fetch 请求）'
}

/**
 * 权限说明文案（未知权限原样展示）。
 */
function describePermission(permission: string): string {
  return permissionDescriptions[permission] || '未知权限，请谨慎安装'
}

/**
 * 功能触发指令展示标签（关键字原样，其余按类型归纳）。
 */
function featureCmdLabels(feature: PluginFeatureItem): string[] {
  return (feature.cmds || []).map((cmd) => {
    if (typeof cmd === 'string') return cmd
    if (cmd.type === 'regex') return '正则识别'
    if (cmd.type === 'over') return '任意文本'
    return '图片'
  })
}
</script>

<template>
  <section v-if="open" class="plugin-store-page" :class="themeClass" aria-label="插件商店">
    <!-- 左侧全高侧栏：品牌 + 导航（顶栏不覆盖此列，故品牌区承担窗口拖拽） -->
    <aside class="plugin-store-sidebar">
      <div class="plugin-store-brand">
        <span class="plugin-store-brand-icon" aria-hidden="true">
          <Store :size="17" :stroke-width="2.25" absolute-stroke-width />
        </span>
        <span class="plugin-store-brand-name">插件商店</span>
      </div>
      <nav class="plugin-store-nav" aria-label="商店导航">
        <button
          v-for="item in navItems"
          :key="item.mode"
          type="button"
          class="plugin-store-nav-item"
          :class="{ active: navMode === item.mode }"
          :aria-current="navMode === item.mode ? 'page' : undefined"
          @click="selectNavMode(item.mode)"
        >
          <component :is="item.icon" :size="17" />
          <span>{{ item.label }}</span>
          <em v-if="item.mode === 'installed' && installedCount > 0">{{ installedCount }}</em>
        </button>
      </nav>
    </aside>

    <div class="plugin-store-shell">
      <!-- 顶栏：搜索 + 关闭 -->
      <header class="plugin-store-header">
        <div class="plugin-store-search">
          <Search :size="17" class="plugin-store-search-icon" />
          <input
            v-model="keyword"
            type="search"
            placeholder="搜索插件、作者和标签…"
            aria-label="搜索插件"
          />
        </div>
        <div class="plugin-store-header-actions">
          <button type="button" class="plugin-store-close" title="关闭" @click="emit('close')">
            <X :size="18" />
          </button>
        </div>
      </header>

      <!-- 列表区 -->
      <div class="plugin-store-content">
        <div class="plugin-store-main">
          <div class="plugin-store-toolbar" role="tablist" aria-label="分类与排序">
            <button
              v-for="category in navCategories"
              :key="category"
              type="button"
              role="tab"
              class="plugin-store-chip"
              :class="{ active: activeCategory === category }"
              :aria-selected="activeCategory === category"
              @click="activeCategory = category"
            >{{ categoryLabel(category) }}</button>
            <div class="plugin-store-toolbar-tail">
              <button
                v-for="tab in sortTabs"
                :key="tab.key"
                type="button"
                role="tab"
                class="plugin-store-sort-tab"
                :class="{ active: activeSort === tab.key }"
                :aria-selected="activeSort === tab.key"
                @click="activeSort = tab.key"
              >
                <component :is="tab.icon" :size="14" />
                <span>{{ tab.label }}</span>
              </button>
            </div>
          </div>

          <div class="plugin-store-scroll">
            <div class="plugin-store-canvas">
              <!-- 精选：竖版卡片网格 -->
              <section v-if="showFeatured" class="plugin-store-section">
                <div class="plugin-store-section-head">
                  <div class="plugin-store-section-heading">
                    <h2>
                      <span class="plugin-store-section-accent" aria-hidden="true"></span>
                      官方精选
                    </h2>
                    <p>由官方维护、开箱即用的高频工具，安装后立即出现在启动器里。</p>
                  </div>
                  <button type="button" class="plugin-store-section-link" @click="selectNavMode('all')">
                    查看全部
                    <ArrowRight :size="14" />
                  </button>
                </div>
                <div class="plugin-store-grid">
                  <article
                    v-for="item in featuredPlugins"
                    :key="'featured-' + item.id"
                    class="plugin-store-card"
                    role="button"
                    tabindex="0"
                    @click="openDetail(item)"
                    @keydown.enter.prevent="openDetail(item)"
                  >
                    <span class="plugin-store-card-glow" aria-hidden="true"></span>
                    <div class="plugin-store-card-inner">
                      <div class="plugin-store-card-head">
                        <img class="plugin-store-card-icon" :src="iconSource(item)" :alt="item.name" draggable="false" decoding="async" />
                        <div class="plugin-store-card-actions">
                          <!-- 官方插件默认安装，不提供安装/卸载入口，点击卡片查看详情。 -->
                          <span v-if="item.isOfficial" class="plugin-store-official-hint">官方内置</span>
                          <button
                            v-else
                            type="button"
                            :class="item.installed ? 'plugin-store-secondary' : 'plugin-store-primary'"
                            @click.stop="handlePrimaryAction(item)"
                          >{{ primaryLabel(item) }}</button>
                        </div>
                      </div>
                      <div class="plugin-store-card-tags">
                        <em>{{ item.category }}</em>
                        <em v-for="tag in item.tags.slice(0, 1)" :key="tag">{{ tag }}</em>
                      </div>
                      <h3 class="plugin-store-card-title">
                        <strong>{{ item.name }}</strong>
                        <em v-if="item.isOfficial" class="plugin-store-badge">官方</em>
                        <em v-else-if="item.installed" class="plugin-store-badge installed">已安装</em>
                      </h3>
                      <p class="plugin-store-card-desc">{{ item.description }}</p>
                      <div class="plugin-store-card-foot">
                        <span v-if="item.rating" class="plugin-store-card-stat rating">
                          <Star :size="14" fill="currentColor" />
                          <strong>{{ item.rating?.toFixed(1) }}</strong>
                          <span v-if="item.ratingCount">({{ item.ratingCount }})</span>
                        </span>
                        <span v-else class="plugin-store-card-stat">v{{ item.version }}</span>
                        <span class="plugin-store-card-stat">
                          <Download :size="13" />{{ formatDownloads(item) }}
                        </span>
                      </div>
                    </div>
                  </article>
                </div>
              </section>

              <!-- 列表：宽版横向卡片 -->
              <section class="plugin-store-section">
                <div class="plugin-store-section-head">
                  <div class="plugin-store-section-heading">
                    <h2>
                      <span class="plugin-store-section-accent tertiary" aria-hidden="true"></span>
                      {{ listTitle }}
                    </h2>
                    <p>{{ listSubtitle }}</p>
                  </div>
                  <span v-if="!loading && !loadError" class="plugin-store-section-count">{{ sortedPlugins.length }} 个</span>
                </div>

                <div v-if="loading" class="plugin-store-empty">正在加载商店目录…</div>
                <div v-else-if="loadError" class="plugin-store-empty">
                  {{ loadError }}
                  <button type="button" class="plugin-store-secondary" style="margin-top: 12px" @click="loadCatalog">重试</button>
                </div>
                <div v-else-if="sortedPlugins.length === 0" class="plugin-store-empty">没有匹配的插件</div>
                <div v-else class="plugin-store-grid wide">
                  <article
                    v-for="item in sortedPlugins"
                    :key="item.id"
                    class="plugin-store-card horizontal"
                    role="button"
                    tabindex="0"
                    @click="openDetail(item)"
                    @keydown.enter.prevent="openDetail(item)"
                  >
                    <span class="plugin-store-card-glow" aria-hidden="true"></span>
                    <div class="plugin-store-card-art" aria-hidden="true">
                      <img :src="iconSource(item)" :alt="''" draggable="false" decoding="async" />
                    </div>
                    <div class="plugin-store-card-inner">
                      <div class="plugin-store-card-head">
                        <div class="plugin-store-card-tags">
                          <em>{{ item.category }}</em>
                          <em v-for="tag in item.tags.slice(0, 1)" :key="tag">{{ tag }}</em>
                        </div>
                        <div class="plugin-store-card-actions">
                          <!-- 官方插件默认安装，不提供安装/卸载入口，点击卡片查看详情。 -->
                          <span v-if="item.isOfficial" class="plugin-store-official-hint">官方内置</span>
                          <template v-else>
                            <button
                              type="button"
                              :class="item.installed ? 'plugin-store-secondary' : 'plugin-store-primary'"
                              @click.stop="handlePrimaryAction(item)"
                            >{{ primaryLabel(item) }}</button>
                            <button
                              v-if="canUninstall(item)"
                              type="button"
                              class="plugin-store-ghost plugin-store-uninstall"
                              @click.stop="handleUninstall(item)"
                            >卸载</button>
                          </template>
                        </div>
                      </div>
                      <h3 class="plugin-store-card-title">
                        <strong>{{ item.name }}</strong>
                        <em v-if="item.isOfficial" class="plugin-store-badge">官方</em>
                        <em v-else-if="item.installed" class="plugin-store-badge installed">已安装</em>
                      </h3>
                      <p class="plugin-store-card-desc">{{ item.description }}</p>
                      <div class="plugin-store-card-foot">
                        <span v-if="item.rating" class="plugin-store-card-stat rating">
                          <Star :size="14" fill="currentColor" />
                          <strong>{{ item.rating?.toFixed(1) }}</strong>
                          <span v-if="item.ratingCount">({{ item.ratingCount }})</span>
                        </span>
                        <span v-else class="plugin-store-card-stat">{{ item.author }}</span>
                        <span class="plugin-store-card-stat">
                          <Download :size="13" />{{ formatDownloads(item) }}
                        </span>
                      </div>
                    </div>
                  </article>
                </div>
              </section>

              <!-- 发布 CTA -->
              <div v-if="!loading && !loadError" class="plugin-store-cta">
                <div class="plugin-store-cta-body">
                  <h3>发布您的插件</h3>
                  <p>加入开发者社区，把你的工具分享给所有人。用脚手架创建模板，一条命令即可开始。</p>
                  <button type="button" class="plugin-store-cta-button" @click="copyCreateCommand">
                    {{ ctaCopied ? '已复制到剪贴板' : '复制创建命令' }}
                  </button>
                </div>
                <div class="plugin-store-cta-art" aria-hidden="true">
                  <UploadCloud :size="104" :stroke-width="1.25" absolute-stroke-width />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 详情：整页覆盖（含侧栏与顶栏）；返回在 logo 左侧，右上角保留关闭 -->
    <Transition name="plugin-store-drawer">
      <div
        v-if="selectedPlugin"
        :key="selectedPlugin.code"
        class="plugin-store-detail-shell"
        role="dialog"
        aria-modal="true"
        :aria-label="selectedPlugin.name + ' 详情'"
      >
        <div class="plugin-store-detail-body">
              <section class="plugin-store-detail-summary">
                <div class="plugin-store-detail-summary-main">
                  <button type="button" class="plugin-store-detail-back" title="返回列表" @click="backToList">
                    <ArrowLeft :size="18" />
                  </button>
                  <img class="plugin-store-card-icon large" :src="iconSource(selectedPlugin)" :alt="selectedPlugin.name" draggable="false" decoding="async" />
                  <div class="plugin-store-detail-hero-meta">
                    <div class="plugin-store-detail-title-row">
                      <h2>{{ selectedPlugin.name }}</h2>
                      <em v-if="selectedPlugin.isOfficial" class="plugin-store-badge">官方 · 默认安装</em>
                      <em v-else-if="selectedPlugin.installed" class="plugin-store-badge installed">已安装</em>
                      <em v-else class="plugin-store-badge">未安装</em>
                    </div>
                    <p class="plugin-store-detail-author">
                      {{ selectedPlugin.author }} · v{{ selectedPlugin.version }} · {{ selectedPlugin.category }}
                    </p>
                  </div>
                  <button type="button" class="plugin-store-close plugin-store-detail-close" title="关闭商店" @click="emit('close')">
                    <X :size="18" />
                  </button>
                </div>

                <div class="plugin-store-detail-stats">
                  <span v-if="selectedPlugin.rating" class="plugin-store-stat rating">
                    <Star :size="14" fill="currentColor" />{{ selectedPlugin.rating?.toFixed(1) }}
                    <em v-if="selectedPlugin.ratingCount">({{ selectedPlugin.ratingCount }})</em>
                  </span>
                  <span class="plugin-store-stat">
                    <Download :size="14" />{{ formatDownloads(selectedPlugin) }}
                  </span>
                  <span v-if="selectedPlugin.updatedAt" class="plugin-store-stat">
                    <Clock :size="14" />{{ formatDate(selectedPlugin.updatedAt) }}
                  </span>
                  <span v-for="p in selectedPlugin.platform || []" :key="p" class="plugin-store-stat plugin-store-platform">
                    <Monitor :size="14" />{{ platformLabel(p) }}
                  </span>
                  <a
                    v-if="selectedPlugin.homepage"
                    class="plugin-store-stat plugin-store-homepage"
                    href="#"
                    @click.prevent="openHomepage(selectedPlugin.homepage)"
                  >
                    <ExternalLink :size="14" />主页
                  </a>
                </div>

                <p class="plugin-store-detail-desc">{{ selectedPlugin.description }}</p>
                <div class="plugin-store-card-tags">
                  <em v-for="tag in selectedPlugin.tags" :key="tag">{{ tag }}</em>
                  <em>{{ selectedPlugin.runtime === 'vue' ? '远程 Vue' : '内置' }}</em>
                </div>
              </section>

              <section v-if="selectedPlugin.screenshots?.length" class="plugin-store-detail-panel">
                <header class="plugin-store-detail-panel-head">
                  <Images :size="16" />
                  <strong>应用截图</strong>
                </header>
                <div class="plugin-store-shots">
                  <img
                    v-for="(shot, index) in selectedPlugin.screenshots"
                    :key="index"
                    :src="shot"
                    :alt="selectedPlugin.name + ' 截图 ' + (index + 1)"
                    loading="lazy"
                  />
                </div>
              </section>

              <section class="plugin-store-detail-panel">
                <header class="plugin-store-detail-panel-head">
                  <ListChecks :size="16" />
                  <strong>包含功能</strong>
                </header>
                <ul class="plugin-store-detail-list">
                  <li v-for="feature in selectedPlugin.features" :key="feature.name">
                    <strong>{{ feature.name }}</strong>
                    <span>{{ feature.description }}</span>
                    <div v-if="featureCmdLabels(feature).length" class="plugin-store-cmds">
                      <code v-for="cmd in featureCmdLabels(feature)" :key="cmd">{{ cmd }}</code>
                    </div>
                  </li>
                </ul>
                <div v-if="!selectedPlugin.features?.length" class="plugin-store-empty compact">暂无功能说明</div>
              </section>

              <section class="plugin-store-detail-panel">
                <header class="plugin-store-detail-panel-head">
                  <ShieldCheck :size="16" />
                  <strong>权限声明</strong>
                </header>
                <p class="plugin-store-detail-note">
                  插件在 manifest 中声明的能力；安装即表示允许插件使用以下权限。
                </p>
                <ul class="plugin-store-detail-list">
                  <li v-for="permission in selectedPlugin.permissions || []" :key="permission">
                    <strong>{{ permission }}</strong>
                    <span>{{ describePermission(permission) }}</span>
                  </li>
                </ul>
                <div v-if="!selectedPlugin.permissions?.length" class="plugin-store-empty compact">未声明任何权限</div>
              </section>

              <section class="plugin-store-detail-panel">
                <header class="plugin-store-detail-panel-head">
                  <ClipboardList :size="16" />
                  <strong>剪贴板自动识别规则</strong>
                </header>
                <p class="plugin-store-detail-note">
                  全局快捷键唤出时读取剪贴板：仅当内容命中下列规则时自动填入搜索框（同一内容只填一次）。
                </p>
                <ul class="plugin-store-rule-list">
                  <li v-for="rule in selectedPlugin.clipboardRules" :key="rule.name" class="plugin-store-rule-item">
                    <div class="plugin-store-rule-name">{{ rule.name }}</div>
                    <div class="plugin-store-rule-kv">
                      <span class="plugin-store-rule-label">匹配</span>
                      <span class="plugin-store-rule-value">{{ rule.pattern }}</span>
                    </div>
                    <div class="plugin-store-rule-kv">
                      <span class="plugin-store-rule-label">示例</span>
                      <code class="plugin-store-rule-value plugin-store-rule-code">{{ rule.example }}</code>
                    </div>
                    <div class="plugin-store-rule-kv">
                      <span class="plugin-store-rule-label">行为</span>
                      <span class="plugin-store-rule-value">{{ rule.action }}</span>
                    </div>
                  </li>
                </ul>
                <div v-if="!selectedPlugin.clipboardRules?.length" class="plugin-store-empty compact">暂无剪贴板识别规则</div>
              </section>

              <section v-if="selectedPlugin.changelog?.length" class="plugin-store-detail-panel">
                <header class="plugin-store-detail-panel-head">
                  <History :size="16" />
                  <strong>更新记录</strong>
                </header>
                <ul class="plugin-store-changelog">
                  <li v-for="entry in selectedPlugin.changelog" :key="entry.version + entry.notes">
                    <div class="plugin-store-changelog-head">
                      <em class="plugin-store-badge">v{{ entry.version }}</em>
                      <span v-if="entry.date">{{ entry.date }}</span>
                    </div>
                    <p>{{ entry.notes }}</p>
                  </li>
                </ul>
              </section>

              <p v-if="selectedPlugin.packageHint" class="plugin-store-package-hint">{{ selectedPlugin.packageHint }}</p>
        </div>

        <footer class="plugin-store-detail-footer">
          <button type="button" class="plugin-store-secondary" @click="backToList">返回</button>
          <button
            v-if="canUninstall(selectedPlugin)"
            type="button"
            class="plugin-store-ghost plugin-store-uninstall"
            @click="handleUninstall(selectedPlugin)"
          >
            卸载
          </button>
          <button
            type="button"
            :class="selectedPlugin.installed ? 'plugin-store-secondary' : 'plugin-store-primary'"
            @click="handlePrimaryAction(selectedPlugin)"
          >
            {{ primaryLabel(selectedPlugin) }}
          </button>
        </footer>
      </div>
    </Transition>
  </section>
</template>
