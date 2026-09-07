<script setup lang="ts">
/**
 * 后台登录用的滑块拼图验证码，摆在登录弹窗里。
 *
 * 答案不在前端。服务端出题时只下发挖了缺口的底图、抠出来的拼图块，以及拼图块的纵坐标；
 * 缺口的横坐标是答案，留在服务端。这个组件做三件事：把两张图摆到该在的位置、
 * 把拖动过程（落点、耗时、采样点数）报上去判题、把换来的一次性通行票交给登录页。
 *
 * 所以它是能被绕过的——脚本可以不碰界面直接 POST 判题接口。挡它的全在服务端那几条：
 * 一题只判一次、判错就得重新出题、最短拖动时长与最低采样点数、通行票用后即焚。
 * 前端这层只负责让真人顺手过，不承担安全职责，不必在这里加"反调试"之类的东西。
 *
 * 第一道题由父级传进来，不是自己去取的。登录页点「登录」时本来就要打一次出题接口
 * 探开关（关掉了就直接登录，不弹这个窗），那一次的响应正好是一道题，再取一次纯属浪费——
 * 出题走 AUTH_RATE_LIMIT_MAX 那条限流，真人每多耗一次额度，撞库的人就少挨一次。
 * 判错之后的换题仍由组件自己做，那是它的分内事。
 *
 * 坐标要换算一次。底图是 300×150 的固定像素图，容器宽度却随弹窗走，所以界面上量到的
 * 位移得除以 scale 才是服务端认的底图像素坐标。两边差一点点没关系，判题带容差
 * （LOGIN_CAPTCHA_TOLERANCE，默认 6px）。
 */
import { ReloadOutlined } from '@ant-design/icons-vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { fetchLoginCaptcha, verifyLoginCaptcha } from '../api'
import type { LoginCaptcha } from '../types'

const props = defineProps<{
  /** 父级取来的第一道题。判错后组件自己换，换来的不再回传。 */
  challenge: LoginCaptcha
  /** 父级正在拿票登录。此时禁拖，滑轨改显示「登录中…」。 */
  submitting?: boolean
}>()

const emit = defineEmits<{
  /** 判题通过，带上一次性通行票。父级拿它立刻登录。 */
  (event: 'pass', token: string): void
  /**
   * 换题时发现验证码已经被关掉了。
   *
   * 只有一种触发路径：管理员正好在这个窗开着的时候关了开关。不处理的话用户会对着
   * 一个永远换不出题的空窗干等，所以让父级收掉这个窗，退回纯账号密码重来一次。
   */
  (event: 'unavailable'): void
}>()

/** 滑块把手宽度（px）。与 CSS 里的 .handle 保持一致，脚本要拿它算行程。 */
const HANDLE_WIDTH = 42

/** 键盘操作时一次方向键走多少显示像素。按住 Shift 走十倍。 */
const KEY_STEP = 2

const rootRef = ref<HTMLElement | null>(null)
// 组件根节点，尺寸观察挂在它上面。
const stageRef = ref<HTMLElement | null>(null)
// 图片舞台。
const trackRef = ref<HTMLElement | null>(null)
// 滑轨。

const current = ref<LoginCaptcha | null>(props.challenge)
// 当前题面。初值是父级给的那道，之后由 refresh 换。
const loading = ref(false)
// 正在取题。
const verifying = ref(false)
// 正在判题。
const status = ref<'idle' | 'ok' | 'fail'>('idle')
// 判题结果，决定滑轨配色。
const tip = ref('')
// 提示语。失败原因一律用服务端给的原话，前端不另编一套。
const expired = ref(false)
// 题面是否已超时。超时后禁拖，必须换一张。
const dragging = ref(false)
// 是否正在拖动。
const offset = ref(0)
// 把手相对滑轨左端的位移（显示像素）。
const stageWidth = ref(0)
// 舞台实际宽度（显示像素），用于与底图像素互换。
const trackWidth = ref(0)
// 滑轨内宽（显示像素）。与舞台宽通常相等，但边框、圆角一改就会差几像素，各自量。

