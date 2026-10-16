<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import SectionBlock from './SectionBlock.vue'
import {
  createAiChatProvider,
  deleteAiChatProvider,
  fetchAiChatProviders,
  fetchProviderModels,
  updateAiChatProvider,
  type AiChatProviderView,
  type AiChatProviderModel
} from '../api'

/**
 * 平台服务商列表编辑器。
 *
 * 这里的每一条都是「服务端替用户垫付」的一台上游：地址与密钥都只存在服务端，
 * 客户端看到的仍是一个平铺的模型清单（分组还是「平台内置服务」），不感知有几家。
 * 所以两家都提供同名模型也不冲突——对外标识里编了服务商号。
 *
 * 状态不走 useSettingEditor：服务商是独立的一张表，不在 system_settings 里，
 * 存取各有自己的接口。默认模型那一项仍是配置，由外层页面用 editor 渲染。
 */

defineProps<{ canManage: boolean }>()
const emit = defineEmits<{ changed: [] }>()
// changed：服务商增删改之后通知外层，默认模型的候选要跟着重算。

/** 一条服务商的编辑态。 */
type ProviderDraft = {
  /** 0 表示还没保存过的新条目。 */
  id: number
  name: string
  baseUrl: string
  /** 多行文本，每行一个密钥；服务端回的清单直接显示在这里，可手动增删改。 */
  apiKeysText: string
  hasKey: boolean
  /** 已配置的密钥数量。 */
  keyCount: number
  models: AiChatProviderModel[]
  enabled: boolean
  sortOrder: number
  expanded: boolean
  /** 上一轮拉到的候选模型。 */
  candidates: string[]
  fetching: boolean
  saving: boolean
}

/** 模型清单的列定义。 */
const MODEL_COLUMNS = [
  // 模型 ID 不给固定宽度：让它按内容自适应，显示名与勾选框才能对齐。
  { title: '模型 ID', key: 'id', dataIndex: 'id' },
  { title: '显示名', key: 'label', width: 200 },
  { title: '用途', key: 'kind', width: 108 },
  { title: '每日次数', key: 'limit', width: 132 },
  { title: '', key: 'actions', width: 72 }
]

const providers = ref<ProviderDraft[]>([])
// 全部服务商（含未启用的）。
const loading = ref(false)
// 正在加载列表。
const error = ref('')
// 页面级错误。

/** 把接口返回的一条转成编辑态。 */
function toDraft(item: AiChatProviderView): ProviderDraft {
  return {
    id: item.id,
    name: item.name,
    baseUrl: item.baseUrl,
    // 服务端回的是全量明文清单，直接铺进文本框：所见即所存，改哪把就改哪把。
    apiKeysText: (Array.isArray(item.apiKeys) ? item.apiKeys : []).join('\n'),
    hasKey: item.hasKey,
    keyCount: Number(item.keyCount || 0),
    // kind 一定要带上：漏了它，勾过的「生图 / 生视频」在保存后重新拉取时会被抹回对话模型，
    // 看起来就像勾选没生效。
    models: item.models.map((model) => ({
      id: model.id,
      label: model.label,
      kind: model.kind === 'image' ? ('image' as const) : model.kind === 'video' ? ('video' as const) : ('chat' as const),
      ...(typeof model.dailyLimit === 'number' ? { dailyLimit: model.dailyLimit } : {})
    })),
    enabled: item.enabled,
    sortOrder: item.sortOrder,
    expanded: false,
    candidates: [],
    fetching: false,
    saving: false
  }
}

/**
 * 多行文本 → 密钥清单。
 *
 * 一行一个：去空行、去首尾空白、去重复，保持用户写的顺序（顺序就是轮询顺序）。
 */
function parseApiKeys(text: string): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const line of String(text || '').split(/\r?\n/)) {
    const key = line.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  return keys
}

