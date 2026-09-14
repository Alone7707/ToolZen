<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
// 上下文用量圆环:显示「已用 / 上限」的百分比进度;悬停或键盘聚焦时展示明细。
import { computed, ref } from 'vue'
import { formatTokens } from '../core/util'

defineOptions({ name: 'ContextRing' })

const props = defineProps({
  /** 已用 token(估算)。 */
  used: { type: Number, default: 0 },
  /** 上限 token(估算)。 */
  limit: { type: Number, default: 128000 },
  /** 系统提示词占用。 */
  systemTokens: { type: Number, default: 0 },
  /** 消息占用。 */
  messageTokens: { type: Number, default: 0 },
  /** 参与统计的消息条数。 */
  messageCount: { type: Number, default: 0 }
})

const SIZE = 28
const STROKE = 3
const RADIUS = (SIZE - STROKE) / 2
const CIRC = 2 * Math.PI * RADIUS

const percent = computed(() => {
  if (!props.limit) return 0
  return Math.min(100, Math.max(0, (props.used / props.limit) * 100))
})
const dashOffset = computed(() => CIRC * (1 - percent.value / 100))
const level = computed(() => {
  if (percent.value >= 85) return 'high'
  if (percent.value >= 60) return 'mid'
  return 'low'
})
const label = computed(() => `${Math.round(percent.value)}%`)
const remaining = computed(() => Math.max(0, props.limit - props.used))
const summary = computed(
  () => `≈ ${formatTokens(props.used)} / ${formatTokens(props.limit)}(${Math.round(percent.value)}%)`
)

// 明细浮层的开关:用 JS 控制(比纯 CSS :hover/:focus 更可靠)
const open = ref(false)
function showTip() {
  open.value = true
}
function hideTip() {
  open.value = false
}
</script>

<template>
  <span
    class="plugin-ring"
    :class="[`is-${level}`, { open }]"
    tabindex="0"
    :aria-label="`上下文用量 ${summary}`"
    @mouseenter="showTip"
    @mouseleave="hideTip"
    @focus="showTip"
    @blur="hideTip"
    @keydown.esc="hideTip"
  >
    <svg :width="SIZE" :height="SIZE" :viewBox="`0 0 ${SIZE} ${SIZE}`" aria-hidden="true">
      <circle
        class="plugin-ring__track"
        :cx="SIZE / 2"
        :cy="SIZE / 2"
        :r="RADIUS"
        fill="none"
        :stroke-width="STROKE"
      />
      <circle
        class="plugin-ring__value"
        :cx="SIZE / 2"
        :cy="SIZE / 2"
        :r="RADIUS"
        fill="none"
        :stroke-width="STROKE"
        stroke-linecap="round"
        :stroke-dasharray="CIRC"
        :stroke-dashoffset="dashOffset"
        :transform="`rotate(-90 ${SIZE / 2} ${SIZE / 2})`"
      />
      <text class="plugin-ring__text" :x="SIZE / 2" :y="SIZE / 2 + 3" text-anchor="middle">
        {{ label }}
      </text>
    </svg>

    <!-- 悬停/聚焦明细 -->
    <span class="plugin-ring__tip" role="tooltip">
      <span class="plugin-ring__tip-title">上下文用量{{ used > limit ? '(已超出)' : '' }}</span>
      <span class="plugin-ring__tip-row plugin-ring__tip-row--strong">{{ summary }}</span>
      <span class="plugin-ring__tip-row">系统提示词 ≈ {{ formatTokens(systemTokens) }}</span>
      <span class="plugin-ring__tip-row">
        消息 {{ messageCount }} 条 ≈ {{ formatTokens(messageTokens) }}
      </span>
      <span class="plugin-ring__tip-row">剩余 ≈ {{ formatTokens(remaining) }}</span>
      <span class="plugin-ring__tip-note">按字符启发式估算,与实际计费可能有差异</span>
    </span>
  </span>
</template>

<style scoped>
.plugin-ring {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex: none;
  color: var(--tz-text-3);
  border-radius: 50%;
  outline: none;
}
.plugin-ring:focus-visible {
  box-shadow: 0 0 0 2px var(--tz-accent-soft);
}
.plugin-ring__track {
  stroke: var(--tz-border);
}
.plugin-ring__value {
  stroke: var(--tz-accent);
  transition: stroke-dashoffset 0.25s ease, stroke 0.25s ease;
}
.plugin-ring.is-mid .plugin-ring__value {
  stroke: #f5a623;
}
.plugin-ring.is-high .plugin-ring__value {
  stroke: var(--tz-danger);
}
.plugin-ring__text {
  font-size: 9px;
  font-weight: 600;
  fill: var(--tz-text-3);
}

/* 明细浮层 */
.plugin-ring__tip {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 30;
  display: none;
  flex-direction: column;
  gap: 3px;
  min-width: 190px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  box-shadow: var(--tz-shadow);
  color: var(--tz-text-2);
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
  text-align: left;
  pointer-events: none;
}
/* 显示明细:JS 开关(悬停/聚焦/键盘)与纯 CSS :hover 双保险。
   不使用过渡动画——即时显隐,行为更确定。 */
.plugin-ring.open .plugin-ring__tip,
.plugin-ring:hover .plugin-ring__tip,
.plugin-ring:focus-within .plugin-ring__tip {
  display: flex;
}
.plugin-ring__tip-title {
  font-weight: 600;
  color: var(--tz-text);
}
.plugin-ring__tip-row {
  color: var(--tz-text-2);
}
.plugin-ring__tip-row--strong {
  color: var(--tz-text);
  font-variant-numeric: tabular-nums;
}
.plugin-ring__tip-note {
  margin-top: 2px;
  color: var(--tz-text-3);
  font-size: 11px;
}
</style>
