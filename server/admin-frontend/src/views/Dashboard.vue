<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import ChartCard from '../components/ChartCard.vue'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import { ApiError, fetchPlugins, fetchUsers } from '../api'
import { STATUS_LABELS, formatTime } from '../format'
import { session } from '../session'
import { isMobile } from '../stores/responsive'
import type { EChartsOption } from '../charts'
import type { DevPlugin, PluginStatus, UserProfile } from '../types'

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'Dashboard' })

const router = useRouter()
// 路由实例。

const users = ref<UserProfile[]>([])
// 用户列表。
const plugins = ref<DevPlugin[]>([])
// 插件列表。
const loading = ref(false)
// 加载中标记。
const error = ref('')
// 错误提示。
const forbidden = ref(false)
// 是否因权限不足而加载失败：这时要给出「怎么拿到权限」的说明，而不是干巴巴报错。

/** 概览数字。直接由两个列表接口算出，不额外加统计接口。 */
const stats = computed(() => ({
  users: users.value.length,
  admins: users.value.filter((item) => item.isAdmin).length,
  developers: users.value.filter((item) => item.role === 'developer').length,
  pending: plugins.value.filter((item) => item.status === 'submitted').length,
  published: plugins.value.filter((item) => item.status === 'published').length
}))

/** 待审队列，按提交时间从早到晚——先到先审。 */
const pendingQueue = computed(() =>
  plugins.value
    .filter((item) => item.status === 'submitted')
    .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))
    .slice(0, 8)
)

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

/** 趋势图的窗口天数。 */
const TREND_DAYS = 30

/**
 * 本地时区的 YYYY-MM-DD。
 *
 * 刻意不用 toISOString().slice(0, 10)——那是 UTC 日期，东八区凌晨 8 点前注册的用户
 * 会被算到前一天去，趋势图的每日分界跟着偏移一整天。
 */
function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  // 月份，补零。
  const day = String(date.getDate()).padStart(2, '0')
  // 日，补零。
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * 近 30 天每天的新增用户数。
 *
 * 在前端聚合而不是加一个统计接口：用户列表本来就已经整份拉下来了（概览的四个数字也靠它），
 * 再加接口等于同一份数据取两遍。等用户量大到列表接口本身需要分页时，这里要跟着改成服务端聚合。
 */
const userTrend = computed(() => {
  const counts = new Map<string, number>()
  // 日期 → 新增数。
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  // 先把 30 个日期键铺满并置 0：缺失的日期必须补零，否则折线会跳过没有注册的那几天，
  // 把「三天没人注册」画成一条平滑上升的斜线。
  const days: string[] = []
  for (let offset = TREND_DAYS - 1; offset >= 0; offset -= 1) {
    const date = new Date(today)
    date.setDate(today.getDate() - offset)
    const key = dayKey(date)
    days.push(key)
    counts.set(key, 0)
  }

  let undated = 0
  // 没有注册时间的用户数。
  for (const user of users.value) {
    if (!user.createdAt) {
      undated += 1
      continue
    }
    const key = dayKey(new Date(user.createdAt))
    // 只统计窗口内的。窗口外的老用户不能顶到第一天上，那会在图的最左边造出一根假尖峰。
    if (counts.has(key)) counts.set(key, (counts.get(key) || 0) + 1)
  }

  const values = days.map((key) => counts.get(key) || 0)
  // 每日新增数。
  return { days, values, undated, total: values.reduce((sum, value) => sum + value, 0) }
})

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

/**
 * 下载量前十。
 *
 * 纯前端聚合，零新接口：downloadCount 已经在 fetchPlugins() 的返回里了。
 * 只排已发布的——草稿和待审插件的计数是历史遗留（曾经发布过又被下架），
 * 混进榜里会出现一个「排第一但商店里搜不到」的条目。
 */
const topDownloads = computed(() =>
  plugins.value
    .filter((item) => item.status === 'published' && (item.downloadCount || 0) > 0)
    .sort((a, b) => (b.downloadCount || 0) - (a.downloadCount || 0))
    .slice(0, 10)
)

/** 榜首的下载量，用来算进度条的相对长度。 */
const topDownloadMax = computed(() => topDownloads.value[0]?.downloadCount || 0)

/** 概览卡片。第一个点击进审核页，其余只是数字展示。 */
const cards = computed(() => [
  {
    key: 'pending',
    label: '待审核插件',
    value: stats.value.pending,
    to: '/plugins',
    highlight: stats.value.pending > 0
  },
  { key: 'published', label: '已发布插件', value: stats.value.published },
  { key: 'users', label: '用户总数', value: stats.value.users, to: '/users' },
  { key: 'admins', label: '管理员 / 开发者', value: `${stats.value.admins} / ${stats.value.developers}` }
])

/** 拉取概览数据。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  forbidden.value = false
  try {
    // 两个接口互不依赖，并发拉。任一失败都进 catch，概览就不显示半份数据。
    const [userList, pluginList] = await Promise.all([fetchUsers(), fetchPlugins()])
    users.value = userList
    plugins.value = pluginList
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

  <a-result v-if="forbidden" status="403" title="需要管理员权限">
    <template #subTitle>
      <p class="muted">
        当前账号（<span class="mono">{{ session.user?.username }}</span>，uid
        <span class="mono">{{ session.user?.id }}</span>）不是管理员，看不到后台数据。
      </p>
      <p class="muted">
        两种拿到权限的方式：让现有管理员在「用户管理」里把你设为
        <strong>admin</strong>；或者首次部署时把你的 uid 写进服务端的
        <span class="mono">STORE_ADMIN_USER_IDS</span> 环境变量并重建容器。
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
        <a class="more" @click="router.push('/plugins')">插件管理 →</a>
      </header>

      <!-- 只列已发布的前十。条形长度按榜首归一，看的是相对差距而不是绝对值。 -->
      <div v-if="topDownloads.length" class="rank">
        <div v-for="(item, index) in topDownloads" :key="item.code" class="rank-row">
          <span class="rank-no" :class="{ top: index < 3 }">{{ index + 1 }}</span>
          <div class="rank-main">
            <div class="rank-name">
              {{ item.icon }} {{ item.name }}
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
        <a class="more" @click="router.push('/plugins')">前往审核 →</a>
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
                <div>{{ record.icon }} {{ record.name }}</div>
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
            <div>{{ record.icon }} {{ record.name }}</div>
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

  /* 403 说明里有 STORE_ADMIN_USER_IDS 这种不含空格的长串，不断词会撑破布局。 */
  .mono {
    word-break: break-all;
  }
}
</style>
