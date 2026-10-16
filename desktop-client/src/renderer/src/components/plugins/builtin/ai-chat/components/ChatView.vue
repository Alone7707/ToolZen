<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  state,
  getActive,
  providerById,
  isGenerating,
  ensureSession,
  sendDraft,
  stopGenerating,
  regenerateFromAssistant,
  setSessionProvider,
  setSessionModel,
  setSessionReasoning,
  goSettings,
  flush,
  contextStats,
  addPendingAttachment,
  removePendingAttachment,
  clearPendingAttachments,
  platformModelStat,
  syncPlatform,
  MAX_ATTACHMENTS,
  MAX_QUEUED_MESSAGES,
  removeQueuedDraft,
  moveQueuedDraft,
  editQueuedDraft,
  interjectQueuedDraft
} from '../core/store'
import { renderMarkdown } from '../core/markdown'
import { formatClock, estimateTokens } from '../core/util'
import { visionMark, modelVision, modelSupportsReasoning } from '../core/capabilities'
import { toast } from '../core/toast'
import SessionList from './SessionList.vue'
import EffortSlider from './EffortSlider.vue'
import ThinkingBlock from './ThinkingBlock.vue'
import ContextRing from './ContextRing.vue'
import ModelSelect from './ModelSelect.vue'
import ToolCallCard from './ToolCallCard.vue'
import TextContextMenu from './TextContextMenu.vue'

defineOptions({ name: 'ChatView' })

const emit = defineEmits(['detach'])
// 请求分离为独立窗口：内置插件的分离动作要由外层插件组件转给宿主，这里只往上抛一个信号。

// ---------- 基础 ----------
const scrollEl = ref(null)
const composerEl = ref(null)
const showRail = ref(true)
const stickToBottom = ref(true)

const session = computed(() => getActive())
const providers = computed(() => state.settings.providers)
const messages = computed(() => (session.value ? session.value.messages : []))

/**
 * 把消息列表折成「轮次」：用户提问各自成条，紧随其后的连续助手消息合成一轮回答。
 *
 * 一次带工具调用的回答在数据里是**多条**助手消息（一轮工具往返一条，见 store 的
 * runGeneration），但它们是同一个回答的不同阶段——思考、调工具、再思考、最后作答。
 * 界面上按多条气泡画出来，用户看到的是「同一个回答被切成了好几块」。
 *
 * 这里只在**渲染层**合并，数据结构一个字不动：`contextMessages` 仍按多条展开成
 * 助手消息 + tool 结果序列，那是发给模型的顺序，改不得（见 store 里那段注释）。
 */
const turns = computed(() => {
  const list = messages.value
  const out = []
  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i]
    if (msg.role !== 'assistant') {
      out.push({ kind: 'user', msg, index: i })
      continue
    }
    // 助手：把紧跟其后的连续助手消息一并收进这一轮。
    const group = [msg]
    const indices = [i]
    while (i + 1 < list.length && list[i + 1].role === 'assistant') {
      i += 1
      group.push(list[i])
      indices.push(i)
    }
    out.push({ kind: 'assistant', msgs: group, indices })
  }
  return out
})

/**
 * 下拉里每个模型右侧那截剩余次数。
 *
 * 只有平台模型有额度：自备密钥的服务商花的是用户自己的钱，这里返回空，行里就只剩模型名。
 * 写得很短（「剩 3/5」而不是「今日剩余 3/5 次」）——它和模型名挤在一行里，长了会把名字挤没。
 */
function modelQuotaNote(provider, model) {
  if (!provider || provider.kind !== 'platform') return null
  const stat = platformModelStat(model.id)
  // 模型对不上（后台刚下架）就不显示，别摆个 0 让人以为额度没了。
  if (!stat) return null
  const name = stat.label || stat.id
  if (stat.unlimited || stat.dailyFreeLimit < 0) {
    return { note: '无限量', noteTone: 'free', title: `「${name}」不限量` }
  }
  return {
    note: `剩 ${stat.remaining}/${stat.dailyFreeLimit}`,
    // 用完了只换个颜色、不换文案：格式一致才好横向比较，红色已经足够说明问题。
    noteTone: stat.remaining <= 0 ? 'danger' : 'muted',
    title: `「${name}」今日剩余 ${stat.remaining} / ${stat.dailyFreeLimit} 次，零点重置。额度按模型单独计算。`
  }
}

// 服务商 + 模型合并成一个下拉:分组标题是服务商,其下是模型列表
const choiceGroups = computed(() =>
  providers.value
    .map((p) => ({
      label: p.name,
      // 平台那组的模型由后台维护，可能在你开着插件的时候被增删，所以给这一组配个刷新按钮。
      refreshable: p.kind === 'platform',
      // 生图与生视频模型都不进对话的模型下拉：它们走的是另一条上游路径，选中了也只会换回一句上游报错。
      // 两者各有自己的入口，那里单独列。
      options: p.models
        .filter((m) => m.kind !== 'image' && m.kind !== 'video')
        .map((m) => ({
          value: `${p.id}::${m.id}`,
          label: m.label || m.id,
          mark: visionMark(m) ? ` ${visionMark(m)}` : '',
          ...(modelQuotaNote(p, m) || {})
        }))
    }))
    .filter((group) => group.options.length > 0)
)

const refreshingModels = ref(false)
// 是否正在重拉平台模型清单。

/** 重新拉一次平台的模型清单与额度：后台加了模型，不用关掉插件再进来。 */
async function refreshPlatformModels() {
  if (refreshingModels.value) return
  refreshingModels.value = true
  try {
    await syncPlatform()
  } finally {
    // syncPlatform 自己吞掉异常（网络抖动时保留原清单），这里只管把转圈停下。
    refreshingModels.value = false
  }
}
const providerModelKey = computed({
  get() {
    const s = session.value
    if (!s) return ''
    const p = providerById(s.providerId)
    if (!p) return ''
    if (p.models.some((m) => m.id === s.modelId)) return `${p.id}::${s.modelId}`
    return p.models.length ? `${p.id}::${p.models[0].id}` : ''
  },
  set(value) {
    if (!value) return
    const sep = value.indexOf('::')
    if (sep < 0) return
    // 还没有会话时先建一个再写：空态下（没对话也没手动新建）模型下拉本来是「选不动」的，
    // 而发送却能自动建会话——同一个动作两套行为，看着就像坏了。
    // 建出来的会话正好就是要发第一条消息的那个，不会多出一个空会话。
    const s = session.value || ensureSession()
    if (!s) return
    const pid = value.slice(0, sep)
    const mid = value.slice(sep + 2)
    setSessionProvider(s, pid)
    const p = providerById(pid)
    if (p && p.models.some((m) => m.id === mid)) setSessionModel(s, mid)
    else if (p && p.models.length) setSessionModel(s, p.models[0].id)
  }
})

// 推理强度:仅对 OpenAI 兼容协议、且模型未被判定为“不支持推理”时显示
const canReasoning = computed(() => {
  const s = session.value
  if (!s || state.generating) return false
  const p = providerById(s.providerId)
  if (!p || p.kind !== 'openai') return false
  const model = p.models.find((m) => m.id === s.modelId) || null
  return modelSupportsReasoning(model) !== 'no'
})
const reasoningEffort = computed({
  get: () => (session.value ? session.value.reasoningEffort || '' : ''),
  // 与模型下拉同理：没有会话时先建一个再写，别让控件看着能动、实际被静默丢弃。
  set: (v) => {
    const s = session.value || ensureSession()
    if (s) setSessionReasoning(s, v)
  }
})

const nowLabel = computed(() => {
  const s = session.value
  if (!s) return ''
  const provider = providerById(s.providerId)
  const model = provider && provider.models.find((m) => m.id === s.modelId)
  if (model) return `${provider.name} · ${model.label || model.id}`
  if (provider) return provider.name
  return '未选择服务商'
})

const currentProviderName = computed(() => {
  const s = session.value
  if (!s) return '未选择'
  const p = providerById(s.providerId)
  return p ? p.name : '未选择'
})

/** 当前会话选中的服务商。 */
const currentProvider = computed(() => {
  const s = session.value
  return s ? providerById(s.providerId) : null
})

/** 当前会话使用的模型对象(含网关能力元数据)。 */
const currentModel = computed(() => {
  const s = session.value
  if (!s) return null
  const p = providerById(s.providerId)
  return p ? p.models.find((m) => m.id === s.modelId) || null : null
})

// 附件里有图片,但当前模型判定为不支持图片输入 → 发送前提示
const hasImageAttachments = computed(() => state.pendingAttachments.some((a) => a.kind === 'image'))
const visionWarning = computed(
  () => hasImageAttachments.value && Boolean(currentModel.value) && modelVision(currentModel.value) === 'no'
)

/**
 * 当前会话选中的这个平台模型今天的额度。
 *
 * 额度按模型算：同一个账号在 A 模型上用完了，B 模型该给的还照给。所以这里认的是
 * 「会话当前选中的模型」，换个模型这一整套显示都会跟着变。
 */
const platformStat = computed(() => {
  const provider = currentProvider.value
  if (!provider || provider.kind !== 'platform') return null
  return platformModelStat(session.value?.modelId)
})

/** 当前会话是否正用着今日额度已用完的平台模型。 */
const platformExhausted = computed(() => {
  const stat = platformStat.value
  if (!stat || stat.unlimited) return false
  return stat.dailyFreeLimit >= 0 && stat.remaining <= 0
})

