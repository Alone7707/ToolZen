<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
import { computed, reactive, ref } from 'vue'
import {
  state,
  saveProvider,
  removeProvider,
  setDefaultProvider,
  updateDefaults,
  goChat,
  FIXED_TEMPERATURE,
  enabledTools,
  toggleTool,
  MAX_TOOL_ROUNDS
} from '../core/store'
import { PROVIDER_PRESETS, kindMeta } from '../core/presets'
import { testProvider } from '../core/providers'
import { TOOL_DEFINITIONS } from '../core/tools'
import { toast } from '../core/toast'
import ProviderForm from './ProviderForm.vue'

defineOptions({ name: 'SettingsView' })

// ---------- 内置工具 ----------
/** 工具清单（定义来自 core/tools.js，界面只负责开关）。 */
const tools = TOOL_DEFINITIONS
/** 每个工具此刻开没开。 */
const toolOn = computed(() => {
  const list = enabledTools()
  return Object.fromEntries(tools.map((tool) => [tool.name, list.includes(tool.name)]))
})
/** 开着几个，给页头那句汇总用。 */
const enabledToolCount = computed(() => tools.filter((tool) => toolOn.value[tool.name]).length)

function onToggleTool(name, value) {
  toggleTool(name, value)
}

// ---------- 对话默认项(仅系统提示词;温度固定,输出上限随模型) ----------
const defSystem = computed({
  get: () => state.settings.defaults.systemPrompt || '',
  set: (v) => updateDefaults({ systemPrompt: v })
})
const defaultProviderId = computed({
  get: () => state.settings.defaultProviderId || '',
  set: (v) => setDefaultProvider(v || null)
})

const providers = computed(() => state.settings.providers)
/** 可用的服务商数,用于页头状态点。平台服务商没有密钥可填,只要登录可用就算一个。 */
const usableCount = computed(() => providers.value.filter((p) => p.kind === 'platform' || p.apiKey).length)

/**
 * 服务商卡片上的密钥摘要。
 *
 * 多密钥时报「几个 + 第一把的后四位」：只报后四位看不出配了几个，
 * 只报个数又对不上手里那把 key，两样一起给才够用。
 */
function keySummary(provider) {
  const list = Array.isArray(provider.apiKeys) && provider.apiKeys.length
    ? provider.apiKeys
    : provider.apiKey
      ? [provider.apiKey]
      : []
  if (!list.length) return '未填 API Key'
  const tail = String(list[0]).slice(-4)
  return list.length > 1 ? `API Key ×${list.length} ······${tail}` : `API Key ······${tail}`
}

/**
 * 平台服务商的额度文案;当前列表里没有平台服务商时返回空串。
 *
 * 额度按模型算，这里没有「一个总数」可报，所以报的是「还有几个模型能用」，
 * 逐个模型的剩余次数放在 title 里（见 platformQuotaTitle），悬停能看全。
 */
const platformQuotaText = computed(() => {
  const platform = providers.value.find((p) => p.kind === 'platform')
  if (!platform) return ''
  if (!state.platform.enabled) return state.platform.reason || '平台服务暂不可用'
  const models = state.platform.models
  if (!models.length) return '没有可用模型'
  if (models.every((item) => item.unlimited || item.dailyFreeLimit < 0)) return '全部模型不限量'
  const spare = models.filter((item) => item.unlimited || item.dailyFreeLimit < 0 || item.remaining > 0).length
  // 今天还有次数的模型数。
  return `今日 ${spare}/${models.length} 个模型还有次数`
})

/** 逐个模型的剩余次数，给上面那行当 title。 */
const platformQuotaTitle = computed(() =>
  state.platform.models
    .map((item) => `${item.label || item.id}：${item.unlimited || item.dailyFreeLimit < 0 ? '不限量' : `${item.remaining}/${item.dailyFreeLimit}`}`)
    .join('\n')
)

/** 温度滑杆位置(设计稿滑杆量程 0–2)。 */
const tempPercent = computed(() => Math.round((FIXED_TEMPERATURE / 2) * 100))

