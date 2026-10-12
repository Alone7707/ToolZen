<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
import { computed, ref } from 'vue'
import { renderMarkdown } from '../core/markdown'
import { toolIcon, toolLabel, describeToolCall } from '../core/tools'

/**
 * 一次工具调用的展示卡片。
 *
 * 默认折起来：一次抓网页能回几千字，全展开会把对话冲得看不见。
 * 但标题那行必须把「调了什么、参数是什么、成没成」一次说清——用户扫一眼就知道
 * 模型为什么忽然停顿了几秒，而不是对着一个转圈的省略号猜。
 */
const props = defineProps({
  /** 调用对象：{ id, name, arguments, status, result, error }。 */
  call: { type: Object, required: true },
  /** 这一轮是否还在生成中（生成中且未完成的调用才显示转圈）。 */
  streaming: { type: Boolean, default: false }
})

const open = ref(false)

/** 参数对象；解析失败返回 null，界面上就直接显示原始文本。 */
const parsedArgs = computed(() => {
  try {
    const value = JSON.parse(String(props.call.arguments || '{}'))
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
})

/** 标题右边那行摘要。 */
const subtitle = computed(() => describeToolCall(props.call.name, parsedArgs.value))

/** 状态：进行中 / 成功 / 失败。 */
const state = computed(() => {
  if (props.call.status === 'ok') return 'ok'
  if (props.call.status === 'error') return 'error'
  return 'running'
})

const stateText = computed(() => {
  if (state.value === 'ok') return '已完成'
  if (state.value === 'error') return '失败'
  return '调用中'
})

/** 参数的多行文本（没有参数就不显示这一块）。 */
const argsText = computed(() => {
  const args = parsedArgs.value
  if (!args || !Object.keys(args).length) return ''
  return JSON.stringify(args, null, 2)
})

/** 结果的渲染：按 Markdown 走，抓回来的正文里常有列表与链接。 */
const resultHtml = computed(() => renderMarkdown(String(props.call.result || '')))

/** 结果是不是长到需要折叠。 */
const longResult = computed(() => String(props.call.result || '').length > 320)
</script>

<template>
  <div class="plugin-tool" :class="`plugin-tool--${state}`">
    <button
      type="button"
      class="plugin-tool__head"
      :aria-expanded="open"
      :title="open ? '收起调用详情' : '展开调用详情'"
      @click="open = !open"
    >
      <span class="plugin-tool__icon" aria-hidden="true">{{ toolIcon(call.name) }}</span>
      <span class="plugin-tool__name">{{ toolLabel(call.name) }}</span>
      <span v-if="subtitle" class="plugin-tool__subtitle">{{ subtitle }}</span>
      <span class="plugin-tool__state">
        <span v-if="state === 'running'" class="plugin-spin" />
        <span v-else-if="state === 'ok'" class="plugin-tool__tick" aria-hidden="true">✓</span>
        <span v-else class="plugin-tool__cross" aria-hidden="true">✕</span>
        {{ stateText }}
      </span>
      <svg
        class="plugin-tool__chevron"
        :class="{ 'is-open': open }"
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
    </button>

    <div v-show="open" class="plugin-tool__body">
      <div v-if="argsText" class="plugin-tool__block">
        <p class="plugin-tool__label">参数</p>
        <pre class="plugin-tool__args">{{ argsText }}</pre>
      </div>
      <div v-if="call.result" class="plugin-tool__block">
        <p class="plugin-tool__label">
          {{ state === 'error' ? '错误' : '返回' }}
          <span v-if="longResult" class="plugin-tool__len">{{ String(call.result).length }} 字符</span>
        </p>
        <div class="plugin-tool__result plugin-md" v-html="resultHtml" />
      </div>
      <p v-else-if="state === 'running'" class="plugin-hint plugin-tool__waiting">
        {{ streaming ? '正在执行…' : '这次调用没有留下结果' }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.plugin-tool {
  margin: 6px 0;
  border: 1px solid var(--tz-border);
  border-radius: 10px;
  background: var(--tz-panel-3);
  overflow: hidden;
}
.plugin-tool--ok {
  border-color: color-mix(in srgb, var(--tz-success) 40%, var(--tz-border));
}
.plugin-tool--error {
  border-color: color-mix(in srgb, var(--tz-danger) 45%, var(--tz-border));
  background: var(--tz-danger-soft);
}

.plugin-tool__head {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 10px;
  text-align: left;
  font-size: 12px;
  color: var(--tz-text);
}
.plugin-tool__head:hover {
  background: var(--tz-panel-2);
}
.plugin-tool__icon {
  flex: none;
  font-size: 13px;
  line-height: 1;
}
.plugin-tool__name {
  flex: none;
  font-weight: 600;
}
.plugin-tool__subtitle {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--tz-text-3);
  font-family: Consolas, 'Cascadia Code', Menlo, monospace;
  font-size: 11px;
}
.plugin-tool__state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  color: var(--tz-text-2);
  font-size: 11px;
}
.plugin-tool--ok .plugin-tool__state {
  color: var(--tz-success);
}
.plugin-tool--error .plugin-tool__state {
  color: var(--tz-danger);
}
.plugin-tool__tick,
.plugin-tool__cross {
  font-size: 11px;
  line-height: 1;
}
.plugin-tool__chevron {
  flex: none;
  width: 13px;
  height: 13px;
  color: var(--tz-text-3);
  transition: transform 0.15s;
}
.plugin-tool__chevron.is-open {
  transform: rotate(180deg);
}

.plugin-tool__body {
  padding: 0 10px 10px;
  border-top: 1px solid var(--tz-border);
}
.plugin-tool__block {
  margin-top: 9px;
}
.plugin-tool__label {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0 0 5px;
  color: var(--tz-text-3);
  font-size: 11px;
}
.plugin-tool__len {
  color: var(--tz-text-3);
  font-weight: 400;
}
.plugin-tool__args {
  margin: 0;
  padding: 7px 9px;
  border-radius: 7px;
  background: var(--tz-code-bg);
  color: var(--tz-text-2);
  font-family: Consolas, 'Cascadia Code', Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 220px;
  overflow: auto;
  /*
   * 必须显式清掉 min-height。
   *
   * 宿主 style.css 里有一条顶层 `pre { min-height: 160px }`（给配置编辑器那类多行输入用的）。
   * 插件与宿主共用同一个文档，这条也落到了这里：只有三行的参数 JSON 被硬撑到 160px 高，
   * 底下多出一大片空白（代码块那次是同一个成因）。上面只写了 max-height，没碰 min-height，
   * 所以它一直是生效的那一份。
   */
  min-height: 0;
}
.plugin-tool__result {
  max-height: 320px;
  overflow: auto;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  font-size: 12px;
  color: var(--tz-text);
}
.plugin-tool__waiting {
  margin: 9px 0 0;
}
</style>
