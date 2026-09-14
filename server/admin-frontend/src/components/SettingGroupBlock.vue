<script setup lang="ts">
import { computed } from 'vue'
import SectionBlock from './SectionBlock.vue'
import SettingFields from './SettingFields.vue'
import type { SettingEditor } from '../composables/useSettingEditor'
import type { SettingItem } from '../types'

/**
 * 配置块：小节外壳 + 撤销/保存 + 一批配置项。
 *
 * 「改过哪些」收在块内自算：脏值左竖线、保存按钮上的计数、「撤销」只在有改动时出现，
 * 全都按传进来的 items 现算。调用方不必自己维护一份脏值清单——那种清单一旦和草稿不同步，
 * 按钮上会写出一个点下去什么也不会发生的数字。
 *
 * 保存的粒度是块而不是分组：官网页四个小节各存各的，但它们都写同一个 site 分组，
 * 服务端按分组鉴权，两边不冲突。
 */

const props = defineProps<{
  /** 页面持有的共享编辑态，保存、撤销、草稿都走它。 */
  editor: SettingEditor
  /** 本块的唯一标识，只用来定位保存按钮的转圈状态。 */
  blockKey: string
  title: string
  /** 小节说明，写「这一块改了会影响哪里」。 */
  description?: string
  /** 本块管理的配置项。 */
  items: SettingItem[]
  /** 当前账号有没有本页的修改权限；false 时输入框只读、按钮不出现。 */
  canManage: boolean
  /** 本块整组都仅创始人可见可改，标题旁标出来。 */
  founderOnly?: boolean
  /** 紧凑模式：透传给控件，只渲染标签与输入框。 */
  compact?: boolean
}>()

/** 本块改动过的项。 */
const dirty = computed(() => props.editor.dirtyItems(props.items))
</script>

<template>
  <SectionBlock :title="title" :description="description">
    <!-- 标出来是给创始人自己看的：这几项别人根本看不见，改动前得知道这一点。 -->
    <template v-if="founderOnly" #title-extra>
      <a-tag color="gold">仅创始人</a-tag>
    </template>

    <template #actions>
      <!-- 本块自己的动作（如邮件页的「发测试邮件」）：跟着这一块走，改完顺手验一下，不必另找入口。 -->
      <slot name="actions" />
      <a-button
        v-if="canManage && dirty.length"
        :disabled="editor.savingKey === blockKey"
        @click="editor.resetItems(items)"
      >
        撤销
      </a-button>
      <a-button
        v-if="canManage"
        type="primary"
        :loading="editor.savingKey === blockKey"
        :disabled="!dirty.length"
        @click="editor.saveItems(blockKey, items)"
      >
        保存{{ dirty.length ? ` (${dirty.length})` : '' }}
      </a-button>
    </template>

    <SettingFields
      :items="items"
      :draft="editor.draft"
      :reverting-key="editor.revertingKey"
      :disabled="!canManage"
      :compact="compact"
      @revert="editor.revert"
    />
  </SectionBlock>
</template>
