<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import ChartCard from '../components/ChartCard.vue'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import PluginIcon from '../components/PluginIcon.vue'
import { ApiError, fetchDashboard } from '../api'
import { STATUS_LABELS, formatTime } from '../format'
import { hasAdminPermission, session } from '../session'
import { isMobile } from '../stores/responsive'
import type { EChartsOption } from '../charts'
import type { DashboardData, PluginStatus } from '../types'

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'Dashboard' })

const router = useRouter()
// 路由实例。

const dashboard = ref<DashboardData | null>(null)
// 服务端返回的概览聚合数据。
const loading = ref(false)
// 加载中标记。
const error = ref('')
// 错误提示。
const forbidden = ref(false)
// 是否因权限不足而加载失败：这时要给出「怎么拿到权限」的说明，而不是干巴巴报错。

const stats = computed(() => dashboard.value?.stats || {
  users: 0,
  admins: 0,
  developers: 0,
  pending: 0,
  published: 0,
  pendingFeedback: 0
})
// 概览数字。

const pendingQueue = computed(() => dashboard.value?.pendingQueue || [])
// 服务端按提交时间整理的待审队列。

/** 待审队列表格列。 */
const QUEUE_DESKTOP_COLUMNS = [
  { title: '插件', key: 'plugin', dataIndex: 'name' },
  { title: '版本', key: 'version', dataIndex: 'version', width: 90 },
  { title: '作者', key: 'author', dataIndex: 'author', width: 120 },
  { title: '状态', key: 'status', dataIndex: 'status', width: 100 },
  { title: '提交时间', key: 'updatedAt', dataIndex: 'updatedAt', width: 150 }
]

/** 手机端只留一列，单元格里渲染一整张卡片。 */
const QUEUE_MOBILE_COLUMNS = [{ title: '', key: 'card' }]

const queueColumns = computed(() => (isMobile.value ? QUEUE_MOBILE_COLUMNS : QUEUE_DESKTOP_COLUMNS))

const userTrend = computed(() => dashboard.value?.userTrend || { days: [], values: [], undated: 0, total: 0 })
// 服务端聚合的近 30 天新增用户趋势。

/** 趋势图配置。主题配色、grid、tooltip 由 ChartCard 合并进来，这里只写与数据相关的部分。 */
const trendOption = computed<EChartsOption>(() => ({
  xAxis: {
    type: 'category',
    // 只显示 MM-DD：30 个刻度带上年份在窄屏上必然重叠。
    data: userTrend.value.days.map((key) => key.slice(5)),
    // 折线从坐标轴原点起画，面积图不留左右空隙才好看。
    boundaryGap: false,
    // 30 天全标会糊成一片：桌面每 4 天一个刻度，手机每 7 天（正好一周一档）。
    axisLabel: { interval: isMobile.value ? 6 : 3 }
  },
  yAxis: {
    type: 'value',
    // 人数是整数，不加这条 echarts 会在数值小的时候标出 0.5 这种刻度。
    minInterval: 1
  },
  series: [
    {
      name: '新增用户',
      type: 'line',
      data: userTrend.value.values,
      smooth: true,
      showSymbol: false,
      areaStyle: { opacity: 0.14 },
      lineStyle: { width: 2 }
    }
  ]
}))

const topDownloads = computed(() => dashboard.value?.topDownloads || [])
// 服务端聚合的已发布插件下载量前十。

/** 榜首的下载量，用来算进度条的相对长度。 */
const topDownloadMax = computed(() => topDownloads.value[0]?.downloadCount || 0)

/** 概览卡片。带 to 的可点击进对应页面，其余只是数字展示。 */
const cards = computed(() => [
  {
    key: 'pending',
    label: '待审核插件',
    value: stats.value.pending,
    to: hasAdminPermission('plugins.view') ? '/admin/plugins' : undefined,
    highlight: stats.value.pending > 0
  },
  {
    key: 'pendingFeedback',
    label: '待处理反馈',
    value: stats.value.pendingFeedback,
    to: hasAdminPermission('feedback.view') ? '/admin/feedback' : undefined,
    highlight: stats.value.pendingFeedback > 0
  },
  { key: 'published', label: '已发布插件', value: stats.value.published },
  { key: 'users', label: '用户总数', value: stats.value.users, to: hasAdminPermission('users.view') ? '/admin/users' : undefined },
  { key: 'admins', label: '管理员 / 插件开发者', value: `${stats.value.admins} / ${stats.value.developers}` }
])

