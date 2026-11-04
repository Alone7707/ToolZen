<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, ClipboardList, Clock, Compass, Download, ExternalLink, History, Images, ListChecks, Package, Search, ShieldCheck, Sparkles, Star, Store, TrendingUp, X } from 'lucide-vue-next'
import { resolvePluginIconSource, handlePluginIconError } from '../../utils/pluginIcon'
// 能力中文名与运行时提示页共用一份，避免商店卡片和插件内提示两处叫法不同。
import { HOST_CAPABILITY_LABELS } from '../../../../shared/pluginCapabilities'

/** 商店展示用插件条目（接口 + 本地安装态）。 */
export type StorePluginItem = StoreCatalogItem & {
  installed: boolean
  /** 官方标记；是否默认安装由 builtin 单独决定。 */
  isOfficial: boolean
}

/** 侧栏导航模式：发现（含平台推荐）/ 全部 / 已安装 / 审核专区（仅管理员与创始人）。 */
type StoreNavMode = 'discover' | 'all' | 'installed' | 'review'

const props = defineProps<{
  open: boolean
  themeClass: string
  installedPlugins: PluginRecord[]
  authenticated: boolean
  /** 当前账号是否管理员 / 创始人：决定侧栏是否出现「审核专区」。 */
  canReview: boolean
}>()

const emit = defineEmits<{
  close: []
  download: [item: StoreCatalogItem]
  openInstalled: [code: string]
  uninstall: [code: string]
  status: [message: string]
  /** 用户点了「需更新客户端」：交给宿主打开更新入口（与插件提示页的「前往更新」同一去处）。 */
  upgrade: []
}>()
// 插件商店交互与状态提示事件。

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
const reviewCatalog = ref<StoreCatalogItem[]>([])
// 待审核插件（仅管理员/创始人可见，接口单独拉）。
const reviewLoading = ref(false)
// 待审列表加载中。
const reviewError = ref('')
// 待审列表加载错误。
const loading = ref(false)
// 目录加载中。
const loadError = ref('')
// 目录加载错误。
const storeScrollElement = ref<HTMLElement | null>(null)
// 商店右侧列表滚动容器。
const featuredCarouselElement = ref<HTMLElement | null>(null)
// 平台推荐横向轮播容器。

/** 侧栏导航项（对齐原型的 商店 / 发现 / 我的插件 三段式）。 */
const navItems = computed(() => {
  const items: Array<{ mode: StoreNavMode; label: string; icon: unknown }> = [
    { mode: 'discover', label: '发现', icon: Compass },
    { mode: 'all', label: '全部插件', icon: Store },
    { mode: 'installed', label: '已安装', icon: Package }
  ]
  // 审核专区只给管理员与创始人看：待审插件是还没发布的代码，不该让普通用户看到入口。
  if (props.canReview) items.push({ mode: 'review', label: '审核专区', icon: ShieldCheck })
  return items
})
/** 后台没读到分类时的兜底；正常路径是 loadCatalog() 里从 /api/store/categories 拉当前清单。 */
const FALLBACK_CATEGORIES = ['开发工具', '效率办公', '媒体处理', '系统工具']
const storeCategories = ref<string[]>([...FALLBACK_CATEGORIES])
// 当前生效的商店分类，后台「系统设置 - 插件商店」可改。
/** 顶部分类 pill（'全部' 展示为“所有分类”）。 */
const navCategories = computed(() => ['全部', ...storeCategories.value])
/** 排序标签（对齐 uTools：推荐 / 最新 / 热门）。 */
const sortTabs = [
  { key: 'recommended', label: '推荐', icon: Sparkles },
  { key: 'newest', label: '最新', icon: Clock },
  { key: 'hottest', label: '热门', icon: TrendingUp }
] as const

/**
 * 分类 pill 展示名（'全部' 对齐原型文案）。
 */
function categoryLabel(category: string): string {
  return category === '全部' ? '所有分类' : category
}

/**
 * 插件图标地址（图标与底色一体；图片图标透明底原样使用；内置插件用它自带的整图）。
 */
