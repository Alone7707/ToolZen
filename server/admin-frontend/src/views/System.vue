<script setup lang="ts">
import { computed, onMounted } from 'vue'
import PageHeader from '../components/PageHeader.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import SettingsNotices from '../components/SettingsNotices.vue'
import { useSettingEditor } from '../composables/useSettingEditor'
import { hasAdminPermission, session } from '../session'
import type { SettingItem, SettingGroup } from '../types'

/**
 * 系统设置：既不属于对外内容、也不属于安全策略的那几项基础配置。
 *
 * 这一页原本装着全站 49 项配置，官网、邮件、限流、跨域、备份、运行状态全挤在里面，
 * 最大的「官网」一组就有 26 项。按「改了会影响哪里」拆开之后，留在这里的是两口子：
 * 图床（上传能力的去处）和打赏（客户端个人中心的一个入口）。
 *
 * 两者的共同点是**都是给桌面客户端用的**：头像上传要落到图床，打赏收款码也存图床，
 * 而打赏页本身只出现在客户端个人中心。所以这一页的改动在客户端才看得见，
 * 与官网设置（只影响官网）、安全设置（只影响访问）互不重叠。
 *
 * 其余设置的位置：
 *   官网内容 → 「官网设置」　邮件与验证码 → 「邮件设置」　限流 / 跨域 / 登录验证 → 「安全设置」
 *   备份与保留策略 → 「数据备份」　运行状态与数据库 → 「运行状态」　发布仓库 → 「应用版本」
 */

defineOptions({ name: 'System' })

const editor = useSettingEditor()

/** 图床分组。 */
const imageBedItems = computed(() => editor.groupItems('imageBed'))
/** 打赏分组；非创始人拿不到这几项，整块不渲染。 */
const donationItems = computed(() => editor.groupItems('donation'))

const canManage = computed(() => hasAdminPermission('system.settings'))

/** 某一组是不是仅创始人可见可改——整组都是才算，用于在标题旁标一个提示。 */
function isFounderOnlyGroup(group: SettingGroup): boolean {
  const items: SettingItem[] = editor.groupItems(group)
  // 该组的配置项。
  return items.length > 0 && items.every((item) => item.founderOnly)
}

onMounted(editor.load)
</script>

<template>
  <PageHeader title="系统设置" subtitle="图床与打赏：改了在桌面客户端才看得见">
    <template #actions>
      <a-button :loading="editor.loading" @click="editor.load">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="editor.forbidden" status="403" title="缺少系统查看权限">
    <template #subTitle>
      <p class="muted">
        当前账号（<span class="mono">{{ session.user?.username }}</span>）没有查看系统信息的权限。
      </p>
    </template>
  </a-result>

  <template v-else>
    <SettingsNotices
      :info="editor.info"
      :read-only-reason="canManage ? '' : '当前账号没有修改系统配置的权限，请联系创始人在「权限管理」里授予。'"
    />
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />

    <a-spin :spinning="editor.loading">
      <template v-if="editor.info">
        <p class="pane-desc">
          官网文案在「官网设置」，邮件与验证码在「邮件设置」，限流、跨域与登录验证在「安全设置」，
          备份与运行状态各自成页，发布仓库在「应用版本」。
        </p>

        <SettingGroupBlock
          v-if="imageBedItems.length"
          :editor="editor"
          block-key="imageBed"
          title="图床"
          description="头像、打赏收款码和官网主视觉都上传到这里，地址与令牌要配成一对"
          :items="imageBedItems"
          :can-manage="canManage"
        />

        <SettingGroupBlock
          v-if="donationItems.length"
          :editor="editor"
          block-key="donation"
          :founder-only="isFounderOnlyGroup('donation')"
          title="打赏"
          description="客户端个人中心的打赏页：开关加两张收款码，图片存到上面那个图床"
          :items="donationItems"
          :can-manage="canManage"
        />
      </template>

      <div v-else class="placeholder"></div>
    </a-spin>
  </template>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

.pane-desc {
  margin: -4px 0 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-dim);
}

.placeholder {
  height: 200px;
}
</style>
