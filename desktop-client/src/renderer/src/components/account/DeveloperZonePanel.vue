<script setup lang="ts">
import { computed } from 'vue'
import {
  ExternalLink,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Trash2,
  TriangleAlert
} from 'lucide-vue-next'

/**
 * 开发者专区。
 *
 * 两件事：把插件开发者后台的地址摆出来（后台地址随「设置 - 服务端地址」走，写死没有意义），
 * 以及登记本地插件目录做调试——目录由主进程的 127.0.0.1 静态服务托管，拿到 http 入口后
 * 走的就是远程插件那条现成的加载链路。
 */

const props = defineProps<{
  /** 已登记的调试插件。 */
  devPlugins: DevPluginStatus[]
  /** 后台地址，由服务端地址推导。 */
  adminUrl: string
  /** 静态托管服务端口，0 表示尚未就绪。 */
  serverPort: number
  /** 列表加载中。 */
  isLoading: boolean
  /** 正在选目录 / 重载 / 移除的插件编码；选目录时为固定标记 'add'。 */
  busyCode: string
  /** 面板级错误提示。 */
  error: string
  /** 是否正在把目录拖到窗口上；独立窗口整窗接收拖拽，这里只负责把落点标出来。 */
  dropActive?: boolean
}>()
const developerDocsUrl = 'https://docs.toolzen.top/'
// 插件开发文档地址。

const emit = defineEmits<{
  'add-plugin': []
  'open-plugin': [code: string]
  'reload-plugin': [code: string]
  'remove-plugin': [code: string]
  'open-directory': [code: string]
  'open-admin': []
  'open-docs': []
  refresh: []
}>()

/** 选目录进行中。与逐行的 busy 区分开，加载按钮和列表行各转各的。 */
const isAdding = computed(() => props.busyCode === 'add')

/** 有目录失联的插件时给出整体提示，而不是让人逐行去找。 */
const missingCount = computed(() => props.devPlugins.filter((item) => !item.available).length)
</script>

<template>
  <div class="developer-panel">
    <section class="settings-card">
      <h2 class="settings-card-title">
        <ExternalLink :size="18" /><span>插件开发者后台</span>
      </h2>
      <p class="settings-card-desc">
        上传插件包、提交审核、查看审核意见与开发指南都在后台完成。用当前账号登录即可，后台与客户端是同一套账号。
      </p>
      <div class="developer-admin-row">
        <code class="developer-admin-url">{{ adminUrl || '请先在「设置 - 服务端地址」中配置服务端' }}</code>
        <button type="button" class="secondary-action" :disabled="!adminUrl" @click="emit('open-admin')">
          <ExternalLink :size="15" /><span>用浏览器打开</span>
        </button>
      </div>
      <a
        class="developer-docs-link"
        :href="developerDocsUrl"
        target="_blank"
        rel="noopener noreferrer"
        @click.prevent="emit('open-docs')"
      >查看插件开发文档</a>
    </section>

    <section class="settings-card developer-debug-card" :class="{ 'is-drop-active': dropActive }">
      <h2 class="settings-card-title">
        <Play :size="18" /><span>本地插件调试</span>
        <button type="button" class="settings-reset-button" :disabled="isLoading" @click="emit('refresh')">
          <RefreshCw :size="14" /><span>刷新</span>
        </button>
      </h2>
      <p class="settings-card-desc">
        选择插件构建后的 dist 目录（含 manifest.json）即可打开调试。改完源码并重新构建后会自动生效，不需要手动重载。
      </p>

      <div class="developer-admin-row developer-drop-row" :class="{ 'is-drop-active': dropActive }">
        <button type="button" class="account-save-button" :disabled="isAdding" @click="emit('add-plugin')">
          <Loader2 v-if="isAdding" :size="15" class="action-spinner" />
          <FolderPlus v-else :size="15" />
          <span>{{ isAdding ? '读取中...' : '选择 dist 目录' }}</span>
        </button>
        <span class="developer-drop-hint">
          <FolderInput :size="13" />
          <span>{{ dropActive ? '松手即登记为调试插件' : '也可以把 dist 目录拖到窗口任意位置' }}</span>
        </span>
        <span v-if="serverPort" class="developer-port">
          <Server :size="13" />
          <span>本地托管 127.0.0.1:{{ serverPort }}</span>
        </span>
        <span v-if="devPlugins.length" class="developer-port" title="dist 目录有改动时会自动重新登记并刷新已打开的插件窗口">
          <RefreshCw :size="13" />
          <span>自动重载已开启</span>
        </span>
      </div>

      <p v-if="props.error" class="developer-error">
        <TriangleAlert :size="14" />
        <span>{{ props.error }}</span>
      </p>

      <p v-if="missingCount" class="developer-error">
        <TriangleAlert :size="14" />
        <span>有 {{ missingCount }} 个插件的目录已找不到，请重新选择目录或移除它们。</span>
      </p>

      <div v-if="isLoading && !devPlugins.length" class="developer-loading">
        <Loader2 :size="18" class="action-spinner" />
        <span>正在读取调试插件...</span>
      </div>

      <p v-else-if="!devPlugins.length" class="developer-empty">还没有登记调试插件。</p>

      <ul v-else class="developer-plugin-list">
        <li v-for="item in devPlugins" :key="item.code" class="developer-plugin-item" :class="{ missing: !item.available }">
          <div class="developer-plugin-main">
            <div class="developer-plugin-title">
              <strong>{{ item.name }}</strong>
              <span class="developer-plugin-code">{{ item.code }}</span>
              <span class="developer-plugin-version">v{{ item.version }}</span>
              <span v-if="!item.available" class="developer-plugin-missing">目录已丢失</span>
            </div>
            <div class="developer-plugin-path" :title="item.directory">{{ item.directory }}</div>
          </div>
          <div class="developer-plugin-actions">
            <button
              type="button"
              class="secondary-action"
              title="唤出主窗体并在里面打开这个插件"
              :disabled="!item.available || busyCode === item.code"
              @click="emit('open-plugin', item.code)"
            >
              <Play :size="14" /><span>打开调试</span>
            </button>
            <button
              type="button"
              class="secondary-action"
              title="dist 变化会自动重载；这里的按钮用于立刻重新读一次 manifest.json"
              :disabled="!item.available || busyCode === item.code"
              @click="emit('reload-plugin', item.code)"
            >
              <Loader2 v-if="busyCode === item.code" :size="14" class="action-spinner" />
              <RefreshCw v-else :size="14" />
              <span>重新加载</span>
            </button>
            <button type="button" class="secondary-action" :disabled="!item.available" @click="emit('open-directory', item.code)">
              <FolderOpen :size="14" /><span>打开目录</span>
            </button>
            <button
              type="button"
              class="secondary-action developer-danger"
              :disabled="busyCode === item.code"
              @click="emit('remove-plugin', item.code)"
            >
              <Trash2 :size="14" /><span>移除</span>
            </button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.developer-docs-link {
  width: fit-content;
  color: var(--ps-primary);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  text-decoration: none;
}

.developer-docs-link:hover {
  text-decoration: underline;
}
</style>