/** 额度用完时还剩几个能用的平台模型，用来提示「换一个」是否有意义。 */
const platformSpareModels = computed(() =>
  state.platform.models.filter(
    (item) => item.kind !== 'image' && item.kind !== 'video' && (item.unlimited || item.dailyFreeLimit < 0 || item.remaining > 0)
  )
)

const emptyReason = computed(() => {
  // 平台配置还没同步回来时不下任何判断：否则会先闪一下「未登录」再跳成聊天界面。
  if (!state.platform.loaded) return 'loading'
  // 未登录排在第一位：这个插件整体要求登录，平台服务用不了，自建服务商也不放行，
  // 与其让用户先看到输入框再被拒，不如一开始就说清要先登录。
  if (!state.account.loggedIn) return 'not-logged-in'
  if (platformExhausted.value) return 'quota-exhausted'
  if (!providers.value.length) return 'no-provider'
  if (!messages.value.length) return 'empty'
  return 'none'
})

/**
 * 平台服务商的额度文案；非平台服务商返回空串。
 *
 * 刻意写得很短：它和模型选择器、上下文圆环、发送按钮挤在同一行，主窗口那个宽度下
 * 多几十像素就会把模型选择器顶到第二行去。完整说法放在 title 里，悬停能看到。
 */
const platformQuotaText = computed(() => {
  const provider = currentProvider.value
  if (!provider || provider.kind !== 'platform') return ''
  if (!state.platform.enabled) return '不可用'
  const stat = platformStat.value
  // 模型对不上（后台刚把它下了架）就不显示额度，别摆个 0 让人以为额度没了。
  if (!stat) return ''
  // 后台给这个模型开了不限量时直接说「无限量」：这时候已用次数只是个流水，
  // 摆在额度位上反而让人以为快用完了。
  if (stat.unlimited) return '无限量'
  return `剩余 ${stat.remaining}/${stat.dailyFreeLimit}`
})

/** 额度的完整说明，用作 title。 */
const platformQuotaTitle = computed(() => {
  const provider = currentProvider.value
  if (!provider || provider.kind !== 'platform') return ''
  if (!state.platform.enabled) return state.platform.reason || '平台服务暂不可用'
  const stat = platformStat.value
  if (!stat) return ''
  const name = stat.label || stat.id
  // 模型显示名，说明里要点出来——额度是按模型算的，不写清是哪个模型会让人误以为是总额度。
  if (stat.unlimited) return `「${name}」不限量`
  return `「${name}」今日剩余 ${stat.remaining} / ${stat.dailyFreeLimit} 次，零点重置。额度按模型单独计算，换个模型有各自的次数。`
})

// ---------- 上下文用量(圆环) ----------
// 逐 token 重算会浪费性能,这里节流:新消息/换模型时立即刷新,生成中每 500ms 刷新一次。
const contextUsage = ref({ used: 0, limit: 128000, percent: 0, systemTokens: 0, messageTokens: 0, messageCount: 0 })
let contextTimer = null

function refreshContext() {
  contextUsage.value = contextStats(session.value)
}

watch(
  () => {
    const s = session.value
    return s ? `${s.id}:${s.messages.length}:${s.providerId}:${s.modelId}` : ''
  },
  refreshContext
)

watch(
  () => state.generating,
  (now) => {
    if (now) {
      if (!contextTimer) contextTimer = setInterval(refreshContext, 500)
    } else {
      if (contextTimer) {
        clearInterval(contextTimer)
        contextTimer = null
      }
      refreshContext()
    }
  }
)

// ---------- 发送 ----------
/** 输入框里有没有待发内容(正文或附件)。 */
const hasDraft = computed(() => Boolean(state.draftText.trim()) || state.pendingAttachments.length > 0)

/**
 * 能不能提交:有内容、额度没耗尽即可。
 *
 * 生成中也允许提交——这时提交的是「排队」:内容照样立刻从输入框收走,等当前这轮
 * 结束后自动发出,顺序就是提交顺序。
 */
const canSend = computed(() => {
  if (!hasDraft.value) return false
  // 平台服务商额度用尽时直接拦住：放行只会换来一个 429，不如在按钮上就说清楚。
  if (platformExhausted.value) return false
  return true
})

/**
 * 右侧那一个按钮位此刻该是「停止」还是「发送」。
 *
 * 只有生成中**且输入框空着**时才是停止键。一旦用户开始打字（或加了附件），它就变回发送键——
 * 这时点下去是排队，等这一轮结束再发。两种情况共用一个位置，不再并排摆两个键：
 * 并排时用户会犹豫「哪个才是我要的」，而这两个动作本来就是互斥的（要停就别发，要发就别停）。
 */
const showStopButton = computed(() => state.generating && !hasDraft.value)

/** 排队待发的条数。 */
const queuedCount = computed(() => state.queue.length)
/** 队伍满了就不再收：排出一长串自己也记不住的待发内容没有意义。 */
const queueFull = computed(() => queuedCount.value >= MAX_QUEUED_MESSAGES)
/** 排队列表是不是被折叠起来了（折叠后整块只剩输入框上方那一条标题）。 */
const queueCollapsed = ref(false)
/**
 * 排队浮层标题栏上的一句话。
 *
 * 排队区是浮在输入框上方的，折叠起来以后条目全都看不见，所以这一条得把「排的是什么」带出来：
 * 否则用户会以为排队被清空了。展开时才提示拖动改顺序——折起来的时候那些条目根本碰不到。
 */
const queueHeadText = computed(() => {
  const count = queuedCount.value
  if (!count) return ''
  if (queueCollapsed.value) return `已排队 ${count} 条 · ${queuedLabel(state.queue[0])} · 点开可改顺序`
  return `已排队 ${count} 条 · 当前回复结束后依次发送，拖动可调顺序`
})

/** 折叠/展开排队浮层。点完把光标还给输入框：折这一下不该把正在打字的人赶出输入区。 */
function toggleQueueFold() {
  queueCollapsed.value = !queueCollapsed.value
  focusComposer()
}

/** 排队条目的预览：正文首行，没正文就用第一个附件名。 */
function queuedLabel(item) {
  const text = String(item.text || '').trim().split('\n')[0]
  // 排队消息的正文首行。
  if (text) return text
  const first = (item.attachments || [])[0]
  // 排队消息的第一个附件。
  return first ? first.name : '空消息'
}

async function submit() {
  if (!canSend.value) return
  if (queueFull.value) {
    toast(`最多只能排队 ${MAX_QUEUED_MESSAGES} 条,等当前回复结束再发`, 3000)
    return
  }
  if (visionWarning.value) {
    toast('当前模型可能不支持图片输入,若发送失败请切换到支持视觉的模型', 4000)
  }
  ensureSession()
  // 发送即入列:sendDraft 在发起请求之前就把输入框与附件清掉了(消息已经进会话或已排队),
  // 所以这里不 await 回复,等 DOM 更新后立刻把输入框高度收回去。长回复期间输入框
  // 必须马上恢复成可输入的空框,而不是等模型回完才清空。
  const sending = sendDraft()
  await nextTick()
  autoGrow()
  const result = await sending
  // 排队时气泡还不会出现,得有一句明确的交代,否则看着像消息丢了。
  if (result && result.queued) {
    toast(`已排队,当前回复结束后发送(${queuedCount.value}/${MAX_QUEUED_MESSAGES})`, 2500)
  } else if (result && result.full) {
    toast(`最多只能排队 ${MAX_QUEUED_MESSAGES} 条`, 2500)
  }
}

// ---------- 排队列表的拖动排序 ----------
/** 正在被拖动的排队条目下标；-1 表示没在拖。 */
const draggingQueueIndex = ref(-1)
/** 当前落点：插到哪一条的上方还是下方；null 表示这一刻没有落点。 */
const queueDropTarget = ref(null)

/** 某条排队条目该不该亮落点提示条、亮在它上缘还是下缘。 */
function getQueueDropEdge(index) {
  const target = queueDropTarget.value
  // 当前落点。
  if (!target || target.index !== index) return null
  return target.after ? 'after' : 'before'
}

/** 拖起一条排队消息。 */
function handleQueueDragStart(event, index) {
  draggingQueueIndex.value = index
  queueDropTarget.value = null
  const dataTransfer = event.dataTransfer
  // 本次拖动的数据载荷。
  // 载荷不能为空：Chromium 里没有它，松手会被当成「拖了一段选中文本」走默认行为。
  if (dataTransfer) {
    dataTransfer.setData('text/plain', String(index))
    dataTransfer.effectAllowed = 'move'
  }
}

/** 拖拽经过排队列表：算出落点并亮出提示条。 */
function handleQueueDragOver(event) {
  if (draggingQueueIndex.value < 0) return
  // 不 preventDefault 浏览器就不认这里是可放置区，drop 根本不会来。
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const target = resolveQueueDropTarget(event)
  // 本帧算出的落点。
  if (!target) return
  queueDropTarget.value = resolveQueueMove(target, draggingQueueIndex.value) === draggingQueueIndex.value ? null : target
}

/**
 * 拖拽离开排队列表：收起提示条。
 *
 * 条目之间挪动时每离开一条都会冒一次 dragleave，只有指针真的出了整个列表才收提示条。
 */
function handleQueueDragLeave(event) {
  if (draggingQueueIndex.value < 0) return
  const list = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  // 拖拽离开的列表元素。
  const entering = event.relatedTarget instanceof Node ? event.relatedTarget : null
  // 指针即将进入的节点。
  if (list && entering && list.contains(entering)) return
  queueDropTarget.value = null
}