function iconSource(item: StoreCatalogItem): string {
  const installed = props.installedPlugins.find((plugin) => plugin.code === item.code)
  // 已安装插件的本地图标优先，商店图片地址不可达时仍显示原图。
  if (installed?.icon && /^(?:toolzen-plugin:\/\/|data:image\/)/i.test(installed.icon)) {
    return resolvePluginIconSource(installed.icon, installed.tone || item.tone, installed.name, installed.code)
  }
  return resolvePluginIconSource(item.icon, item.tone, item.name, item.code)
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

/** 拉取后台配置的商店分类；拿不到就保持内置四类，已经选中的分类不在新清单里时退回「全部」。 */
async function loadStoreCategories(): Promise<void> {
  try {
    const categories = await window.toolzen.getStoreCategories()
    // 后端当前生效的分类清单。
    if (!categories.length) return
    storeCategories.value = categories
    if (activeCategory.value !== '全部' && !categories.includes(activeCategory.value)) activeCategory.value = '全部'
  } catch {
    /* 保持兜底清单 */
  }
}

/**
 * 从后端拉取商店目录。
 */
async function loadCatalog(): Promise<void> {
  loading.value = true
  loadError.value = ''
  // 分类清单与目录分开拉：清单是公开接口，失败就沿用内置四类，不影响插件列表本身。
  void loadStoreCategories()
  try {
    catalog.value = await window.toolzen.listStorePlugins()
  } catch (error) {
    const message = error instanceof Error ? error.message : '商店目录加载失败'
    // 商店目录加载失败提示。
    loadError.value = message
    if (navMode.value !== 'installed') emit('status', message)
    catalog.value = []
  } finally {
    loading.value = false
  }
}

/**
 * 拉取待审核插件（仅管理员/创始人）。
 *
 * 单独一个接口：公开目录只返回已发布版本，而审核要看的是待审版本本身。
 * 权限在服务端判（要 plugins.view），这里拿到 403 就如实显示，不做前端假放行。
 */
async function loadReviewCatalog(): Promise<void> {
  if (!props.canReview) return
  reviewLoading.value = true
  reviewError.value = ''
  try {
    reviewCatalog.value = await window.toolzen.listStoreReviewPlugins()
  } catch (error) {
    const message = error instanceof Error ? error.message : '待审核插件加载失败'
    // 待审列表加载失败提示。
    reviewError.value = message
    reviewCatalog.value = []
  } finally {
    reviewLoading.value = false
  }
}

const storeItems = computed<StorePluginItem[]>(() => {
  const installedCodes = new Set(props.authenticated ? props.installedPlugins.map((item) => item.code) : [])
  // 已安装插件编码集合。
  return catalog.value.map((item) => {
    const isOfficial = Boolean(item.official || item.builtin)
    // 商店官方标记。
    return {
      ...item,
      isOfficial,
      installed: Boolean(item.builtin || installedCodes.has(item.code))
    }
  })
})

const installedStoreItems = computed<StorePluginItem[]>(() => props.installedPlugins
  .filter((plugin) => props.authenticated || plugin.pluginType === 'builtin')
  .map((plugin) => {
    const catalogItem = catalog.value.find((item) => item.code === plugin.code)
    // 可选的商店展示信息；安装列表由本地记录决定。
    const builtin = plugin.pluginType === 'builtin'
    // 当前插件是否随客户端交付。
    return {
      ...catalogItem,
      id: catalogItem?.id || `installed-${plugin.code}`,
      name: plugin.name, code: plugin.code, description: plugin.description,
      author: plugin.author || catalogItem?.author || '', version: plugin.version || '1.0.0',
      category: catalogItem?.category || '本地插件', downloads: catalogItem?.downloads || '',
      icon: plugin.icon || catalogItem?.icon || '', tone: plugin.tone || catalogItem?.tone || 'slate',
      tags: plugin.keywords || [], builtin, official: Boolean(plugin.official || builtin),
      runtime: builtin ? 'builtin' as const : 'vue' as const,
      features: plugin.features || [], clipboardRules: plugin.clipboardRules || [],
      packageHint: builtin ? '客户端内置插件' : '已安装到本地',
      entryUrl: plugin.remoteEntry || plugin.entry,
      permissions: plugin.permissions || [], config: plugin.config || {},
      minApiLevel: plugin.minApiLevel, requires: plugin.requires, optional: plugin.optional,
      installed: true, isOfficial: Boolean(plugin.official || builtin)
    }
  }))
// 已安装页完整使用本地记录，断网和商店下架均不会移除已安装插件。

const installedCount = computed(() => installedStoreItems.value.length)
// 已安装数量不依赖商店目录是否加载成功。

/** 审核模式下的条目：待审记录本身（不进公开目录，故单独映射）。 */
const reviewItems = computed<StorePluginItem[]>(() =>
  reviewCatalog.value.map((item) => ({ ...item, isOfficial: Boolean(item.official), installed: props.installedPlugins.some((local) => local.code === item.code) }))
)

/** 当前模式下的数据源：审核专区看待审列表，其余看公开目录。 */
const sourceItems = computed<StorePluginItem[]>(() => navMode.value === 'review' ? reviewItems.value
  : navMode.value === 'installed' ? installedStoreItems.value : storeItems.value)
// 已安装模式从本地读取，其余模式使用对应商店接口。

const filteredPlugins = computed(() => {
  const word = keyword.value.trim().toLowerCase()
  // 搜索词。
  return sourceItems.value.filter((item) => {
    if (navMode.value === 'installed' && !item.installed) return false
    // 审核专区不看分类：待审插件数量少，且分类 pill 对它是噪音。
    if (navMode.value === 'review') {
      if (!word) return true
      return [item.name, item.description, item.author, item.code, ...(item.tags || [])].join(' ').toLowerCase().includes(word)
    }
    if (navMode.value !== 'installed' && activeCategory.value !== '全部' && item.category !== activeCategory.value) return false
    if (!word) return true
    return [item.name, item.description, item.author, item.code, item.packageHint, ...item.tags].join(' ').toLowerCase().includes(word)
  })
})

/** 官方优先权重（推荐排序用）。 */
function officialWeight(item: StorePluginItem): number {
  return item.isOfficial ? 1 : 0
}

/** 平台推荐权重（推荐排序用）。 */
function featuredWeight(item: StorePluginItem): number {
  return item.featured && item.isOfficial ? 1 : 0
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
    if (featuredWeight(a) !== featuredWeight(b)) return featuredWeight(b) - featuredWeight(a)
    if (officialWeight(a) !== officialWeight(b)) return officialWeight(b) - officialWeight(a)
    return (b.rating || 0) * 1000 + (b.downloadCount || 0) - ((a.rating || 0) * 1000 + (a.downloadCount || 0))
  })
})

