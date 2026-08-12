<script setup lang="ts">
import { CloudUploadOutlined, DeleteOutlined, EyeOutlined, ReloadOutlined, SendOutlined } from '@ant-design/icons-vue'
import { message } from 'ant-design-vue'
import { computed, onMounted, ref } from 'vue'
import {
  deletePlugin,
  fetchPlugins,
  submitPlugin,
  uploadDeveloperPluginPackage
} from '../api'
import type { PluginPackageFile } from '../api'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import { STATUS_LABELS, formatTime } from '../format'
import { isMobile } from '../stores/responsive'
import type { DevPlugin, PluginStatus } from '../types'

defineOptions({ name: 'DeveloperPlugins' })

type PluginManifestPreview = {
  code: string
  name: string
  version: string
  description: string
}

type SelectedPluginFile = {
  file: File
  path: string
}

const plugins = ref<DevPlugin[]>([])
// 当前开发者本人提交的插件列表。
const loading = ref(false)
// 插件列表加载状态。
const pageError = ref('')
// 页面级错误提示。
const busyCode = ref('')
// 正在提交审核或删除的插件编码。
const uploadOpen = ref(false)
// 上传插件弹窗是否打开。
const directoryInput = ref<HTMLInputElement | null>(null)
// 用于选择插件目录的原生文件输入框。
const selectedFiles = ref<SelectedPluginFile[]>([])
// 已选择并规范化路径的插件包文件。
const manifest = ref<PluginManifestPreview | null>(null)
// 从 manifest.json 读取出的插件摘要。
const uploadBusy = ref(false)
// 插件包编码与上传状态。
const uploadError = ref('')
// 上传弹窗内的错误提示。
const deleteTarget = ref<DevPlugin | null>(null)
// 等待确认删除的插件。
const TEXT_EXTENSIONS = new Set(['js', 'mjs', 'json', 'css', 'md', 'svg', 'txt'])
// 以 UTF-8 原文上传的文本文件扩展名。
const STATUS_TAG_COLORS: Record<PluginStatus, string> = {
  published: 'green',
  submitted: 'gold',
  rejected: 'red',
  draft: 'default'
}
// 插件状态对应的标签颜色。
const DESKTOP_COLUMNS = [
  { title: '插件', key: 'plugin', dataIndex: 'name' },
  { title: '版本', key: 'version', dataIndex: 'version', width: 130 },
  { title: '状态', key: 'status', dataIndex: 'status', width: 130 },
  { title: '更新时间', key: 'updatedAt', dataIndex: 'updatedAt', width: 160 },
  { title: '操作', key: 'actions', width: 300 }
]
// 桌面端插件表格列。
const MOBILE_COLUMNS = [{ title: '', key: 'card' }]
// 手机端卡片表格列。
const columns = computed(() => (isMobile.value ? MOBILE_COLUMNS : DESKTOP_COLUMNS))
// 当前视口使用的表格列。

/** 拉取当前开发者本人提交的插件。 */
async function loadPlugins(): Promise<void> {
  loading.value = true
  pageError.value = ''
  try {
    plugins.value = await fetchPlugins()
  } catch (caught) {
    pageError.value = caught instanceof Error ? caught.message : '加载插件失败'
  } finally {
    loading.value = false
  }
}

/** 把服务端返回的插件记录合并回当前列表。 */
function mergePlugin(record: DevPlugin): void {
  const exists = plugins.value.some((item) => item.code === record.code)
  // 当前列表是否已经包含该插件。
  plugins.value = exists
    ? plugins.value.map((item) => (item.code === record.code ? record : item))
    : [record, ...plugins.value]
}

/** 把浏览器目录路径转换为插件包内路径。 */
function normalizePackagePath(file: File): string {
  const relativePath = String(file.webkitRelativePath || file.name).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  // 浏览器提供的目录相对路径。
  const segments = relativePath.split('/').filter(Boolean)
  // 相对路径片段。
  return segments.length > 1 ? segments.slice(1).join('/') : segments[0] || file.name
}