/** 在排队列表里松手：把这条挪到落点。 */
function handleQueueDrop(event) {
  if (draggingQueueIndex.value < 0) return
  // 没有 dragover 的 preventDefault 就没有 drop，这里照样关掉默认行为兜底。
  event.preventDefault()
  const fromIndex = draggingQueueIndex.value
  // 拖拽中条目的下标。
  const target = queueDropTarget.value
  // 松手时的落点。
  clearQueueDragState()
  if (!target) return
  const toIndex = resolveQueueMove(target, fromIndex)
  // 拖拽条目离场后的真实落点。
  if (toIndex === fromIndex) return
  moveQueuedDraft(fromIndex, toIndex)
}

/** 清空排队拖拽状态。 */
function clearQueueDragState() {
  draggingQueueIndex.value = -1
  queueDropTarget.value = null
}

/**
 * 把排队的某条取回输入框改(「修改」按钮)。
 *
 * 取不回时要说清为什么:否则用户点了按钮却什么都没发生,只会以为界面坏了。
 */
function handleEditQueued(index) {
  const result = editQueuedDraft(index)
  if (!result || !result.ok) {
    if (result && result.reason === 'attachments-full') {
      toast(`输入区最多放 ${MAX_ATTACHMENTS} 个附件,先清掉几个再取回这条`, 3200)
    } else if (result && result.reason === 'attachment-duplicated') {
      toast(`输入区已有「${result.name}」,先移除再取回这条`, 3200)
    } else {
      toast('这条已经不在排队里了', 2500)
    }
    return
  }
  // 成功不弹提示:排队的增删改都直接看得见(这条从队伍里消失、输入区里出现),再弹一句
  // 只是重复信息。失败仍要说清原因——那种时候界面不会有任何变化,不说明就等于点了没反应。
  // 重新聚焦、重算高度与光标位置交给 draftTick 的 watcher。
}

/**
 * 插话:把这条提到队首并打断当前回答,让它立刻发出去(「插话」按钮)。
 *
 * 这一步会掐掉正在生成的那一轮:按钮的 title 已经写明「打断当前回答」,被打断的那轮也会标出
 * 「已停止」,所以不再额外弹提示。
 */
function handleInterjectQueued(index) {
  const result = interjectQueuedDraft(index)
  if (!result || !result.ok) {
    toast('这条已经不在排队里了', 2500)
  }
}

/**
 * 按指针纵坐标算排队列表里的落点。
 *
 * 一列竖排，只比纵向：指针在某条上缘之上就插到它前面，落在某条的上半/下半决定插到它
 * 之前还是之后。落点用条目下标表示，界面据此亮上缘或下缘的提示条。
 */
function resolveQueueDropTarget(event) {
  const list = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  // 拖拽经过的列表元素。
  if (!list) return null
  const rects = Array.from(list.querySelectorAll('.plugin-queue__item')).map((element) => element.getBoundingClientRect())
  // 各条排队条目的摆放。
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index]
    // 这一条排队条目的摆放。
    if (event.clientY < rect.top) return { index, after: false }
    if (event.clientY > rect.bottom) continue
    return { index, after: event.clientY >= rect.top + rect.height / 2 }
  }
  return rects.length ? { index: rects.length - 1, after: true } : null
}

/**
 * 把落点换算成拖拽条目离场后的下标。
 *
 * 落点按「还含着拖拽条目」的旧顺序算：往下挪时插到第 n 条之前等于离场后的第 n-1 条。
 * fromIndex 由调用方显式传入，与固定项网格那边同一套换算。
 */
function resolveQueueMove(target, fromIndex) {
  const insertionIndex = target.index + (target.after ? 1 : 0)
  // 插入位置。
  return insertionIndex > fromIndex ? insertionIndex - 1 : insertionIndex
}

function onComposerKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    submit()
    return
  }
  if (!state.pendingAttachments.length) return
  // 退格删附件:输入框空着时退格撤掉最后一个待发附件。只在正文为空时生效——
  // 有正文时退格是删字,不能顺手把图片也吃掉(与主流聊天框同一套手感)。
  if (event.key === 'Backspace' && !state.draftText) {
    event.preventDefault()
    removePendingAttachment(state.pendingAttachments.length - 1)
    return
  }
  // Esc 收起全部待发附件,与主窗体搜索框里 Esc 移除图片候选一致。
  // 必须停掉冒泡:宿主 App.vue 的全局 Esc 是「回到启动器」,不停的话插件会被整个关掉。
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    clearPendingAttachments()
  }
}

function autoGrow() {
  const el = composerEl.value
  if (!el) return
  el.style.height = 'auto'
  const next = Math.min(Math.max(el.scrollHeight, 46), 176)
  el.style.height = `${next}px`
  el.style.overflowY = next >= 176 ? 'auto' : 'hidden'
}

// ---------- 附件(粘贴图片 / 选择文件) ----------
const fileInputEl = ref(null)
let pastedCount = 0

function pickFiles() {
  // 生成中也能加附件：它跟上排队的那条消息一起发,不必等这一轮结束。
  if (fileInputEl.value) fileInputEl.value.click()
}

function readFile(file, as) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('读取失败'))
    if (as === 'text') reader.readAsText(file)
    else reader.readAsDataURL(file)
  })
}

const TEXT_FILE_RE = /\.(txt|md|markdown|json|csv|tsv|log|ya?ml|xml|html?|css|s[ac]ss|less|js|mjs|cjs|ts|tsx|jsx|vue|py|java|kt|go|rs|c|cc|cpp|h|hpp|cs|rb|php|swift|sh|bash|zsh|sql|ini|conf|toml|env)$/i

/** 把一个文件加入待发送附件(图片走多模态,文本类拼进正文)。 */
async function attachFile(file) {
  if (!file) return
  const name = file.name || `粘贴的图片-${(pastedCount += 1)}.png`
  try {
    if (file.type && file.type.startsWith('image/')) {
      const dataUrl = await readFile(file, 'dataURL')
      const error = addPendingAttachment({ kind: 'image', name, mime: file.type, size: file.size, dataUrl })
      if (error) toast(error)
      return
    }
    if ((file.type && file.type.startsWith('text/')) || TEXT_FILE_RE.test(name)) {
      const text = await readFile(file, 'text')
      const error = addPendingAttachment({ kind: 'text', name, mime: file.type || 'text/plain', size: file.size, text })
      if (error) toast(error)
      return
    }
    toast('暂不支持该文件类型(仅支持图片与文本类文件)')
  } catch (error) {
    toast(`读取文件失败:${error && error.message ? error.message : error}`)
  }
}

async function onFilesPicked(event) {
  const files = Array.from((event.target && event.target.files) || [])
  if (event.target) event.target.value = '' // 允许再次选择同一文件
  for (const file of files) {
    if (state.pendingAttachments.length >= MAX_ATTACHMENTS) {
      toast(`最多只能添加 ${MAX_ATTACHMENTS} 个附件`)
      break
    }
    await attachFile(file)
  }
}

/** 输入框粘贴:优先接管图片,纯文本仍走默认粘贴。 */
async function onComposerPaste(event) {
  const items = Array.from((event.clipboardData && event.clipboardData.items) || [])
  const imageItems = items.filter((item) => item.type && item.type.startsWith('image/'))
  if (!imageItems.length) return
  event.preventDefault()
  for (const item of imageItems) {
    if (state.pendingAttachments.length >= MAX_ATTACHMENTS) {
      toast(`最多只能添加 ${MAX_ATTACHMENTS} 个附件`)
      break
    }
    const file = item.getAsFile()
    if (file) await attachFile(file)
  }
}