/** 平台推荐区：仅展示后台运营明确开启推荐的官方插件，不自动补位。 */
const featuredPlugins = computed(() => {
  if (navMode.value !== 'discover') return []
  if (keyword.value.trim() || activeCategory.value !== '全部' || activeSort.value !== 'recommended') return []
  return storeItems.value.filter((item) => item.featured && item.isOfficial)
})

const selectedPlugin = computed(() => {
  if (!selectedCode.value) return null
  return sourceItems.value.find((item) => item.code === selectedCode.value) || null
})

const showFeatured = computed(() => featuredPlugins.value.length > 0 && !loading.value && !loadError.value)

/** 审核专区不显示分类 pill 与平台推荐：那两样是给「挑插件装」用的，审核只看待审件。 */
const showCategoryToolbar = computed(() => navMode.value !== 'review')

const listTitle = computed(() => {
  if (navMode.value === 'review') return '待审核插件'
  if (navMode.value === 'installed') return '已安装'
  if (activeCategory.value !== '全部') return activeCategory.value
  return '全部插件'
})

const listSubtitle = computed(() => {
  if (navMode.value === 'review') return '还没发布的插件版本。装上先跑一遍看内容，确认没问题再回后台发布。'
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
      reviewError.value = ''
      return
    }
    void loadCatalog()
    // 管理员/创始人顺带拉一次待审列表，侧栏角标与专区都要用。
    void loadReviewCatalog()
  },
  { immediate: true }
)