// ---------- 服务商管理 ----------
const editing = ref(null) // 打开的 ProviderForm
const confirmDelete = ref(null)
const testingId = ref(null)
// 每个服务商当前点选的“待测试模型”
const pickedModel = reactive({})

function openPreset(key) {
  editing.value = { mode: key === 'custom' ? 'custom' : 'preset', source: key }
}

function openEdit(provider) {
  editing.value = { mode: 'edit', provider }
}

function onFormSave(form) {
  saveProvider(form)
  editing.value = null
  toast('已保存服务商')
}

function onDelete(provider) {
  if (confirmDelete.value !== provider.id) {
    confirmDelete.value = provider.id
    setTimeout(() => {
      if (confirmDelete.value === provider.id) confirmDelete.value = null
    }, 2200)
    return
  }
  confirmDelete.value = null
  removeProvider(provider.id)
  delete pickedModel[provider.id]
  toast('已删除服务商')
}

function pickModel(provider, model) {
  pickedModel[provider.id] = pickedModel[provider.id] === model.id ? '' : model.id
}

async function runTest(provider) {
  const modelId = pickedModel[provider.id]
  if (!modelId) {
    toast('请先点选一个要测试的模型')
    return
  }
  testingId.value = provider.id
  try {
    const answer = await testProvider(provider, modelId)
    toast(`连接成功:${answer && answer.length > 60 ? answer.slice(0, 60) + '...' : answer}`, 4000)
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    toast(`连接失败:${message}`, 6000)
  } finally {
    testingId.value = null
  }
}
</script>

