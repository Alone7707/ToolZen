<script setup lang="ts">
import { computed, onMounted } from 'vue'
import PageHeader from '../components/PageHeader.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import SettingsNotices from '../components/SettingsNotices.vue'
import { useSettingEditor } from '../composables/useSettingEditor'
import { hasAdminPermission } from '../session'

/**
 * 官网设置：官网上的每一句文案、每一张图，以及搜索引擎看到的那一份。
 *
 * 从「系统设置 → 配置」的「官网」分组独立出来——它原本就是那一页里最大的一组，
 * 26 项比其余所有分组加起来还多，跟 SMTP、限流挤在同一列里根本翻不到头。
 *
 * 组内再按**页面上出现的顺序**分成四节，每节各带一个保存按钮：
 * 品牌首屏 → 主视觉 → 之下各区块 → 搜索收录。分节保存之后改一句标语不必连带提交
 * 那几张还没换好的图；而四节服务端都写同一个 site 分组，鉴权口径不受影响。
 *
 * 这里的每一项都只影响官网，不影响桌面客户端与后台本身。保存后刷新官网即可生效。
 */

defineOptions({ name: 'SiteSettings' })

const editor = useSettingEditor()

/**
 * 四节各管哪些键，顺序即页面上的呈现顺序。
 *
 * 按 key 列而不是按 group 过滤：这四节服务端都是 site 分组，只能靠键名再分一次。
 * 认不出来的键会被 pickItems 跳过，所以将来给 site 组加了新项、忘了往这里补，
 * 表现是「这一项在页面上找不到」——比静默归错节好查。
 */
const SECTIONS: { key: string; title: string; description: string; keys: string[] }[] = [
  {
    key: 'brand',
    title: '品牌与首屏',
    description: '用户打开官网第一屏看到的东西：站名、主标题、两个按钮',
    keys: [
      'SITE_NAME',
      'SITE_HERO_TITLE',
      'SITE_HERO_SUBTITLE',
      'SITE_HERO_NOTE',
      'SITE_PRIMARY_CTA',
      'SITE_PRIMARY_URL',
      'SITE_SECONDARY_CTA',
      'SITE_SECONDARY_URL'
    ]
  },
  {
    key: 'hero-image',
    title: '主视觉图片',
    description: '首屏右侧的产品图。三张都能留空，留空时用官网内置的产品预览界面',
    keys: ['SITE_HERO_IMAGE', 'SITE_HERO_IMAGE_LIGHT', 'SITE_HERO_IMAGE_DARK']
  },
  {
    key: 'sections',
    title: '首页其余文案',
    description: '首屏之下的功能区、下载区与页脚；改的是文字，不改版式',
    keys: [
      'SITE_FEATURE_TITLE',
      'SITE_FEATURE_SUBTITLE',
      'SITE_DOWNLOAD_TITLE',
      'SITE_DOWNLOAD_SUBTITLE',
      'SITE_FOOTER_TEXT'
    ]
  },
  {
    key: 'seo',
    title: '搜索收录',
    description: '搜索结果里展示的标题与摘要，以及要不要让搜索引擎收录这个站',
    keys: [
      'SITE_PUBLIC_URL',
      'SITE_SEO_TITLE',
      'SITE_SEO_DESCRIPTION',
      'SITE_SEO_KEYWORDS',
      'SITE_SEO_OG_IMAGE',
      'SITE_SEO_INDEXABLE',
      'SITE_DOWNLOAD_SEO_TITLE',
      'SITE_DOWNLOAD_SEO_DESCRIPTION',
      'SITE_PLUGIN_SEO_TITLE',
      'SITE_PLUGIN_SEO_DESCRIPTION'
    ]
  }
]

/** 每一节实际拿到的配置项。够不到的键会被跳过，整节为空时这一节直接不渲染。 */
const sections = computed(() => SECTIONS
  .map((section) => ({ ...section, items: editor.pickItems(section.keys) }))
  .filter((section) => section.items.length))

const canManage = computed(() => hasAdminPermission('site.settings'))
// 是否可以修改官网配置。

onMounted(editor.load)
</script>

<template>
  <PageHeader title="官网设置" subtitle="官网上的文案、图片与搜索收录，保存后刷新官网即可生效">
    <template #actions>
      <a-button :loading="editor.loading" @click="editor.load">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="editor.forbidden" status="403" title="缺少系统查看权限">
    <template #subTitle>
      <p class="muted">当前账号没有查看系统信息的权限。</p>
    </template>
  </a-result>

  <template v-else>
    <SettingsNotices
      :info="editor.info"
      :read-only-reason="canManage ? '' : '当前账号没有修改官网配置的权限，请联系创始人在「权限管理」里授予。'"
    />
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />

    <a-spin :spinning="editor.loading">
      <template v-if="editor.info">
        <SettingGroupBlock
          v-for="section in sections"
          :key="section.key"
          :editor="editor"
          :block-key="section.key"
          :title="section.title"
          :description="section.description"
          :items="section.items"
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

.placeholder {
  height: 200px;
}
</style>