/** 拉取服务商列表。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const result = await fetchAiChatProviders()
    providers.value = (result.items || []).map(toDraft)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '加载服务商失败'
  } finally {
    loading.value = false
  }
}

/** 追加一条还没保存的服务商。 */
function addProvider(): void {
  providers.value = [
    {
      id: 0,
      name: '',
      baseUrl: '',
      apiKeysText: '',
      hasKey: false,
      keyCount: 0,
      models: [],
      enabled: true,
      sortOrder: providers.value.length,
      expanded: true,
      candidates: [],
      fetching: false,
      saving: false
    },
    ...providers.value
  ]
}

/** 保存一条：没有 id 的走新增，有的走更新。 */
async function save(draft: ProviderDraft): Promise<void> {
  if (!draft.name.trim()) {
    message.warning('请填写服务商名称')
    return
  }
  if (!draft.baseUrl.trim()) {
    message.warning('请填写接口地址')
    return
  }
  draft.saving = true
  try {
    // 文本框里就是全部密钥：一行一个，去空行、去重复，顺序即轮询顺序。
    const apiKeys = parseApiKeys(draft.apiKeysText)
    const payload = {
      name: draft.name.trim(),
      baseUrl: draft.baseUrl.trim(),
      apiKeys,
      models: draft.models,
      enabled: draft.enabled,
      sortOrder: draft.sortOrder
    }
    // 提交内容：所见即所存。
    if (draft.id) await updateAiChatProvider(draft.id, payload)
    else {
      const created = await createAiChatProvider(payload)
      // 新建返回的编号，回填后这条就变成已保存状态。
      draft.id = created.id
    }
    // 提交什么就是什么，本地直接按提交值更新；紧接着的 load() 还会用服务端值覆盖一次。
    draft.keyCount = apiKeys.length
    draft.hasKey = apiKeys.length > 0
    emit('changed')
    message.success('已保存服务商')
    await load()
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '保存失败')
  } finally {
    draft.saving = false
  }
}

/** 删除一条服务商；未保存的新条目直接丢掉。 */
async function remove(draft: ProviderDraft, index: number): Promise<void> {
  if (!draft.id) {
    providers.value = providers.value.filter((_, position) => position !== index)
    return
  }
  try {
    await deleteAiChatProvider(draft.id)
    providers.value = providers.value.filter((item) => item.id !== draft.id)
    emit('changed')
    message.success('已删除服务商')
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '删除失败')
  }
}

/** 拉取这条服务商的模型清单。 */
async function pullModels(draft: ProviderDraft): Promise<void> {
  draft.fetching = true
  try {
    const apiKeys = parseApiKeys(draft.apiKeysText)
    const result = await fetchProviderModels({
      providerId: draft.id || undefined,
      baseUrl: draft.baseUrl.trim(),
      apiKeys: apiKeys.length ? apiKeys : undefined
    })
    // apiKeys 为空时服务端会用库里已保存的那一串。
    draft.candidates = Array.isArray(result.models) ? result.models : []
    message.success(`拉到 ${draft.candidates.length} 个模型，点一下加进清单`)
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '拉取模型失败')
    draft.candidates = []
  } finally {
    draft.fetching = false
  }
}

/** 还没进清单的候选。 */
function pendingOf(draft: ProviderDraft): string[] {
  const used = new Set(draft.models.map((model) => model.id))
  return draft.candidates.filter((id) => !used.has(id))
}

function addModel(draft: ProviderDraft, id: string): void {
  const clean = String(id || '').trim()
  if (!clean || draft.models.some((model) => model.id === clean)) return
  draft.models = [...draft.models, { id: clean, label: clean, kind: 'chat' }]
}

/**
 * 改模型的用途。
 *
 * 三种用途对应插件里三个不同的入口（对话 / 生图 / 生视频），所以是单选而不是勾选：
 * 勾选只能表达「是/不是生图」，加进生视频之后就没法表达「既不是生图也不是生视频」与
 * 「是生视频」的区别了。
 */
function setModelKind(draft: ProviderDraft, id: string, kind: 'chat' | 'image' | 'video'): void {
  draft.models = draft.models.map((model) => (model.id === id ? { ...model, kind } : model))
}