<template>
  <div class="plugin-settings plugin-scroll">
    <!-- 吸顶页头 -->
    <header class="plugin-settings__top">
      <div class="plugin-settings__topinner">
        <button class="plugin-icon-btn plugin-settings__back" title="返回对话" @click="goChat()">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
               stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 12H5" />
            <path d="M12 19l-7-7 7-7" />
          </svg>
        </button>
        <div class="plugin-settings__headtext">
          <h1 class="plugin-settings__title">设置</h1>
          <span class="plugin-settings__subtitle">服务商与模型</span>
        </div>
        <div class="plugin-settings__status">
          <span class="plugin-dot" :class="usableCount ? 'plugin-dot--ok' : ''" />
          {{ usableCount }} 个服务商可用 · {{ enabledToolCount }}/{{ tools.length }} 个工具
        </div>
      </div>
    </header>

    <div class="plugin-settings__body">
      <!-- 01 默认参数 -->
      <section class="plugin-sec">
        <div class="plugin-sec__meta">
          <p class="plugin-sec__kicker">01 · 会话偏好</p>
          <h2 class="plugin-sec__title">默认参数</h2>
          <p class="plugin-sec__desc">这些配置只用于新建会话,改动不会回头改已有会话。</p>
        </div>
        <div class="plugin-sec__panel">
          <div class="plugin-fields">
            <label class="plugin-fieldbox plugin-fieldbox--full">
              <span class="plugin-fieldbox__label">默认服务商</span>
              <select v-model="defaultProviderId" class="plugin-select">
                <option value="">不指定</option>
                <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
            </label>

            <label class="plugin-fieldbox plugin-fieldbox--full">
              <span class="plugin-fieldbox__label">默认系统提示词</span>
              <textarea
                v-model="defSystem"
                class="plugin-textarea"
                rows="4"
                placeholder="如:你是一名精通中文写作的助手,回答准确、自然,并在需要时给出清晰的分点说明。"
              />
            </label>

            <div class="plugin-fieldbox">
              <div class="plugin-fieldbox__labelrow">
                <span class="plugin-fieldbox__label">温度</span>
                <span class="plugin-fieldbox__value">{{ FIXED_TEMPERATURE }}</span>
              </div>
              <div class="plugin-slider" aria-hidden="true">
                <div class="plugin-slider__rail"><span class="plugin-slider__fill" :style="{ width: tempPercent + '%' }" /></div>
                <span class="plugin-slider__thumb" :style="{ left: tempPercent + '%' }" />
              </div>
              <p class="plugin-fieldbox__hint">由应用固定,不可修改。</p>
            </div>

            <div class="plugin-fieldbox">
              <div class="plugin-fieldbox__labelrow">
                <span class="plugin-fieldbox__label">最大输出 Token</span>
                <span class="plugin-fieldbox__value">随模型</span>
              </div>
              <p class="plugin-fieldbox__hint">
                留空即使用服务商默认值。推理模型的思考也计入输出,故不设固定上限。
              </p>
            </div>
          </div>
        </div>
      </section>

      <!-- 02 内置工具 -->
      <section class="plugin-sec">
        <div class="plugin-sec__meta">
          <p class="plugin-sec__kicker">02 · 能力扩展</p>
          <h2 class="plugin-sec__title">内置工具</h2>
          <p class="plugin-sec__desc">
            开启后模型可以主动调用这些工具去取信息，例如读取你给出的网址、算数、看时间、读剪贴板。
            关掉的工具不会出现在模型的可用清单里。
          </p>
        </div>
        <div class="plugin-sec__panel plugin-sec__panel--plain">
          <div class="plugin-tool-list">
            <label
              v-for="tool in tools"
              :key="tool.name"
              class="plugin-toolrow"
              :class="{ 'plugin-toolrow--on': toolOn[tool.name] }"
            >
              <span class="plugin-toolrow__icon" aria-hidden="true">{{ tool.icon }}</span>
              <span class="plugin-toolrow__text">
                <span class="plugin-toolrow__name">
                  {{ tool.label }}
                  <code class="plugin-toolrow__code">{{ tool.name }}</code>
                </span>
                <span class="plugin-toolrow__desc">{{ tool.description }}</span>
              </span>
              <input
                type="checkbox"
                class="plugin-toolrow__switch"
                :checked="toolOn[tool.name]"
                :aria-label="`开启${tool.label}`"
                @change="onToggleTool(tool.name, $event.target.checked)"
              />
            </label>
          </div>
          <p class="plugin-tool-list__note">
            一轮提问里最多连续调用 {{ MAX_TOOL_ROUNDS }} 轮工具；到上限后模型会直接拿已有信息作答。
            部分模型或网关不支持工具调用，遇到「模型没有返回内容」时可先关掉工具再试。
          </p>
        </div>
      </section>

      <!-- 03 服务商 -->
      <section class="plugin-sec">
        <div class="plugin-sec__meta">
          <p class="plugin-sec__kicker">03 · 连接管理</p>
          <h2 class="plugin-sec__title">服务商</h2>
          <p class="plugin-sec__desc">管理接口地址、密钥和模型。密钥仅在保存后显示末四位。</p>
        </div>
        <div class="plugin-sec__panel plugin-sec__panel--plain">
          <div v-if="!providers.length" class="plugin-settings__empty">
            还没有服务商。在下方「添加服务商」里选一个模板开始。
          </div>

          <article v-for="provider in providers" :key="provider.id" class="plugin-pcard">
            <div class="plugin-pcard__head">
              <div class="plugin-pvicon">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
                     stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7" />
                  <path d="M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7" />
                </svg>
              </div>
              <div class="plugin-pcard__id">
                <div class="plugin-pcard__namerow">
                  <h3 class="plugin-pcard__name">{{ provider.name }}</h3>
                  <span v-if="state.settings.defaultProviderId === provider.id" class="plugin-pcard__badge">默认</span>
                </div>
                <p class="plugin-pcard__sub">
                  {{ kindMeta(provider.kind).label }} · {{ provider.models.length }} 个模型
                </p>
              </div>
              <div v-if="provider.kind !== 'platform'" class="plugin-pcard__acts">
                <button class="plugin-btn plugin-btn--sm plugin-btn--ghost" @click="openEdit(provider)">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor"
                       stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4z" />
                  </svg>
                  编辑
                </button>
                <button
                  class="plugin-icon-btn"
                  :class="{ danger: confirmDelete === provider.id }"
                  :title="confirmDelete === provider.id ? '再次点击确认删除' : '删除服务商'"
                  @click="onDelete(provider)"
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
                       stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3 6h18" />
                    <path d="M8 6V4h8v2" />
                    <path d="M19 6l-1 14H6L5 6" />
                  </svg>
                </button>
              </div>
            </div>

            <div class="plugin-pcard__meta">
              <!-- 平台服务商没有本地地址与密钥可看：这两格换成今日额度与密钥去向 -->
              <template v-if="provider.kind === 'platform'">
                <div class="plugin-pcard__field" :title="platformQuotaTitle">
                  <span aria-hidden="true">⚡</span>
                  <span>{{ platformQuotaText }}</span>
                </div>
                <div class="plugin-pcard__field">
                  <span aria-hidden="true">🔒</span>
                  <span>密钥保存在服务器上,客户端拿不到</span>
                </div>
              </template>
              <template v-else>
                <div class="plugin-pcard__field">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor"
                       stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7" />
                    <path d="M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7" />
                  </svg>
                  <span class="plugin-pcard__trunc">{{ provider.baseUrl || '未填地址' }}</span>
                </div>
                <div class="plugin-pcard__field">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor"
                       stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="8" cy="15" r="4" />
                    <path d="M10.85 12.15L19 4" />
                    <path d="M18 5l2 2" />
                    <path d="M15 8l2 2" />
                  </svg>
                  <span>{{ keySummary(provider) }}</span>
                </div>
              </template>
            </div>

            <!-- 模型胶囊:点选后作为测试目标 -->
            <div class="plugin-pcard__models">
              <button
                v-for="m in provider.models"
                :key="m.id"
                class="plugin-chip"
                :class="{ 'plugin-chip--on': pickedModel[provider.id] === m.id }"
                :title="`点选后测试该模型 · ${m.id}`"
                @click="pickModel(provider, m)"
              >
                {{ m.label || m.id }}
              </button>
              <button
                v-if="provider.kind !== 'platform'"
                class="plugin-btn plugin-btn--sm plugin-btn--ghost plugin-pcard__test"
                :disabled="!pickedModel[provider.id] || testingId === provider.id"
                :title="pickedModel[provider.id] ? '测试该模型是否连通' : '先点选一个模型'"
                @click="runTest(provider)"
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor"
                     stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M13 2L4.1 12.7a1 1 0 00.8 1.6h5.1l-1 7.7L18 11.3a1 1 0 00-.8-1.6h-5.1z" />
                </svg>
                {{ testingId === provider.id ? '测试中...' : '测试连接' }}
              </button>
              <button
                v-if="state.settings.defaultProviderId !== provider.id"
                class="plugin-btn plugin-btn--sm plugin-btn--ghost"
                @click="setDefaultProvider(provider.id)"
              >
                设为默认
              </button>
            </div>
          </article>
        </div>
      </section>

      <!-- 04 添加服务商 -->
      <section class="plugin-sec">
        <div class="plugin-sec__meta">
          <p class="plugin-sec__kicker">04 · 快速接入</p>
          <h2 class="plugin-sec__title">添加服务商</h2>
          <p class="plugin-sec__desc">从模板开始,或接入任意兼容网关。</p>
        </div>
        <div class="plugin-sec__panel plugin-sec__panel--plain">
          <div class="plugin-tiles">
            <button v-for="preset in PROVIDER_PRESETS" :key="preset.key" class="plugin-tile" @click="openPreset(preset.key)">
              <span class="plugin-pvicon plugin-pvicon--sm">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
                     stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7" />
                  <path d="M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7" />
                </svg>
              </span>
              <span class="plugin-tile__text">
                <span class="plugin-tile__name">{{ preset.name }}</span>
                <span class="plugin-tile__meta">{{ kindMeta(preset.kind).label }}</span>
              </span>
              <svg class="plugin-tile__chev" viewBox="0 0 24 24" width="15" height="15" fill="none"
                   stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 18l6-6-6-6" />
              </svg>
            </button>

            <button class="plugin-tile plugin-tile--custom" @click="openPreset('custom')">
              <span class="plugin-pvicon plugin-pvicon--sm">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
                     stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 5v14" />
                  <path d="M5 12h14" />
                </svg>
              </span>
              <span class="plugin-tile__text">
                <span class="plugin-tile__name">自定义服务商</span>
                <span class="plugin-tile__meta">OpenAI / Claude / Gemini 兼容网关</span>
              </span>
              <svg class="plugin-tile__chev" viewBox="0 0 24 24" width="15" height="15" fill="none"
                   stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 18l6-6-6-6" />
              </svg>
            </button>
          </div>
        </div>
      </section>

      <p class="plugin-settings__note">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
             stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 16v-5" />
          <path d="M12 8h.01" />
        </svg>
        API Key 仅保存在本机插件隔离存储中,用于对话时直连对应服务商。部分网关对浏览器跨域有限制,
        若提示 CORS 失败,请换支持跨域的地址或自建代理。
      </p>
    </div>

    <!-- 新增/编辑弹层 -->
    <ProviderForm
      v-if="editing"
      :preset-key="editing.mode === 'preset' ? editing.source : ''"
      :provider="editing.mode === 'edit' ? editing.provider : null"
      @save="onFormSave"
      @cancel="editing = null"
    />
  </div>
