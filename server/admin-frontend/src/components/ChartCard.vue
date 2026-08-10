<script setup lang="ts">
import { computed } from 'vue'
import { use } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import VChart from 'vue-echarts'
import { isDark } from '../stores/theme'
import { isMobile } from '../stores/responsive'
import type { EChartsOption } from '../charts'

/**
 * 图表卡片：echarts 的唯一接入点。
 *
 * 按需注册，不 import 整个 echarts：全量包 gzip 后有 300KB 上下，而这里只用到折线图，
 * 注册清单跟着实际用到的图表类型走。新增图表类型时在下面的 use() 里补一项，
 * 漏注册的表现是「图不画但也不报错」，很难查，所以注册集中放这一处。
 *
 * 主题也集中在这里：调用方只写「数据长什么样」，坐标轴 / 网格线 / 提示框的配色
 * 由本组件按 isDark 推导后合并进去。echarts 是 canvas 渲染，CSS 变量进不去，
 * 只能把颜色算成字面量喂给 option——这与 antd-vue 4.x 是 CSS-in-JS 时的处境一样。
 */

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])

const props = defineProps<{
  /** 卡片标题。 */
  title: string
  /** 图表本身的配置：series / xAxis.data / yAxis 这些与数据相关的部分。 */
  option: EChartsOption
  /** 数据为空：显示占位文案而不是画一张空坐标系。 */
  empty?: boolean
  /** 空态文案。 */
  emptyText?: string
}>()

/** 当前主题下的图表配色。与 style.css 里的同名变量保持一致，改那边要同步改这里。 */
const palette = computed(() =>
  isDark.value
    ? { text: '#98a2b3', axis: '#272e3a', split: '#212936', accent: '#4f8cff', tooltipBg: '#1c212a' }
    : { text: '#5a6b7d', axis: '#dce7f1', split: '#ecf3f9', accent: '#2f9bf5', tooltipBg: '#ffffff' }
)

/**
 * 合并主题默认值与调用方的配置。
 *
 * 浅合并即可：调用方给的是 series / xAxis / yAxis 这几个顶层键，
 * 与这里给的 grid / tooltip / textStyle 不重叠；真重叠时以调用方为准。
 * xAxis / yAxis 的坐标轴配色需要深一层，所以单独取出来再合。
 */
const merged = computed<EChartsOption>(() => {
  const colors = palette.value
  // 当前配色。

  /** 坐标轴的通用外观。两条轴共用，避免两处各写一遍。 */
  const axisBase = {
    axisLine: { lineStyle: { color: colors.axis } },
    axisTick: { show: false },
    axisLabel: { color: colors.text, fontSize: 11 },
    splitLine: { lineStyle: { color: colors.split } }
  }

  /**
   * 合并一条坐标轴。
   *
   * axisLabel 必须再深一层：调用方常常只想改 interval 或 formatter，浅合并会把
   * 上面给的 color / fontSize 整个顶掉，表现是深色主题下刻度字变成 echarts 默认的黑色。
   */
  const mergeAxis = (override: unknown): Record<string, unknown> => {
    const { axisLabel, ...rest } = (override || {}) as Record<string, unknown>
    // 调用方的坐标轴配置。
    return { ...axisBase, ...rest, axisLabel: { ...axisBase.axisLabel, ...((axisLabel as object) || {}) } }
  }

  const { xAxis, yAxis, ...rest } = props.option as Record<string, unknown>
  // 调用方给的坐标轴配置与其余部分。

  return {
    // 透明背景：卡片自己有底色，图表再铺一层会在深色下出现色块。
    backgroundColor: 'transparent',
    color: [colors.accent],
    textStyle: { color: colors.text },
    // 手机端左右留白收窄，否则 390px 上绘图区被挤得没几个像素。
    grid: { left: isMobile.value ? 8 : 12, right: isMobile.value ? 8 : 16, top: 18, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis',
      backgroundColor: colors.tooltipBg,
      borderColor: colors.axis,
      textStyle: { color: isDark.value ? '#e6e9ef' : '#1f2d3d', fontSize: 12 }
    },
    ...(xAxis ? { xAxis: mergeAxis(xAxis) } : {}),
    ...(yAxis ? { yAxis: mergeAxis(yAxis) } : {}),
    ...rest
  } as EChartsOption
})
</script>

<template>
  <section class="chart-card">
    <header class="head">
      <h2>{{ title }}</h2>
      <div class="extra"><slot name="extra" /></div>
    </header>

    <div class="body">
      <p v-if="empty" class="empty">{{ emptyText || '暂无数据' }}</p>
      <!-- autoresize 必须开：侧边栏折叠、页签开关、手机横竖屏都会改变容器宽度，
           canvas 不会自己跟着重排。 -->
      <VChart v-else class="chart" :option="merged" autoresize />
    </div>
  </section>
</template>

<style scoped>
.chart-card {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 16px 16px 12px;
  margin-bottom: 26px;
}

.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 4px;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
}

.extra {
  color: var(--text-faint);
  font-size: 12px;
}

.chart {
  height: 240px;
}

.empty {
  height: 240px;
  margin: 0;
  display: grid;
  place-items: center;
  color: var(--text-faint);
  font-size: 13px;
}

@media (max-width: 767.98px) {
  .chart-card {
    padding: 14px 10px 10px;
    margin-bottom: 18px;
  }

  /* 手机上竖向空间紧张，图表压矮一档仍能看出趋势。 */
  .chart,
  .empty {
    height: 190px;
  }

  .head {
    padding: 0 4px;
  }
}
</style>
