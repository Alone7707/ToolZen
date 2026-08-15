<script setup lang="ts">
import { ReloadOutlined, SaveOutlined } from '@ant-design/icons-vue'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { Modal, message } from 'ant-design-vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { fetchDeveloperGuide, saveDeveloperGuide } from '../api'
import PageHeader from '../components/PageHeader.vue'
import { formatTime } from '../format'
import type { DeveloperGuide } from '../types'

defineOptions({ name: 'DeveloperGuide' })

const guide = ref<DeveloperGuide | null>(null)
// 当前已发布的指南信息。
const draft = ref('')
// 管理员正在编辑的 Markdown 草稿。
const publishedContent = ref('')
// 最近一次从服务端读取或发布成功的正文。
const loading = ref(false)
// 页面加载状态。
const saving = ref(false)
// 指南发布状态。
const error = ref('')
// 页面错误提示。

const canEdit = computed(() => Boolean(guide.value?.canEdit))
// 当前账号是否可以编辑并发布指南。
const dirty = computed(() => canEdit.value && draft.value !== publishedContent.value)
// 当前草稿是否存在未发布修改。
const renderedContent = computed(() => renderMarkdown(canEdit.value ? draft.value : publishedContent.value))
// 经过解析和清理的指南 HTML。

/** 将 Markdown 转换为安全 HTML，并规范化外部链接行为。 */
function renderMarkdown(content: string): string {
  const rendered = marked.parse(content || '', { async: false, gfm: true }) as string
  // Markdown 解析后的原始 HTML。
  const sanitized = DOMPurify.sanitize(rendered, { USE_PROFILES: { html: true } })
  // 移除脚本、事件属性等危险内容后的 HTML。
  const documentNode = new DOMParser().parseFromString(sanitized, 'text/html')
  // 用于安全调整链接属性的临时文档。
  for (const anchor of documentNode.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') || ''
    // 当前链接地址。
    if (/^https?:\/\//i.test(href)) {
      anchor.setAttribute('target', '_blank')
      anchor.setAttribute('rel', 'noopener noreferrer')
    }
  }
  return documentNode.body.innerHTML
}

/** 将服务端指南同步到页面展示与编辑草稿。 */
function applyGuide(next: DeveloperGuide): void {
  guide.value = next
  publishedContent.value = next.content
  draft.value = next.content
}

/** 拉取当前发布的指南。 */
async function loadGuide(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const loaded = await fetchDeveloperGuide()
    // 服务端最新指南。
    applyGuide(loaded)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '开发指南加载失败'
  } finally {
    loading.value = false
  }
}

/** 重新载入指南，存在未发布修改时先确认。 */
function reloadGuide(): void {
  if (!dirty.value) {
    void loadGuide()
    return
  }
  Modal.confirm({
    title: '放弃未发布的修改？',
    content: '重新载入后，当前 Markdown 草稿不会保留。',
    okText: '放弃并重新载入',
    cancelText: '继续编辑',
    onOk: loadGuide
  })
}

/** 发布当前 Markdown 草稿。 */
async function publishGuide(): Promise<void> {
  if (!canEdit.value || saving.value) return
  if (!draft.value.trim()) {
    message.warning('指南内容不能为空')
    return
  }
  if (draft.value.length > 200_000) {
    message.warning('指南内容不能超过 20 万字符')
    return
  }

  saving.value = true
  try {
    const updated = await saveDeveloperGuide(draft.value)
    // 发布后的最新指南。
    applyGuide(updated)
    message.success('开发指南已发布')
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '开发指南发布失败')
  } finally {
    saving.value = false
  }
}

/** 页面关闭或刷新前提醒未发布修改。 */
function handleBeforeUnload(event: BeforeUnloadEvent): void {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}

onBeforeRouteLeave(() => {
  if (!dirty.value) return true
  return window.confirm('当前指南有未发布的修改，确定离开吗？')
})

onMounted(() => {
  window.addEventListener('beforeunload', handleBeforeUnload)
  void loadGuide()
})

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', handleBeforeUnload)
})
</script>

