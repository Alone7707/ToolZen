<script setup lang="ts">
import { ref } from 'vue'
import { message } from 'ant-design-vue'
import { UploadOutlined } from '@ant-design/icons-vue'
import { ApiError, uploadSettingImage } from '../api'
import { isSettingDirty, revertLabel, settingValueNote, sourceLabel } from '../settings'
import type { SettingItem } from '../types'

/**
 * 一组配置项的编辑控件。
 *
 * 抽出来是因为使用方很多：官网、邮件、安全、系统、备份等每个设置页都由若干个配置块拼成，
 * 而每个配置块都长这样。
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
  /**
   * 紧凑模式：只渲染标签与控件。
   *
   * 隐去来源标签、环境变量名与两行提示——它们回答的是「这个值从哪来、没配会怎样」，
   * 对第一次搭这一页的人有用，但配完之后每次打开都看到一遍就成了噪音。
   * 「恢复默认」是动作不是说明，跟着覆盖状态照常出现。
   */
  compact?: boolean
}>()

const emit = defineEmits<{ revert: [item: SettingItem] }>()

const uploadingKey = ref('')
// 正在上传图片的配置键，用于只给那一行的按钮转圈。

/** 数字输入框回写：它会给出 number | string | null，统一收成字符串。 */
function setNumber(key: string, value: unknown): void {
  props.draft[key] = value === null || value === undefined ? '' : String(value)
}

/**
 * 选中图片后立刻传图床，把返回的地址写进编辑值——但**不**落库。
 *
 * 落库仍由分组上方那个「保存」按钮统一提交，与其他配置项一个节奏：
 * 传完即生效的话，误选一张图就直接换掉了线上的收款码，连反悔的机会都没有。
 * 所以这里写完 draft 之后该行会亮起「已改动」，提示语也要把这一步说出来。
 *
 * before-upload 返回 false 是 antd 里「我自己传，你别动」的写法。
 */
async function handleImage(item: SettingItem, file: File): Promise<boolean> {
  uploadingKey.value = item.key
  try {
    const uploaded = await uploadSettingImage(item.key, file)
    // 图床返回的地址。
    props.draft[item.key] = uploaded.url
    message.success(`${item.label}已上传，点「保存」后生效`)
  } catch (error) {
    message.error(error instanceof ApiError ? error.message : `${item.label}上传失败`)
  } finally {
    uploadingKey.value = ''
  }
  return false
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
        <template v-if="!props.compact">
          <a-tag :color="sourceLabel(item).color" class="source">{{ sourceLabel(item).text }}</a-tag>
          <a-tag v-if="item.secret" :color="item.configured ? 'green' : 'default'">
            {{ item.configured ? '已配置' : '未配置' }}
          </a-tag>
        </template>
        <a-tag v-else-if="item.secret" :color="item.configured ? 'green' : 'default'">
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
        <!-- 图片项：控件里存的是图床外链，不是图片本身。缩略图给的是「传对了没有」这个答案，
             光看一串 URL 是判不出来的；点缩略图开原图，收款码这种要扫的东西必须能看清。 -->
        <div v-else-if="item.type === 'image'" class="image-control">
          <a v-if="draft[item.key]" :href="draft[item.key]" target="_blank" rel="noreferrer" class="image-preview">
            <img :src="draft[item.key]" :alt="item.label" />
          </a>
          <span v-else class="image-empty">未上传</span>
          <div class="image-side">
            <div class="image-actions">
              <a-upload
                :show-upload-list="false"
                accept="image/*"
                :disabled="props.disabled"
                :before-upload="(file: File) => handleImage(item, file)"
              >
                <a-button size="small" :loading="uploadingKey === item.key" :disabled="props.disabled">
                  <UploadOutlined />
                  {{ draft[item.key] ? '重新上传' : '上传图片' }}
                </a-button>
              </a-upload>
              <a-button
                v-if="draft[item.key] && !props.disabled"
                type="link"
                size="small"
                class="revert"
                @click="draft[item.key] = ''"
              >
                清除
              </a-button>
            </div>
            <span v-if="draft[item.key]" class="image-url">{{ draft[item.key] }}</span>
          </div>
        </div>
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

      <div v-if="!props.compact || (item.dbConfigured && !props.disabled)" class="field-foot">
        <span v-if="!props.compact" class="env">{{ item.envKeys.join(' / ') }}</span>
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

      <template v-if="!props.compact">
        <p v-if="item.hint" class="hint">{{ item.hint }}</p>
        <p v-if="item.type === 'string' && !item.secret && !item.configured" class="hint">
          未配置。留空时按默认值
          <span class="mono">{{ item.fallback || '（空）' }}</span> 生效。
        </p>
      </template>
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

/* 图片项：缩略图在左、操作与地址在右。缩略图固定 76px 见方——收款码都是方的，
   给死尺寸才不会因为两张图长宽不同把两行错开。 */
.image-control {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.image-preview,
.image-empty {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 76px;
  height: 76px;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-soft);
}

.image-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.image-empty {
  font-size: 12px;
  color: var(--text-faint);
}

.image-side {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.image-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* 地址只占一行：图床 URL 动辄上百字符，铺开会把整行配置撑到出现横向滚动条。 */
.image-url {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-faint);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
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

  /* 手机端整行只有一列，地址跟着容器宽度截断即可。 */
  .image-url {
    max-width: 100%;
  }
}
</style>