/** 复制纯文本,成功返回 true。不弹提示——调用方自己决定怎么反馈。 */
async function copyText(text) {
  const api = state.api
  if (api && typeof api.copyText === 'function') {
    try {
      if (await api.copyText(text)) return true
    } catch {
      /* 落到浏览器剪贴板 */
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

async function copyMessage(content) {
  toast((await copyText(content)) ? '已复制到剪贴板' : '复制失败,请重试')
}

/**
 * 代码块右上角复制按钮:事件委托。
 *
 * 消息正文是 renderMarkdown 的产物经 v-html 插进来的,流式刷新时整块换掉,
 * 逐个给按钮挂监听既挂不过来也留不住;委托到滚动容器上,只认按钮那一颗。
 */
async function onMessagesClick(event) {
  const target = event.target
  const btn = target && target.closest ? target.closest('.tz-md-copy') : null
  if (!btn) return
  const block = btn.closest('.tz-md-codeblock')
  const code = block ? block.querySelector('code') : null
  const text = code ? code.textContent || '' : ''
  if (!text) return
  // 先写剪贴板再反馈:失败了就不该亮成「已复制」。
  if (!(await copyText(text))) {
    toast('复制失败,请重试')
    return
  }
  btn.classList.add('is-copied')
  // 计时器记在按钮自己的 dataset 上:连点两次时后一个要能顶掉前一个,
  // 否则先前那个会先把「已复制」提前抹掉。节点被重渲染换掉也无所谓,计时器自然失效。
  const previous = Number(btn.dataset.copyTimer || 0)
  if (previous) clearTimeout(previous)
  btn.dataset.copyTimer = String(
    setTimeout(() => {
      btn.classList.remove('is-copied')
      delete btn.dataset.copyTimer
    }, 1400)
  )
}

// ---------- 右键菜单 ----------
// 对话区与输入框各有一套：对话区是只读的，只有复制与全选；输入框可编辑，才谈得上剪切粘贴。
const menuVisible = ref(false)
const menuX = ref(0)
const menuY = ref(0)
const menuTarget = ref('messages')
// 这次右键落在哪一区：'messages' 或 'composer'。

/** 输入框里当前有没有选中的文本。 */
function composerHasSelection() {
  const el = composerEl.value
  return Boolean(el && el.selectionStart !== el.selectionEnd)
}

/** 对话区里当前有没有选中的文本。 */
function messagesHasSelection() {
  const selection = window.getSelection()
  return Boolean(selection && selection.toString())
}

/**
 * 当前这一份菜单项。
 *
 * 刻意用普通 ref 而不是 computed：菜单项的禁用态取决于「此刻有没有选中文本」，而选区
 * 既不是响应式数据、也不在 Vue 的依赖图里（window.getSelection 与 textarea 的
 * selectionStart 都是裸 DOM 状态）。写成 computed 的话，它只会在 menuTarget 变化时重算，
 * 于是第一次右键算出的禁用态会被一直缓存下去——用户选中文字后再右键，菜单里「复制」照样
 * 是灰的（menuTarget 仍是 'messages'，赋值同值不触发响应式）。所以这里在**打开菜单的那一刻**
 * 同步读一次选区，把结果定格成这一份菜单项。
 */
const menuItems = ref([])

/** 按落点区域与当下的选区，生成这一份菜单项。 */
function buildMenuItems(target) {
  if (target === 'composer') {
    // 输入框可编辑，才有剪切与粘贴；剪切要求有选中内容。
    const hasSelection = composerHasSelection()
    return [
      { key: 'cut', label: '剪切', disabled: !hasSelection },
      { key: 'copy', label: '复制', disabled: !hasSelection },
      { key: 'paste', label: '粘贴', disabled: false },
      { key: 'select-all', label: '全选', disabled: false }
    ]
  }
  // 对话区是只读的：只能复制选中内容或全选，谈不上剪切粘贴。
  return [
    { key: 'copy', label: '复制', disabled: !messagesHasSelection() },
    { key: 'select-all', label: '全选', disabled: false }
  ]
}

/**
 * 打开菜单。
 *
 * 位置、目标区域与菜单项都在这里一次定下来。选区必须在这一刻同步读完：右键落在选区内时
 * 浏览器会保留选区，落在选区外则先清掉它，所以此刻读到的就是用户看到的那份选区。
 */
function openMenu(event, target) {
  menuTarget.value = target
  menuX.value = event.clientX
  menuY.value = event.clientY
  menuItems.value = buildMenuItems(target)
  menuVisible.value = true
}

function onMessagesContextMenu(event) {
  openMenu(event, 'messages')
}

function onComposerContextMenu(event) {
  openMenu(event, 'composer')
}

/** 读剪贴板文本，优先走宿主桥（插件的 clipboard:read 权限），退化到浏览器 API。 */
async function readClipboard() {
  const api = state.api
  if (api && typeof api.readClipboardText === 'function') {
    try {
      return String((await api.readClipboardText()) || '')
    } catch {
      /* 落到浏览器剪贴板 */
    }
  }
  try {
    return String((await navigator.clipboard.readText()) || '')
  } catch {
    return ''
  }
}

/**
 * 往输入框的光标处插入文本，并把光标移到插入内容之后。
 *
 * 直接改 state.draftText 而不是操作 DOM：v-model 才是这条数据的源头，绕开它写 DOM
 * 会在下一次渲染时被覆盖回去。改完等一帧让 textarea 的 value 跟上，再摆光标。
 */
async function insertIntoComposer(text) {
  const el = composerEl.value
  if (!el || !text) return
  const start = typeof el.selectionStart === 'number' ? el.selectionStart : (state.draftText || '').length
  const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start
  const value = state.draftText || ''
  state.draftText = value.slice(0, start) + text + value.slice(end)
  await nextTick()
  const caret = start + text.length
  try {
    el.setSelectionRange(caret, caret)
  } catch {
    /* 拿不到选区就算了，内容已经进去了 */
  }
  autoGrow()
}

/** 取输入框当前选中的文本。 */
function composerSelection() {
  const el = composerEl.value
  if (!el) return ''
  const start = el.selectionStart
  const end = el.selectionEnd
  if (typeof start !== 'number' || typeof end !== 'number' || start === end) return ''
  return el.value.slice(start, end)
}

/** 把对话区里的全部文字选中，方便一次性复制。 */
function selectMessages() {
  const el = scrollEl.value
  if (!el) return
  try {
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = window.getSelection()
    if (!selection) return
    selection.removeAllRanges()
    selection.addRange(range)
  } catch {
    /* 选不了就算了，不弹错误打断用户 */
  }
}

async function onMenuSelect(key) {
  menuVisible.value = false
  if (menuTarget.value === 'composer') {
    if (key === 'cut') {
      const text = composerSelection()
      if (!text) return
      if (!(await copyText(text))) {
        toast('剪切失败,请重试')
        return
      }
      const el = composerEl.value
      const start = el.selectionStart
      const end = el.selectionEnd
      state.draftText = el.value.slice(0, start) + el.value.slice(end)
      await nextTick()
      try {
        el.setSelectionRange(start, start)
      } catch {
        /* 忽略 */
      }
      autoGrow()
      return
    }
    if (key === 'copy') {
      const text = composerSelection()
      if (text) toast((await copyText(text)) ? '已复制到剪贴板' : '复制失败,请重试')
      return
    }
    if (key === 'paste') {
      const text = await readClipboard()
      if (!text) {
        toast('剪贴板里没有文本')
        return
      }
      await insertIntoComposer(text)
      return
    }
    if (key === 'select-all') {
      const el = composerEl.value
      if (el && typeof el.select === 'function') el.select()
    }
    return
  }

  // 对话区（只读）
  if (key === 'copy') {
    const selection = window.getSelection()
    const text = selection ? selection.toString() : ''
    if (text) toast((await copyText(text)) ? '已复制到剪贴板' : '复制失败,请重试')
    return
  }
  if (key === 'select-all') selectMessages()
}

function regenerate(idx) {
  if (!session.value || state.generating) return
  regenerateFromAssistant(session.value.id, idx)
}

/**
 * 这条助手消息是不是「这一轮的收尾那条」。
 *
 * 一次工具往返会留下多条助手消息（前几条挂着工具调用，最后一条才是正式回答），
 * 「重新生成」只该出现在收尾那条上：前面那些点了也只会把同一轮重跑一遍，
 * 按钮却会有好几个，看着像坏了。
 *
 * 判据是「到下一个用户提问之前，没有别的助手消息」——不能简单地看「后面还有没有助手消息」，
 * 那会把上一轮的收尾也算成非收尾（后面几轮都有助手消息）。
 */
function isTurnFinal(idx) {
  const list = messages.value
  for (let i = idx + 1; i < list.length; i += 1) {
    if (list[i].role === 'user') return true
    if (list[i].role === 'assistant') return false
  }
  return true
}

// ---------- 一轮回答（合并多条助手消息）的展示 ----------

/**
 * 这一轮里要按顺序画出来的「阶段」。
 *
 * 一条助手消息在界面上可能同时有思考、工具调用、正文三样，但它们的先后是有意义的：
 * 模型先想、再决定调什么工具、拿到结果后再接着写。所以不能把它们按类型分组堆在一起
 * （那样会变成「全部思考 → 全部工具 → 全部正文」），而要按消息逐条展开，每条内部
 * 再按「思考 → 工具 → 正文」排——这正好是模型一轮里真实的产出顺序。
 */
function turnParts(msgs) {
  const parts = []
  msgs.forEach((msg, order) => {
    const hasCalls = Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0
    if (msg.reasoning) parts.push({ kind: 'thinking', msg, order })
    if (hasCalls) parts.push({ kind: 'tools', msg, order })
    if (msg.content) parts.push({ kind: 'text', msg, order })
  })
  return parts
}

/** 这一轮的收尾消息：正文最后出现的那条，没有正文就用最后一条。 */
function turnTail(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (String(msgs[i].content || '').trim()) return msgs[i]
  }
  return msgs[msgs.length - 1] || null
}

/** 这一轮的 token 合计（各条助手消息之和）。 */
function turnTokens(msgs) {
  let total = 0
  for (const msg of msgs) total += tokensOf(msg).total
  return total
}

/** 这一轮里有没有出错的消息。 */
function turnError(msgs) {
  for (const msg of msgs) if (msg.error) return msg.error
  return ''
}

/** 这一轮是不是正在生成。 */
function turnStreaming(msgs) {
  return isGenerating(session.value ? session.value.id : '')
}

/** 这一轮里所有消息的正文拼起来，供「复制整轮」用。 */
function turnText(msgs) {
  return msgs.map((msg) => String(msg.content || '')).filter(Boolean).join('\n\n')
}

/**
 * 这一轮是不是空的（还没有任何内容可看）。
 *
 * 生成刚开始时助手消息是空壳，这时该显示「思考中…」而不是一个空气泡。
 */
function turnIsBlank(msgs) {
  return !msgs.some((msg) => msg.reasoning || msg.content || (msg.toolCalls || []).length || msg.error)
}

/**
 * 打开个人中心的账号页。
 *
 * 未登录时那里就是登录/注册表单；登录成功会广播数据变更，插件模块挂载时会重新同步平台配置，
 * 所以这里不必自己去轮询登录结果。
 */
function openLogin() {
  const api = state.api
  // 宿主桥。
  if (!api || typeof api.openAccountWindow !== 'function') return
  void api.openAccountWindow('account')
}

/**
 * 请求分离为独立窗口。
 *
 * 内置插件的窗口由宿主开：这里只往上抛信号，由插件组件带上载荷交给 BuiltinPluginHost，
 * 落回宿主原有的 openPluginWindow 通道（尺寸与标题也在那边定）。
 */
function detachWindow() {
  if (state.detached) return
  emit('detach')
}

// ---------- 滚动 ----------
// 触底(距离底部 < 48px)= 自动跟随;用户手动往上滚则停止跟随并显示「回到底部」按钮。
function onScroll() {
  const el = scrollEl.value
  if (!el) return
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48
}

function scrollToBottom(smooth) {
  const el = scrollEl.value
  if (!el) return
  const top = el.scrollHeight
  if (smooth && typeof el.scrollTo === 'function') {
    try {
      el.scrollTo({ top, behavior: 'smooth' })
      return
    } catch {
      /* 不支持平滑滚动则直接跳转 */
    }
  }
  el.scrollTop = top
}

/**
 * 点「回到底部」:恢复跟随并直接滚到底。
 * 这里用瞬时滚动而非平滑滚动 —— 平滑过程中的中间位置会反复把“跟随”判定为 false,
 * 导致按钮闪烁、跟随时有时无。
 */
function backToBottom() {
  stickToBottom.value = true
  scrollToBottom(false)
}

const scrollSignal = computed(() => {
  const msgs = messages.value
  const last = msgs[msgs.length - 1]
  const reasoningLen = last && last.reasoning ? last.reasoning.length : 0
  // 工具调用的状态也要进这个指纹：只调工具、还没出正文时，内容长度一直不变，
  // 少了这一段，「调用中 → 已完成」就不会把视图带到最新那条消息上。
  const toolSignal = last && last.toolCalls
    ? last.toolCalls.map((call) => `${call.status}:${String(call.result || '').length}`).join(',')
    : ''
  return `${msgs.length}:${last ? last.content.length : 0}:${reasoningLen}:${toolSignal}:${last && last.error ? 1 : 0}:${state.generating ? 1 : 0}`
})
watch(scrollSignal, () => {
  if (!stickToBottom.value) return
  nextTick(() => scrollToBottom(false))
})

function focusComposer() {
  nextTick(() => composerEl.value && composerEl.value.focus())
}

watch(
  () => state.draftTick,
  () => {
    focusComposer()
    autoGrow()
  }
)
watch(
  () => state.activeId,
  () => {
    focusComposer()
    // 换会话要回到最新一条（底部），和刚打开插件时的行为一致（见 onMounted）。
    // 这里必须先把跟随状态重置为 true：上一个会话里用户可能往上翻过，那时 stickToBottom 是
    // false，不重置的话新会话会停在顶部，而且后续新消息也不会自动跟随。
    // 用瞬时滚动而非平滑：切会话是「跳到另一段内容」，滚动动画没有意义，还会在过程中
    // 把跟随判定反复打成 false（同 backToBottom 的理由）。
    stickToBottom.value = true
    nextTick(() => scrollToBottom(false))
  }
)

// 修正常旧会话:模型已删/未选时补到第一个
watch(
  () => {
    const s = session.value
    if (!s) return ''
    const p = providerById(s.providerId)
    return `${s.id}:${s.providerId}:${s.modelId}:${p ? p.models.length : 0}`
  },
  () => {
    const s = session.value
    if (!s || state.generating) return
    if (!s.modelId) return
    const p = providerById(s.providerId)
    if (p && !p.models.some((m) => m.id === s.modelId)) {
      setSessionModel(s, p.models[0] ? p.models[0].id : null)
    }
  }
)

onMounted(() => {
  ensureSession()
  autoGrow()
  focusComposer()
  nextTick(scrollToBottom)
  refreshContext()
})

onBeforeUnmount(() => {
  if (contextTimer) {
    clearInterval(contextTimer)
    contextTimer = null
  }
  flush()
})

function timeOf(msg) {
  return formatClock(msg.ts)
}

// ---------- 单条发言的 token 估算 ----------
// 结果按 (时间戳 + 各段长度) 缓存,避免流式过程中反复重算整段文本。
const tokenMemo = new Map()

function tokensOf(msg) {
  const contentLen = msg.content ? msg.content.length : 0
  const reasoningLen = msg.reasoning ? msg.reasoning.length : 0
  const key = `${msg.ts}|${contentLen}|${reasoningLen}`
  const cached = tokenMemo.get(key)
  if (cached) return cached
  const body = estimateTokens(msg.content || '')
  const think = estimateTokens(msg.reasoning || '')
  const value = { body, think, total: body + think }
  if (tokenMemo.size > 500) tokenMemo.clear()
  tokenMemo.set(key, value)
  return value
}

function tokenLabel(msg) {
  const info = tokensOf(msg)
  return `≈ ${info.total} token`
}

function tokenTitle(msg) {
  const info = tokensOf(msg)
  if (info.think > 0) {
    return `估算 token:正文 ${info.body} · 思考 ${info.think}(合计 ${info.total})`
  }
  return `估算 token:${info.total}`
}
</script>

<template>
  <div class="plugin-chat-root" :class="{ 'rail-closed': !showRail }">
    <SessionList v-show="showRail" class="plugin-chat-root__rail" />

    <section class="plugin-chat">
      <!-- 顶栏 -->
      <header class="plugin-chat__topbar">
        <div class="plugin-chat__topbar-left">
          <button class="plugin-icon-btn plugin-chat__rail-toggle" title="切换会话栏" @click="showRail = !showRail">
            ☰
          </button>
          <div class="plugin-chat__title-block">
            <div class="plugin-chat__title">{{ session ? session.title : '新对话' }}</div>
            <div class="plugin-chat__subtitle">{{ nowLabel }}</div>
          </div>
        </div>
        <div class="plugin-chat__topbar-right">
          <span v-if="state.generating" class="plugin-chat__generating">
            <span class="plugin-spin" />生成中
          </span>
          <span class="plugin-chat__provider">服务商 · {{ currentProviderName }}</span>
          <button v-if="!state.detached" class="plugin-icon-btn plugin-chat__action" title="分离为独立窗口" @click="detachWindow">
            ⛶
          </button>
        </div>
      </header>

      <!-- 平台配置同步中：给一处安静占位，免得先闪一下别的状态再跳走 -->
      <div v-if="emptyReason === 'loading'" class="plugin-chat__empty plugin-scroll">
        <p class="plugin-hint">正在加载…</p>
      </div>

      <!-- 未登录：这个插件整体要求登录，未登录时不给输入框 -->
      <div v-else-if="emptyReason === 'not-logged-in'" class="plugin-chat__setup plugin-scroll">
        <div class="plugin-card plugin-chat__setup-card">
          <div class="plugin-chat__setup-icon">🔒</div>
          <p class="plugin-chat__setup-title">登录后即可开始对话</p>
          <p class="plugin-hint">
            平台内置服务由本站提供，登录后每天有免费次数；也可以登录后添加自己的服务商与密钥，不受次数限制。
          </p>
          <div class="plugin-chat__setup-actions">
            <button class="plugin-btn plugin-btn--primary" @click="openLogin">去登录</button>
          </div>
        </div>
      </div>

      <!-- 平台额度用完：历史消息仍可回看，但不放行新的提问 -->
      <div v-else-if="emptyReason === 'quota-exhausted'" class="plugin-chat__setup plugin-scroll">
        <div class="plugin-card plugin-chat__setup-card">
          <div class="plugin-chat__setup-icon">⏳</div>
          <p class="plugin-chat__setup-title">这个模型今日次数已用完</p>
          <!-- 额度按模型算，所以先说换模型：别的模型往往还有次数，比让用户去配密钥省事得多。 -->
          <p class="plugin-hint">
            「{{ platformStat?.label || platformStat?.id }}」每天 {{ platformStat?.dailyFreeLimit }} 次，明天零点重置。
            <template v-if="platformSpareModels.length">
              额度按模型单独算，换成下面这些模型还能继续用。
            </template>
            <template v-else> 也可以在设置里添加自己的服务商。 </template>
          </p>
          <div v-if="platformSpareModels.length" class="plugin-chat__setup-models">
            <button
              v-for="item in platformSpareModels"
              :key="item.id"
              class="plugin-btn plugin-chat__setup-model"
              :title="item.unlimited ? '不限量' : `剩余 ${item.remaining}/${item.dailyFreeLimit}`"
              @click="setSessionModel(session, item.id)"
            >
              {{ item.label || item.id }}
              <span class="plugin-chat__setup-model-quota">
                {{ item.unlimited ? '无限量' : `剩 ${item.remaining}` }}
              </span>
            </button>
          </div>
          <div class="plugin-chat__setup-actions">
            <button class="plugin-btn plugin-btn--primary" @click="goSettings()">添加自己的服务商</button>
          </div>
        </div>
      </div>

      <!-- 无服务商 -->
      <div v-else-if="emptyReason === 'no-provider'" class="plugin-chat__setup plugin-scroll">
        <div class="plugin-card plugin-chat__setup-card">
          <div class="plugin-chat__setup-icon">🤖</div>
          <p class="plugin-chat__setup-title">欢迎使用 AI 对话工作台</p>
          <p class="plugin-hint">先添加一个 AI 服务商并填入 API Key,即可开始多模型对话。</p>
          <div class="plugin-chat__setup-actions">
            <button class="plugin-btn plugin-btn--primary" @click="goSettings()">前往添加服务商</button>
          </div>
        </div>
      </div>

      <template v-else>
        <!-- 空会话 -->
        <div v-if="emptyReason === 'empty'" class="plugin-chat__empty plugin-scroll">
          <p class="plugin-chat__empty-icon">💬</p>
          <p class="plugin-chat__empty-title">开始新的对话</p>
          <p class="plugin-hint">在上方选择模型后,直接在下方输入问题。</p>
          <div class="plugin-chat__empty-model plugin-hint">{{ nowLabel }}</div>
        </div>

        <!-- 消息列表 -->
        <div v-else class="plugin-chat__scroll-wrap">
          <div
            ref="scrollEl"
            class="plugin-chat__scroll plugin-scroll"
            @scroll.passive="onScroll"
            @click="onMessagesClick"
            @contextmenu.prevent="onMessagesContextMenu"
          >
            <div class="plugin-chat__messages">
            <template v-for="(turn, ti) in turns" :key="turn.kind === 'user' ? `u-${turn.index}` : `a-${turn.indices[0]}`">
              <!-- 用户:右侧气泡 -->
              <div v-if="turn.kind === 'user'" class="plugin-msg plugin-msg--user">
                <div class="plugin-msg__user-stack">
                  <!-- 该条消息携带的附件 -->
                  <div v-if="turn.msg.attachments && turn.msg.attachments.length" class="plugin-msg__files">
                    <template v-for="(file, fi) in turn.msg.attachments" :key="fi">
                      <img
                        v-if="file.kind === 'image'"
                        :src="file.dataUrl"
                        :alt="file.name"
                        :title="file.name"
                        class="plugin-msg__file-img"
                      />
                      <span v-else class="plugin-msg__file-chip" :title="`${file.name}(${Math.round((file.size || 0) / 1024)}KB)`">
                        📄 {{ file.name }}
                      </span>
                    </template>
                  </div>
                  <div v-if="turn.msg.content" class="plugin-msg__user-bubble">{{ turn.msg.content }}</div>
                  <div class="plugin-msg__foot">
                    <button
                      v-if="turn.msg.content"
                      class="plugin-icon-btn plugin-msg__icon"
                      title="复制"
                      @click="copyMessage(turn.msg.content)"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="9" y="9" width="11" height="11" rx="2" />
                        <path d="M5 15V5a2 2 0 0 1 2-2h10" />
                      </svg>
                    </button>
                    <span
                      v-if="turn.msg.from"
                      class="plugin-msg__model"
                      :title="`本条使用模型:${turn.msg.from}`"
                    >{{ turn.msg.from }}</span>
                    <span class="plugin-msg__tokens" :title="tokenTitle(turn.msg)">{{ tokenLabel(turn.msg) }}</span>
                    <span class="plugin-msg__time">{{ timeOf(turn.msg) }}</span>
                  </div>
                </div>
              </div>

              <!--
                助手:一轮回答合成一个气泡。
                一轮带工具的回答在数据里是多条助手消息（思考 / 调工具 / 再作答），这里按
                真实先后逐条铺开，用户看到的是「一个回答的几个阶段」而不是几个回答。
              -->
              <div v-else class="plugin-msg plugin-msg--assistant">
                <div class="plugin-msg__assistant-head">
                  <span class="plugin-msg__avatar">AI</span>
                  <span v-if="turn.msgs.some((m) => m.stopped)" class="plugin-msg__state">已停止</span>
                </div>

                <!-- 正文气泡(与用户消息对称,缺口在左上角) -->
                <div class="plugin-msg__bubble">
                  <template
                    v-for="(part, pi) in turnParts(turn.msgs)"
                    :key="`${part.order}-${part.kind}-${pi}`"
                  >
                    <!-- 思考 -->
                    <ThinkingBlock
                      v-if="part.kind === 'thinking'"
                      :text="part.msg.reasoning"
                      :streaming="turnStreaming(turn.msgs) && !part.msg.content && !(part.msg.toolCalls || []).length"
                    />
                    <!-- 工具调用 -->
                    <template v-else-if="part.kind === 'tools'">
                      <ToolCallCard
                        v-for="call in part.msg.toolCalls"
                        :key="call.id"
                        :call="call"
                        :streaming="turnStreaming(turn.msgs) && call.status === 'running'"
                      />
                    </template>
                    <!-- 正文 -->
                    <div
                      v-else
                      class="plugin-md plugin-msg__content"
                      v-html="renderMarkdown(part.msg.content)"
                    />
                  </template>

                  <!-- 出错：把错误接在已有内容之后，用户能看到模型做到哪一步才断的 -->
                  <div v-if="turnError(turn.msgs)" class="plugin-msg__error">{{ turnError(turn.msgs) }}</div>

                  <!-- 空壳：生成刚开始，还什么都没有 -->
                  <div v-if="turnIsBlank(turn.msgs)" class="plugin-msg__typing">
                    <span class="plugin-spin" />思考中…
                  </div>
                </div>

                <div class="plugin-msg__foot">
                  <span class="plugin-msg__time">{{ timeOf(turn.msgs[0]) }}</span>
                  <span
                    v-if="turnTail(turn.msgs) && turnTail(turn.msgs).from"
                    class="plugin-msg__model"
                    :title="`本条使用模型:${turnTail(turn.msgs).from}`"
                  >{{ turnTail(turn.msgs).from }}</span>
                  <span class="plugin-msg__tokens" :title="`本轮各段合计 ≈ ${turnTokens(turn.msgs)} token`">≈ {{ turnTokens(turn.msgs) }} token</span>
                  <span v-if="turn.msgs.some((m) => m.truncated)" class="plugin-msg__truncated" title="输出达到上限被截断,可点「重新生成」或换个模型">已截断</span>
                  <div class="plugin-msg__foot-actions">
                    <button
                      v-if="turnText(turn.msgs) && !turnStreaming(turn.msgs)"
                      class="plugin-icon-btn plugin-msg__icon"
                      title="复制这一轮回答"
                      @click="copyMessage(turnText(turn.msgs))"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="9" y="9" width="11" height="11" rx="2" />
                        <path d="M5 15V5a2 2 0 0 1 2-2h10" />
                      </svg>
                    </button>
                    <button
                      v-if="isTurnFinal(turn.indices[turn.indices.length - 1]) && !turnStreaming(turn.msgs)"
                      class="plugin-icon-btn plugin-msg__icon"
                      title="重新生成"
                      @click="regenerate(turn.indices[turn.indices.length - 1])"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                        <polyline points="21 3 21 9 15 9" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            </template>
            <div v-if="!messages.length" class="plugin-msg__padding" />
            </div>
          </div>

          <!-- 离开底部时出现的「回到底部」按钮 -->
          <button
            v-if="!stickToBottom && messages.length"
            class="plugin-scroll-bottom"
            title="回到底部"
            @click="backToBottom()"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 5v14" />
              <path d="M19 12l-7 7-7-7" />
            </svg>
          </button>
        </div>

        <!-- 输入区 -->
        <div class="plugin-composer">
          <!-- 排队待发：贴着输入区上方浮一层（绝对定位，不占会话高度），默认展开、
               可往下折成一条标题；纵排，当前回复结束后按这个次序自动发出，
               可上下拖动改顺序、可逐条取回修改或插话 -->
          <div v-if="state.queue.length" class="plugin-composer__queue">
            <button
              type="button"
              class="plugin-queue__head"
              :aria-expanded="!queueCollapsed"
              :title="queueCollapsed ? '展开排队列表' : '折叠到输入框上方'"
              @click="toggleQueueFold"
            >
              <svg
                class="plugin-queue__chevron"
                :class="{ 'is-collapsed': queueCollapsed }"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
              <span class="plugin-queue__head-text">{{ queueHeadText }}</span>
            </button>
            <div v-show="!queueCollapsed" class="plugin-queue__list plugin-scroll" @dragover="handleQueueDragOver" @dragleave="handleQueueDragLeave" @drop="handleQueueDrop">
              <div
                v-for="(item, qi) in state.queue"
                :key="item.id"
                class="plugin-queue__item"
                :class="{
                  'is-dragging': qi === draggingQueueIndex,
                  'is-drop-before': getQueueDropEdge(qi) === 'before',
                  'is-drop-after': getQueueDropEdge(qi) === 'after'
                }"
                draggable="true"
                :title="`${queuedLabel(item)}\n拖动可调整发送顺序`"
                @dragstart="handleQueueDragStart($event, qi)"
                @dragend="clearQueueDragState"
              >
                <span class="plugin-queue__handle" aria-hidden="true">⠿</span>
                <span class="plugin-queue__text">{{ queuedLabel(item) }}</span>
                <!-- 取回输入框接着改；这条会从排队里移出 -->
                <button
                  class="plugin-queue__action plugin-queue__edit"
                  title="取回输入框修改（会从排队里移出）"
                  aria-label="修改这条排队消息"
                  @click="handleEditQueued(qi)"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </button>
                <!-- 插话：打断当前回答，这条立刻发出去 -->
                <button
                  class="plugin-queue__action plugin-queue__interject"
                  title="插话：打断当前回答，这条立刻发送"
                  aria-label="插话，立刻发送这条排队消息"
                  @click="handleInterjectQueued(qi)"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M13 2 4.5 13.2H11l-1 8.8 8.5-11.2H12l1-8.8Z" />
                  </svg>
                </button>
                <button class="plugin-queue__remove" title="取消排队" @click="removeQueuedDraft(qi)">✕</button>
              </div>
            </div>
          </div>

          <!-- 待发送附件 -->
          <div v-if="state.pendingAttachments.length" class="plugin-composer__files">
            <div
              v-for="(file, fi) in state.pendingAttachments"
              :key="`${file.name}-${fi}`"
              class="plugin-file"
              :title="`${file.name}(${Math.round((file.size || 0) / 1024)}KB)`"
            >
              <img v-if="file.kind === 'image'" :src="file.dataUrl" class="plugin-file__thumb" alt="" />
              <span v-else class="plugin-file__icon">📄</span>
              <span class="plugin-file__name">{{ file.name }}</span>
              <button class="plugin-file__remove" title="移除附件" @click="removePendingAttachment(fi)">✕</button>
            </div>
          </div>

          <div v-if="visionWarning" class="plugin-composer__warn">
            ⚠ 当前模型「{{ currentModel ? currentModel.label || currentModel.id : '' }}」可能不支持图片输入,建议切换到带 🖼 标记的模型
          </div>

          <textarea
            ref="composerEl"
            v-model="state.draftText"
            class="plugin-composer__input plugin-scroll"
            rows="1"
            placeholder="输入消息 · Enter 发送,Shift + Enter 换行;可直接粘贴图片"
            @keydown="onComposerKeydown"
            @input="autoGrow"
            @paste="onComposerPaste"
            @contextmenu.prevent="onComposerContextMenu"
          />
          <div class="plugin-composer__foot">
            <div class="plugin-composer__left">
              <!-- 添加附件 -->
              <button
                class="plugin-composer__attach"
                :disabled="state.pendingAttachments.length >= MAX_ATTACHMENTS"
                title="添加图片或文本文件(也可直接粘贴图片)"
                @click="pickFiles"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a5 5 0 0 1-7.07-7.07l9.19-9.19a3.5 3.5 0 0 1 4.95 4.95l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>
              <input
                ref="fileInputEl"
                type="file"
                class="plugin-composer__file-input"
                multiple
                accept="image/*,.txt,.md,.markdown,.json,.csv,.tsv,.log,.yaml,.yml,.xml,.html,.css,.js,.mjs,.cjs,.ts,.tsx,.jsx,.vue,.py,.java,.kt,.go,.rs,.c,.cpp,.h,.hpp,.cs,.rb,.php,.swift,.sh,.bash,.sql,.ini,.conf,.toml,.env"
                @change="onFilesPicked"
              />
              <!-- 模型选择(服务商分组,右侧带各自的剩余次数)+ 推理强度 -->
              <ModelSelect
                v-model="providerModelKey"
                class="plugin-composer__model"
                :groups="choiceGroups"
                :disabled="state.generating"
                :refreshing="refreshingModels"
                placeholder="选择模型…"
                hint="服务商 · 模型"
                searchable
                @refresh="refreshPlatformModels"
              />
              <EffortSlider v-if="canReasoning" v-model="reasoningEffort" />
            </div>
            <div class="plugin-composer__right">
              <!-- 平台服务商的今日额度：自己填密钥的服务商不占次数，这里就不显示 -->
              <span v-if="platformQuotaText" class="plugin-composer__quota" :title="platformQuotaTitle">
                {{ platformQuotaText }}
              </span>
              <ContextRing
                :used="contextUsage.used"
                :limit="contextUsage.limit"
                :system-tokens="contextUsage.systemTokens"
                :message-tokens="contextUsage.messageTokens"
                :message-count="contextUsage.messageCount"
              />
              <!--
                一个按钮位，按状态换角色：
                  · 生成中且输入框空着 → 停止
                  · 生成中但有内容     → 排队发送
                  · 没在生成           → 发送
                并排摆两个键会让人犹豫点哪个，而这两个动作本就互斥。
              -->
              <button
                v-if="showStopButton"
                class="plugin-send plugin-send--stop"
                title="停止生成"
                @click="stopGenerating()"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
                </svg>
              </button>
              <button
                v-else
                class="plugin-send"
                :class="{ 'plugin-send--queue': state.generating }"
                :disabled="!canSend"
                :title="state.generating ? `排队发送(当前回复结束后发出,最多 ${MAX_QUEUED_MESSAGES} 条)` : '发送'"
                @click="submit"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 19V5" />
                  <path d="M5 12l7-7 7 7" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </template>
    </section>

    <!-- 右键菜单:对话区与输入框共用一套，项按落点区分 -->
    <TextContextMenu
      :visible="menuVisible"
      :x="menuX"
      :y="menuY"
      :items="menuItems"
      @select="onMenuSelect"
      @close="menuVisible = false"
    />
  </div>
</template>

<style scoped>
.plugin-chat-root {
  display: grid;
  grid-template-columns: 272px minmax(0, 1fr);
  width: 100%;
  height: 100%;
  min-height: 0;
}
.plugin-chat-root.rail-closed {
  grid-template-columns: 0 minmax(0, 1fr);
}
/* 显式指定列,避免侧栏隐藏(v-show)后主区被自动放进 0 宽的第一列而压成一条 */
.plugin-chat-root__rail {
  grid-column: 1;
  min-width: 0;
  overflow: hidden;
}
.plugin-chat-root > .plugin-chat {
  grid-column: 2;
}

.plugin-chat {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--tz-bg);
}

