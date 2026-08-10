import type { ComposeOption } from 'echarts/core'
import type { LineSeriesOption } from 'echarts/charts'
import type { GridComponentOption, TooltipComponentOption } from 'echarts/components'

/**
 * 按需引入下的图表配置类型。
 *
 * echarts 完整的 EChartsOption 覆盖全部图表类型，在 tree-shaking 模式下用它等于
 * 放弃「写了没注册的配置会被类型挡住」这层保护——漏注册的表现是图不画也不报错，
 * 很难查。所以这里用 ComposeOption 只拼出实际注册过的那几种。
 *
 * 注册清单在 components/ChartCard.vue 的 use() 里，两处必须同步：
 * 加图表类型时先在那边 use()，再把对应的 SeriesOption 加进下面的联合。
 */
export type EChartsOption = ComposeOption<
  LineSeriesOption | GridComponentOption | TooltipComponentOption
>