// 详情只覆盖列表区，顶栏搜索框始终可用：一旦改搜索词就退回列表，否则筛选结果被详情盖住看不见。
watch(keyword, () => {
  selectedCode.value = null
})

/**
 * 切换侧栏导航，离开“发现”时移除平台推荐区，并将右侧列表滚动回顶部。
 */
function selectNavMode(mode: StoreNavMode): void {
  navMode.value = mode
  if (mode === 'discover') {
    activeCategory.value = '全部'
    activeSort.value = 'recommended'
  }
  if (mode === 'review') void loadReviewCatalog()
  void nextTick(() => storeScrollElement.value?.scrollTo({ top: 0, behavior: 'auto' }))
}

/**
 * 按一张推荐卡片的宽度切换轮播，减少动态效果时立即定位。
 */
function scrollFeaturedCarousel(direction: -1 | 1): void {
  const carousel = featuredCarouselElement.value
  // 当前平台推荐轮播容器。
  if (!carousel) return
  const card = carousel.querySelector<HTMLElement>('.plugin-store-featured-card')
  // 用于计算单次移动距离的首张推荐卡片。
  const distance = (card?.offsetWidth || carousel.clientWidth) + 12
  // 单次轮播移动距离，包含卡片间距。
  const behavior: ScrollBehavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  // 根据系统动态效果偏好选择滚动方式。
  carousel.scrollBy({ left: direction * distance, behavior })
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
})

/**
 * 详情/卡片主按钮：已安装打开，未安装下载官方远程包。
 *
 * 不兼容时区分两种情况，这个区分很重要：
 * - **已安装**：照常打开。用户点进去会看到客户端的「需升级客户端」提示页，
 *   那里有升级入口——在商店页拦着不让点，用户反而找不到原因；
 * - **未安装**：不让装。装一个注定跑不动的插件只会让用户白装一次、再去卸载。
 */
function handlePrimaryAction(item: StorePluginItem): void {
  if (item.installed || item.builtin) {
    emit('openInstalled', item.code)
    return
  }
  if (isIncompatible(item)) {
    /*
     * 未安装且不兼容：不去安装，而是**真的把更新入口打开**。
     *
     * 这里原先只 emit 一句提示。问题在于这颗按钮是蓝色主按钮、看起来点了会做事，
     * 结果只弹个 toast，用户点完还是不知道去哪升级；而插件提示页上的「前往更新」是真能打开入口的——
     * 同一个诉求两处行为不一致。按钮长什么样就该做什么事。
     */
    emit('status', incompatibilityReason(item) || '当前客户端版本不支持此插件，请先更新客户端')
    emit('upgrade')
    return
  }
  emit('download', item)
}

/**
 * 本客户端是否跑不动这个插件。
 *
 * 只在服务端**明确**给了 `compatible: false` 时才为 true。undefined（老服务端、
 * 或请求没带上客户端级别头）一律按「不知道 = 不拦」处理——宁可漏标、由运行时闸门兜底，
 * 也不要在商店页凭猜测拦人。
 */
function isIncompatible(item: StorePluginItem): boolean {
  return item.compatible === false
}

/** 不兼容的原因文案（优先说「缺什么能力」，其次说「级别不够」）。 */
function incompatibilityReason(item: StorePluginItem): string {
  const missing = item.missingCapabilities || []
  // 本客户端缺的能力。
  if (missing.length) {
    return `需要「${missing.map((name) => capabilityLabel(name)).join('、')}」能力，请更新客户端`
  }
  if (item.requiredApiLevel) return `需要 ${item.requiredApiLevel} 级宿主能力，请更新客户端`
  return '当前客户端版本不支持此插件'
}

/** 能力名 → 中文名（与运行时提示页同一套词，避免两处叫法不同）。 */
function capabilityLabel(name: string): string {
  return HOST_CAPABILITY_LABELS[name] || name
}

/**
 * 主按钮文案。
 */
function primaryLabel(item: StorePluginItem): string {
  if (item.builtin) return '打开'
  if (item.installed) return '打开'
  if (isIncompatible(item)) return '需更新客户端'
  return '安装'
}