</template>

<style scoped>
.plugin-settings {
  width: 100%;
  height: 100%;
  overflow-y: auto;
  background: var(--tz-bg);
}

/* ---------- 吸顶页头 ---------- */
.plugin-settings__top {
  position: sticky;
  top: 0;
  z-index: 5;
  border-bottom: 1px solid var(--tz-border-soft);
  background: color-mix(in srgb, var(--tz-bg) 85%, transparent);
  backdrop-filter: blur(12px);
}
.plugin-settings__topinner {
  display: flex;
  align-items: center;
  gap: 14px;
  max-width: 1000px;
  margin: 0 auto;
  padding: 0 20px;
  height: 56px;
}
.plugin-settings__back {
  flex: none;
  width: 32px;
  height: 32px;
}
.plugin-settings__headtext {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}
.plugin-settings__title {
  margin: 0;
  font-family: var(--tz-font-head);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.plugin-settings__subtitle {
  color: var(--tz-text-2);
  font-size: 12px;
}
.plugin-settings__status {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-left: auto;
  color: var(--tz-text-2);
  font-size: 12px;
  white-space: nowrap;
}

/* ---------- 页面主体 ---------- */
.plugin-settings__body {
  max-width: 1000px;
  margin: 0 auto;
  padding: 26px 20px 40px;
}

/* 分区:左侧标签列 + 右侧内容 */
.plugin-sec {
  display: grid;
  grid-template-columns: var(--tz-settings-label-col) minmax(0, 1fr);
  gap: 28px;
  padding: 26px 0;
  border-bottom: 1px solid var(--tz-border-soft);
}
.plugin-sec:first-child {
  padding-top: 0;
}
.plugin-sec__meta {
  min-width: 0;
}
.plugin-sec__kicker {
  margin: 0;
  color: var(--tz-brand-deep);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.plugin-sec__title {
  margin: 8px 0 0;
  font-family: var(--tz-font-head);
  font-size: 17px;
  font-weight: 600;
}
.plugin-sec__desc {
  margin: 8px 0 0;
  color: var(--tz-text-2);
  font-size: 12.5px;
  line-height: 1.7;
}
.plugin-sec__panel {
  min-width: 0;
  border: 1px solid var(--tz-border-soft);
  border-radius: 10px;
  background: var(--tz-card-70);
  box-shadow: var(--tz-shadow-card);
  padding: 20px;
}
.plugin-sec__panel--plain {
  border: 0;
  background: none;
  box-shadow: none;
  padding: 0;
}

/* ---------- 表单字段 ---------- */
.plugin-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 22px;
}
.plugin-fieldbox {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.plugin-fieldbox--full {
  grid-column: 1 / -1;
}
.plugin-fieldbox__label {
  margin-bottom: 9px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
}
.plugin-fieldbox__labelrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 0;
}
.plugin-fieldbox__labelrow .plugin-fieldbox__label {
  margin-bottom: 0;
}
.plugin-fieldbox__value {
  color: var(--tz-brand-deep);
  font-size: 13px;
  font-weight: 500;
}
.plugin-fieldbox__hint {
  margin: 8px 0 0;
  color: var(--tz-text-2);
  font-size: 11.5px;
  line-height: 1.6;
}
.plugin-fields .plugin-select,
.plugin-fields .plugin-textarea {
  height: 36px;
  border-radius: 8px;
  background: transparent;
  box-shadow: var(--tz-shadow-sm);
}
.plugin-fields .plugin-textarea {
  height: auto;
  min-height: 92px;
  padding: 9px 11px;
  font-size: 13px;
  resize: vertical;
}

/* 只读滑杆(温度) */
.plugin-slider {
  position: relative;
  display: flex;
  align-items: center;
  height: 16px;
  margin-top: 15px;
}
.plugin-slider__rail {
  width: 100%;
  height: 6px;
  border-radius: 999px;
  background: var(--tz-primary-20);
  overflow: hidden;
}
.plugin-slider__fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--tz-accent);
}
.plugin-slider__thumb {
  position: absolute;
  top: 50%;
  width: 16px;
  height: 16px;
  margin-left: -8px;
  border-radius: 50%;
  border: 1px solid var(--tz-primary-50);
  background: var(--tz-panel);
  box-shadow: var(--tz-shadow-card);
  transform: translateY(-50%);
}

