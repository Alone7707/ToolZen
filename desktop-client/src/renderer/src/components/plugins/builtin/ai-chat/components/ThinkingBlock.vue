<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
// 思考过程卡片:推理模型的 reasoning 内容,思考中展开、出答案后自动收起。
import { ref, watch } from 'vue'

defineOptions({ name: 'ThinkingBlock' })

const props = defineProps({
  /** 思考内容全文。 */
  text: { type: String, default: '' },
  /** 是否仍在思考(生成中且尚无正式回答)。 */
  streaming: { type: Boolean, default: false }
})

const open = ref(props.streaming)
const userToggled = ref(false)

watch(
  () => props.streaming,
  (now, before) => {
    if (userToggled.value) return
    // 开始思考时展开,开始输出正式回答时自动收起
    if (now) open.value = true
    else if (before) open.value = false
  }
)

function toggle() {
  userToggled.value = true
  open.value = !open.value
}
</script>

<template>
  <div class="plugin-thinking" :class="{ open }">
    <button type="button" class="plugin-thinking__head" @click="toggle">
      <span class="plugin-thinking__icon">💡</span>
      <span class="plugin-thinking__title">思考过程</span>
      <span class="plugin-thinking__status" :class="streaming ? 'running' : 'done'">
        {{ streaming ? '思考中…' : '已完成' }}
      </span>
      <svg
        class="plugin-thinking__chevron"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>
    <div v-if="open" class="plugin-thinking__body plugin-scroll">{{ text }}</div>
  </div>
</template>

<style scoped>
.plugin-thinking {
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  border-radius: 10px;
  overflow: hidden;
}
.plugin-thinking__head {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 8px 12px;
  text-align: left;
  color: var(--tz-text-2);
}
.plugin-thinking__head:hover {
  background: var(--tz-panel-3);
}
.plugin-thinking__icon {
  font-size: 13px;
  line-height: 1;
}
.plugin-thinking__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--tz-text);
}
.plugin-thinking__status {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
}
.plugin-thinking__status.running {
  background: var(--tz-accent-soft);
  color: var(--tz-accent);
}
.plugin-thinking__status.done {
  background: #e7f8f0;
  color: #12a670;
}
.dark .plugin-ai-chat .plugin-thinking__status.done {
  background: #12332a;
  color: #46d39b;
}
.plugin-thinking__chevron {
  width: 15px;
  height: 15px;
  margin-left: auto;
  flex: none;
  color: var(--tz-text-3);
  transition: transform 0.18s ease;
}
.plugin-thinking.open .plugin-thinking__chevron {
  transform: rotate(180deg);
}
.plugin-thinking__body {
  /* 不限高度:思考过程完整展开,由外层对话区域滚动 */
  padding: 8px 12px 12px;
  border-top: 1px solid var(--tz-border);
  color: var(--tz-text-2);
  font-size: 13px;
  line-height: 1.8;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
