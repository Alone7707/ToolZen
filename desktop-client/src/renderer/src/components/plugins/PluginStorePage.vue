<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeft, ClipboardList, Download, ListChecks, Search, Store, X } from 'lucide-vue-next'

/** 剪贴板自动识别规则。 */
export type StoreClipboardRule = {
  name: string
  pattern: string
  example: string
  action: string
}

/** 插件包含的功能点。 */
export type StoreFeatureItem = {
  name: string
  description: string
}

/** 商店展示用官方插件条目。 */
export type StorePluginItem = {
  id: string
  name: string
  code: string
  description: string
  author: string
  version: string
  category: string
  downloads: string
  icon: string
  tone: string
  tags: string[]
  installed: boolean
  builtin?: boolean
  /** 官方远程 Vue 插件；内置插件 runtime 为 builtin。 */
  runtime: 'vue' | 'builtin'
  features: StoreFeatureItem[]
  clipboardRules: StoreClipboardRule[]
  packageHint: string
}

const props = defineProps<{
  open: boolean
  themeClass: string
  installedPlugins: PluginRecord[]
}>()

const emit = defineEmits<{
  close: []
  download: [code: string]
  openInstalled: [code: string]
}>()

const keyword = ref('')
// 商店搜索关键词。
const activeCategory = ref('全部')
// 当前分类。
const selectedCode = ref<string | null>(null)
// 详情页当前插件编码。

const categories = ['全部', '开发工具', '效率办公', '媒体处理', '系统工具', '已安装'] as const
// 商店分类。

/**
 * 官方商店目录：仅官方远程 Vue 插件 + 内置能力展示。
 * 不展示本地导入插件，不提供本地导入入口。
 */
