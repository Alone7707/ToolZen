<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Inbox,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Send,
  TriangleAlert,
  X
} from 'lucide-vue-next'

/**
 * 意见反馈。
 *
 * 工单式的两态面板：没有打开任何一条时是「写新反馈 + 我的反馈」，打开某一条后整页变成
 * 那条工单的对话。用 detail 是否为空来切，而不是自己存一个 mode——提交成功后 App.vue
 * 会把新建的那条直接塞进 detail，用户提交完就落在自己刚开的工单里，不用再从列表找回去。
 *
 * 列表态里那张提交表单默认是收起的，只留一行卡片标题，理由见 composeOpen。
 *
 * 布局与开发者申请一致，走 .settings-card / .settings-field-block 那套（标签在上、控件在下）：
 * 正文是多行文本，塞进账号资料那个 84px 标签列会被压成一条。
 */

const props = defineProps<{
  /** 当前账号提交过的全部反馈，服务端按 ID 倒序。 */
  items: FeedbackRecord[]
  /** 正在查看的那条工单；为 null 时显示列表。 */
  detail: FeedbackDetail | null
  /** 已上传、等着随下一次提交带走的截图地址。 */
  shots: string[]
  /** 当前账号的邮箱，官方回复会同时发到这里；没填过是空串。 */
  contactEmail: string
  /** 列表加载中。 */
  isLoading: boolean
  /** 详情加载中。 */
  isDetailLoading: boolean
  /** 新反馈提交中。 */
  isSubmitting: boolean
  /** 追问提交中。 */
  isReplying: boolean
  /** 截图上传中。 */
  isShotUploading: boolean
  /** 面板级错误提示。 */
  error: string
}>()

const emit = defineEmits<{
  submit: [payload: FeedbackInput]
  reply: [content: string]
  open: [id: number]
  back: []
  refresh: []
  'pick-shot': []
  'remove-shot': [url: string]
}>()

const TYPE_OPTIONS: { value: FeedbackType; label: string }[] = [
  { value: 'suggestion', label: '功能建议' },
  { value: 'bug', label: '问题反馈' },
  { value: 'experience', label: '体验吐槽' },
  { value: 'other', label: '其他' }
]

const STATUS_LABELS: Record<FeedbackStatus, string> = {
  pending: '待处理',
  replied: '已回复',
  resolved: '已解决',
  closed: '已关闭'
}

const TYPE_LABELS: Record<FeedbackType, string> = {
  suggestion: '功能建议',
  bug: '问题反馈',
  experience: '体验吐槽',
  other: '其他'
}

const MIN_TITLE_LENGTH = 2
// 以下四个长度都与服务端同一口径，这里只挡明显填不全的情况，格式仍以服务端为准。
const MAX_TITLE_LENGTH = 100
const MIN_CONTENT_LENGTH = 10
const MAX_CONTENT_LENGTH = 2000
const MAX_REPLY_LENGTH = 1000
// 追问长度上限。
const MAX_SHOTS = 3
// 截图张数上限。

const form = reactive({
  type: 'suggestion' as FeedbackType,
  title: '',
  content: ''
})
// 新反馈表单。

const composeOverride = ref<boolean | null>(null)
// 表单展开状态的手动覆盖；null 表示还没人点过，交给 composeOpen 里的默认判断。

/**
 * 提交表单默认收起。
 *
 * 六个字段块全摊开有七百多像素，比这一页的可视高度还高，「我的反馈」会被整个顶到折叠线
 * 以下——用户不翻页根本不知道下面还有自己的反馈记录。所以列表态默认只留一行卡片标题，
 * 点「写反馈」才展开。
 *
 * 例外是一条都没提交过的人：他此刻没有别的事可做，列表摊开也是空的，索性直接打开表单。
 * 加载中按收起算，免得列表还没回来就先闪一下表单。
 */
const composeOpen = computed(() => {
  if (composeOverride.value !== null) return composeOverride.value
  return !props.isLoading && props.items.length === 0
})

const replyContent = ref('')
// 追问输入。

const contentLength = computed(() => form.content.trim().length)
// 已填写的正文字数。

/** 正文字数不足时的提示；够了返回空串。开始输入前不提示，空表单不该一上来就标红。 */
const contentHint = computed(() => {
  if (!contentLength.value || contentLength.value >= MIN_CONTENT_LENGTH) return ''
  return `还差 ${MIN_CONTENT_LENGTH - contentLength.value} 个字`
})

const canSubmit = computed(
  () => !props.isSubmitting
    && !props.isShotUploading
    && form.title.trim().length >= MIN_TITLE_LENGTH
    && contentLength.value >= MIN_CONTENT_LENGTH
    && contentLength.value <= MAX_CONTENT_LENGTH
)
// 是否满足提交条件。

