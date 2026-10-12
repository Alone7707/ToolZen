<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
/**
 * 对话区/输入框的右键菜单。
 *
 * 不用 Electron 的原生菜单：插件跑在渲染进程里，弹原生菜单要绕主进程 IPC 一圈，
 * 而这里要的动作（复制选区、粘贴、剪切、全选）在渲染层都拿得到。自绘还能直接吃
 * 插件的主题令牌，深浅色跟着插件走。
 *
 * 定位用 position: fixed，相对视口。插件的根容器只有 contain: size，它不建立
 * fixed 的包含块（只有 contain 的 layout/paint/strict/content 才会），所以不会被
 * 那个 contain 拽成相对插件定位。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({
  /** 当前是否显示。 */
  visible: { type: Boolean, default: false },
  /** 视口坐标。 */
  x: { type: Number, default: 0 },
  y: { type: Number, default: 0 },
  /** 菜单项：[{ key, label, disabled }]。 */
  items: { type: Array, default: () => [] }
})

const emit = defineEmits(['select', 'close'])

const menuEl = ref(null)

/**
 * 贴着光标摆放，但不许出界。
 *
 * 菜单尺寸要等渲染完才知道（项数不定），所以先按一个保守的估高摆，挂载后再用实测
 * 尺寸纠正一次——只估不量的话，靠屏幕底部的输入框一右键，菜单就有一半在屏幕外。
 */
const position = ref({ left: 0, top: 0 })

function place(estimate) {
  const width = (menuEl.value && menuEl.value.offsetWidth) || 168
  const height = (menuEl.value && menuEl.value.offsetHeight) || estimate
  const left = Math.max(8, Math.min(props.x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(props.y, window.innerHeight - height - 8))
  position.value = { left, top }
}

watch(
  () => [props.visible, props.x, props.y],
  () => {
    if (!props.visible) return
    // 先按项数粗估高度占位，下一帧拿到真实尺寸再摆一次。
    place(props.items.length * 32 + 12)
    requestAnimationFrame(() => place(props.items.length * 32 + 12))
  },
  { immediate: true }
)

const styleObject = computed(() => ({ left: position.value.left + 'px', top: position.value.top + 'px' }))

function choose(item) {
  if (!item || item.disabled) return
  emit('select', item.key)
}

/**
 * 点到别处就收起。
 *
 * 用捕获阶段：菜单自己的点击已经 stop 过，这里的判断是「点不在菜单里」——滚轮、别处
 * 左键、别处右键都算。右键也要收，否则在另一处右键会同时留着两个菜单。
 */
function onDocumentPointerDown(event) {
  if (!props.visible) return
  if (menuEl.value && menuEl.value.contains(event.target)) return
  emit('close')
}

function onKeydown(event) {
  if (props.visible && event.key === 'Escape') emit('close')
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onKeydown, true)
  // 窗口尺寸一变，贴边的坐标就不作数了，直接收掉比留着错位更省事。
  window.addEventListener('resize', () => emit('close'))
  window.addEventListener('blur', () => emit('close'))
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <div
    v-if="visible && items.length"
    ref="menuEl"
    class="plugin-text-menu"
    :style="styleObject"
    @contextmenu.prevent.stop
    @pointerdown.stop
  >
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="plugin-text-menu__item"
      :disabled="item.disabled"
      @click="choose(item)"
    >
      {{ item.label }}
    </button>
  </div>
</template>

<style scoped>
.plugin-text-menu {
  position: fixed;
  z-index: 60;
  display: grid;
  min-width: 132px;
  padding: 4px;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  border-radius: 8px;
  box-shadow: var(--tz-shadow);
}
.plugin-text-menu__item {
  display: flex;
  align-items: center;
  min-height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  color: var(--tz-text);
  font-size: 13px;
  text-align: left;
  background: transparent;
  cursor: pointer;
}
.plugin-text-menu__item:hover:not(:disabled) {
  background: var(--tz-panel-2);
}
.plugin-text-menu__item:disabled {
  color: var(--tz-text-3);
  cursor: default;
}
</style>