const officialCatalog = computed<StorePluginItem[]>(() => {
  const installedCodes = new Set(props.installedPlugins.map((item) => item.code))
  // 已安装插件编码集合。
  const base: Omit<StorePluginItem, 'installed'>[] = [
    {
      id: 'store-encoding',
      name: '编码助手',
      code: 'encoding_assistant',
      description: 'Base64 / URL / Unicode / Hash 等常用编解码与转换工具合集。唤出时可按剪贴板内容自动匹配解码类操作。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '开发工具',
      downloads: '内置',
      icon: '<>',
      tone: 'sky',
      tags: ['开发', '编码', '官方'],
      builtin: true,
      runtime: 'builtin',
      packageHint: '随客户端内置，无需下载',
      features: [
        { name: '日期时间转换', description: '秒/毫秒时间戳与日期时间互转' },
        { name: 'UUID / GUID 生成', description: '一键生成标准唯一标识' },
        { name: 'Hash 摘要', description: 'MD5 / SHA1 / SHA224 / SHA256 / SHA384 / SHA512' },
        { name: 'Base64 编解码', description: 'UTF-8 文本与 Base64 互转' },
        { name: 'URL 编解码', description: 'URI 组件编码与还原' },
        { name: 'Unicode 编解码', description: '\\uXXXX 转义与还原' },
        { name: '进制转换', description: '二进制 / 八进制 / 十进制 / 十六进制' },
        { name: 'HTML 实体编解码', description: '常见实体与文本互转' }
      ],
      clipboardRules: [
        {
          name: 'Unicode 转义',
          pattern: '包含 \\uXXXX 形式的转义序列',
          example: '\\u4e2d\\u6587',
          action: '填入搜索框，提示 Unicode 解码；进入工具后自动执行'
        },
        {
          name: 'HTML 实体',
          pattern: '包含 &#...; 或 &amp; / &lt; / &gt; 等实体',
          example: '&lt;div&gt;hello&lt;/div&gt;',
          action: '填入搜索框，提示 HTML 实体解码'
        },
        {
          name: 'URL 编码',
          pattern: '包含 %XX 百分号编码，且 decodeURIComponent 后内容变化',
          example: '%E4%B8%AD%E6%96%87',
          action: '填入搜索框，提示 URL 解码'
        },
        {
          name: 'Base64',
          pattern: '长度 ≥ 8 且为 4 的倍数，字符集 [A-Za-z0-9+/]，可带 0–2 个 =；解码后为可读文本',
          example: 'aGVsbG8=',
          action: '填入搜索框，提示 Base64 解码；同一段内容仅自动填入一次'
        }
      ]
    },
    {
      id: 'store-json',
      name: 'JSON 工具箱',
      code: 'json_toolbox',
      description: '官方远程 Vue 插件：美化、压缩、校验与路径查询，适合接口调试。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '开发工具',
      downloads: '官方',
      icon: '{}',
      tone: 'violet',
      tags: ['JSON', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue 包 · 仅商店下载',
      features: [
        { name: 'JSON 美化', description: '缩进格式化，便于阅读' },
        { name: 'JSON 压缩', description: '去除空白，减小体积' },
        { name: '语法校验', description: '高亮首处错误位置' },
        { name: '路径取值', description: '简易 JSONPath 查询' }
      ],
      clipboardRules: [
        {
          name: 'JSON 对象/数组',
          pattern: '以 { 或 [ 开头，且可被 JSON.parse 解析',
          example: '{"id":1,"name":"demo"}',
          action: '唤出后填入搜索并提示打开 JSON 工具箱'
        }
      ]
    },
    {
      id: 'store-markdown',
      name: 'Markdown 预览',
      code: 'markdown_preview',
      description: '官方远程 Vue 插件：快速预览 Markdown，支持复制渲染纯文本。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '效率办公',
      downloads: '官方',
      icon: 'MD',
      tone: 'mint',
      tags: ['文档', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue 包 · 仅商店下载',
      features: [
        { name: '即时预览', description: '左侧源码右侧渲染' },
        { name: '复制纯文本', description: '导出渲染后的纯文本' },
        { name: '常用语法高亮', description: '标题、列表、代码块' }
      ],
      clipboardRules: [
        {
          name: 'Markdown 标题/列表',
          pattern: '以 # 标题、`- ` / `* ` 列表或 ``` 代码围栏开头',
          example: '# 标题\\n- item',
          action: '唤出后提示打开 Markdown 预览'
        }
      ]
    },
    {
      id: 'store-color',
      name: '取色器',
      code: 'color_picker',
      description: '官方远程 Vue 插件：屏幕取色并输出 HEX / RGB / HSL。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '媒体处理',
      downloads: '官方',
      icon: '色',
      tone: 'coral',
      tags: ['设计', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue 包 · 仅商店下载',
      features: [
        { name: '屏幕取色', description: '吸取当前屏幕像素颜色' },
        { name: '多格式输出', description: 'HEX / RGB / HSL 一键复制' },
        { name: '历史色板', description: '保留最近取色记录' }
      ],
      clipboardRules: [
        {
          name: '颜色值',
          pattern: '匹配 #RGB / #RRGGBB 或 rgb()/hsl() 文本',
          example: '#6f8cff',
          action: '唤出后提示在取色器中打开该颜色'
        }
      ]
    },
    {
      id: 'store-qrcode',
      name: '二维码工具',
      code: 'qrcode_generator',
      description: '官方远程 Vue 插件：文本生成二维码，支持复制与保存。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '效率办公',
      downloads: '官方',
      icon: '码',
      tone: 'amber',
      tags: ['二维码', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue 包 · 仅商店下载',
      features: [
        { name: '文本转码', description: 'URL / 文本生成二维码' },
        { name: '导出图片', description: '保存为 PNG' },
        { name: '尺寸调节', description: '常用边长预设' }
      ],
      clipboardRules: [
        {
          name: 'URL 链接',
          pattern: '以 http:// 或 https:// 开头的 URL',
          example: 'https://example.com',
          action: '唤出后提示生成二维码'
        }
      ]
    },
    {
      id: 'store-timestamp',
      name: '时间戳转换',
      code: 'timestamp_converter',
      description: '官方远程 Vue 插件：秒/毫秒时间戳与日期时间互转。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '开发工具',
      downloads: '官方',
      icon: '时',
      tone: 'slate',
      tags: ['时间', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue 包 · 仅商店下载',
      features: [
        { name: '秒/毫秒识别', description: '按位数自动判断单位' },
        { name: '本地时区展示', description: '按系统时区格式化' },
        { name: '批量转换', description: '多行时间戳批量处理' }
      ],
      clipboardRules: [
        {
          name: 'Unix 时间戳',
          pattern: '纯数字，长度 10（秒）或 13（毫秒）',
          example: '1710000000',
          action: '唤出后提示打开时间戳转换'
        }
      ]
    },
    {
      id: 'store-image',
      name: '图片压缩',
      code: 'image_compress',
      description: '官方远程 Vue 插件：本地压缩图片体积，适合上传前处理。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '媒体处理',
      downloads: '官方',
      icon: '图',
      tone: 'lime',
      tags: ['图片', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue 包 · 仅商店下载',
      features: [
        { name: '质量调节', description: '可调 JPEG/WebP 质量' },
        { name: '尺寸限制', description: '按最长边等比缩放' },
        { name: '对比预览', description: '压缩前后体积对比' }
      ],
      clipboardRules: [
        {
          name: '图片文件路径',
          pattern: '剪贴板为本地图片路径或文件 URI（.png/.jpg/.webp）',
          example: 'C:\\\\Users\\\\demo\\\\photo.png',
          action: '唤出后提示在图片压缩中打开'
        }
      ]
    },
    {
      id: 'store-process',
      name: '进程管理',
      code: 'process_manager',
      description: '官方远程 Vue 插件：查看本机进程占用，快速定位高负载应用。',
      author: 'AToolBox Official',
      version: '1.0.0',
      category: '系统工具',
      downloads: '官方',
      icon: '进',
      tone: 'rose',
      tags: ['系统', 'Vue', '官方'],
      runtime: 'vue',
      packageHint: '官方远程 Vue 包 · 仅商店下载',
      features: [
        { name: 'CPU / 内存排序', description: '按资源占用排序' },
        { name: '关键字过滤', description: '按进程名快速定位' },
        { name: '结束进程', description: '需系统权限确认' }
      ],
      clipboardRules: [
        {
          name: '进程名 / PID',
          pattern: '纯数字 PID，或常见进程名后缀 .exe',
          example: 'chrome.exe',
          action: '唤出后提示在进程管理中筛选'
        }
      ]
    }
  ]
  return base.map((item) => ({
    ...item,
    installed: installedCodes.has(item.code) || Boolean(item.builtin)
  }))
})

const filteredPlugins = computed(() => {
  const word = keyword.value.trim().toLowerCase()
  // 搜索词。
  return officialCatalog.value.filter((item) => {
    if (activeCategory.value === '已安装' && !item.installed) return false
    if (activeCategory.value !== '全部' && activeCategory.value !== '已安装' && item.category !== activeCategory.value) return false
    if (!word) return true
    return [item.name, item.description, item.author, item.code, item.packageHint, ...item.tags].join(' ').toLowerCase().includes(word)
  })
})

const selectedPlugin = computed(() => {
  if (!selectedCode.value) return null
  return officialCatalog.value.find((item) => item.code === selectedCode.value) || null
})

watch(
  () => props.open,
  (open) => {
    if (!open) {
      selectedCode.value = null
      keyword.value = ''
      activeCategory.value = '全部'
    }
  }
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
 * 详情/卡片主按钮：已安装打开，未安装下载官方远程包。
 */
function handlePrimaryAction(item: StorePluginItem): void {
  if (item.installed || item.builtin) {
    emit('openInstalled', item.code)
    return
  }
  emit('download', item.code)
}

/**
 * 主按钮文案。
 */
function primaryLabel(item: StorePluginItem): string {
  if (item.builtin) return '已内置 · 打开'
  if (item.installed) return '已安装 · 打开'
  return '下载官方插件'
}
</script>

<template>
  <section v-if="open" class="plugin-store-page" :class="themeClass" aria-label="插件商店">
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
          <strong>{{ selectedPlugin ? selectedPlugin.name : '插件商店' }}</strong>
          <span>{{ selectedPlugin ? '官方远程 Vue 插件详情' : '仅官方远程 Vue 插件 · 不可导入本地包' }}</span>
        </div>
      </div>
      <div v-if="!selectedPlugin" class="plugin-store-search">
        <Search :size="16" class="plugin-store-search-icon" />
        <input v-model="keyword" type="search" placeholder="搜索官方插件名称、标签" />
      </div>
      <div v-else class="plugin-store-search plugin-store-search-spacer"></div>
      <div class="plugin-store-header-actions">
        <button v-if="selectedPlugin" type="button" class="plugin-store-secondary" @click="backToList">
          <ArrowLeft :size="16" />
          返回列表
        </button>
        <button type="button" class="plugin-store-close" title="关闭" @click="emit('close')">
          <X :size="18" />
        </button>
      </div>
    </header>

    <!-- 列表 -->
    <div v-if="!selectedPlugin" class="plugin-store-body">
      <div class="plugin-store-categories">
        <button v-for="category in categories" :key="category" type="button" class="plugin-store-category"
          :class="{ active: activeCategory === category }" @click="activeCategory = category">
          {{ category }}
        </button>
      </div>

      <div class="plugin-store-grid">
        <article v-for="item in filteredPlugins" :key="item.id" class="plugin-store-card" role="button" tabindex="0"
          @click="openDetail(item)" @keydown.enter.prevent="openDetail(item)">
          <div class="plugin-store-card-top">
            <span class="plugin-store-card-icon" :class="item.tone">{{ item.icon }}</span>
            <div class="plugin-store-card-meta">
              <strong>{{ item.name }}</strong>
              <span>{{ item.author }} · v{{ item.version }}</span>
            </div>
          </div>
          <p>{{ item.description }}</p>
          <div class="plugin-store-card-tags">
            <em v-for="tag in item.tags" :key="tag">{{ tag }}</em>
            <em class="downloads">
              <Download :size="12" />{{ item.downloads }}
            </em>
          </div>
          <div class="plugin-store-card-actions">
            <button type="button"
              :class="item.installed || item.builtin ? 'plugin-store-secondary' : 'plugin-store-primary'"
              @click.stop="handlePrimaryAction(item)">
              {{ primaryLabel(item) }}
            </button>
            <button type="button" class="plugin-store-ghost" @click.stop="openDetail(item)">详情</button>
          </div>
        </article>
        <div v-if="filteredPlugins.length === 0" class="plugin-store-empty">没有匹配的官方插件</div>
      </div>
    </div>

    <!-- 详情 -->
    <div v-else-if="selectedPlugin" class="plugin-store-detail">
      <section class="plugin-store-detail-hero">
        <span class="plugin-store-card-icon large" :class="selectedPlugin.tone">{{ selectedPlugin.icon }}</span>
        <div class="plugin-store-detail-hero-meta">
          <h2>{{ selectedPlugin.name }}</h2>
          <p>{{ selectedPlugin.description }}</p>
          <div class="plugin-store-card-tags">
            <em v-for="tag in selectedPlugin.tags" :key="tag">{{ tag }}</em>
            <em>{{ selectedPlugin.runtime === 'vue' ? '远程 Vue' : '内置' }}</em>
            <em>v{{ selectedPlugin.version }}</em>
          </div>
          <small class="plugin-store-package-hint">{{ selectedPlugin.packageHint }}</small>
        </div>
        <div class="plugin-store-detail-hero-actions">
          <button type="button"
            :class="selectedPlugin.installed || selectedPlugin.builtin ? 'plugin-store-secondary' : 'plugin-store-primary'"
            @click="handlePrimaryAction(selectedPlugin)">
            {{ primaryLabel(selectedPlugin) }}
          </button>
        </div>
      </section>

      <div class="plugin-store-detail-columns">
        <section class="plugin-store-detail-panel">
          <header>
            <ListChecks :size="16" />
            <strong>包含功能</strong>
          </header>
          <ul>
            <li v-for="feature in selectedPlugin.features" :key="feature.name">
              <strong>{{ feature.name }}</strong>
              <span>{{ feature.description }}</span>
            </li>
          </ul>
        </section>

        <section class="plugin-store-detail-panel">
          <header>
            <ClipboardList :size="16" />
            <strong>剪贴板自动识别规则</strong>
          </header>
          <p class="plugin-store-detail-note">
            全局快捷键唤出时读取剪贴板：仅当内容命中下列规则时自动填入搜索框（同一内容只填一次）；进入工具后再自动执行转换，不会直接跳进插件页。
          </p>
          <ul class="plugin-store-rule-list">
            <li v-for="rule in selectedPlugin.clipboardRules" :key="rule.name">
              <strong>{{ rule.name }}</strong>
              <span><em>匹配</em>{{ rule.pattern }}</span>
              <span><em>示例</em><code>{{ rule.example }}</code></span>
              <span><em>行为</em>{{ rule.action }}</span>
            </li>
          </ul>
          <div v-if="selectedPlugin.clipboardRules.length === 0" class="plugin-store-empty compact">暂无剪贴板识别规则</div>
        </section>
      </div>
    </div>
  </section>
</template>