/**
 * 已解决 / 已关闭的工单不能再追问。
 *
 * 服务端会直接 409 挡回来，所以这里不是「友好提示」而是与服务端一致的判断：
 * 让人写完一段话再被拒才是不友好。
 */
const isClosedTicket = computed(
  () => props.detail?.status === 'resolved' || props.detail?.status === 'closed'
)

const canReply = computed(
  () => Boolean(props.detail) && !isClosedTicket.value && !props.isReplying && Boolean(replyContent.value.trim())
)
// 是否可以提交追问。

/**
 * 对话气泡列表。
 *
 * 首次提交的正文存在主表而不在 replies 里，所以要在开头补一条合成气泡——否则官方的第一条
 * 回复看起来像在回答一段不存在的话。
 */
const conversation = computed<FeedbackReply[]>(() => {
  const item = props.detail
  // 当前工单。
  if (!item) return []
  const origin: FeedbackReply = {
    id: 0,
    feedbackId: item.id,
    authorId: item.userId,
    authorName: '我',
    authorAvatar: null,
    isStaff: false,
    content: item.content,
    attachments: item.attachments,
    createdAt: item.createdAt
  }
  // 合成的首条气泡。
  return [origin, ...item.replies]
})

/** 客户端环境的一行摘要，取不到时留一个占位符。 */
const environmentText = computed(() => {
  const item = props.detail
  // 当前工单。
  if (!item) return '—'
  const platform = [item.platform, item.arch].filter(Boolean).join('/')
  // 平台/架构。
  return [item.appVersion ? `v${item.appVersion}` : '', platform].filter(Boolean).join(' ') || '—'
})