/* ---------- 内置工具开关 ---------- */
.plugin-tool-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.plugin-toolrow {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--tz-border-soft);
  background: var(--tz-card-55);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.plugin-toolrow:hover {
  border-color: var(--tz-primary-50);
}
.plugin-toolrow--on {
  border-color: var(--tz-primary-40);
  background: var(--tz-card-70);
}
.plugin-toolrow__icon {
  flex: none;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: var(--tz-primary-15);
  font-size: 15px;
  line-height: 1;
}
.plugin-toolrow__text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.plugin-toolrow__name {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 600;
}
.plugin-toolrow__code {
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--tz-muted-40);
  color: var(--tz-text-2);
  font-family: Consolas, 'Cascadia Code', Menlo, monospace;
  font-size: 11px;
  font-weight: 400;
}
.plugin-toolrow__desc {
  color: var(--tz-text-2);
  font-size: 11.5px;
  line-height: 1.65;
}
/* 开关本身：用原生 checkbox 加 appearance 收成滑块，省得再写一个组件 */
.plugin-toolrow__switch {
  flex: none;
  align-self: center;
  appearance: none;
  position: relative;
  width: 38px;
  height: 22px;
  margin: 0;
  border-radius: 999px;
  border: 1px solid var(--tz-border);
  background: var(--tz-panel-2);
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}
.plugin-toolrow__switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--tz-panel);
  box-shadow: var(--tz-shadow-sm);
  transition: transform 0.15s;
}
.plugin-toolrow__switch:checked {
  background: var(--tz-accent);
  border-color: var(--tz-accent);
}
.plugin-toolrow__switch:checked::after {
  transform: translateX(16px);
}
.plugin-tool-list__note {
  margin: 12px 0 0;
  color: var(--tz-text-2);
  font-size: 11.5px;
  line-height: 1.7;
}