/** 改模型的每日次数；清空即跟随全局配置（删掉字段而不是记成 0，0 是「一次都不给」）。 */
function setModelLimit(draft: ProviderDraft, id: string, value: unknown): void {
  const raw = value === null || value === undefined || value === '' ? null : Number(value)
  // 表单里填的值；null 表示跟随全局。
  draft.models = draft.models.map((model) => {
    if (model.id !== id) return model
    const next = { ...model }
    // 新的一项。
    if (raw === null || !Number.isFinite(raw)) delete next.dailyLimit
    else next.dailyLimit = Math.trunc(raw)
    return next
  })
}

function removeModel(draft: ProviderDraft, id: string): void {
  draft.models = draft.models.filter((model) => model.id !== id)
}

/** 改显示名；清空即回落到模型名本身。 */
function renameModel(draft: ProviderDraft, id: string, label: string): void {
  const clean = String(label || '').trim()
  draft.models = draft.models.map((model) => (model.id === id ? { ...model, label: clean || model.id } : model))
}

const manualId = ref<Record<number, string>>({})
// 每条服务商手填模型 ID 的输入框内容，键是它在列表里的位置。

function manualKey(draft: ProviderDraft, index: number): number {
  return draft.id || -index - 1
}

onMounted(load)
</script>

<template>
  <SectionBlock title="服务商">
    <template #actions>
      <a-button :disabled="!canManage" @click="addProvider">新增服务商</a-button>
      <a-button :loading="loading" @click="load">刷新</a-button>
    </template>

    <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

    <div v-for="(draft, index) in providers" :key="draft.id || `new-${index}`" class="provider">
      <div class="provider__head">
        <a-button type="text" class="provider__toggle" @click="draft.expanded = !draft.expanded">
          {{ draft.expanded ? '▾' : '▸' }}
        </a-button>
        <span class="provider__name">{{ draft.name || '未命名服务商' }}</span>
        <a-tag v-if="!draft.enabled" color="default">已停用</a-tag>
        <a-tag v-else-if="draft.id && !draft.hasKey && !parseApiKeys(draft.apiKeysText).length" color="orange">缺密钥</a-tag>
        <a-tag v-else-if="draft.keyCount > 1 || parseApiKeys(draft.apiKeysText).length > 1" color="blue">
          {{ Math.max(draft.keyCount, parseApiKeys(draft.apiKeysText).length) }} 个密钥
        </a-tag>
        <span class="provider__count">{{ draft.models.length }} 个模型</span>
        <span class="provider__spacer" />
        <a-button size="small" :loading="draft.fetching" :disabled="!canManage" @click="pullModels(draft)">
          拉取模型
        </a-button>
        <a-button type="primary" size="small" :loading="draft.saving" :disabled="!canManage" @click="save(draft)">
          保存
        </a-button>
        <a-button type="text" danger size="small" :disabled="!canManage" @click="remove(draft, index)">删除</a-button>
      </div>

      <div v-if="draft.expanded" class="provider__body">
        <div class="grid">
          <label class="grid__label">名称</label>
          <a-input v-model:value="draft.name" :disabled="!canManage" placeholder="如 DeepSeek" />

          <label class="grid__label">接口地址</label>
          <a-input v-model:value="draft.baseUrl" :disabled="!canManage" placeholder="https://api.deepseek.com/v1" />

          <label class="grid__label">密钥</label>
          <div>
            <!--
              直接显示全部密钥、手动改（所见即所存）：
              这里回的本来就是全量清单（要 ai.settings 权限才看得到），藏起来只会让
              「加一把、改一把」变得别扭。一行一个，顺序即轮询顺序。
            -->
            <a-textarea
              v-model:value="draft.apiKeysText"
              :disabled="!canManage"
              :rows="4"
              :placeholder="'sk-...（一行一个，可填多个）'"
            />
            <p class="hint">
              一行一个，按顺序轮询：某个被限流或失效（429 / 401 / 5xx）会自动换下一个。留空即清空全部密钥。
            </p>
          </div>

          <label class="grid__label">启用</label>
          <a-switch v-model:checked="draft.enabled" :disabled="!canManage" />
        </div>

        <div v-if="pendingOf(draft).length" class="chips">
          <a-tag
            v-for="id in pendingOf(draft)"
            :key="id"
            class="chip"
            :title="`加入清单：${id}`"
            @click="addModel(draft, id)"
          >
            + {{ id }}
          </a-tag>
        </div>

        <!-- 用表格排而不是自己拉 flex：模型 ID 长短不一会让后面的输入框、勾选框、按钮挨个错开，
             光靠 min-width 撑不住（ID 一长就把整列顶宽）。表格天然对齐。 -->
        <a-table
          v-if="draft.models.length"
          :data-source="draft.models"
          :columns="MODEL_COLUMNS"
          :pagination="false"
          row-key="id"
          size="small"
          class="models"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'id'">
              <span class="model-id" :title="record.id">{{ record.id }}</span>
            </template>
            <template v-else-if="column.key === 'label'">
              <a-input
                :value="record.label"
                :disabled="!canManage"
                placeholder="显示名"
                @update:value="(value: string) => renameModel(draft, record.id, value)"
              />
            </template>
            <template v-else-if="column.key === 'kind'">
              <a-select
                :value="record.kind"
                :disabled="!canManage"
                size="small"
                class="model-kind-select"
                @change="(value: unknown) => setModelKind(draft, record.id, value as 'chat' | 'image' | 'video')"
              >
                <a-select-option value="chat">对话</a-select-option>
                <a-select-option value="image">生图</a-select-option>
                <a-select-option value="video">生视频</a-select-option>
              </a-select>
            </template>
            <template v-else-if="column.key === 'limit'">
              <a-input-number
                :value="typeof record.dailyLimit === 'number' ? record.dailyLimit : null"
                :min="-1"
                :max="100000"
                :disabled="!canManage"
                placeholder="跟随全局"
                title="留空按「AI 服务」页里的全局次数算；填 -1 不限量。若用户管理里给某个账号另外设了上限，两者取更严的那个。"
                class="limit-input"
                @change="(value: unknown) => setModelLimit(draft, record.id, value)"
              />
            </template>
            <template v-else-if="column.key === 'actions'">
              <a-button type="text" danger size="small" :disabled="!canManage" @click="removeModel(draft, record.id)">
                移除
              </a-button>
            </template>
          </template>
        </a-table>

        <div class="manual">
          <a-input
            v-model:value="manualId[manualKey(draft, index)]"
            placeholder="模型 ID"
            :disabled="!canManage"
            @press-enter="addModel(draft, manualId[manualKey(draft, index)] || ''); manualId[manualKey(draft, index)] = ''"
          />
          <a-button
            :disabled="!canManage || !(manualId[manualKey(draft, index)] || '').trim()"
            @click="addModel(draft, manualId[manualKey(draft, index)] || ''); manualId[manualKey(draft, index)] = ''"
          >
            添加
          </a-button>
        </div>
      </div>
    </div>

    <p v-if="!providers.length && !loading" class="pane-note">还没有服务商，点「新增服务商」开始。</p>
  </SectionBlock>
</template>

<style scoped>
.alert {
  margin-bottom: 12px;
}

.provider {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 8px;
  padding: 8px 12px;
  margin-bottom: 10px;
}

.provider__head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.provider__toggle {
  padding: 0 4px;
  min-width: 24px;
}

.provider__name {
  font-weight: 600;
}

.provider__count {
  font-size: 12px;
  color: var(--text-dim);
}

.provider__spacer {
  flex: 1;
}

.provider__body {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--border-color, #e5e7eb);
}

.grid {
  display: grid;
  grid-template-columns: 72px minmax(0, 520px);
  align-items: center;
  gap: 8px 12px;
  margin-bottom: 12px;
}

.grid__label {
  font-size: 13px;
  color: var(--text-dim);
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.chip {
  cursor: pointer;
  margin: 0;
}

.models {
  margin-bottom: 10px;
}

.model-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  word-break: break-all;
}

/* 每日次数：撑满列宽，短数字也点得着。 */
.limit-input {
  width: 100%;
}

.manual {
  display: flex;
  gap: 8px;
  max-width: 460px;
}

.pane-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-dim);
}
</style>
