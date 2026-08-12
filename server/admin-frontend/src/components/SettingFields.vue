<script setup lang="ts">
import { isSettingDirty, revertLabel, settingValueNote, sourceLabel } from '../settings'
import type { SettingItem } from '../types'

/**
 * 一组配置项的编辑控件。
 *
 * 抽出来是因为有两个使用方：「配置」页签下的四个分组，以及「数据备份」页签里的运维维护组。
 * 后者必须挨着备份列表放——改了周期与保留份数，影响的正是上面那批文件。
 *
 * draft 是父组件的 reactive 记录，这里直接写它的键。这是刻意的：配置项的值本来就归父组件管
 * （保存、撤销、脏值计数都在那边），改成 emit 回传等于把一个 key→value 的写操作
 * 拆成一趟往返，中间还要在父组件里再写一遍分派逻辑。
 */

const props = defineProps<{
  items: SettingItem[]
  draft: Record<string, string>
  /** 正在恢复的配置键，用于只给那一行的链接转圈。 */
  revertingKey: string
  /** 只读模式：保留当前值与来源，但禁止修改和恢复。 */
  disabled?: boolean
}>()

const emit = defineEmits<{ revert: [item: SettingItem] }>()

/** 数字输入框回写：它会给出 number | string | null，统一收成字符串。 */
function setNumber(key: string, value: unknown): void {
  props.draft[key] = value === null || value === undefined ? '' : String(value)
}
</script>

<template>
  <div class="fields">
    <div
      v-for="item in items"
      :key="item.key"
      class="field"
      :class="{ dirty: isSettingDirty(item, draft) }"
    >
      <div class="field-head">
        <span class="field-label">{{ item.label }}</span>
        <a-tag :color="sourceLabel(item).color" class="source">{{ sourceLabel(item).text }}</a-tag>
        <a-tag v-if="item.secret" :color="item.configured ? 'green' : 'default'">
          {{ item.configured ? '已配置' : '未配置' }}
        </a-tag>
      </div>

      <div class="field-control">
        <a-switch
          v-if="item.type === 'boolean'"
          :checked="draft[item.key] === 'true'"
          :disabled="props.disabled"
          @change="(checked: unknown) => (draft[item.key] = checked ? 'true' : 'false')"
        />
        <a-input-number
          v-else-if="item.type === 'number'"
          :value="draft[item.key] === '' ? null : Number(draft[item.key])"
          :min="item.min ?? undefined"
          :max="item.max ?? undefined"
          :step="1"
          :disabled="props.disabled"
          class="control"
          @update:value="(value: unknown) => setNumber(item.key, value)"
        />
        <a-select
          v-else-if="item.type === 'select'"
          v-model:value="draft[item.key]"
          :options="item.options || []"
          :disabled="props.disabled"
          class="control"
        />
        <a-textarea
          v-else-if="item.type === 'list'"
          v-model:value="draft[item.key]"
          :placeholder="item.placeholder"
          :auto-size="{ minRows: 2, maxRows: 4 }"
          :disabled="props.disabled"
          class="control"
        />
        <!-- 密钥项用密码框，且 placeholder 明说留空等于不改：输入框天生是空的，
             不写清楚会让人以为「空着保存就是清掉了」。 -->
        <a-input-password
          v-else-if="item.secret"
          v-model:value="draft[item.key]"
          :placeholder="item.configured ? '留空表示不修改' : (item.placeholder || '尚未配置')"
          autocomplete="new-password"
          :disabled="props.disabled"
          class="control"
        />
        <a-input v-else v-model:value="draft[item.key]" :placeholder="item.placeholder" :disabled="props.disabled" class="control" />

        <span v-if="settingValueNote(item, draft)" class="note">{{ settingValueNote(item, draft) }}</span>
      </div>

      <div class="field-foot">
        <span class="env">{{ item.envKeys.join(' / ') }}</span>
        <a-button
          v-if="item.dbConfigured && !props.disabled"
          type="link"
          size="small"
          :loading="revertingKey === item.key"
          class="revert"
          @click="emit('revert', item)"
        >
          {{ revertLabel(item) }}
        </a-button>
      </div>

      <p v-if="item.hint" class="hint">{{ item.hint }}</p>
      <p v-if="item.type === 'string' && !item.secret && !item.configured" class="hint">
        未配置。留空时按默认值
        <span class="mono">{{ item.fallback || '（空）' }}</span> 生效。
      </p>
    </div>
  </div>
</template>

<style scoped>
/* 配置项之间靠分隔线分组，比卡片轻，也不会让一页里出现两种容器语言。 */
.fields {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

.field {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}

.field:last-child {
  border-bottom: none;
}

/* 改动过的项左侧加一条竖线：一组里改了哪几项，扫一眼就知道，不必逐个回忆。 */
.field.dirty {
  box-shadow: inset 2px 0 0 var(--accent);
}

.field-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

.field-label {
  font-size: 13px;
}

.field-control {
  display: flex;
  align-items: center;
  gap: 10px;
}

.control {
  width: 100%;
  max-width: 420px;
}

.note {
  font-size: 12px;
  color: var(--text-dim);
  white-space: nowrap;
}

.field-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}

/* 链接按钮自带内边距，跟在环境变量名后面会突出一块，抹掉左右内边距对齐。 */
.revert {
  padding: 0;
  height: auto;
}

/**
 * 环境变量名与补充说明都独占一行：这两类是「怎么改」和「为什么要在意」的注解，
 * 跟在值后面同行会把描述格撑宽。手机端已经是单列，更不能横着排。
 */
.env,
.hint {
  display: block;
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
}

.field-foot .env {
  margin: 0;
}

.env {
  color: var(--text-faint);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.hint {
  color: var(--text-dim);
}

@media (max-width: 767.98px) {
  .field {
    padding: 12px;
  }

  /**
   * 数值注解换行到控件下方，否则 nowrap 的注解会把输入框压到只剩一半宽。
   *
   * 对齐用 flex-start 而不是 stretch：输入类控件靠自己的 width:100% 撑满，
   * 而「关闭限流」那个开关没有宽度，stretch 会把它拉成一条横贯全屏的滑轨。
   */
  .field-control {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }

  .control {
    max-width: none;
  }
}
</style>
