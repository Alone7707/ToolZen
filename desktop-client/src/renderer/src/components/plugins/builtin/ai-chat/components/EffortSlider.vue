<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
// 推理强度选择器:
//   折叠态 = 仪表盘图标 + 当前档位文字
//   点击后在按钮上方浮出气泡,气泡内拖动 / 点选档位
import { computed, onBeforeUnmount, ref, watch } from 'vue'

defineOptions({ name: 'EffortSlider' })

const props = defineProps({
  modelValue: { type: String, default: '' },
  disabled: { type: Boolean, default: false }
})
const emit = defineEmits(['update:modelValue'])

const LEVELS = [
  { value: '', label: '自动' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' }
]

const rootEl = ref(null)
const trackEl = ref(null)
const open = ref(false)
const dragging = ref(false)

const index = computed(() => {
  const i = LEVELS.findIndex((l) => l.value === props.modelValue)
  return i < 0 ? 0 : i
})
const currentLabel = computed(() => LEVELS[index.value].label)
const percent = computed(() => (index.value / (LEVELS.length - 1)) * 100)
// 仪表盘指针角度:4 档对应 -60° ~ +60°
const needleAngle = computed(() => -60 + index.value * 40)

function commit(next) {
  if (next !== props.modelValue) emit('update:modelValue', next)
}

function toggle() {
  if (props.disabled) return
  open.value = !open.value
}

function close() {
  open.value = false
  dragging.value = false
}

function onDocPointerDown(event) {
  if (rootEl.value && !rootEl.value.contains(event.target)) close()
}

function onKeydown(event) {
  if (event.key === 'Escape') {
    close()
    return
  }
  if (!open.value || props.disabled) return
  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
    event.preventDefault()
    commit(LEVELS[Math.min(LEVELS.length - 1, index.value + 1)].value)
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
    event.preventDefault()
    commit(LEVELS[Math.max(0, index.value - 1)].value)
  } else if (event.key === 'Home') {
    event.preventDefault()
    commit(LEVELS[0].value)
  } else if (event.key === 'End') {
    event.preventDefault()
    commit(LEVELS[LEVELS.length - 1].value)
  }
}

watch(open, (now) => {
  if (typeof document === 'undefined') return
  if (now) document.addEventListener('pointerdown', onDocPointerDown, true)
  else document.removeEventListener('pointerdown', onDocPointerDown, true)
})

onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', onDocPointerDown, true)
  }
})

function setByClientX(clientX) {
  const el = trackEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const ratio = rect.width ? (clientX - rect.left) / rect.width : 0
  const clamped = Math.min(1, Math.max(0, ratio))
  const next = Math.round(clamped * (LEVELS.length - 1))
  commit(LEVELS[next].value)
}

function onTrackPointerDown(event) {
  if (props.disabled) return
  dragging.value = true
  try {
    event.currentTarget.setPointerCapture(event.pointerId)
  } catch {
    /* 忽略 */
  }
  setByClientX(event.clientX)
}

function onTrackPointerMove(event) {
  if (dragging.value) setByClientX(event.clientX)
}

function onTrackPointerUp(event) {
  if (!dragging.value) return
  dragging.value = false
  try {
    event.currentTarget.releasePointerCapture(event.pointerId)
  } catch {
    /* 忽略 */
  }
  // 拖动结束即完成选择
  close()
}
</script>

