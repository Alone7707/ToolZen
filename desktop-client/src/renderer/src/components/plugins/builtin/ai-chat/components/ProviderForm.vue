<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
import { computed, nextTick, reactive, ref } from 'vue'
import { PROVIDER_PRESETS, presetProvider, blankProvider, kindMeta } from '../core/presets'
import { testProvider, listProviderModels } from '../core/providers'
import { toast } from '../core/toast'
// 协议选择器自绘：原生 <option> 里放不了各家官方标志的内联 svg。
import KindSelect from './KindSelect.vue'

defineOptions({ name: 'ProviderForm' })

const props = defineProps({
  /** 编辑已有服务商时传入。 */
  provider: { type: Object, default: null },
  /** 从官方预设新增时传入的预设 key;为空表示自定义。 */
  presetKey: { type: String, default: '' }
})

const emit = defineEmits(['save', 'cancel'])

function deepClone(value) {
  if (value == null) return value
  return JSON.parse(JSON.stringify(value))
}

/**
 * 密钥清单 → 多行文本。
 *
 * 老数据只有单个 apiKey 时也要能显示出来（编辑旧服务商不该看到空框）。
 */
function keysToText(provider) {
  const list = Array.isArray(provider && provider.apiKeys) && provider.apiKeys.length
    ? provider.apiKeys
    : provider && provider.apiKey
      ? [provider.apiKey]
      : []
  return list.join('\n')
}

/**
 * 多行文本 → 密钥清单。
 *
 * 一行一个：去空行、去首尾空白、去重复，保持顺序（顺序就是轮询顺序）。
 */