/* 顶栏 */
.plugin-chat__topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 18px 10px 10px;
  border-bottom: 1px solid var(--tz-border);
  background: var(--tz-sidebar);
}
.plugin-chat__topbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.plugin-chat__title-block {
  min-width: 0;
}
.plugin-chat__title {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 340px;
}
.plugin-chat__subtitle {
  display: none;
}
.plugin-chat__topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.plugin-chat__provider {
  color: var(--tz-text-2);
  font-size: 12px;
  white-space: nowrap;
}
.plugin-chat__generating {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--tz-accent);
  font-size: 12px;
}

/* 空 / 引导 */
.plugin-chat__setup,
.plugin-chat__empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 20px;
  text-align: center;
  overflow-y: auto;
}
.plugin-chat__setup-card {
  max-width: 400px;
  padding: 26px 30px;
  text-align: center;
}
.plugin-chat__setup-icon,
.plugin-chat__empty-icon {
  font-size: 44px;
  line-height: 1;
  margin: 0 0 8px;
}
.plugin-chat__setup-title,
.plugin-chat__empty-title {
  margin: 0 0 6px;
  font-size: 17px;
  font-weight: 700;
}
.plugin-chat__setup-actions {
  margin-top: 14px;
}
/* 额度用完时列出还有次数的模型，点一下就换过去。窄窗口下会换行排。 */
.plugin-chat__setup-models {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-top: 12px;
}
.plugin-chat__setup-model {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.plugin-chat__setup-model-quota {
  font-size: 11px;
  color: var(--tz-text-3);
}
.plugin-chat__empty-model {
  margin-top: 6px;
}

/* 输入区(设计稿:白色圆角卡片,内含输入框 + 底部操作行) */
.plugin-composer {
  /* 排队浮层以它为参照：贴在输入区正上方，不参与会话区的排版 */
  position: relative;
  width: calc(100% - 40px);
  max-width: 780px;
  margin: 10px auto 16px;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  border-radius: 12px;
  padding: 10px 12px 8px;
  box-shadow: 0 1px 2px rgba(16, 44, 68, 0.04);
}
.plugin-composer__input {
  display: block;
  width: 100%;
  max-height: 176px;
  min-height: 56px;
  padding: 6px 10px 4px;
  resize: none;
  overflow-y: hidden;
  border: 0;
  background: transparent;
  color: var(--tz-text);
  font-size: 14px;
  line-height: 1.7;
}
.plugin-composer__input::placeholder {
  color: var(--tz-text-3);
}
.plugin-composer__input:focus {
  outline: none;
}

/* 附件按钮与待发送附件 */
.plugin-composer__attach {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  color: var(--tz-text-2);
  flex: none;
}
.plugin-composer__attach:hover:not(:disabled) {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.plugin-composer__attach:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.plugin-composer__attach svg {
  width: 16px;
  height: 16px;
}
.plugin-composer__file-input {
  display: none;
}
/* 附件与当前模型不匹配时的提示 */
.plugin-composer__warn {
  margin: 2px 4px 6px;
  padding: 5px 9px;
  border-radius: 8px;
  background: #fff6e5;
  border: 1px solid #f5d9a5;
  color: #8a5a00;
  font-size: 12px;
  line-height: 1.6;
}
.dark .plugin-ai-chat .plugin-composer__warn {
  background: #3a2f1a;
  border-color: #6b552c;
  color: #f0c987;
}
/* 平台服务商的今日剩余次数 */
.plugin-composer__quota {
  font-size: 12px;
  color: var(--tz-text-3, #97a0ab);
  /* 不参与收缩：被压窄后数字会折行，比让模型选择器换行更难看 */
  flex-shrink: 0;
  white-space: nowrap;
}
.plugin-composer__files {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 2px 4px 8px;
}
.plugin-file {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 190px;
  padding: 4px 6px 4px 4px;
  border: 1px solid var(--tz-border);
  border-radius: 9px;
  background: var(--tz-panel-3);
}
.plugin-file__thumb {
  width: 30px;
  height: 30px;
  object-fit: cover;
  border-radius: 6px;
  flex: none;
}
.plugin-file__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 6px;
  background: var(--tz-panel-2);
  font-size: 14px;
  flex: none;
}
.plugin-file__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tz-text-2);
  font-size: 12px;
}
.plugin-file__remove {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  color: var(--tz-text-3);
  font-size: 10px;
  line-height: 1;
  flex: none;
}
.plugin-file__remove:hover {
  background: var(--tz-danger-soft);
  color: var(--tz-danger);
}
/* 排队待发的消息：浮在输入区正上方的一层（脱离标准流），排多少条都不占会话区高度，
   展开时盖住会话底部而不是把它顶上去。条目用虚线边框和「待发送附件」区分开——那些还只是
   草稿，这些已经提交出去了，只是在等当前这轮结束。 */