let startPointerX = 0
// 按下时的指针横坐标。
let startOffset = 0
// 按下时的把手位移。
let startAt = 0
// 本次拖动的起始时刻。
let movePoints = 0
// 本次拖动的采样点数。服务端要求不少于 3 个，挡直接 POST 的脚本。
let expireTimer: ReturnType<typeof setTimeout> | null = null
// 题面超时定时器。
let observer: ResizeObserver | null = null
// 尺寸观察器。

/** 底图像素 → 显示像素的缩放比。 */
const scale = computed(() => {
  const width = current.value?.width || 0
  return width > 0 && stageWidth.value > 0 ? stageWidth.value / width : 1
})

/** 拼图块在界面上的边长。 */
const pieceDisplaySize = computed(() => (current.value?.pieceSize || 0) * scale.value)

/** 把手可走的距离。 */
const handleTravel = computed(() => Math.max(0, trackWidth.value - HANDLE_WIDTH))

/** 拼图块可走的距离（显示像素）。 */
const pieceTravel = computed(() => Math.max(0, stageWidth.value - pieceDisplaySize.value))

/**
 * 拖动进度，0 到 1。
 *
 * 把手比拼图块窄，两者行程不等长，所以不是一比一位移而是按比例映射：
 * 把手推到底，拼图块也正好到底图右边缘。用户看的是拼图块，不会觉得别扭。
 */
const progress = computed(() => (handleTravel.value > 0 ? offset.value / handleTravel.value : 0))

/** 拼图块的定位样式。纵坐标由服务端给定，横向才是那唯一的自由度。 */
const pieceStyle = computed(() => ({
  width: pieceDisplaySize.value + 'px',
  height: pieceDisplaySize.value + 'px',
  transform: 'translate3d(' + progress.value * pieceTravel.value + 'px, ' + (current.value?.pieceY || 0) * scale.value + 'px, 0)'
}))

/** 能不能拖：题在、没超时、没在判题、还没通过、父级也没在登录。 */
const canDrag = computed(
  () => Boolean(current.value?.id) && !expired.value && !verifying.value && !props.submitting && status.value !== 'ok'
)

/** 滑轨上的居中文案。只在没动过的时候显示，拖起来就让位给拼图。 */
const trackLabel = computed(() => {
  if (props.submitting) return '登录中…'
  if (status.value === 'ok') return '验证通过'
  if (verifying.value) return '校验中…'
  if (expired.value) return '验证已超时，请换一张'
  if (dragging.value || offset.value > 0) return ''
  return '按住滑块拖动完成拼图'
})

/** 量一遍舞台与滑轨的宽度。 */
function measure(): void {
  stageWidth.value = stageRef.value?.clientWidth || 0
  trackWidth.value = trackRef.value?.clientWidth || 0
}

/** 把拖动状态归零。 */
function resetDrag(): void {
  offset.value = 0
  dragging.value = false
  movePoints = 0
  status.value = 'idle'
}

/** 起一个题面超时定时器。超时的是题面，不是已经交出去的票。 */
function armExpiry(seconds?: number): void {
  if (expireTimer) clearTimeout(expireTimer)
  expireTimer = null
  if (!seconds) return
  expireTimer = setTimeout(() => {
    // 通过之后就别再打扰了：票已经在父级手里。
    if (status.value === 'ok') return
    expired.value = true
    tip.value = '验证已超时，请换一张重新拖动'
  }, seconds * 1000)
}

/** 取一道新题。判错之后必须换——一道题服务端只判一次，那张已经没了。 */
async function refresh(): Promise<void> {
  if (loading.value || props.submitting) return
  loading.value = true
  tip.value = ''
  expired.value = false
  if (expireTimer) {
    clearTimeout(expireTimer)
    expireTimer = null
  }
  resetDrag()

  try {
    const next = await fetchLoginCaptcha()
    // 服务端下发的题面，或者一句"没开"。
    if (!next.enabled) {
      current.value = null
      emit('unavailable')
      return
    }
    current.value = next
    armExpiry(next.expiresIn)
    await nextTick()
    measure()
  } catch (caught) {
    current.value = null
    tip.value = caught instanceof Error ? caught.message : '验证码加载失败'
    status.value = 'fail'
  } finally {
    loading.value = false
  }
}