/* ---------- 服务商卡 ---------- */
.plugin-pcard {
  border: 1px solid var(--tz-border-soft);
  border-radius: 10px;
  background: var(--tz-card-70);
  box-shadow: var(--tz-shadow-card);
  padding: 20px;
}
.plugin-pcard + .plugin-pcard {
  margin-top: 12px;
}
.plugin-pcard__head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.plugin-pvicon {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  background: var(--tz-primary-15);
  color: var(--tz-brand-deep);
}
.plugin-pvicon--sm {
  width: 32px;
  height: 32px;
  border-radius: 7px;
}
.plugin-pcard__id {
  flex: 1;
  min-width: 0;
}
.plugin-pcard__namerow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.plugin-pcard__name {
  margin: 0;
  font-family: var(--tz-font-head);
  font-size: 15px;
  font-weight: 600;
}
.plugin-pcard__badge {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--tz-primary-15);
  color: var(--tz-brand-deep);
  font-size: 11px;
  font-weight: 500;
}
.plugin-pcard__sub {
  margin: 3px 0 0;
  color: var(--tz-text-2);
  font-size: 12px;
}
.plugin-pcard__acts {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.plugin-pcard__acts .plugin-icon-btn.danger {
  color: var(--tz-danger);
  background: var(--tz-danger-soft);
}

/* 地址 / 密钥条 */
.plugin-pcard__meta {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 12px;
  margin-top: 16px;
  padding: 12px;
  border-radius: 8px;
  background: var(--tz-muted-40);
  color: var(--tz-text-2);
  font-size: 11.5px;
}
.plugin-pcard__field {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.plugin-pcard__field svg {
  flex: none;
  opacity: 0.75;
}
.plugin-pcard__trunc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: Consolas, 'Cascadia Code', Menlo, monospace;
}

/* 模型胶囊 */
.plugin-pcard__models {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}
.plugin-chip {
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid var(--tz-border-soft);
  background: color-mix(in srgb, var(--tz-panel) 60%, transparent);
  color: var(--tz-text);
  font-size: 12px;
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.plugin-chip:hover {
  border-color: var(--tz-primary-50);
}
.plugin-chip--on {
  border-color: var(--tz-accent);
  background: var(--tz-primary-15);
  color: var(--tz-brand-deep);
  font-weight: 500;
}
.plugin-pcard__test {
  margin-left: auto;
}

/* ---------- 添加服务商磁贴 ---------- */
.plugin-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
}
.plugin-tile {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-height: 84px;
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--tz-border-soft);
  background: var(--tz-card-55);
  text-align: left;
  transition: border-color 0.15s, background 0.15s;
}
.plugin-tile:hover {
  border-color: var(--tz-primary-50);
  background: var(--tz-card-70);
}
.plugin-tile__text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.plugin-tile__name {
  font-family: var(--tz-font-head);
  font-size: 13.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.plugin-tile__meta {
  margin-top: 4px;
  color: var(--tz-text-2);
  font-size: 11.5px;
  line-height: 1.5;
}
.plugin-tile__chev {
  flex: none;
  align-self: center;
  color: var(--tz-text-3);
  transition: transform 0.15s, color 0.15s;
}
.plugin-tile:hover .plugin-tile__chev {
  color: var(--tz-brand-deep);
  transform: translateX(2px);
}
.plugin-tile--custom {
  border-style: dashed;
  border-color: var(--tz-primary-40);
  background: var(--tz-primary-15);
}
.plugin-tile--custom:hover {
  background: var(--tz-primary-20);
}

.plugin-settings__empty {
  padding: 16px;
  border: 1px dashed var(--tz-border-soft);
  border-radius: 10px;
  background: var(--tz-card-55);
  color: var(--tz-text-2);
  font-size: 12.5px;
}

.plugin-settings__note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding-top: 20px;
  color: var(--tz-text-2);
  font-size: 11.5px;
  line-height: 1.7;
}
.plugin-settings__note svg {
  flex: none;
  margin-top: 2px;
  opacity: 0.8;
}

/* 窄窗口:标签列收起到内容上方 */
@media (max-width: 719px) {
  .plugin-sec {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .plugin-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