.plugin-composer__queue {
  position: absolute;
  left: 0;
  right: 0;
  /* 贴在输入区上缘：整块浮在它上方，折叠后只剩标题那条 */
  bottom: 100%;
  z-index: 6;
  margin-bottom: 6px;
  border: 1px solid var(--tz-border);
  border-radius: 12px;
  background: var(--tz-panel);
  box-shadow: var(--tz-shadow);
}
/* 标题栏兼折叠开关：点一下整块往下缩成这一条 */
.plugin-queue__head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  background: transparent;
  color: var(--tz-text-3);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.plugin-queue__head:hover {
  color: var(--tz-text-2);
}
.plugin-queue__chevron {
  width: 13px;
  height: 13px;
  flex: none;
  transition: transform 0.16s ease;
}
/* 折起来时箭头朝上（点开是往上摊开），展开时朝下（点它是往下折） */
.plugin-queue__chevron.is-collapsed {
  transform: rotate(180deg);
}
.plugin-queue__head-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.plugin-queue__list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 6px 6px;
  /* 上限 5 条，正常都在这个高度以内；给个上限只是防止窗口特别矮时把会话区盖没 */
  max-height: 150px;
  overflow-y: auto;
}
.plugin-queue__item {
  /* 提示条走绝对定位伪元素；条目是 flex，静态伪元素会被当成多出来的一项顶开布局 */
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border: 1px dashed var(--tz-border);
  border-radius: 9px;
  background: var(--tz-panel-3);
  cursor: grab;
}
.plugin-queue__item.is-dragging {
  opacity: 0.45;
}
/* 上下缘各一条提示条：插到这一条之前还是之后 */
.plugin-queue__item.is-drop-before::before,
.plugin-queue__item.is-drop-after::after {
  content: '';
  position: absolute;
  left: 2px;
  right: 2px;
  height: 2px;
  border-radius: 2px;
  background: var(--tz-accent);
  pointer-events: none;
}
.plugin-queue__item.is-drop-before::before {
  top: -3px;
}
.plugin-queue__item.is-drop-after::after {
  bottom: -3px;
}
.plugin-queue__handle {
  color: var(--tz-text-3);
  font-size: 11px;
  line-height: 1;
  letter-spacing: -2px;
  flex: none;
}
.plugin-queue__text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tz-text-2);
  font-size: 12px;
}
/* 排队条目的三个操作钮:修改(中性) / 插话(品牌色,它会打断当前回答) / 取消(红)。 */
.plugin-queue__action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  color: var(--tz-text-3);
  flex: none;
}
.plugin-queue__action svg {
  width: 12px;
  height: 12px;
}
.plugin-queue__action:hover {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.plugin-queue__interject:hover {
  background: var(--tz-accent-soft);
  color: var(--tz-accent);
}
.plugin-queue__remove {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  color: var(--tz-text-3);
  font-size: 10px;
  line-height: 1;
  flex: none;
}
.plugin-queue__remove:hover {
  background: var(--tz-danger-soft);
  color: var(--tz-danger);
}
.plugin-composer__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 2px;
  flex-wrap: wrap;
}
.plugin-composer__left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
  padding-left: 4px;
}
.plugin-composer__right {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
}
.plugin-composer__model {
  width: auto;
  min-width: 170px;
  max-width: 250px;
  height: 28px;
  font-size: 12px;
}
/* 圆形发送 / 停止按钮 */
.plugin-send {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--tz-accent);
  color: #fff;
  flex: none;
  transition: filter 0.15s, opacity 0.15s;
}
.plugin-send:hover:not(:disabled) {
  filter: brightness(1.06);
}
.plugin-send:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.plugin-send--stop {
  background: var(--tz-danger);
}
/* 生成中的发送键表示「排队」：描边款,与左边实心的停止键一眼分得开 */
.plugin-send--queue {
  background: var(--tz-panel-3);
  color: var(--tz-accent);
  border: 1px solid var(--tz-accent);
}
.plugin-send svg {
  width: 17px;
  height: 17px;
}