/** 把落点报上去判题。通过就把票交给父级，不通过就换一张。 */
async function verify(duration: number): Promise<void> {
  const challenge = current.value
  // 当前题面。
  if (!challenge?.id || !challenge.width || !challenge.pieceSize) return

  verifying.value = true
  try {
    // 服务端认的是底图像素坐标，这里把进度折算回去。
    const x = Math.round(progress.value * (challenge.width - challenge.pieceSize) * 100) / 100
    const ticket = await verifyLoginCaptcha({ id: challenge.id, x, duration: Math.round(duration), points: movePoints })
    // 一次性通行票。
    status.value = 'ok'
    tip.value = ''
    if (expireTimer) {
      clearTimeout(expireTimer)
      expireTimer = null
    }
    emit('pass', ticket.token)
  } catch (caught) {
    status.value = 'fail'
    tip.value = caught instanceof Error ? caught.message : '验证未通过，请重新拖动'
    // 停一下再换，让人看清哪儿没对上。
    setTimeout(() => {
      if (status.value === 'fail') void refresh()
    }, 700)
  } finally {
    verifying.value = false
  }
}

/** 按下把手：记起点，并把后续指针事件捕获到把手上。 */
function onPointerDown(event: PointerEvent): void {
  if (!canDrag.value) return
  dragging.value = true
  status.value = 'idle'
  tip.value = ''
  startPointerX = event.clientX
  startOffset = offset.value
  startAt = performance.now()
  movePoints = 0
  // 弹窗有开场动画，挂载那一刻量到的宽度可能还不是最终值。按下这一刻必然已经稳了。
  measure()
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

/** 拖动中：更新位移并累计采样点数。 */
function onPointerMove(event: PointerEvent): void {
  if (!dragging.value) return
  movePoints += 1
  offset.value = Math.min(handleTravel.value, Math.max(0, startOffset + (event.clientX - startPointerX)))
}

/** 松手：没动过就静默复位，动过了就判题。 */
function onPointerUp(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  const element = event.currentTarget as HTMLElement
  if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId)

  if (offset.value <= 0) {
    movePoints = 0
    return
  }
  void verify(performance.now() - startAt)
}

/**
 * 键盘操作：方向键挪，回车提交。
 *
 * 不是可选项——整个登录表单都能只用键盘走完，验证码这一步没道理必须有指针设备。
 * 每次按键算一个采样点，攒够三次、跨过最短时长就满足服务端那两条门槛。
 */
function onKeyDown(event: KeyboardEvent): void {
  if (!canDrag.value) return

  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (offset.value > 0 && movePoints > 0) void verify(performance.now() - startAt)
    return
  }

  const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
  // 本次移动方向。
  const jump = event.key === 'Home' ? -handleTravel.value : event.key === 'End' ? handleTravel.value : 0
  // Home / End 直接到头。
  if (!step && !jump) return

  event.preventDefault()
  if (!movePoints) {
    startAt = performance.now()
    status.value = 'idle'
    tip.value = ''
    measure()
  }
  movePoints += 1
  const delta = jump || step * KEY_STEP * (event.shiftKey ? 10 : 1)
  // 本次位移。
  offset.value = Math.min(handleTravel.value, Math.max(0, offset.value + delta))
}

onMounted(async () => {
  armExpiry(props.challenge.expiresIn)
  await nextTick()
  measure()
  // 弹窗展开是有动画的，最终宽度要等动画跑完。observer 兜住这一段。
  if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
    observer = new ResizeObserver(measure)
    observer.observe(rootRef.value)
  }
})