/** 拉取概览数据。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  forbidden.value = false
  try {
    dashboard.value = await fetchDashboard()
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 403) {
      forbidden.value = true
    } else {
      error.value = caught instanceof Error ? caught.message : '加载概览失败'
    }
  } finally {
    loading.value = false
  }
}

/** 点卡片跳转；没有 to 的卡片只当展示。 */
function openCard(to?: string): void {
  if (to) router.push(to)
}

onMounted(load)
</script>

<template>
  <PageHeader title="概览" :subtitle="`欢迎回来，${session.user?.nickname || session.user?.username || ''}`">
    <template #actions>
      <a-button :loading="loading" @click="load">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="forbidden" status="403" title="缺少概览权限">
    <template #subTitle>
      <p class="muted">
        当前账号（<span class="mono">{{ session.user?.username }}</span>）没有查看后台概览的权限。
      </p>
    </template>
  </a-result>

  <template v-else>
    <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

    <div class="cards">
      <a-card
        v-for="card in cards"
        :key="card.key"
        class="stat-card"
        :class="{ highlight: card.highlight, clickable: card.to }"
        :bordered="true"
        hoverable
        @click="openCard(card.to)"
      >
        <div class="label">{{ card.label }}</div>
        <div class="value">{{ card.value }}</div>
      </a-card>
    </div>

    <ChartCard
      title="近 30 天新增用户"
      :option="trendOption"
      :empty="!loading && userTrend.total === 0"
      empty-text="近 30 天没有新用户注册"
    >
      <template #extra>
        <span>共 {{ userTrend.total }} 人</span>
        <!-- 老库里的用户没有 created_at（该列是后加的，upsert 也不回填），
             它们不在曲线里。有这类数据时说明白，免得拿图上的合计去对「用户总数」对不上。 -->
        <span v-if="userTrend.undated"> · {{ userTrend.undated }} 人无注册时间</span>
      </template>
    </ChartCard>

    <section class="queue">
      <header class="queue-head">
        <h2>下载量排行</h2>
        <a v-if="hasAdminPermission('plugins.view')" class="more" @click="router.push('/admin/plugins')">插件管理 →</a>
      </header>

      <!-- 只列已发布的前十。条形长度按榜首归一，看的是相对差距而不是绝对值。 -->
      <div v-if="topDownloads.length" class="rank">
        <div v-for="(item, index) in topDownloads" :key="item.code" class="rank-row">
          <span class="rank-no" :class="{ top: index < 3 }">{{ index + 1 }}</span>
          <div class="rank-main">
            <div class="rank-name">
              <PluginIcon :icon="item.icon" /> {{ item.name }}
              <a-tag v-if="item.featured" color="purple" class="rank-tag">推荐</a-tag>
              <a-tag v-else-if="item.official" color="blue" class="rank-tag">官方</a-tag>
            </div>
            <div class="rank-bar">
              <div
                class="rank-fill"
                :style="{ width: `${Math.max(2, ((item.downloadCount || 0) / topDownloadMax) * 100)}%` }"
              />
            </div>
          </div>
          <span class="rank-count">{{ item.downloadCount }}</span>
        </div>
      </div>
      <a-empty v-else-if="!loading" description="还没有插件被下载过" />
    </section>

    <section class="queue">
      <header class="queue-head">
        <h2>待审队列</h2>
        <a v-if="hasAdminPermission('plugins.view')" class="more" @click="router.push('/admin/plugins')">前往审核 →</a>
      </header>

      <a-table
        :columns="queueColumns"
        :data-source="pendingQueue"
        :loading="loading"
        :pagination="false"
        row-key="code"
        size="middle"
        :show-header="!isMobile"
        :scroll="isMobile ? undefined : { x: 'max-content' }"
        :class="{ 'card-table': isMobile }"
      >
        <template #emptyText>
          <span class="empty">没有待审核的插件</span>
        </template>

        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'card'">
            <DataCard>
              <template #title>
                <div><PluginIcon :icon="record.icon" /> {{ record.name }}</div>
                <div class="mono muted small card-code">{{ record.code }}</div>
              </template>
              <template #extra>
                <a-tag :color="record.status === 'submitted' ? 'gold' : 'blue'" class="card-status">
                  {{ STATUS_LABELS[record.status as PluginStatus] }}
                </a-tag>
              </template>

              <div class="field">
                <span class="field-key">版本</span>
                <span class="field-value mono">{{ record.version }}</span>
              </div>
              <div class="field">
                <span class="field-key">作者</span>
                <span class="field-value">{{ record.author || '—' }}</span>
              </div>
              <div class="field">
                <span class="field-key">提交于</span>
                <span class="field-value">{{ formatTime(record.updatedAt) }}</span>
              </div>
            </DataCard>
          </template>

          <template v-else-if="column.key === 'plugin'">
            <div><PluginIcon :icon="record.icon" /> {{ record.name }}</div>
            <div class="mono muted small">{{ record.code }}</div>
          </template>

          <template v-else-if="column.key === 'version'">
            <span class="mono">{{ record.version }}</span>
          </template>

          <template v-else-if="column.key === 'author'">{{ record.author || '—' }}</template>

          <template v-else-if="column.key === 'status'">
            <a-tag :color="record.status === 'submitted' ? 'gold' : 'blue'">
              {{ STATUS_LABELS[record.status as PluginStatus] }}
            </a-tag>
          </template>

          <template v-else-if="column.key === 'updatedAt'">
            <span class="muted">{{ formatTime(record.updatedAt) }}</span>
          </template>
        </template>
      </a-table>
    </section>
  </template>