function parseKeys(text) {
  const keys = []
  const seen = new Set()
  for (const line of String(text || '').split(/\r?\n/)) {
    // 零宽字符一并去掉：粘贴密钥时常带进来，肉眼看不出来但会让上游判成 invalid。
    const key = line.replace(/[\s\u200b-\u200f\ufeff]/g, '')
    if (!key || seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  return keys
}

function seed() {
  if (props.provider) {
    const cloned = deepClone(props.provider)
    // 表单用多行文本编辑密钥；提交时再拆回清单。
    cloned.apiKeysText = keysToText(cloned)
    return cloned
  }
  if (props.presetKey) return { ...presetProvider(props.presetKey), apiKeysText: '' }
  return { ...blankProvider('openai'), apiKeysText: '' }
}

// “候选模型池”:由「⚡ 获取模型」拉取(或官方预设自带)得到,供每行的下拉选择,
// 但不会自动写进模型列表 —— 模型列表只记录用户最终选定保留的模型。
const candidateModels = ref([])
// 候选模型对应的协议;kind 改变后候选池作废,需重新获取。
let candidateKind = ''
const presetForSeed = props.presetKey ? PROVIDER_PRESETS.find((p) => p.key === props.presetKey) : null
if (presetForSeed) {
  candidateModels.value = presetForSeed.models.map((m) => ({ ...m }))
  candidateKind = presetForSeed.kind
}

const draft = reactive(seed())
const advancedOpen = ref(false)
const testing = ref(false)
const modelsLoading = ref(false)
// 行内“选模型”小方块下拉:打开行号 / 弹出位置 / 是否打开
const pickOpen = ref(false)
const pickForRow = ref(null)
const pickPos = ref({ top: 0, left: 0 })
const pickQuery = ref('')
// 候选列表的搜索词。候选动辄几十上百个（上游 /models 全量返回），没有搜索只能一路翻。
const pickSearchEl = ref(null)
// 搜索输入框，展开时把光标放进去。

/** 过滤后的候选：显示名与模型 ID 都算，用户记得住哪个就搜哪个。 */
const pickCandidates = computed(() => {
  const keyword = pickQuery.value.trim().toLowerCase()
  // 当前搜索词。
  if (!keyword) return candidateModels.value
  return candidateModels.value.filter(
    (item) => String(item.label || '').toLowerCase().includes(keyword) || String(item.id || '').toLowerCase().includes(keyword)
  )
})
let lastBaseWhenKindChanged = ''

// 用户修改 kind 后,若地址仍是上个协议的示例,清空以免误配
function onKindChange() {
  const meta = kindMeta(draft.kind)
  if (!draft.baseUrl || draft.baseUrl === lastBaseWhenKindChanged) {
    draft.baseUrl = ''
  }
  lastBaseWhenKindChanged = ''
  // 协议切换后,旧候选池不再适用
  if (candidateKind && candidateKind !== draft.kind) {
    candidateModels.value = []
    candidateKind = ''
  }
}

function useKindPreset() {
  lastBaseWhenKindChanged = ''
}

const meta = computed(() => kindMeta(draft.kind))

const missing = computed(() => {
  const list = []
  if (!String(draft.name || '').trim()) list.push('服务商名称')
  if (!String(draft.baseUrl || '').trim()) list.push('Base URL 服务地址')
  if ((draft.kind === 'anthropic' || draft.kind === 'gemini') && !parseKeys(draft.apiKeysText).length) {
    list.push('API Key')
  }
  const validModels = (draft.models || []).filter((m) => String(m.id || '').trim())
  if (!validModels.length) list.push('至少一个模型')
  return list
})
const canSave = computed(() => !missing.value.length)

// 能否一键拉取模型:至少要有地址;Anthropic / Gemini 必须有 Key
const canFetchModels = computed(() => {
  if (!String(draft.baseUrl || '').trim()) return false
  if ((draft.kind === 'anthropic' || draft.kind === 'gemini') && !parseKeys(draft.apiKeysText).length) {
    return false
  }
  return true
})

function addModel() {
  draft.models.push({ id: '', label: '' })
}
function removeModel(index) {
  draft.models.splice(index, 1)
  if (pickForRow.value === index) closePick()
}

/** 行内小方块下拉:点击切换打开,并按可用空间自动选择向下/向上弹出。 */
function onTogglePick(event, index) {
  if (!candidateModels.value.length) {
    toast('暂无候选模型,请先点「⚡ 获取模型」')
    return
  }
  if (pickOpen.value && pickForRow.value === index) {
    closePick()
    return
  }
  const rect = event.currentTarget.getBoundingClientRect()
  const GAP = 6
  const MARGIN = 8
  const POP_W = 264
  const spaceBelow = window.innerHeight - rect.bottom
  const spaceAbove = rect.top
  const goUp = spaceBelow < spaceAbove
  // 弹出方向可用高度不足时,限制弹层最大高度并让列表内部滚动
  const maxHeight = Math.max(120, Math.min(300, (goUp ? spaceAbove : spaceBelow) - GAP - MARGIN))
  const left = Math.max(MARGIN, Math.min(rect.left, window.innerWidth - POP_W - MARGIN))
  pickPos.value = goUp
    ? { up: true, bottom: window.innerHeight - rect.top + GAP, left, maxHeight }
    : { up: false, top: rect.bottom + GAP, left, maxHeight }
  pickForRow.value = index
  pickQuery.value = ''
  pickOpen.value = true
  // 展开后把光标放进搜索框：想筛就打字，不想筛直接点也行。
  void nextTick(() => pickSearchEl.value?.focus())
}

function closePick() {
  pickOpen.value = false
  pickForRow.value = null
  // 收起时清掉搜索词，下次打开又是完整清单。
  pickQuery.value = ''
}

/** 卡片滚动时收起候选弹层,避免锚点错位。 */
function onCardScroll() {
  if (pickOpen.value) closePick()
}

/** 把计算好的弹层位置(向上用 bottom,向下用 top)转为样式。 */
const pickStyle = computed(() => {
  const p = pickPos.value
  const style = { left: `${p.left}px`, maxHeight: `${p.maxHeight}px`, width: '264px' }
  if (p.up) style.bottom = `${p.bottom}px`
  else style.top = `${p.top}px`
  return style
})

/** 在弹出的候选列表里选中一项,回填该行“展示名 / 模型 ID”。 */
function chooseCandidate(item) {
  const index = pickForRow.value
  closePick()
  if (index == null || !draft.models[index]) return
  const duplicated = draft.models.some(
    (m, i) => i !== index && String(m.id || '').trim() && String(m.id || '').trim() === item.id
  )
  if (duplicated) {
    toast(`模型 ${item.id} 已在列表中,请勿重复添加`)
    return
  }
  draft.models[index].label = item.label || item.id
  draft.models[index].id = item.id
}

function addHeader() {
  draft.headers.push({ key: '', value: '' })
}
function removeHeader(index) {
  draft.headers.splice(index, 1)
}

function toPlain() {
  return {
    id: draft.id,
    name: draft.name,
    kind: draft.kind,
    preset: draft.preset || 'custom',
    baseUrl: draft.baseUrl,
    // 多行文本 → 密钥清单（一行一个，顺序即轮询顺序）。
    apiKeys: parseKeys(draft.apiKeysText),
    headers: (draft.headers || [])
      .filter((h) => String(h.key || '').trim())
      .map((h) => ({ key: String(h.key).trim(), value: String(h.value || '') })),
    models: (draft.models || [])
      .map((m) => {
        const id = String(m.id || '').trim()
        if (!id) return null
        return { id, label: String(m.label || '').trim() || id }
      })
      .filter(Boolean)
  }
}

function onSave() {
  if (!canSave.value) return
  emit('save', toPlain())
}

function onCancel() {
  emit('cancel')
}

/** 组装一个供网络层使用的 provider 精简对象(不含本地 models 编辑状态)。 */
function providerLike() {
  return {
    kind: draft.kind,
    baseUrl: draft.baseUrl,
    apiKeys: parseKeys(draft.apiKeysText),
    headers: (draft.headers || []).map((h) => ({ key: h.key, value: h.value }))
  }
}

/** 一键拉取服务商支持的模型,放入“候选池”供每行下拉选择(不自动填入列表)。 */
async function fetchModels() {
  if (modelsLoading.value || testing.value || !canFetchModels.value) return
  modelsLoading.value = true
  try {
    const items = await listProviderModels(providerLike())
    if (!items.length) {
      toast('该接口没有返回可用模型,请手动添加', 4000)
      return
    }
    candidateModels.value = items
    candidateKind = draft.kind
    toast(`已获取 ${items.length} 个候选模型,可在每行小方块中选择`, 4000)
  } catch (error) {
    toast(`获取失败:${error && error.message ? error.message : error}`, 6000)
  } finally {
    modelsLoading.value = false
  }
}

async function onTest() {
  if (!draft.baseUrl || !(draft.models || []).some((m) => String(m.id).trim())) {
    toast('请先填写 Base URL 并添加至少一个模型')
    return
  }
  testing.value = true
  try {
    const model = (draft.models || []).find((m) => String(m.id).trim())
    const answer = await testProvider(providerLike(), String(model.id).trim())
    toast(`连接成功:${answer && answer.length > 80 ? answer.slice(0, 80) + '…' : answer}`, 4000)
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    toast(`连接失败:${message}`, 6000)
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="plugin-pform" @keydown.esc="onCancel">
    <div class="plugin-pform__backdrop" @click.self="onCancel" />

    <div
      class="plugin-pform__card plugin-scroll"
      role="dialog"
      aria-modal="true"
      @scroll.passive="onCardScroll"
    >
      <header class="plugin-pform__head">
        <h3 class="plugin-pform__title">{{ draft.id ? '编辑服务商' : '新增服务商' }}</h3>
        <button class="plugin-icon-btn" title="关闭" @click="onCancel">✕</button>
      </header>

      <div class="plugin-pform__body">
        <!-- 名称与协议 -->
        <div class="plugin-pform__grid">
          <label class="plugin-field">
            <span class="plugin-field-label">名称 *</span>
            <input v-model="draft.name" class="plugin-input" placeholder="如:我的 DeepSeek" />
          </label>
          <label class="plugin-field">
            <span class="plugin-field-label">接口协议</span>
            <KindSelect v-model="draft.kind" :hint="meta.hint" @change="onKindChange" />
          </label>
        </div>

        <p class="plugin-hint plugin-pform__kind-hint">{{ meta.hint }}</p>

        <!-- 地址与密钥 -->
        <label class="plugin-field">
          <span class="plugin-field-label">Base URL 服务地址 *</span>
          <input
            v-model="draft.baseUrl"
            class="plugin-input"
            :placeholder="meta.placeholder"
            @input="useKindPreset"
          />
          <span class="plugin-hint">示例:{{ meta.placeholder }}</span>
        </label>

        <label class="plugin-field">
          <span class="plugin-field-label">API Key</span>
          <textarea
            v-model="draft.apiKeysText"
            class="plugin-input plugin-pform__keys"
            rows="3"
            spellcheck="false"
            :placeholder="(draft.kind === 'anthropic' || draft.kind === 'gemini') ? '必填；一行一个可填多个' : '服务商要求则填写；一行一个可填多个'"
          ></textarea>
          <span class="plugin-hint">一行一个。某个密钥被限流或失效时会自动换下一个。</span>
        </label>

        <!-- 模型列表 -->
        <div class="plugin-pform__block">
          <div class="plugin-pform__block-head">
            <span class="plugin-field-label">模型列表(至少 1 个)</span>
            <div class="plugin-pform__block-actions">
              <button
                class="plugin-btn plugin-btn--xs plugin-btn--ghost"
                title="从该服务商接口拉取支持的模型作为候选(不自动填入下方列表)"
                :disabled="modelsLoading || testing || !canFetchModels"
                @click="fetchModels"
              >
                {{ modelsLoading ? '获取中…' : '⚡ 获取模型' }}
              </button>
              <button
                class="plugin-btn plugin-btn--xs plugin-btn--ghost"
                :disabled="modelsLoading"
                @click="addModel"
              >
                ＋ 添加模型
              </button>
            </div>
          </div>
          <p v-if="!draft.models.length" class="plugin-hint plugin-pform__empty-models">
            暂无模型。可点「⚡ 获取模型」后,在每行小方块中选择要保留的模型;或点「＋ 添加模型」手动填写。
          </p>
          <div
            v-for="(model, index) in draft.models"
            :key="index"
            class="plugin-pform__model-row"
          >
            <input
              v-model="model.label"
              class="plugin-input"
              placeholder="展示名,如 GPT-4o"
            />
            <input
              v-model="model.id"
              class="plugin-input plugin-pform__model-id"
              placeholder="模型 ID,如 gpt-4o"
            />
            <button
              type="button"
              class="plugin-pform__pick-btn"
              :class="{ open: pickOpen && pickForRow === index }"
              :title="candidateModels.length ? '从候选模型中选择' : '先点⚡获取模型'"
              :disabled="modelsLoading"
              @click.stop="onTogglePick($event, index)"
            >
              {{ pickOpen && pickForRow === index ? '▲' : '▼' }}
            </button>
            <button
              class="plugin-icon-btn"
              title="删除该模型"
              @click="removeModel(index)"
            >
              ✕
            </button>
          </div>
        </div>

        <!-- 高级:自定义请求头 -->
        <div class="plugin-pform__block">
          <button class="plugin-btn plugin-btn--xs plugin-btn--ghost" @click="advancedOpen = !advancedOpen">
            {{ advancedOpen ? '收起' : '展开' }} 高级:自定义请求头
          </button>
          <div v-if="advancedOpen" class="plugin-pform__advanced">
            <p class="plugin-hint">
              部分网关需要额外鉴权头(如 x-api-key / 组织 ID)。会覆盖同名默认头,请谨慎。
            </p>
            <div v-for="(header, index) in draft.headers" :key="index" class="plugin-pform__header-row">
              <input v-model="header.key" class="plugin-input" placeholder="请求头名,如 X-Org-Id" />
              <input v-model="header.value" class="plugin-input" placeholder="值" />
              <button class="plugin-icon-btn" @click="removeHeader(index)">✕</button>
            </div>
            <button class="plugin-btn plugin-btn--xs plugin-btn--ghost" @click="addHeader">
              ＋ 添加请求头
            </button>
          </div>
        </div>

        <p v-if="missing.length" class="plugin-pform__missing">
          还缺少:{{ missing.join('、') }}
        </p>
      </div>

      <footer class="plugin-pform__foot">
        <span class="plugin-hint plugin-pform__sec">
          API Key 仅存于本机插件存储;浏览器跨域由服务商决定。
        </span>
        <div class="plugin-pform__actions">
          <button class="plugin-btn plugin-btn--ghost" @click="onCancel">取消</button>
          <button
            class="plugin-btn plugin-btn--ghost"
            :disabled="testing || !draft.baseUrl"
            @click="onTest"
          >
            {{ testing ? '测试中…' : '测试连接' }}
          </button>
          <button class="plugin-btn plugin-btn--primary" :disabled="!canSave" @click="onSave">
            保存
          </button>
        </div>
      </footer>
    </div>

    <!-- 行内“选模型”候选弹层 -->
    <div
      v-if="pickOpen && pickForRow !== null"
      class="plugin-pform__pick-scrim"
      @click="closePick"
      @contextmenu.prevent="closePick"
    />
    <div
      v-if="pickOpen && pickForRow !== null && candidateModels.length"
      class="plugin-pform__pick-pop"
      :style="pickStyle"
    >
      <div class="plugin-pform__pick-title">候选模型 · 点击填入本行</div>
      <!-- 上游 /models 常常一次回几十上百个，没有搜索只能一路翻 -->
      <div class="plugin-pform__pick-search">
        <svg class="plugin-pform__pick-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          ref="pickSearchEl"
          v-model="pickQuery"
          class="plugin-pform__pick-search-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="搜索模型…"
          aria-label="搜索模型"
          @keydown.escape.stop="closePick"
        />
        <button v-if="pickQuery" type="button" class="plugin-pform__pick-search-clear" title="清空" @click.stop="pickQuery = ''">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      </div>
      <div class="plugin-pform__pick-list plugin-scroll">
        <button
          v-for="c in pickCandidates"
          :key="c.id"
          type="button"
          class="plugin-pform__pick-item"
          @click.stop="chooseCandidate(c)"
        >
          <span class="plugin-pform__pick-label">{{ c.label || c.id }}</span>
          <span class="plugin-pform__pick-id">{{ c.id }}</span>
        </button>
        <p v-if="!pickCandidates.length" class="plugin-pform__pick-empty">没有匹配「{{ pickQuery.trim() }}」的模型</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.plugin-pform {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
}
.plugin-pform__backdrop {
  position: absolute;
  inset: 0;
  background: rgba(14, 18, 24, 0.45);
  backdrop-filter: blur(1px);
}
.plugin-pform__card {
  position: relative;
  width: min(600px, 100%);
  max-height: calc(100vh - 36px);
  overflow-y: auto;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  border-radius: 12px;
  box-shadow: var(--tz-shadow);
  display: flex;
  flex-direction: column;
}
.plugin-pform__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid var(--tz-border);
}
.plugin-pform__title {
  margin: 0;
  font-size: 15px;
}
.plugin-pform__body {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.plugin-pform__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.plugin-field {
  display: block;
  min-width: 0;
}
.plugin-pform__kind-hint {
  margin-top: -4px;
}
/* 密钥文本域：等宽字体便于核对，且高度够看清两三个 key。 */
.plugin-pform__keys {
  min-height: 62px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.5;
}
.plugin-pform__block {
  border: 1px solid var(--tz-border);
  border-radius: 9px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--tz-panel-3);
}
.plugin-pform__block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.plugin-pform__block-head .plugin-field-label {
  margin: 0;
}
.plugin-pform__block-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.plugin-pform__model-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr) 32px auto;
  gap: 8px;
  align-items: center;
}
.plugin-pform__header-row {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 8px;
  align-items: center;
}
.plugin-pform__empty-models {
  margin: 0;
}

/* 行内“选模型”小方块按钮 */
.plugin-pform__pick-btn {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  border: 1px solid var(--tz-border);
  background: var(--tz-panel);
  color: var(--tz-text-2);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}
.plugin-pform__pick-btn:hover:not(:disabled) {
  border-color: var(--tz-accent);
  color: var(--tz-accent);
}
.plugin-pform__pick-btn.open {
  border-color: var(--tz-accent);
  color: var(--tz-accent);
  background: var(--tz-accent-soft);
}
.plugin-pform__pick-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 候选弹层 */
.plugin-pform__pick-scrim {
  position: fixed;
  inset: 0;
  z-index: 115;
}
.plugin-pform__pick-pop {
  position: fixed;
  z-index: 120;
  width: 264px;
  max-height: 300px;
  display: flex;
  flex-direction: column;
  background: var(--tz-panel);
  border: 1px solid var(--tz-border);
  border-radius: 10px;
  box-shadow: var(--tz-shadow);
  overflow: hidden;
}
.plugin-pform__pick-title {
  padding: 6px 10px;
  font-size: 11px;
  color: var(--tz-text-3);
  border-bottom: 1px solid var(--tz-border);
  background: var(--tz-panel-3);
  flex: none;
}
/* 搜索框固定在滚动区之外，列表翻到底也还看得见 */
.plugin-pform__pick-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 6px 10px;
  border-bottom: 1px solid var(--tz-border);
  color: var(--tz-text-3);
}
.plugin-pform__pick-search-icon {
  flex: none;
  width: 13px;
  height: 13px;
}
.plugin-pform__pick-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--tz-text);
  font-size: 12px;
  line-height: 1.6;
}
.plugin-pform__pick-search-input::placeholder {
  color: var(--tz-text-3);
}
.plugin-pform__pick-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: var(--tz-text-3);
}
.plugin-pform__pick-search-clear:hover {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.plugin-pform__pick-search-clear svg {
  width: 11px;
  height: 11px;
}
.plugin-pform__pick-empty {
  margin: 0;
  padding: 14px 10px;
  color: var(--tz-text-3);
  font-size: 12px;
  text-align: center;
}
.plugin-pform__pick-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.plugin-pform__pick-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: 100%;
  text-align: left;
  padding: 6px 10px;
  background: none;
  border: 0;
  border-bottom: 1px solid var(--tz-panel-2);
  cursor: pointer;
}
.plugin-pform__pick-item:last-child {
  border-bottom: 0;
}
.plugin-pform__pick-item:hover {
  background: var(--tz-accent-soft);
}
.plugin-pform__pick-label {
  font-size: 13px;
  color: var(--tz-text);
}
.plugin-pform__pick-id {
  margin-top: 1px;
  font-size: 11px;
  color: var(--tz-text-3);
  font-family: Consolas, 'Cascadia Code', monospace;
  word-break: break-all;
}
.plugin-pform__model-id {
  font-family: Consolas, 'Cascadia Code', monospace;
}
.plugin-pform__advanced {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.plugin-pform__missing {
  margin: 0;
  color: var(--tz-danger);
  font-size: 12px;
}
.plugin-pform__tip {
  margin: 0;
  color: var(--tz-text-2);
  font-size: 12px;
  line-height: 1.7;
  background: var(--tz-accent-soft);
  border-radius: 8px;
  padding: 8px 10px;
}
.plugin-pform__test {
  margin: 0;
  font-size: 12px;
  word-break: break-word;
}
.plugin-pform__test.ok {
  color: #1a9e57;
}
.plugin-pform__test.fail {
  color: var(--tz-danger);
}
.plugin-pform__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--tz-border);
}
.plugin-pform__sec {
  flex: 1;
}
.plugin-pform__actions {
  display: flex;
  gap: 8px;
}

@media (max-width: 560px) {
  .plugin-pform__grid {
    grid-template-columns: 1fr;
  }
}
</style>