/** 清空上传弹窗中的目录与清单状态。 */
function resetUpload(): void {
  selectedFiles.value = []
  manifest.value = null
  uploadError.value = ''
  if (directoryInput.value) directoryInput.value.value = ''
}

/** 打开插件上传弹窗。 */
function openUpload(): void {
  resetUpload()
  uploadOpen.value = true
}

/** 关闭插件上传弹窗。 */
function closeUpload(): void {
  if (uploadBusy.value) return
  uploadOpen.value = false
  resetUpload()
}

/** 唤起浏览器原生目录选择器。 */
function chooseDirectory(): void {
  directoryInput.value?.click()
}

/** 读取所选目录中的 manifest.json 并生成上传摘要。 */
async function handleDirectoryChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  // 触发目录选择的输入框。
  const files = Array.from(input.files || [])
  // 本次选择的全部文件。
  input.value = ''
  selectedFiles.value = []
  manifest.value = null
  uploadError.value = ''
  if (!files.length) return

  try {
    const packageFiles = files.map((file) => ({ file, path: normalizePackagePath(file) }))
    // 去掉根目录名称后的插件包文件。
    const manifestEntry = packageFiles.find((entry) => entry.path === 'manifest.json')
    // 包根目录的 manifest.json。
    if (!manifestEntry) throw new Error('插件目录根部缺少 manifest.json')
    const raw = JSON.parse(await manifestEntry.file.text()) as Record<string, unknown>
    // 解析后的清单原始对象。
    const code = String(raw.code || '').trim()
    // 插件编码。
    const name = String(raw.name || '').trim()
    // 插件名称。
    const version = String(raw.version || '').trim()
    // 插件版本。
    const description = String(raw.description || '').trim()
    // 插件简介。
    if (!code || !name || !version) throw new Error('manifest.json 必须包含 code、name、version')
    selectedFiles.value = packageFiles
    manifest.value = { code, name, version, description }
  } catch (caught) {
    uploadError.value = caught instanceof Error ? caught.message : '无法读取插件目录'
  }
}