/**
 * 是否可卸载（已安装的非内置插件均可卸载，包含官方托管远程插件）。
 */
function canUninstall(item: StorePluginItem): boolean {
  return Boolean(item.installed && !item.builtin)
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
  'clipboard:write-files': '把文件路径写入剪贴板（粘到别的应用会真的产生副本）',
  'network:fetch': '代发网络请求（由宿主发出，不受跨域限制）',
  'file:dialog': '打开系统文件选择或保存对话框',
  'file:read': '读取文件信息（名称、大小、修改时间）',
  'file:read-content': '读取文件内容（仅限用户交给插件的文件）',
  'file:write': '重命名与写入文件（仅限用户交给插件的文件）',
  'lan:discover': '局域网发现（与本网段装了 ToolZen 的设备互相看见）',
  'lan:scan': '扫描本机所在的网段（列出该网段上在线的设备与开放端口）',
  'screen:capture': '录屏与窗口采集（枚举屏幕窗口、采集画面与系统声音、录制期置顶悬浮控制窗）',
  'system:shell': '打开文件与系统外壳操作（用默认程序打开、移入回收站、读取文件图标）',
  'schedule:request': '创建定时任务（在你没打开插件时也可能被自动唤起）',
  'feature:dynamic': '增删自己的搜索入口（会改主界面上你能看到的入口）',
  'feature:mainpush': '在搜索结果里推送内容（输入时会实时询问该插件）',
  'ai:chat': '调用平台 AI 模型（消耗平台额度，与你的对话额度分开计算）',
  'ai:tools': '把插件的能力注册成 AI 可调用的工具',
  'ports:read': '查看本机正在监听的端口与占用它们的进程',
  'ports:kill': '结束占用端口的进程（会中断你正在运行的程序）',
  'input:simulate': '模拟键盘与鼠标（点击、移动、按键、逐字输入、从插件拖出文件，事件会落到你当前正在用的窗口）',
  'input:paste': '把内容粘贴进你刚才在用的外部程序（会改写剪贴板，并把焦点交还给那个程序）',
  'db:documents': '在本机保存结构化数据（每条最大 1 MB，计入插件的存储占用）',
  'db:attachments': '在本机保存图片、PDF 等二进制文件（每个最大 10 MB，计入插件的存储占用）'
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
          <img src="../../assets/app-icon.png" alt="" draggable="false" />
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
          <em v-if="item.mode === 'review' && reviewCatalog.length > 0">{{ reviewCatalog.length }}</em>
        </button>
      </nav>
      <button type="button" class="plugin-store-back-home" @click="emit('close')">
        <ArrowLeft :size="16" />
        <span>返回启动器</span>
      </button>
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

          <div ref="storeScrollElement" class="plugin-store-scroll">
            <div class="plugin-store-canvas">
              <!-- 平台推荐：保留下一张预览的横向轮播 -->
              <section v-if="showFeatured" class="plugin-store-section plugin-store-featured-section">
                <div class="plugin-store-section-head">
                  <div class="plugin-store-section-heading">
                    <h2>
                      <span class="plugin-store-section-accent" aria-hidden="true"></span>
                      平台推荐
                    </h2>
                    <p>由后台运营选出的官方插件，安装后立即出现在启动器里。</p>
                  </div>
                  <div class="plugin-store-featured-head-actions">
                    <button type="button" class="plugin-store-section-link" @click="selectNavMode('all')">
                      查看全部
                      <ArrowRight :size="14" />
                    </button>
                    <div class="plugin-store-carousel-controls" role="group" aria-label="切换平台推荐">
                      <button type="button" title="上一个推荐插件" aria-label="上一个推荐插件" @click="scrollFeaturedCarousel(-1)">
                        <ChevronLeft :size="16" />
                      </button>
                      <button type="button" title="下一个推荐插件" aria-label="下一个推荐插件" @click="scrollFeaturedCarousel(1)">
                        <ChevronRight :size="16" />
                      </button>
                    </div>
                  </div>
                </div>
                <div ref="featuredCarouselElement" class="plugin-store-featured-carousel" aria-label="平台推荐插件">
                  <article
                    v-for="item in featuredPlugins"
                    :key="'featured-' + item.id"
                    class="plugin-store-card plugin-store-featured-card"
                    role="button"
                    tabindex="0"
                    @click="openDetail(item)"
                    @keydown.enter.prevent="openDetail(item)"
                  >
                    <span class="plugin-store-card-glow" aria-hidden="true"></span>
                    <div class="plugin-store-card-inner">
                      <div class="plugin-store-card-head">
                        <img class="plugin-store-card-icon" :src="iconSource(item)" :alt="item.name" draggable="false" decoding="async"
                          @error="handlePluginIconError($event, item.code, item.name, item.tone)" />
                        <div class="plugin-store-card-heading">
                          <h3 class="plugin-store-card-title">
                            <strong>{{ item.name }}</strong>
                            <em v-if="item.isOfficial" class="plugin-store-badge">官方</em>
                            <em v-else-if="item.installed" class="plugin-store-badge installed">已安装</em>
                            <!-- 本客户端跑不动：卡片上先给个标，别让用户点进去才发现。 -->
                            <em v-if="isIncompatible(item)" class="plugin-store-badge incompatible">需更新客户端</em>
                          </h3>
                          <p class="plugin-store-card-author">{{ item.author }}</p>
                        </div>
                      </div>
                      <p class="plugin-store-card-desc">{{ item.description }}</p>
                      <div class="plugin-store-card-tags">
                        <em>{{ item.category }}</em>
                        <em v-for="tag in item.tags.slice(0, 1)" :key="tag">{{ tag }}</em>
                      </div>
                      <div class="plugin-store-card-foot">
                        <div class="plugin-store-card-meta">
                          <span class="plugin-store-card-stat">v{{ item.version }}</span>
                          <span class="plugin-store-card-stat">
                            <Download :size="13" />{{ formatDownloads(item) }}
                          </span>
                        </div>
                        <div class="plugin-store-card-actions">
                          <!-- 客户端内置插件不提供安装/卸载入口，点击卡片查看详情。 -->
                          <span v-if="item.builtin" class="plugin-store-official-hint">官方内置</span>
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
                  <span v-if="navMode === 'installed' || (!(navMode === 'review' ? reviewLoading : loading) && !(navMode === 'review' ? reviewError : loadError))" class="plugin-store-section-count">{{ sortedPlugins.length }} 个</span>
                </div>

                <!-- 审核专区的加载/错误/空态与公开目录分开：两个接口各自会失败，不能互相顶替。 -->
                <template v-if="navMode === 'review'">
                  <div v-if="reviewLoading" class="plugin-store-empty">正在加载待审核插件…</div>
                  <div v-else-if="reviewError" class="plugin-store-empty">
                    <button type="button" class="plugin-store-secondary" @click="loadReviewCatalog">重新加载待审核插件</button>
                  </div>
                  <div v-else-if="sortedPlugins.length === 0" class="plugin-store-empty">当前没有待审核的插件</div>
                </template>
                <template v-else>
                  <div v-if="navMode !== 'installed' && loading" class="plugin-store-empty">正在加载商店目录…</div>
                  <div v-else-if="navMode !== 'installed' && loadError" class="plugin-store-empty">
                    <button type="button" class="plugin-store-secondary" @click="loadCatalog">重新加载商店目录</button>
                  </div>
                  <div v-else-if="sortedPlugins.length === 0" class="plugin-store-empty">没有匹配的插件</div>
                </template>

                <!-- 卡片网格两种模式共用：只是数据源不同（待审 vs 公开目录）。 -->
                <div v-if="sortedPlugins.length > 0" class="plugin-store-grid wide">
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
                    <div class="plugin-store-card-inner">
                      <div class="plugin-store-card-head">
                        <img class="plugin-store-card-icon" :src="iconSource(item)" :alt="item.name" draggable="false" decoding="async"
                          @error="handlePluginIconError($event, item.code, item.name, item.tone)" />
                        <div class="plugin-store-card-heading">
                          <h3 class="plugin-store-card-title">
                            <strong>{{ item.name }}</strong>
                            <em v-if="item.isOfficial" class="plugin-store-badge">官方</em>
                            <em v-else-if="item.installed" class="plugin-store-badge installed">已安装</em>
                            <!-- 本客户端跑不动：卡片上先给个标，别让用户点进去才发现。 -->
                            <em v-if="isIncompatible(item)" class="plugin-store-badge incompatible">需更新客户端</em>
                          </h3>
                          <p class="plugin-store-card-author">{{ item.author }}</p>
                        </div>
                      </div>
                      <p class="plugin-store-card-desc">{{ item.description }}</p>
                      <div class="plugin-store-card-tags">
                        <em>{{ item.category }}</em>
                        <em v-for="tag in item.tags.slice(0, 1)" :key="tag">{{ tag }}</em>
                      </div>
                      <div class="plugin-store-card-foot">
                        <div class="plugin-store-card-meta">
                          <span class="plugin-store-card-stat">v{{ item.version }}</span>
                          <span class="plugin-store-card-stat">
                            <Download :size="13" />{{ formatDownloads(item) }}
                          </span>
                        </div>
                        <div class="plugin-store-card-actions">
                          <!-- 客户端内置插件不提供安装/卸载入口，点击卡片查看详情。 -->
                          <span v-if="item.builtin" class="plugin-store-official-hint">官方内置</span>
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
                    </div>
                  </article>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!--
      详情层：只让出顶栏那一行（品牌标题 + 搜索框），宽度铺满盖住左侧菜单栏。
      本层负责裁剪抽屉的下滑入场，否则详情会从顶栏上方掠过。
    -->
    <div class="plugin-store-detail-layer">
      <Transition name="plugin-store-drawer">
        <div
          v-if="selectedPlugin"
          :key="selectedPlugin.code"
          class="plugin-store-detail-shell"
          role="dialog"
          :aria-label="selectedPlugin.name + ' 详情'"
        >
          <div class="plugin-store-detail-body">
              <section class="plugin-store-detail-summary">
                <div class="plugin-store-detail-summary-main">
                  <button type="button" class="plugin-store-detail-back" title="返回列表" @click="backToList">
                    <ArrowLeft :size="18" />
                  </button>
                  <img class="plugin-store-card-icon large" :src="iconSource(selectedPlugin)" :alt="selectedPlugin.name" draggable="false" decoding="async"
                    @error="handlePluginIconError($event, selectedPlugin.code, selectedPlugin.name, selectedPlugin.tone)" />
                  <div class="plugin-store-detail-hero-meta">
                    <div class="plugin-store-detail-title-row">
                      <h2>{{ selectedPlugin.name }}</h2>
                      <em v-if="selectedPlugin.builtin" class="plugin-store-badge">官方 · 默认安装</em>
                      <em v-else-if="selectedPlugin.isOfficial" class="plugin-store-badge">官方</em>
                      <em v-else-if="selectedPlugin.installed" class="plugin-store-badge installed">已安装</em>
                      <em v-else class="plugin-store-badge">未安装</em>
                      <!-- 与卡片同一口径：跑不动这件事比「装没装」更该被看见，
                           所以单独占一个标，而不是把「未安装」换掉——两者信息不冲突。 -->
                      <em v-if="isIncompatible(selectedPlugin)" class="plugin-store-badge incompatible">需更新客户端</em>
                    </div>
                    <p class="plugin-store-detail-author">
                      {{ selectedPlugin.author }} · v{{ selectedPlugin.version }} · {{ selectedPlugin.category }}
                    </p>
                  </div>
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
                  <a
                    v-if="selectedPlugin.homepage && !selectedPlugin.builtin"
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
            <!--
              不兼容说明：已安装的插件仍然允许「打开」（用户点进去会看到客户端的升级提示页，
              那里有更新入口）；未安装的不让装——装一个注定跑不动的插件只会让用户白装一次。
            -->
            <p v-if="isIncompatible(selectedPlugin)" class="plugin-store-incompatible-hint">
              {{ selectedPlugin.installed
                ? `${incompatibilityReason(selectedPlugin)}（已安装，仍可打开查看）`
                : incompatibilityReason(selectedPlugin) }}
            </p>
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
    </div>
  </section>
</template>