</template>

<style scoped>
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(178px, 1fr));
  gap: 12px;
  margin-bottom: 26px;
}

.stat-card {
  cursor: default;
}

.stat-card.clickable {
  cursor: pointer;
}

.stat-card.highlight {
  border-color: var(--warning);
}

.label {
  color: var(--text-dim);
  font-size: 13px;
  margin-bottom: 6px;
}

.value {
  font-size: 25px;
  font-weight: 500;
  line-height: 1.2;
}

.queue-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 12px;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
}

.more {
  color: var(--accent);
  font-size: 13px;
  cursor: pointer;
}

.small {
  font-size: 12px;
}

.alert {
  margin-bottom: 14px;
}

/* 两个 section 叠在一起时要留出间距，否则排行榜末行紧贴「待审队列」标题。 */
.queue + .queue {
  margin-top: 26px;
}

/* ---------- 下载量排行 ---------- */

.rank {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

.rank-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}

.rank-row:last-child {
  border-bottom: none;
}

/* 定宽 + 等宽数字：两位数与一位数的名次要竖直对齐，否则条形起点参差不齐。 */
.rank-no {
  width: 20px;
  flex: none;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.rank-no.top {
  color: var(--accent);
  font-weight: 500;
}

/* min-width: 0 让长插件名在 flex 里能收缩并省略，而不是把计数挤出行外。 */
.rank-main {
  flex: 1;
  min-width: 0;
}

.rank-name {
  font-size: 13px;
  margin-bottom: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rank-tag {
  margin-inline-start: 4px;
  transform: scale(0.85);
  transform-origin: left center;
}

.rank-bar {
  height: 4px;
  border-radius: 2px;
  background: var(--border);
  overflow: hidden;
}

.rank-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
}

.rank-count {
  flex: none;
  font-size: 13px;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
}

/* ---------- 手机端 ---------- */

.card-code {
  font-weight: 400;
}

.card-status {
  margin-inline-end: 0;
}

@media (max-width: 767.98px) {
  /* 178px 在 390px 屏上只排得下一列，收到 140px 才能稳定排两列。 */
  .cards {
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 10px;
    margin-bottom: 18px;
  }

  /* a-card 默认 24px 的内边距在两列布局下吃掉近三分之一宽度，「管理员 / 开发者」会折行。 */
  .stat-card :deep(.ant-card-body) {
    padding: 14px;
  }

  .value {
    font-size: 22px;
  }

  /* 403 说明里嵌着用户名这种不含空格的长串，不断词会撑破窄屏布局。 */
  .mono {
    word-break: break-all;
  }
}
</style>