onBeforeUnmount(() => {
  if (expireTimer) clearTimeout(expireTimer)
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div ref="rootRef" class="captcha">
    <div ref="stageRef" class="stage" :class="{ solved: status === 'ok' }">
      <img v-if="current?.background" class="bg" :src="current.background" alt="拼图验证底图" draggable="false" />
      <img v-if="current?.piece" class="piece" :src="current.piece" alt="" :style="pieceStyle" draggable="false" />

      <div v-if="loading" class="veil"><a-spin size="small" /></div>

      <button class="refresh" type="button" title="换一张" :disabled="loading || verifying || submitting" @click="refresh">
        <ReloadOutlined />
      </button>

      <p v-if="tip" class="tip" :class="status">{{ tip }}</p>
    </div>

    <div ref="trackRef" class="track" :class="status">
      <div class="fill" :style="{ width: offset + HANDLE_WIDTH + 'px' }" />
      <span v-if="trackLabel" class="label">{{ trackLabel }}</span>
      <div
        class="handle"
        :class="{ active: dragging }"
        role="slider"
        tabindex="0"
        aria-label="拖动滑块完成拼图验证"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="Math.round(progress * 100)"
        :style="{ transform: 'translateX(' + offset + 'px)' }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @keydown="onKeyDown"
      >
        <span class="grip" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.captcha {
  /* 拖动时别把周围的文字一起选中。 */
  user-select: none;
  -webkit-user-select: none;
}

.stage {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
  /* 底图 300×150，先按比例占位，图片到位前不跳版。 */
  aspect-ratio: 2 / 1;
  transition: border-color 0.2s;
}

.stage.solved {
  border-color: var(--success);
}

.bg {
  display: block;
  width: 100%;
  height: 100%;
}

.piece {
  position: absolute;
  top: 0;
  left: 0;
  /* 拖动中不要过渡，否则跟手感全无；复位时的回弹靠 CSS 也不划算，索性都不加。 */
  will-change: transform;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.35));
}

.veil {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: var(--bg-soft);
}

.refresh {
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.42);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.2s;
}

.refresh:hover:not(:disabled) {
  background: rgba(0, 0, 0, 0.62);
}

.refresh:disabled {
  cursor: default;
  opacity: 0.5;
}

/* 提示语压在图上，不额外占一行——弹窗本来就窄，多一行说明会把滑轨顶下去。 */
.tip {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  margin: 0;
  padding: 4px 8px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 12px;
  line-height: 1.5;
  text-align: center;
}

.tip.fail {
  background: rgba(240, 74, 82, 0.86);
}

.track {
  position: relative;
  height: 38px;
  margin-top: 8px;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background: var(--bg);
  box-shadow: inset 0 0 0 1px var(--border);
}

.fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  background: var(--accent-soft);
}

.track.ok .fill {
  background: rgba(34, 192, 125, 0.18);
}

.track.fail .fill {
  background: rgba(240, 74, 82, 0.16);
}

.label {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--text-faint);
  font-size: 12px;
  pointer-events: none;
}

.track.ok .label {
  color: var(--success);
}

.handle {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  display: grid;
  place-items: center;
  /* 与脚本里的 HANDLE_WIDTH 对齐，改一处就得改两处。 */
  width: 42px;
  border-radius: var(--radius-sm);
  background: var(--bg-soft);
  box-shadow: var(--shadow), inset 0 0 0 1px var(--border);
  cursor: grab;
  /* 触屏上拖动把手时不要顺带滚页面。 */
  touch-action: none;
}

.handle.active {
  cursor: grabbing;
}

.handle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.track.ok .handle {
  box-shadow: var(--shadow), inset 0 0 0 1px var(--success);
}

.track.fail .handle {
  box-shadow: var(--shadow), inset 0 0 0 1px var(--danger);
}

/* 把手上的三道竖纹，暗示"这里可以抓"。 */
.grip {
  width: 12px;
  height: 13px;
  background-image: linear-gradient(to right, var(--text-faint) 0 2px, transparent 2px 5px);
  background-size: 5px 100%;
  background-repeat: repeat-x;
  pointer-events: none;
}
</style>