/* 消息 */
.plugin-chat__scroll-wrap {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
}
.plugin-chat__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 22px 20px 8px;
}
/* 「回到底部」浮动按钮(出现时用 CSS 动画,移除是瞬时的,不依赖过渡状态机) */
.plugin-scroll-bottom {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  color: var(--tz-text-2);
  box-shadow: 0 4px 14px rgba(16, 44, 68, 0.14);
  z-index: 5;
  animation: plugin-scroll-bottom-in 0.16s ease-out;
}
.plugin-scroll-bottom:hover {
  color: var(--tz-accent);
  border-color: var(--tz-accent);
}
.plugin-scroll-bottom svg {
  width: 16px;
  height: 16px;
}
@keyframes plugin-scroll-bottom-in {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
}
.plugin-chat__messages {
  display: flex;
  flex-direction: column;
  gap: 22px;
  width: 100%;
  max-width: 780px;
  margin: 0 auto;
  padding-bottom: 6px;
}
.plugin-msg__padding {
  height: 2px;
}

.plugin-msg--user {
  display: flex;
  justify-content: flex-end;
}
.plugin-msg__user-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  max-width: 82%;
}
.plugin-msg__user-bubble {
  padding: 10px 14px;
  border-radius: 12px 12px 4px 12px;
  background: var(--tz-user-bubble);
  color: var(--tz-user-ink);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.7;
}

