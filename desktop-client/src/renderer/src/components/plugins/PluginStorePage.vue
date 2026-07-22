<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, ClipboardList, Download, ListChecks, Package, Search, Sparkles, Store, X } from 'lucide-vue-next'

/** 商店展示用插件条目（接口 + 本地安装态）。 */
export type StorePluginItem = StoreCatalogItem & {
  installed: boolean
}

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
const activeCategory = ref('全部')
// 当前分类。
const selectedCode = ref<string | null>(null)
// 详情页当前插件编码。
const catalog = ref<StoreCatalogItem[]>([])
// 接口返回的商店目录。
const loading = ref(false)
// 目录加载中。
const loadError = ref('')
// 目录加载错误。

/** 侧栏置顶：已安装。 */
const navPrimary = ['已安装'] as const
/** 侧栏分类（不含已安装）。 */
const navCategories = ['全部', '开发工具', '效率办公', '媒体处理', '系统工具'] as const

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
  return catalog.value.map((item) => ({
    ...item,
    installed: installedCodes.has(item.code) || Boolean(item.builtin)
  }))
})

/** 已安装数量（侧栏角标）。 */
const installedCount = computed(() => storeItems.value.filter((item) => item.installed).length)

const filteredPlugins = computed(() => {
  const word = keyword.value.trim().toLowerCase()
  // 搜索词。
  return storeItems.value.filter((item) => {
    if (activeCategory.value === '已安装' && !item.installed) return false
    if (activeCategory.value !== '全部' && activeCategory.value !== '已安装' && item.category !== activeCategory.value) return false
    if (!word) return true
    return [item.name, item.description, item.author, item.code, item.packageHint, ...item.tags].join(' ').toLowerCase().includes(word)
  })
})

/** 推荐区：优先未安装官方远程插件，不足时补已安装/内置。 */
const featuredPlugins = computed(() => {
  if (keyword.value.trim() || activeCategory.value !== '全部') return []
  const items = storeItems.value
  // 全量商店项。
  const remote = items.filter((item) => item.runtime === 'vue' && !item.installed)
  // 未安装远程插件。
  const rest = items.filter((item) => !remote.some((entry) => entry.code === item.code))
  // 其余补位。
  return [...remote, ...rest].slice(0, 8)
})

const selectedPlugin = computed(() => {
  if (!selectedCode.value) return null
  return storeItems.value.find((item) => item.code === selectedCode.value) || null
})

const showFeatured = computed(() => featuredPlugins.value.length > 0 && !loading.value && !loadError.value)

const listTitle = computed(() => {
  if (activeCategory.value === '全部') return '全部插件'
  return activeCategory.value
})

watch(
  () => props.open,
  (open) => {
    if (!open) {
      selectedCode.value = null
      keyword.value = ''
      activeCategory.value = '全部'
      loadError.value = ''
      return
    }
    void loadCatalog()
  },
  { immediate: true }
)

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
 * 是否可卸载（非内置且本地已安装）。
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
</script>

