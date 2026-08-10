<script setup lang="ts">
/**
 * 手机端列表的卡片外壳，四个数据页共用。
 *
 * 插槽：title（主标题行）/ extra（右上角，通常是状态标签）/ 默认（字段区）/ actions（底部动作区）。
 *
 * 字段行的样式用 :slotted() 写在这里，而不是让四个视图各写一遍：
 * 插槽内容带的是父组件的 data-v，普通 scoped 选择器选不中它，:slotted() 正是为此存在。
 * 这样视图里只写 <div class="field"><span class="field-key">…</span>…</div> 的裸 markup，
 * 样式集中在本文件，也不必泄漏到全局。
 *
 * 卡片自己不做「失效数据压暗」：那由 a-table 的 rowClassName 加在外层 tr 上（全局 .row-disabled），
 * 桌面与手机走同一条路，这里再来一份只会两处不同步。
 */
</script>

<template>
  <article class="data-card">
    <header class="head">
      <div class="title"><slot name="title" /></div>
      <div class="extra"><slot name="extra" /></div>
    </header>

    <div class="fields"><slot /></div>

    <footer v-if="$slots.actions" class="actions"><slot name="actions" /></footer>
  </article>
</template>

<style scoped>
.data-card {
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
  transition: background-color 0.2s, border-color 0.2s;
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.title {
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
  /* 用户名、插件名可能很长，允许折行而不是撑破卡片。 */
  overflow-wrap: anywhere;
}

.extra {
  flex-shrink: 0;
  text-align: right;
}

.fields {
  margin-top: 8px;
}

.fields:empty {
  margin-top: 0;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--border);
}

/* ---------- 插槽内容的样式（父组件的 data-v，只能用 :slotted） ---------- */

/* 一行「标签 + 值」。标签定宽，多行字段的值才能左对齐成一列。 */
.fields :slotted(.field) {
  display: flex;
  gap: 8px;
  font-size: 13px;
  line-height: 1.7;
}

.fields :slotted(.field-key) {
  flex-shrink: 0;
  width: 62px;
  color: var(--text-faint);
}

.fields :slotted(.field-value) {
  min-width: 0;
  color: var(--text-dim);
  /* 详情、驳回原因这类长文本在手机上完整换行显示，不再截断挂 tooltip：触屏没有 hover。 */
  overflow-wrap: anywhere;
}

/* 说明性文字，如「为什么这个开关不能动」。触屏摸不到 tooltip，只能明写出来。 */
.actions :slotted(.hint),
.fields :slotted(.hint) {
  flex-basis: 100%;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.5;
}
</style>
