<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import PageHeader from '../components/PageHeader.vue'
import ProviderListBlock from '../components/ProviderListBlock.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import SettingsNotices from '../components/SettingsNotices.vue'
import { fetchAiChatProviders, fetchAiChatUsage, type AiChatProviderView, type AiChatUsageSnapshot } from '../api'
import { useSettingEditor } from '../composables/useSettingEditor'
import { hasAdminPermission } from '../session'
import type { SettingItem } from '../types'

/**
 * AI 服务设置：客户端「AI 对话」内置插件背后那些平台服务商。
 *
 * 这一页配的是「平台替用户垫付」的那条路：可以配多台上游，每台有自己的地址与密钥；
 * 客户端看到的仍是一个平铺的模型清单（分组还是「平台内置服务」），不感知有几家。
 * 密钥只保存在服务端，由服务端代客户端调用上游，所以这一页填的东西客户端一个字节都拿不到，
 * 用户抓包只能看到本服务器的地址。用户自己填密钥的服务商不受这里影响，也不占这里的额度。
 *
 * 拆成独立页面的理由与邮件那一页相同：它有自己的钱和风险，不该让有「改官网」权限的人顺手改到，
 * 所以它对应独立的 ai.settings 权限。用量表跟着这一页走，改完额度能立刻看到谁在用。
 */

defineOptions({ name: 'AiSettings' })

const editor = useSettingEditor()

/** 默认模型那一项：选项要按当前服务商列表现算，所以单独取出来加工。 */
const DEFAULT_MODEL_KEY = 'AI_CHAT_DEFAULT_MODEL'

/**
 * 已经被服务商列表取代的旧配置项。
 *
 * 它们的定义还留着：首次启动要靠它们把老部署的那一套配置迁成第一条服务商记录。
 * 但迁完之后就不该再出现在页面上——留着只会让人以为改这里还有用。
 */
const RETIRED_KEYS = ['AI_CHAT_BASE_URL', 'AI_CHAT_API_KEY', 'AI_CHAT_MODELS']

/** 服务商列表，用来拼默认模型的下拉选项。 */
const providers = ref<AiChatProviderView[]>([])

/** 默认模型的候选项：所有启用服务商的模型，标上来自哪家便于区分重名。 */
const modelOptions = computed(() =>
  providers.value.flatMap((provider) =>
    provider.enabled
      ? provider.models.map((model) => ({
          value: `p${provider.id}:${model.id}`,
          label: provider.name ? `${model.label}（${provider.name}）` : model.label
        }))
      : []
  )
)

/** 加工过的默认模型配置项：换成下拉，并换上动态选项。 */
const defaultModelItem = computed<SettingItem | null>(() => {
  const item = editor.pickItems([DEFAULT_MODEL_KEY])[0]
  // 配置定义。
  if (!item) return null
  return {
    ...item,
    type: 'select',
    options: [{ value: '', label: '不指定（用清单里的第一个）' }, ...modelOptions.value]
  }
})

/** 走通用控件的那些配置项，加上加工过的默认模型。 */
const items = computed(() => {
  const base = editor
    .groupItems('aiChat')
    .filter((item) => item.key !== DEFAULT_MODEL_KEY && !RETIRED_KEYS.includes(item.key))
  // 服务商列表之外的那些配置。
  const withDefault = defaultModelItem.value ? [...base, defaultModelItem.value] : base
  return withDefault
})

/**
 * 翻译那一组配置。
 *
 * 与上面的服务商列表完全无关：翻译有自己的一组地址/密钥/模型，单独一块渲染、单独保存。
 * 放在同一页而不是新开一页，是因为两者用的是同一个 ai.settings 权限——
 * 能配对话服务商的人本来就有权配翻译，硬拆成两页只会让权限管理更碎。
 */
const translateItems = computed(() => editor.groupItems('aiTranslate'))

const canManage = computed(() => hasAdminPermission('ai.settings'))
// 是否可以查看用量并修改这一组配置。

const usage = ref<AiChatUsageSnapshot | null>(null)
// 今日用量快照。
const usageLoading = ref(false)
// 用量加载中。
const usageError = ref('')
// 用量加载失败原因。与页面级 error 分开：拉用量失败不该把整页的保存提示顶掉。

/** 拉服务商列表，供默认模型的下拉选项使用。 */
async function loadProviders(): Promise<void> {
  try {
    const result = await fetchAiChatProviders()
    providers.value = result.items || []
  } catch {
    // 拉不到就当没有服务商：默认模型的下拉会只剩「不指定」，不该因此把整页判失败。
    providers.value = []
  }
}

/** 把服务端的时间戳转成本地可读文本。 */
function formatTime(value: string): string {
  if (!value) return '—'
  const parsed = new Date(value)
  // 解析后的时间。
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString()
}

/** 拉取今日用量。 */
async function loadUsage(): Promise<void> {
  usageLoading.value = true
  usageError.value = ''
  try {
    usage.value = await fetchAiChatUsage()
  } catch (caught) {
    usageError.value = caught instanceof Error ? caught.message : '加载用量失败'
  } finally {
    usageLoading.value = false
  }
}

onMounted(async () => {
  await editor.load()
  // 服务商列表与用量接口同一个权限，没权限时不必白跑一趟。
  if (canManage.value) {
    await loadProviders()
    await loadUsage()
  }
})
</script>