/** 时间戳的可读形式；解析不了就原样显示，不让脏数据渲染成 Invalid Date。 */
function formatTime(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  // 解析后的时间。
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

/** 列表行右侧显示的时间：有回复看最后回复，没有就看提交时间。 */
function lastActivityAt(item: FeedbackRecord): string {
  return formatTime(item.lastReplyAt || item.createdAt)
}

/**
 * 提交成功后清空表单。
 *
 * 判据是 detail 从空变成有：那一刻只可能是刚提交完（或刚点开一条），两种情况下留着草稿
 * 都没有意义。提交失败时 detail 不变，写了半天的内容仍在原处。
 *
 * 展开状态也一并交还给默认判断：提交完列表里就有东西了，回列表时应当先看见自己那条反馈，
 * 而不是又对着一张空表单。
 */
watch(
  () => props.detail?.id,
  (id, previousId) => {
    if (!id || id === previousId) return
    form.title = ''
    form.content = ''
    replyContent.value = ''
    composeOverride.value = null
  }
)

/** 展开 / 收起提交表单。 */
function toggleCompose(): void {
  composeOverride.value = !composeOpen.value
}

/**
 * 表单顶部那句说明。
 *
 * 拼成字符串而不是在模板里用 <template v-if> 接后半句：模板里的换行会渲染成一个真实空格，
 * 逗号后面就凭空多一格。没填邮箱的人要单独说一句，否则「会发邮件」是句空话。
 */
const composeNote = computed(() => {
  const base = '用得别扭、想要什么功能、遇到报错都可以说。提交后官方会在这里回复你，客户端会收到提醒'
  // 与邮箱无关的前半句。
  return props.contactEmail
    ? `${base}，同时发一封邮件到 ${props.contactEmail}。`
    : `${base}。你的账号还没填邮箱，补上之后官方回复才能同时发到邮箱。`
})

/** 提交新反馈。 */
function handleSubmit(): void {
  if (!canSubmit.value) return
  emit('submit', {
    type: form.type,
    title: form.title.trim(),
    content: form.content.trim(),
    attachments: [...props.shots]
  })
}

/** 提交追问。 */
function handleReply(): void {
  if (!canReply.value) return
  emit('reply', replyContent.value.trim())
}
</script>

<template>
  <div class="feedback-panel">
    <!-- ---------- 工单对话 ---------- -->
    <template v-if="detail">
      <section class="settings-card feedback-detail-card">
        <h2 class="settings-card-title">
          <button type="button" class="settings-reset-button feedback-back" @click="emit('back')">
            <ArrowLeft :size="14" /><span>返回列表</span>
          </button>
        </h2>

        <div class="feedback-detail-head">
          <div class="feedback-detail-title">
            <span class="feedback-chip-tag" :class="`is-${detail.type}`">{{ TYPE_LABELS[detail.type] }}</span>
            <strong>{{ detail.title }}</strong>
          </div>
          <div class="feedback-detail-meta">
            <span class="feedback-status" :class="`is-${detail.status}`">{{ STATUS_LABELS[detail.status] }}</span>
            <span>提交于 {{ formatTime(detail.createdAt) }}</span>
            <span>环境 {{ environmentText }}</span>
          </div>
        </div>

        <div v-if="isDetailLoading" class="feedback-loading">
          <Loader2 :size="18" class="action-spinner" />
          <span>正在读取对话...</span>
        </div>

        <ul v-else class="feedback-conversation">
          <li
            v-for="(message, index) in conversation"
            :key="`${message.id}-${index}`"
            class="feedback-bubble-row"
            :class="{ staff: message.isStaff }"
          >
            <div class="feedback-bubble">
              <div class="feedback-bubble-head">
                <strong>{{ message.authorName }}</strong>
                <span>{{ formatTime(message.createdAt) }}</span>
              </div>
              <p class="feedback-bubble-body">{{ message.content }}</p>
              <div v-if="message.attachments.length" class="feedback-bubble-shots">
                <a
                  v-for="url in message.attachments"
                  :key="url"
                  :href="url"
                  target="_blank"
                  rel="noreferrer"
                  title="点击查看原图"
                >
                  <img :src="url" alt="反馈截图" loading="lazy" />
                </a>
              </div>
            </div>
          </li>
        </ul>

        <p v-if="props.error" class="feedback-error">
          <TriangleAlert :size="14" />
          <span>{{ props.error }}</span>
        </p>

        <!--
          已解决 / 已关闭的工单服务端会 409 拒掉追问，这里同样不给输入框，只说明去处。
          句子里不要再补「已」：两个状态名本身就是「已解决」「已关闭」，补了会念成「已已解决」。
        -->
        <p v-if="isClosedTicket" class="feedback-note">
          这条反馈{{ STATUS_LABELS[detail.status] }}，不再接受追问。还有别的情况可以回列表另提一条。
        </p>

        <label v-else class="settings-field-block feedback-reply-field">
          <span class="feedback-field-head">
            <span>继续追问</span>
            <span class="feedback-counter">{{ replyContent.trim().length }} / {{ MAX_REPLY_LENGTH }}</span>
          </span>
          <textarea
            v-model="replyContent"
            class="feedback-textarea feedback-reply-textarea"
            :maxlength="MAX_REPLY_LENGTH"
            :disabled="props.isReplying"
            placeholder="补充说明，或者回应官方的回复。提交后这条反馈会重新回到待处理。"
          ></textarea>
        </label>

        <div v-if="!isClosedTicket" class="feedback-submit-row">
          <button type="button" class="account-save-button" :disabled="!canReply" @click="handleReply">
            <Loader2 v-if="props.isReplying" :size="14" class="action-spinner" />
            <Send v-else :size="14" />
            <span>{{ props.isReplying ? '提交中...' : '提交追问' }}</span>
          </button>
        </div>
      </section>
    </template>

    <!-- ---------- 新建 + 列表 ---------- -->
    <template v-else>
      <section class="settings-card">
        <h2 class="settings-card-title">
          <MessageSquarePlus :size="18" /><span>写新反馈</span>
          <button
            type="button"
            class="settings-reset-button"
            :aria-expanded="composeOpen"
            @click="toggleCompose"
          >
            <ChevronUp v-if="composeOpen" :size="14" /><ChevronDown v-else :size="14" />
            <span>{{ composeOpen ? '收起' : '写反馈' }}</span>
          </button>
        </h2>

        <!--
          收起时也要能看见错误：这个 error 同时承载列表加载失败，藏进折叠区就等于失败了
          却什么都不说。展开时改用下面挨着提交按钮那条——点了提交却把结果显示在一屏之外，
          等于没显示。两处互斥，不会同时出现。
        -->
        <p v-if="props.error && !composeOpen" class="feedback-error">
          <TriangleAlert :size="14" />
          <span>{{ props.error }}</span>
        </p>

        <template v-if="composeOpen">
          <p class="settings-card-desc">{{ composeNote }}</p>

          <div class="settings-field-block">
            <span>反馈类型</span>
            <div class="feedback-chips" role="group" aria-label="反馈类型">
              <button
                v-for="option in TYPE_OPTIONS"
                :key="option.value"
                type="button"
                class="feedback-chip"
                :class="{ active: form.type === option.value }"
                :disabled="props.isSubmitting"
                @click="form.type = option.value"
              >
                {{ option.label }}
              </button>
            </div>
          </div>

          <label class="settings-field-block">
            <span class="feedback-field-head">
              <span>一句话标题</span>
              <span class="feedback-counter">{{ form.title.trim().length }} / {{ MAX_TITLE_LENGTH }}</span>
            </span>
            <input
              v-model="form.title"
              :maxlength="MAX_TITLE_LENGTH"
              :disabled="props.isSubmitting"
              placeholder="例如：搜索结果希望能按最近使用排序"
              aria-label="一句话标题"
            />
          </label>

          <label class="settings-field-block">
            <span class="feedback-field-head">
              <span>详细说明</span>
              <span class="feedback-counter" :class="{ 'feedback-counter-warn': contentHint }">
                <template v-if="contentHint">{{ contentHint }}</template>
                <template v-else>{{ contentLength }} / {{ MAX_CONTENT_LENGTH }}</template>
              </span>
            </span>
            <textarea
              v-model="form.content"
              class="feedback-textarea"
              :maxlength="MAX_CONTENT_LENGTH"
              :disabled="props.isSubmitting"
              placeholder="问题反馈请写清怎么操作会出现、期望是什么；功能建议请说明你想解决的场景。写得具体一些，处理会更快。"
            ></textarea>
          </label>

          <div class="settings-field-block">
            <span class="feedback-field-head">
              <span>截图（选填）</span>
              <span class="feedback-counter">{{ shots.length }} / {{ MAX_SHOTS }}</span>
            </span>
            <div class="feedback-shots">
              <div v-for="url in shots" :key="url" class="feedback-shot">
                <img :src="url" alt="待提交截图" />
                <button type="button" class="feedback-shot-remove" title="移除这张截图" @click="emit('remove-shot', url)">
                  <X :size="12" />
                </button>
              </div>
              <button
                v-if="shots.length < MAX_SHOTS"
                type="button"
                class="feedback-shot-add"
                :disabled="props.isShotUploading || props.isSubmitting"
                @click="emit('pick-shot')"
              >
                <Loader2 v-if="props.isShotUploading" :size="18" class="action-spinner" />
                <ImagePlus v-else :size="18" />
                <span>{{ props.isShotUploading ? '上传中' : '添加截图' }}</span>
              </button>
            </div>
            <p class="feedback-hint">截图会先上传到图床再随反馈提交，长边超过 1600 像素的会自动压缩。</p>
          </div>

          <p v-if="props.error" class="feedback-error">
            <TriangleAlert :size="14" />
            <span>{{ props.error }}</span>
          </p>

          <!-- 说明排在按钮之前：靠 .feedback-hint 的 margin-right: auto 把按钮顶到最右，阅读顺序也顺。 -->
          <div class="feedback-submit-row">
            <span class="feedback-hint">提交后会自动附上客户端版本与系统信息，方便定位问题。</span>
            <button type="button" class="account-save-button" :disabled="!canSubmit" @click="handleSubmit">
              <Loader2 v-if="props.isSubmitting" :size="14" class="action-spinner" />
              <Send v-else :size="14" />
              <span>{{ props.isSubmitting ? '提交中...' : '提交反馈' }}</span>
            </button>
          </div>
        </template>
      </section>

      <section class="settings-card">
        <h2 class="settings-card-title">
          <Inbox :size="18" /><span>我的反馈</span>
          <button type="button" class="settings-reset-button" :disabled="props.isLoading" @click="emit('refresh')">
            <RefreshCw :size="14" /><span>刷新</span>
          </button>
        </h2>

        <div v-if="props.isLoading && !items.length" class="feedback-loading">
          <Loader2 :size="18" class="action-spinner" />
          <span>正在读取反馈列表...</span>
        </div>

        <p v-else-if="!items.length" class="feedback-empty">还没有提交过反馈。</p>

        <ul v-else class="feedback-list">
          <li v-for="item in items" :key="item.id">
            <button type="button" class="feedback-item" :class="{ unread: item.userUnread }" @click="emit('open', item.id)">
              <span class="feedback-item-main">
                <span class="feedback-item-title">
                  <span class="feedback-chip-tag" :class="`is-${item.type}`">{{ TYPE_LABELS[item.type] }}</span>
                  <strong>{{ item.title }}</strong>
                  <i v-if="item.userUnread" class="feedback-unread-dot" aria-label="有新回复"></i>
                </span>
                <span class="feedback-item-sub">
                  {{ lastActivityAt(item) }}
                  <template v-if="item.replyCount"> · {{ item.replyCount }} 条对话</template>
                </span>
              </span>
              <span class="feedback-status" :class="`is-${item.status}`">{{ STATUS_LABELS[item.status] }}</span>
            </button>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