<template>
  <span
    ref="rootEl"
    class="plugin-effort"
    :class="{ disabled, open }"
    @keydown="onKeydown"
  >
    <!-- 折叠态:仪表盘图标 + 当前强度 -->
    <button
      type="button"
      class="plugin-effort__trigger"
      :class="{ on: open }"
      :disabled="disabled"
      :title="`推理强度:${currentLabel}(点击选择)`"
      @click.stop="toggle"
    >
      <svg
        class="plugin-effort__gauge"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M4 18a9 9 0 1 1 16 0" />
        <g :style="{ transform: `rotate(${needleAngle}deg)`, transformOrigin: '12px 18px' }">
          <path d="M12 18l4.5-5.5" />
        </g>
        <circle cx="12" cy="18" r="1.3" fill="currentColor" stroke="none" />
      </svg>
      <span class="plugin-effort__label">{{ currentLabel }}</span>
    </button>

    <!-- 展开态:上方气泡内的拖动条 -->
    <div v-if="open" class="plugin-effort__pop" role="dialog" aria-label="选择推理强度">
      <div class="plugin-effort__pop-title">推理强度</div>
      <div
        class="plugin-effort__track"
        :class="{ dragging }"
        @pointerdown="onTrackPointerDown"
        @pointermove="onTrackPointerMove"
        @pointerup="onTrackPointerUp"
        @pointercancel="onTrackPointerUp"
      >
        <!-- 内层留出两端余量,使滑块中心与档位文字对齐 -->
        <div ref="trackEl" class="plugin-effort__inner">
          <span class="plugin-effort__rail" />
          <span class="plugin-effort__fill" :style="{ width: `${percent}%` }" />
          <span
            v-for="(level, i) in LEVELS"
            :key="level.value"
            class="plugin-effort__dot"
            :class="{ on: i <= index }"
            :style="{ left: `${(i / (LEVELS.length - 1)) * 100}%` }"
          />
          <span class="plugin-effort__thumb" :style="{ left: `${percent}%` }" />
        </div>
      </div>
      <div class="plugin-effort__scale">
        <button
          v-for="(level, i) in LEVELS"
          :key="level.value"
          type="button"
          class="plugin-effort__scale-item"
          :class="{ active: i === index }"
          :style="{ left: `${(i / (LEVELS.length - 1)) * 100}%` }"
          @click.stop="commit(level.value); close()"
        >
          {{ level.label }}
        </button>
      </div>
    </div>
  </span>
</template>

<style scoped>
.plugin-effort {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  user-select: none;
}
.plugin-effort.disabled {
  opacity: 0.5;
  pointer-events: none;
}

/* 折叠态触发按钮 */
.plugin-effort__trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid transparent;
  color: var(--tz-text-2);
  font-size: 12px;
  line-height: 1;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.plugin-effort__trigger:hover:not(:disabled) {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.plugin-effort__trigger.on {
  background: var(--tz-accent-soft);
  border-color: var(--tz-accent);
  color: var(--tz-accent);
}
.plugin-effort__gauge {
  width: 15px;
  height: 15px;
  flex: none;
}
.plugin-effort__gauge g {
  transition: transform 0.18s ease;
}
.plugin-effort__label {
  white-space: nowrap;
}

/* 上方气泡:水平居中对齐到触发按钮的正上方 */
.plugin-effort__pop {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: calc(100% + 8px);
  z-index: 40;
  width: 216px;
  padding: 12px 16px 10px;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  border-radius: 12px;
  box-shadow: var(--tz-shadow);
}
.plugin-effort__pop-title {
  margin-bottom: 10px;
  color: var(--tz-text-3);
  font-size: 11px;
}
.plugin-effort__track {
  position: relative;
  height: 20px;
  cursor: pointer;
  touch-action: none;
}
.plugin-effort__track.dragging {
  cursor: grabbing;
}
/* 两端各留 8px,保证滑块中心落在档位点上 */
.plugin-effort__inner {
  position: absolute;
  left: 8px;
  right: 8px;
  top: 0;
  bottom: 0;
}
.plugin-effort__rail,
.plugin-effort__fill {
  position: absolute;
  top: 50%;
  height: 4px;
  border-radius: 999px;
  transform: translateY(-50%);
}
.plugin-effort__rail {
  left: 0;
  right: 0;
  background: var(--tz-panel-2);
  border: 1px solid var(--tz-border);
  box-sizing: border-box;
}
.plugin-effort__fill {
  left: 0;
  background: var(--tz-accent);
  opacity: 0.85;
}
.plugin-effort__dot {
  position: absolute;
  top: 50%;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--tz-text-3);
  opacity: 0.55;
  transform: translate(-50%, -50%);
}
.plugin-effort__dot.on {
  opacity: 0;
}
.plugin-effort__thumb {
  position: absolute;
  top: 50%;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--tz-panel);
  border: 2px solid var(--tz-accent);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
  transform: translate(-50%, -50%);
  transition: left 0.15s ease;
}
.plugin-effort__track.dragging .plugin-effort__thumb {
  transition: none;
}
/* 档位文字:与轨道同样的两端余量,按百分比居中对齐 */
.plugin-effort__scale {
  position: relative;
  height: 20px;
  margin: 4px 8px 0;
}
.plugin-effort__scale-item {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  min-width: 32px;
  padding: 2px 6px;
  border-radius: 6px;
  color: var(--tz-text-3);
  font-size: 11px;
  line-height: 1.6;
  white-space: nowrap;
}
.plugin-effort__scale-item:hover {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.plugin-effort__scale-item.active {
  color: var(--tz-accent);
  font-weight: 600;
}
</style>
