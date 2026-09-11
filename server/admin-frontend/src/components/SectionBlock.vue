<script setup lang="ts">
/**
 * 页面小节：标题 + 说明 + 右侧动作 + 内容。
 *
 * 后台这一轮从「系统设置」一页拆成六七页，每一页又都由若干小节拼起来，小节的标题排版、
 * 动作按钮位置、手机端竖排这些规矩必须处处一样——所以连样式一起收在这里。
 *
 * 只管外观，不管数据：配置项的保存/撤销归 SettingGroupBlock，它把自己那块嵌进这里的默认插槽。
 */

defineProps<{
  title: string
  /** 小节说明，写「这一块改了会影响哪里」。没有说明就不占一行。 */
  description?: string
}>()
</script>

<template>
  <section class="block">
    <div class="block-head">
      <div class="block-title">
        <h2>
          {{ title }}
          <!-- 「仅创始人」这类跟标题同行的标签，由调用方塞进来。 -->
          <slot name="title-extra" />
        </h2>
        <p v-if="description" class="block-desc">{{ description }}</p>
        <slot name="description-extra" />
      </div>
      <div v-if="$slots.actions" class="block-actions">
        <slot name="actions" />
      </div>
    </div>

    <slot />
  </section>
</template>

<style scoped>
.block {
  margin-bottom: 22px;
}

.block-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.block-actions {
  display: flex;
  gap: 8px;
  flex: none;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
}

/* 标题里的标签（「仅创始人」这类）：跟标题同一行居中。默认的基线对齐会让它比标题坠下去半格。 */
.block-title h2 {
  display: flex;
  align-items: center;
  gap: 8px;
}

.block-title h2 :deep(.ant-tag) {
  /* 标签自带 8px 右外边距，跟上面的 gap 叠起来就是 16px，看着像跟标题不是一伙的。 */
  margin: 0;
  font-weight: 400;
}

.block-desc {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-dim);
}

@media (max-width: 767.98px) {
  .block {
    margin-bottom: 16px;
  }

  /* 标题与按钮竖排：并排时「保存 (3)」会把标题挤到只剩两个字。 */
  .block-head {
    flex-direction: column;
    align-items: stretch;
  }

  .block-actions :deep(.ant-btn) {
    flex: 1;
  }
}
</style>