.plugin-msg--assistant {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  max-width: 100%;
}
/* 助手正文气泡:与用户气泡对称(左上角是缺口,朝向头像) */
.plugin-msg__bubble {
  max-width: 88%;
  padding: 10px 14px;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  border-radius: 4px 14px 14px 14px;
  box-shadow: 0 1px 2px rgba(16, 44, 68, 0.04);
}
/* 思考卡片嵌在气泡里时去掉自身的边框与底色,避免“框中框” */
.plugin-msg__bubble :deep(.plugin-thinking) {
  border: 0;
  background: var(--tz-panel-3);
  margin-bottom: 8px;
}
.plugin-msg__assistant-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding-left: 2px;
}
.plugin-msg__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--tz-accent-soft);
  color: var(--tz-accent);
  font-size: 10px;
  font-weight: 700;
  flex: none;
}
.plugin-msg__content {
  font-size: 14px;
  line-height: 1.85;
}
.plugin-msg__state {
  padding: 0 6px;
  border-radius: 5px;
  background: var(--tz-panel-2);
  color: var(--tz-text-3);
  font-size: 11px;
}
.plugin-msg__error {
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--tz-danger-soft);
  color: var(--tz-danger);
  white-space: pre-wrap;
  word-break: break-word;
}
.plugin-msg__typing {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--tz-text-2);
  font-size: 12px;
  padding: 3px 0;
}

/* 每行消息底部操作条:常驻占位(布局稳定),图标悬停才显现 */
.plugin-msg__foot {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 24px;
  margin-top: 2px;
  padding-left: 2px;
}
/* 用户消息:图标 + 时间靠右 */
.plugin-msg--user .plugin-msg__foot {
  justify-content: flex-end;
  gap: 8px;
  padding-left: 0;
  padding-right: 2px;
}
.plugin-msg__foot-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.plugin-msg__icon {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--tz-text-2);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s, color 0.15s, background 0.15s;
}
.plugin-msg:hover .plugin-msg__icon,
.plugin-msg:focus-within .plugin-msg__icon {
  opacity: 1;
  pointer-events: auto;
}
.plugin-msg__icon:hover {
  color: var(--tz-accent);
  background: var(--tz-panel-2);
}
.plugin-msg__icon svg {
  width: 14px;
  height: 14px;
}
.plugin-msg__time {
  color: var(--tz-text-3);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}
/* 本次发言的 token 估算 */
.plugin-msg__tokens {
  color: var(--tz-text-3);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  cursor: help;
}
/* 输出被截断的标记 */
.plugin-msg__truncated {
  padding: 0 6px;
  border-radius: 5px;
  background: #fff6e5;
  border: 1px solid #f5d9a5;
  color: #8a5a00;
  font-size: 10px;
  line-height: 1.6;
  white-space: nowrap;
  cursor: help;
}
.dark .plugin-ai-chat .plugin-msg__truncated {
  background: #3a2f1a;
  border-color: #6b552c;
  color: #f0c987;
}

/* 本条消息使用的模型(中途切换模型时,历史消息各自保留) */.plugin-msg__model {
  color: var(--tz-text-3);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: help;
}
/* 用户消息里的附件 */
.plugin-msg__files {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}
.plugin-msg__file-img {
  max-width: 180px;
  max-height: 180px;
  border-radius: 10px;
  border: 1px solid var(--tz-border);
  object-fit: cover;
}
.plugin-msg__file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 200px;
  padding: 3px 9px;
  border-radius: 8px;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  color: var(--tz-text-2);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* spinner */
.plugin-spin {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 2px solid var(--tz-border);
  border-top-color: var(--tz-accent);
  border-radius: 50%;
  animation: plugin-spin 0.8s linear infinite;
}
@keyframes plugin-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