<template>
  <section v-if="open" class="plugin-store-page" :class="themeClass" aria-label="插件商店">
    <!-- 商店标题栏始终保留 -->
    <header class="plugin-store-header">
      <div class="plugin-store-brand">
        <span class="plugin-store-brand-icon" aria-hidden="true">
          <Store
            class="plugin-store-brand-lucide"
            :size="18"
            :stroke-width="2.25"
            absolute-stroke-width
          />
        </span>
        <div class="plugin-store-brand-text">
          <strong>插件商店</strong>
          <span>{{ selectedPlugin ? '官方插件详情' : '发现官方工具 · 一键安装' }}</span>
        </div>
      </div>
      <div class="plugin-store-header-actions">
        <button type="button" class="plugin-store-close" title="关闭" @click="emit('close')">
          <X :size="18" />
        </button>
      </div>
    </header>

    <!-- 红框区域：列表 + 详情覆盖（仅此区域，不盖商店标题栏） -->
    <div class="plugin-store-content">
      <div class="plugin-store-body">
        <aside class="plugin-store-sidebar" aria-label="商店分类">
          <button
            v-for="item in navPrimary"
            :key="item"
            type="button"
            class="plugin-store-nav-item plugin-store-nav-installed"
            :class="{ active: activeCategory === item }"
            @click="activeCategory = item"
          >
            <Package :size="16" />
            <span>{{ item }}</span>
            <em v-if="installedCount > 0">{{ installedCount }}</em>
          </button>
          <div class="plugin-store-nav-divider" role="separator"></div>
          <button
            v-for="category in navCategories"
            :key="category"
            type="button"
            class="plugin-store-nav-item"
            :class="{ active: activeCategory === category }"
            @click="activeCategory = category"
          >
            <span>{{ category }}</span>
          </button>
        </aside>

        <div class="plugin-store-main">
          <div class="plugin-store-hero-search">
            <Search :size="18" class="plugin-store-hero-search-icon" />
            <input
              v-model="keyword"
              type="search"
              placeholder="搜索插件名称、作者、标签…"
              aria-label="搜索插件"
            />
          </div>

          <div class="plugin-store-scroll">
            <section v-if="showFeatured" class="plugin-store-featured">
              <header class="plugin-store-section-head">
                <Sparkles :size="16" />
                <strong>推荐</strong>
                <span>官方精选 · 横滑浏览</span>
              </header>
              <div class="plugin-store-featured-track">
                <article
                  v-for="item in featuredPlugins"
                  :key="'featured-' + item.id"
                  class="plugin-store-featured-card"
                  role="button"
                  tabindex="0"
                  @click="openDetail(item)"
                  @keydown.enter.prevent="openDetail(item)"
                >
                  <span class="plugin-store-card-icon" :class="item.tone">{{ item.icon }}</span>
                  <div class="plugin-store-featured-meta">
                    <strong>{{ item.name }}</strong>
                    <span>{{ item.category }} · v{{ item.version }}</span>
                    <p>{{ item.description }}</p>
                  </div>
                  <button
                    type="button"
                    :class="item.installed || item.builtin ? 'plugin-store-secondary' : 'plugin-store-primary'"
                    @click.stop="handlePrimaryAction(item)"
                  >
                    {{ primaryLabel(item) }}
                  </button>
                </article>
              </div>
            </section>

            <div v-if="loading" class="plugin-store-empty">正在加载商店目录…</div>
            <div v-else-if="loadError" class="plugin-store-empty">
              {{ loadError }}
              <button type="button" class="plugin-store-secondary" style="margin-top: 12px" @click="loadCatalog">重试</button>
            </div>
            <div v-else class="plugin-store-list">
              <header class="plugin-store-section-head plugin-store-list-head">
                <strong>{{ listTitle }}</strong>
                <span>{{ filteredPlugins.length }} 个</span>
              </header>
              <article
                v-for="item in filteredPlugins"
                :key="item.id"
                class="plugin-store-row"
                role="button"
                tabindex="0"
                @click="openDetail(item)"
                @keydown.enter.prevent="openDetail(item)"
              >
                <span class="plugin-store-card-icon" :class="item.tone">{{ item.icon }}</span>
                <div class="plugin-store-row-main">
                  <div class="plugin-store-row-title">
                    <strong>{{ item.name }}</strong>
                    <em v-if="item.builtin" class="plugin-store-badge">内置</em>
                    <em v-else-if="item.installed" class="plugin-store-badge installed">已安装</em>
                  </div>
                  <p>{{ item.description }}</p>
                  <div class="plugin-store-card-tags">
                    <em v-for="tag in item.tags.slice(0, 4)" :key="tag">{{ tag }}</em>
                    <em class="downloads">
                      <Download :size="12" />{{ item.downloads }}
                    </em>
                  </div>
                </div>
                <div class="plugin-store-row-actions">
                  <button
                    type="button"
                    :class="item.installed || item.builtin ? 'plugin-store-secondary' : 'plugin-store-primary'"
                    @click.stop="handlePrimaryAction(item)"
                  >
                    {{ primaryLabel(item) }}
                  </button>
                  <button
                    v-if="canUninstall(item)"
                    type="button"
                    class="plugin-store-ghost plugin-store-uninstall"
                    @click.stop="handleUninstall(item)"
                  >
                    卸载
                  </button>
                </div>
              </article>
              <div v-if="filteredPlugins.length === 0" class="plugin-store-empty">没有匹配的官方插件</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 详情：仅覆盖标题栏以下区域；返回在 logo 左侧 -->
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
                <span class="plugin-store-card-icon large" :class="selectedPlugin.tone">{{ selectedPlugin.icon }}</span>
                <div class="plugin-store-detail-hero-meta">
                  <div class="plugin-store-detail-title-row">
                    <h2>{{ selectedPlugin.name }}</h2>
                    <em v-if="selectedPlugin.builtin" class="plugin-store-badge">内置</em>
                    <em v-else-if="selectedPlugin.installed" class="plugin-store-badge installed">已安装</em>
                    <em v-else class="plugin-store-badge">未安装</em>
                  </div>
                  <p class="plugin-store-detail-author">
                    {{ selectedPlugin.author }} · v{{ selectedPlugin.version }} · {{ selectedPlugin.category }}
                  </p>
                </div>
              </div>
              <p class="plugin-store-detail-desc">{{ selectedPlugin.description }}</p>
              <div class="plugin-store-card-tags">
                <em v-for="tag in selectedPlugin.tags" :key="tag">{{ tag }}</em>
                <em>{{ selectedPlugin.runtime === 'vue' ? '远程 Vue' : '内置' }}</em>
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
                </li>
              </ul>
              <div v-if="!selectedPlugin.features?.length" class="plugin-store-empty compact">暂无功能说明</div>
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
              :class="selectedPlugin.installed || selectedPlugin.builtin ? 'plugin-store-secondary' : 'plugin-store-primary'"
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