<template>
  <div>
    <PageHeader
      title="插件开发指南"
      :subtitle="canEdit ? '编辑 Markdown 并发布到插件开发者后台' : 'AToolBox 插件开发与发布规范'"
    >
      <template #actions>
        <a-button :disabled="loading || saving" @click="reloadGuide">
          <template #icon><ReloadOutlined /></template>
          重新载入
        </a-button>
        <a-button v-if="canEdit" type="primary" :loading="saving" :disabled="!dirty" @click="publishGuide">
          <template #icon><SaveOutlined /></template>
          发布指南
        </a-button>
      </template>
    </PageHeader>

    <a-alert v-if="error" type="error" :message="error" show-icon class="page-alert" />

    <a-skeleton v-if="loading && !guide" active :paragraph="{ rows: 12 }" />

    <template v-else-if="guide">
      <div class="meta-row">
        <span>{{ guide.updatedAt ? `更新于 ${formatTime(guide.updatedAt)}` : '尚未更新' }}</span>
        <span v-if="canEdit && guide.updatedBy">最后发布人：{{ guide.updatedBy }}</span>
        <span v-if="canEdit" :class="{ changed: dirty }">{{ dirty ? '有未发布修改' : '内容已发布' }}</span>
      </div>

      <div v-if="canEdit" class="editor-layout">
        <section class="editor-pane">
          <header class="pane-head">
            <strong>Markdown</strong>
            <span>{{ draft.length.toLocaleString() }} / 200,000</span>
          </header>
          <a-textarea
            v-model:value="draft"
            class="markdown-input"
            :maxlength="200000"
            :auto-size="false"
            spellcheck="false"
            placeholder="输入插件开发指南 Markdown 内容"
          />
        </section>

        <section class="preview-pane">
          <header class="pane-head">
            <strong>实时预览</strong>
          </header>
          <article class="markdown-body" v-html="renderedContent" />
        </section>
      </div>

      <article v-else class="markdown-body reader" v-html="renderedContent" />
    </template>
  </div>
</template>

<style scoped>
.page-alert {
  margin-bottom: 16px;
}

.meta-row {
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 28px;
  margin-bottom: 10px;
  color: var(--text-dim);
  font-size: 12px;
}

.meta-row .changed {
  color: var(--warning);
}

.editor-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  min-height: 680px;
}

.editor-pane,
.preview-pane,
.reader {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}

.editor-pane,
.preview-pane {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 42px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border-soft);
  color: var(--text-dim);
  font-size: 12px;
}

.pane-head strong {
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
}

.markdown-input {
  flex: 1;
  height: 636px !important;
  min-height: 636px !important;
  resize: none;
  border: none !important;
  border-radius: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
  padding: 16px !important;
  color: var(--text) !important;
  font-family: 'SF Mono', 'Cascadia Code', Consolas, monospace;
  font-size: 13px;
  line-height: 1.7;
}

.preview-pane .markdown-body {
  flex: 1;
  height: 636px;
  overflow: auto;
  padding: 18px 24px 40px;
}

.reader {
  width: min(920px, 100%);
  margin: 0 auto;
  padding: 28px 40px 56px;
}

.markdown-body {
  color: var(--text);
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3),
.markdown-body :deep(h4) {
  margin: 1.6em 0 0.65em;
  color: var(--text);
  font-weight: 600;
  line-height: 1.35;
}

.markdown-body :deep(h1) {
  margin-top: 0;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
  font-size: 26px;
}

.markdown-body :deep(h2) {
  padding-bottom: 7px;
  border-bottom: 1px solid var(--border-soft);
  font-size: 20px;
}

.markdown-body :deep(h3) {
  font-size: 17px;
}

.markdown-body :deep(p),
.markdown-body :deep(ul),
.markdown-body :deep(ol),
.markdown-body :deep(blockquote),
.markdown-body :deep(table),
.markdown-body :deep(pre) {
  margin: 0 0 14px;
}

.markdown-body :deep(ul),
.markdown-body :deep(ol) {
  padding-left: 24px;
}

.markdown-body :deep(a) {
  color: var(--accent);
}

.markdown-body :deep(blockquote) {
  padding: 8px 14px;
  border-left: 3px solid var(--accent);
  background: var(--accent-soft);
  color: var(--text-dim);
}

.markdown-body :deep(code) {
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--bg);
  font-family: 'SF Mono', 'Cascadia Code', Consolas, monospace;
  font-size: 0.9em;
}

.markdown-body :deep(pre) {
  overflow: auto;
  padding: 14px 16px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.markdown-body :deep(pre code) {
  padding: 0;
  background: transparent;
  font-size: 12px;
  line-height: 1.65;
}

.markdown-body :deep(table) {
  display: block;
  width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  padding: 8px 12px;
  border: 1px solid var(--border);
  text-align: left;
}

.markdown-body :deep(th) {
  background: var(--bg);
  font-weight: 500;
}

.markdown-body :deep(img) {
  max-width: 100%;
  height: auto;
}

@media (max-width: 1100px) {
  .editor-layout {
    grid-template-columns: 1fr;
  }

  .markdown-input,
  .preview-pane .markdown-body {
    height: 520px !important;
    min-height: 520px !important;
  }
}

@media (max-width: 767.98px) {
  .meta-row {
    flex-wrap: wrap;
    gap: 4px 12px;
  }

  .editor-layout {
    min-height: 0;
  }

  .markdown-input,
  .preview-pane .markdown-body {
    height: 440px !important;
    min-height: 440px !important;
  }

  .preview-pane .markdown-body,
  .reader {
    padding: 18px 16px 36px;
  }

  .markdown-body :deep(h1) {
    font-size: 22px;
  }

  .markdown-body :deep(h2) {
    font-size: 18px;
  }
}
</style>
