<script setup lang="ts">
/**
 * 页头：标题 + 副标题 + 右侧动作区。
 *
 * 没有直接用 a-page-header：那个组件带返回箭头与面包屑语义，后台各页是平级的，
 * 用它反而要逐个关掉。这里只用 antd 的排版原子（a-typography-title / a-space）。
 */
defineProps<{
  title: string
  subtitle?: string
}>()
</script>

<template>
  <header class="page-head">
    <div>
      <a-typography-title :level="4" class="title">{{ title }}</a-typography-title>
      <a-typography-text v-if="subtitle" type="secondary" class="subtitle">{{ subtitle }}</a-typography-text>
    </div>
    <a-space :size="8" class="actions">
      <slot name="actions" />
    </a-space>
  </header>
</template>

<style scoped>
.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
}

.title {
  margin-bottom: 0 !important;
  font-weight: 500 !important;
}

.subtitle {
  font-size: 13px;
}

.actions {
  flex-shrink: 0;
}

@media (max-width: 767.98px) {
  /* 窄屏上标题与动作区并排会把按钮挤成两三个字换行，改成上下排。 */
  .page-head {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
    margin-bottom: 14px;
  }
}
</style>