<template>
  <PageHeader title="AI 服务" subtitle="「AI 对话」插件背后的内置服务商">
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
      :read-only-reason="canManage ? '' : '当前账号没有修改 AI 配置的权限，请联系创始人在「权限管理」里授予。'"
    />
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />

    <a-spin :spinning="editor.loading">
      <template v-if="editor.info">
        <SettingGroupBlock
          v-if="items.length"
          :editor="editor"
          block-key="aiChat"
          title="平台服务"
          :items="items"
          :can-manage="canManage"
          compact
        />

        <ProviderListBlock :can-manage="canManage" @changed="loadProviders" />

        <SettingGroupBlock
          v-if="translateItems.length"
          :editor="editor"
          block-key="aiTranslate"
          title="AI翻译"
          description="「AI翻译」内置插件背后的上游，与上面的服务商列表互不影响。地址与密钥只存在服务端，客户端一个字节都拿不到。额度用的是「插件每日免费次数」，与 AI 对话的额度分开算。"
          :items="translateItems"
          :can-manage="canManage"
          compact
        />

        <a-card v-if="canManage" class="usage-card" title="今日用量" :bordered="false">
          <template #extra>
            <a-button size="small" :loading="usageLoading" @click="loadUsage">刷新</a-button>
          </template>

          <a-alert v-if="usageError" type="error" :message="usageError" show-icon closable class="alert" @close="usageError = ''" />

          <div v-if="usage" class="usage-summary">
            <span>{{ usage.userCount }} 个账号 · 合计 {{ usage.totalUsed }} 次</span>
            <span class="muted">每个模型 {{ usage.dailyFreeLimit }} 次/天（未单独设定时）</span>
          </div>

          <a-table
            v-if="usage && usage.items.length"
            :data-source="usage.items"
            :pagination="false"
            row-key="userId"
            size="small"
            :scroll="{ x: 'max-content' }"
          >
            <a-table-column key="username" title="账号" data-index="username" />
            <a-table-column key="count" title="次数" :width="110" align="center">
              <template #default="{ record }">
                <!-- 用量是按模型存的，服务端已按账号合并；逐模型的明细挂在悬停里 -->
                <a-tooltip
                  v-if="record.models && record.models.length"
                  placement="right"
                  :overlay-style="{ maxWidth: '480px' }"
                >
                  <template #title>
                    <div class="usage-pop">
                      <div class="usage-pop__row usage-pop__row--head">
                        <span>模型</span>
                        <span class="usage-pop__num">次数</span>
                      </div>
                      <div v-for="m in record.models" :key="`${m.providerId}:${m.modelId}`" class="usage-pop__row">
                        <span class="usage-pop__name">
                          {{ m.label }}
                          <em v-if="m.providerName">{{ m.providerName }}</em>
                        </span>
                        <span class="usage-pop__num">{{ m.count }}</span>
                      </div>
                      <div class="usage-pop__row usage-pop__row--total">
                        <span>合计</span>
                        <span class="usage-pop__num">{{ record.count }}</span>
                      </div>
                    </div>
                  </template>
                  <span class="usage-count">{{ record.count }}</span>
                </a-tooltip>
                <span v-else>{{ record.count }}</span>
              </template>
            </a-table-column>
            <a-table-column key="updatedAt" title="最后使用" :width="200">
              <template #default="{ record }">{{ formatTime(record.updatedAt) }}</template>
            </a-table-column>
            <a-table-column key="lastIp" title="来源 IP" data-index="lastIp" :width="240" />
          </a-table>
          <p v-else-if="usage" class="pane-note">今天还没有人用过平台服务。</p>
          <p v-else class="pane-note">正在读取用量…</p>
        </a-card>
      </template>

      <div v-else class="placeholder"></div>
    </a-spin>
  </template>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

.pane-note {
  margin: -8px 0 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-dim);
}

.usage-card {
  margin-top: 16px;
}

.usage-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  margin-bottom: 12px;
  font-size: 13px;
}

.usage-summary .muted {
  color: var(--text-dim);
}

/* 次数那格：有明细可看时给个可悬停的暗示 */
.usage-count {
  cursor: help;
  border-bottom: 1px dashed var(--border);
}

/*
 * 悬停明细：做成一张对齐的小表，别用一串「A · B：3 次」——
 * 那样模型名长短不一，数字全错开，扫一眼看不出谁多谁少。
 * 数字用等宽数字（tabular-nums），位数不同也能对齐。
 */
.usage-pop {
  min-width: 200px;
}

.usage-pop__row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  /* 模型名可能很长（如 [稳定]deepseek-v4-flash-0731），挨着数字太挤 */
  gap: 28px;
}

.usage-pop__row + .usage-pop__row {
  margin-top: 3px;
}

.usage-pop__row--head {
  margin-bottom: 5px;
  padding-bottom: 5px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.18);
  font-size: 11px;
  opacity: 0.6;
}

.usage-pop__row--total {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid rgba(255, 255, 255, 0.18);
  font-weight: 600;
}

/* 模型名过长时换行，服务商名跟在后面小一号 */
.usage-pop__name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.usage-pop__name em {
  margin-left: 8px;
  font-size: 11px;
  font-style: normal;
  opacity: 0.6;
}

/* 次数自成一列：定宽 + 居中，表头与各行数字竖着对齐 */
.usage-pop__num {
  flex: none;
  width: 56px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.placeholder {
  height: 200px;
}
</style>