/** 将二进制文件读取为不含 Data URL 前缀的 Base64。 */
function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    // 当前二进制文件读取器。
    reader.onload = () => resolve(String(reader.result || '').split(',').pop() || '')
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`))
    reader.readAsDataURL(file)
  })
}

/** 按服务端插件包协议编码已选择的全部文件。 */
async function buildPackageFiles(): Promise<PluginPackageFile[]> {
  return Promise.all(selectedFiles.value.map(async (entry) => {
    const extension = entry.path.split('.').pop()?.toLowerCase() || ''
    // 当前文件扩展名。
    if (TEXT_EXTENSIONS.has(extension)) {
      const content = await entry.file.text()
      // UTF-8 文本内容。
      return { path: entry.path, content, encoding: 'utf8' as const }
    }
    const content = await readFileAsBase64(entry.file)
    // 图片等二进制文件的 Base64 内容。
    return { path: entry.path, content, encoding: 'base64' as const }
  }))
}

/** 上传所选插件目录并更新本人插件列表。 */
async function handleUpload(): Promise<void> {
  const preview = manifest.value
  // 当前待上传的清单摘要。
  if (!preview || !selectedFiles.value.length) {
    uploadError.value = '请选择有效的插件目录'
    return
  }

  uploadBusy.value = true
  uploadError.value = ''
  try {
    const files = await buildPackageFiles()
    // 符合服务端协议的插件包文件。
    const record = await uploadDeveloperPluginPackage(preview.code, files)
    // 上传完成后的插件记录。
    mergePlugin(record)
    message.success(`已上传 ${record.name} ${record.version}`)
    uploadOpen.value = false
    resetUpload()
  } catch (caught) {
    uploadError.value = caught instanceof Error ? caught.message : '上传插件失败'
  } finally {
    uploadBusy.value = false
  }
}

/** 提交指定插件的当前版本进入审核。 */
async function handleSubmit(plugin: DevPlugin): Promise<void> {
  busyCode.value = plugin.code
  pageError.value = ''
  try {
    const record = await submitPlugin(plugin.code)
    // 提交审核后的插件记录。
    mergePlugin(record)
    message.success(`已提交 ${record.name} ${record.version} 审核`)
  } catch (caught) {
    pageError.value = caught instanceof Error ? caught.message : '提交审核失败'
  } finally {
    busyCode.value = ''
  }
}

/** 删除确认弹窗中的本人插件与已上传包。 */
async function handleDelete(): Promise<void> {
  const target = deleteTarget.value
  // 当前待删除插件。
  if (!target) return
  busyCode.value = target.code
  pageError.value = ''
  try {
    await deletePlugin(target.code)
    plugins.value = plugins.value.filter((item) => item.code !== target.code)
    deleteTarget.value = null
    message.success(`已删除 ${target.name}`)
  } catch (caught) {
    pageError.value = caught instanceof Error ? caught.message : '删除插件失败'
  } finally {
    busyCode.value = ''
  }
}

/** 判断插件当前版本是否可以提交审核。 */
function canSubmit(plugin: DevPlugin): boolean {
  return Boolean(plugin.entryUrl && (plugin.status === 'draft' || plugin.status === 'rejected'))
}

onMounted(loadPlugins)
</script>

<template>
  <PageHeader title="上传插件" subtitle="管理你的插件版本与审核状态">
    <template #actions>
      <a-tooltip title="刷新状态">
        <a-button :loading="loading" aria-label="刷新状态" @click="loadPlugins">
          <template #icon><ReloadOutlined /></template>
        </a-button>
      </a-tooltip>
      <a-button type="primary" @click="openUpload">
        <template #icon><CloudUploadOutlined /></template>
        上传插件
      </a-button>
    </template>
  </PageHeader>

  <a-alert v-if="pageError" type="error" :message="pageError" show-icon closable class="page-alert" @close="pageError = ''" />

  <a-table
    :columns="columns"
    :data-source="plugins"
    :loading="loading"
    :pagination="false"
    row-key="code"
    :class="{ 'card-table': isMobile }"
  >
    <template #emptyText><span class="empty">暂无插件</span></template>

    <template #bodyCell="{ column, record }">
      <template v-if="column.key === 'card'">
        <DataCard>
          <template #title>{{ record.icon }} {{ record.name }}</template>
          <template #extra>
            <a-tag :color="STATUS_TAG_COLORS[record.status as PluginStatus]">
              {{ STATUS_LABELS[record.status as PluginStatus] }}
            </a-tag>
          </template>
          <div class="field">
            <span class="field-key">编码</span>
            <span class="field-value mono">{{ record.code }}</span>
          </div>
          <div class="field">
            <span class="field-key">版本</span>
            <span class="field-value mono">{{ record.version }}</span>
          </div>
          <div class="field">
            <span class="field-key">更新时间</span>
            <span class="field-value">{{ formatTime(record.updatedAt) }}</span>
          </div>
          <div v-if="record.reviewNote" class="field">
            <span class="field-key">审核意见</span>
            <span class="field-value">{{ record.reviewNote }}</span>
          </div>
          <template #actions>
            <a-button v-if="record.entryUrl" :href="record.entryUrl" target="_blank" rel="noreferrer">
              <template #icon><EyeOutlined /></template>
              查看入口
            </a-button>
            <a-button
              v-if="canSubmit(record)"
              type="primary"
              :loading="busyCode === record.code"
              @click="handleSubmit(record)"
            >
              <template #icon><SendOutlined /></template>
              提交审核
            </a-button>
            <a-button danger :disabled="busyCode === record.code" @click="deleteTarget = record">
              <template #icon><DeleteOutlined /></template>
              删除
            </a-button>
          </template>
        </DataCard>
      </template>

      <template v-else-if="column.key === 'plugin'">
        <strong>{{ record.icon }} {{ record.name }}</strong>
        <div class="mono muted">{{ record.code }}</div>
        <a-tooltip v-if="record.reviewNote" :title="record.reviewNote">
          <div class="review-note">{{ record.reviewNote }}</div>
        </a-tooltip>
      </template>

      <template v-else-if="column.key === 'version'">
        <span class="mono">{{ record.version }}</span>
        <div v-if="record.publishedVersion && record.publishedVersion !== record.version" class="muted note">
          已发布 {{ record.publishedVersion }}
        </div>
      </template>

      <template v-else-if="column.key === 'status'">
        <a-tag :color="STATUS_TAG_COLORS[record.status as PluginStatus]">
          {{ STATUS_LABELS[record.status as PluginStatus] }}
        </a-tag>
      </template>

      <template v-else-if="column.key === 'updatedAt'">
        <span class="muted">{{ formatTime(record.updatedAt) }}</span>
      </template>

      <template v-else-if="column.key === 'actions'">
        <a-space :size="6" wrap>
          <a-button v-if="record.entryUrl" size="small" :href="record.entryUrl" target="_blank" rel="noreferrer">
            <template #icon><EyeOutlined /></template>
            查看入口
          </a-button>
          <a-button
            v-if="canSubmit(record)"
            type="primary"
            size="small"
            :loading="busyCode === record.code"
            @click="handleSubmit(record)"
          >
            <template #icon><SendOutlined /></template>
            提交审核
          </a-button>
          <a-button size="small" danger :disabled="busyCode === record.code" @click="deleteTarget = record">
            <template #icon><DeleteOutlined /></template>
            删除
          </a-button>
        </a-space>
      </template>
    </template>
  </a-table>

  <a-modal
    :open="uploadOpen"
    title="上传插件"
    ok-text="上传"
    cancel-text="取消"
    :confirm-loading="uploadBusy"
    :ok-button-props="{ disabled: !manifest || !selectedFiles.length }"
    :cancel-button-props="{ disabled: uploadBusy }"
    @ok="handleUpload"
    @cancel="closeUpload"
  >
    <div class="directory-picker">
      <input ref="directoryInput" type="file" webkitdirectory multiple hidden @change="handleDirectoryChange" />
      <a-button :disabled="uploadBusy" @click="chooseDirectory">
        <template #icon><CloudUploadOutlined /></template>
        选择插件目录
      </a-button>
    </div>
    <a-alert v-if="uploadError" type="error" :message="uploadError" show-icon class="upload-alert" />
    <a-descriptions v-if="manifest" :column="1" size="small" bordered>
      <a-descriptions-item label="插件">{{ manifest.name }}</a-descriptions-item>
      <a-descriptions-item label="编码"><span class="mono">{{ manifest.code }}</span></a-descriptions-item>
      <a-descriptions-item label="版本"><span class="mono">{{ manifest.version }}</span></a-descriptions-item>
      <a-descriptions-item label="文件数">{{ selectedFiles.length }}</a-descriptions-item>
      <a-descriptions-item v-if="manifest.description" label="简介">{{ manifest.description }}</a-descriptions-item>
    </a-descriptions>
  </a-modal>

  <a-modal
    :open="Boolean(deleteTarget)"
    title="删除插件"
    ok-text="确认删除"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="Boolean(deleteTarget && busyCode === deleteTarget.code)"
    @ok="handleDelete"
    @cancel="deleteTarget = null"
  >
    <p>将删除 <strong>{{ deleteTarget?.name }}</strong> 的记录与全部已上传包文件。</p>
  </a-modal>
</template>

<style scoped>
.page-alert {
  margin-bottom: 14px;
}

.review-note {
  max-width: 420px;
  margin-top: 3px;
  color: var(--danger);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note {
  margin-top: 2px;
  font-size: 12px;
}

.directory-picker {
  margin-bottom: 16px;
}

.upload-alert {
  margin-bottom: 16px;
}
</style>
