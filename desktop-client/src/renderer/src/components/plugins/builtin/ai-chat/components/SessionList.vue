<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
import { computed, ref } from 'vue'
import {
  state,
  createSession,
  selectSession,
  removeSession,
  renameSession,
  isGenerating,
  goImage,
  goSettings,
  goVideo,
  imageModels,
  videoModels
} from '../core/store'
import { formatClock, dateGroupLabel } from '../core/util'

/** 后台配过生图模型时才给生图入口。 */
const hasImageModels = computed(() => imageModels().length > 0)
/** 生视频同理：没配模型时点进去只会看到一句「还没有生视频模型」。 */
const hasVideoModels = computed(() => videoModels().length > 0)

defineOptions({ name: 'SessionList' })

const editingId = ref(null)
const editingTitle = ref('')
const confirmRemove = ref(null)

/**
 * 被折叠起来的分组标签。
 *
 * 只活在组件内:折叠是一次「先把旧会话收起来」的临时动作，不该跨重启记成偏好——
 * 真记下来的话，下次打开插件发现某个日期分组是空着的，用户多半已经忘了自己折过。
 */
const collapsedGroups = ref(new Set())

function toggleGroup(label) {
  // 换一个新 Set 而不是原地改：Set 的增删不触发响应式，模板里那次 has() 不会重算。
  const next = new Set(collapsedGroups.value)
  if (next.has(label)) next.delete(label)
  else next.add(label)
  collapsedGroups.value = next
}

// 按日期分组的列表行(分组标题 + 会话项)
const rows = computed(() => {
  const out = []
  let lastGroup = ''
  let groupIndex = -1
  for (const session of state.sessions) {
    const group = dateGroupLabel(session.updatedAt)
    if (group !== lastGroup) {
      out.push({ type: 'group', label: group, count: 0 })
      groupIndex = out.length - 1
      lastGroup = group
    }
    // 折叠起来之后标题上要能看出这组里压着几条。
    out[groupIndex].count += 1
    out.push({ type: 'item', session, group })
  }
  return out
})

function startRename(session) {
  editingId.value = session.id
  editingTitle.value = session.title
}

/** 输入框挂载后自动聚焦并全选,便于直接改名。 */
function focusRenameInput(el) {
  if (el && typeof el.focus === 'function') {
    el.focus()
    if (typeof el.select === 'function') el.select()
  }
}

function commitRename(session) {
  if (editingId.value === session.id) {
    renameSession(session.id, editingTitle.value)
  }
  editingId.value = null
}

function cancelRename() {
  editingId.value = null
}

function onRemove(session) {
  if (isGenerating(session.id)) return
  if (confirmRemove.value !== session.id) {
    confirmRemove.value = session.id
    setTimeout(() => {
      if (confirmRemove.value === session.id) confirmRemove.value = null
    }, 2200)
    return
  }
  confirmRemove.value = null
  removeSession(session.id)
}
</script>

<template>
  <aside class="plugin-sessions">
    <!-- 品牌头 -->
    <div class="plugin-sessions__brand">
      <span class="plugin-sessions__logo">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.5 8.5 0 0 1-.9-3.8A8.38 8.38 0 0 1 12.5 3 8.38 8.38 0 0 1 21 11.5z" />
        </svg>
      </span>
      <div class="plugin-sessions__brand-text">
        <div class="plugin-sessions__name">AI 对话工作台</div>
        <div class="plugin-sessions__tagline">多模型对话</div>
      </div>
    </div>

    <!-- 新建会话 -->
    <div class="plugin-sessions__new">
      <button
        class="plugin-btn plugin-btn--primary plugin-sessions__new-btn"
        :disabled="state.generating"
        @click="createSession()"
      >
        ＋ 新建会话
      </button>
    </div>

    <!-- 会话分组标题 -->
    <div class="plugin-sessions__section">
      <span>会话</span>
      <span class="plugin-sessions__count">{{ state.sessions.length }}</span>
    </div>

    <!-- 会话列表(按日期分组) -->
    <nav class="plugin-sessions__list plugin-scroll">
      <template v-if="rows.length">
        <template v-for="(row, idx) in rows" :key="row.type + ':' + (row.session ? row.session.id : row.label + idx)">
          <button
            v-if="row.type === 'group'"
            type="button"
            class="plugin-sessions__group"
            :class="{ collapsed: collapsedGroups.has(row.label) }"
            :title="collapsedGroups.has(row.label) ? '展开该分组' : '折叠该分组'"
            @click="toggleGroup(row.label)"
          >
            <svg class="plugin-sessions__group-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M6 9l6 6 6-6" />
            </svg>
            <span class="plugin-sessions__group-label">{{ row.label }}</span>
            <span v-if="collapsedGroups.has(row.label)" class="plugin-sessions__group-count">{{ row.count }}</span>
          </button>

          <div
            v-else-if="!collapsedGroups.has(row.group)"
            class="plugin-session"
            :class="{
              active: row.session.id === state.activeId,
              generating: isGenerating(row.session.id),
              editing: editingId === row.session.id
            }"
            @click="selectSession(row.session.id)"
          >
            <!-- 标题区:查看态是文字,改名态就地变成输入框(高度不变) -->
            <div class="plugin-session__main">
              <input
                v-if="editingId === row.session.id"
                :ref="focusRenameInput"
                v-model="editingTitle"
                class="plugin-session__rename"
                @click.stop
                @keydown.enter="commitRename(row.session)"
                @keydown.esc="cancelRename()"
                @blur="cancelRename()"
              />
              <div
                v-else
                class="plugin-session__title"
                title="双击可改名"
                @dblclick.stop="startRename(row.session)"
              >
                {{ row.session.title || '新对话' }}
                <span v-if="isGenerating(row.session.id)" class="plugin-session__gen">生成中</span>
              </div>
              <div class="plugin-session__meta">
                {{ formatClock(row.session.updatedAt) }}
                <span v-if="row.session.messages.length">
                  · {{ row.session.messages.length }} 条
                </span>
              </div>
            </div>

            <!-- 操作区:改名态是 ✔ / ✖,否则是改名与删除 -->
            <div class="plugin-session__ops">
              <template v-if="editingId === row.session.id">
                <button
                  class="plugin-icon-btn plugin-session__op plugin-session__op--ok"
                  title="保存"
                  @mousedown.prevent
                  @click.stop="commitRename(row.session)"
                >
                  ✔
                </button>
                <button
                  class="plugin-icon-btn plugin-session__op"
                  title="取消"
                  @mousedown.prevent
                  @click.stop="cancelRename()"
                >
                  ✖
                </button>
              </template>
              <template v-else>
                <button
                  class="plugin-icon-btn plugin-session__op"
                  title="改名"
                  @click.stop="startRename(row.session)"
                >
                  ✎
                </button>
                <button
                  class="plugin-icon-btn plugin-session__op"
                  :class="{ confirm: confirmRemove === row.session.id }"
                  :title="confirmRemove === row.session.id ? '再次点击确认删除' : '删除会话'"
                  :disabled="state.generating"
                  @click.stop="onRemove(row.session)"
                >
                  {{ confirmRemove === row.session.id ? '✓' : '✕' }}
                </button>
              </template>
            </div>
          </div>
        </template>
      </template>
      <div v-else class="plugin-sessions__empty">
        <p class="plugin-sessions__empty-icon">💬</p>
        <p class="plugin-hint">还没有会话,<br />点上方「新建会话」开始</p>
      </div>
    </nav>

    <!-- 底部:生图与设置 -->
    <div class="plugin-sessions__foot">
      <!-- 只有后台标过生图模型时才出现：没配的话点进去也只会看到一句「还没有生图模型」。 -->
      <button v-if="hasImageModels" class="plugin-sessions__setting" @click="goImage()">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
             stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="M21 16l-5-5-6 6-3-3-4 4" />
        </svg>
        生图
      </button>
      <button v-if="hasVideoModels" class="plugin-sessions__setting" @click="goVideo()">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
             stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="6" width="13" height="12" rx="2" />
          <path d="M16 10.5l5-3v9l-5-3z" />
        </svg>
        生视频
      </button>
      <button class="plugin-sessions__setting" @click="goSettings()">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
             stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H2a2 2 0 110-4h.09A1.65 1.65 0 004.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 3.68 1.65 1.65 0 0010 2.17V2a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 8v0a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
        </svg>
        设置
      </button>
    </div>
  </aside>
</template>

<style scoped>
.plugin-sessions {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--tz-sidebar);
  border-right: 1px solid var(--tz-border);
}

/* 品牌头 */
.plugin-sessions__brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 16px 12px;
}
.plugin-sessions__logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: linear-gradient(135deg, #0b8acb, var(--tz-accent));
  color: #fff;
  flex: none;
}
.plugin-sessions__logo svg {
  width: 18px;
  height: 18px;
}
.plugin-sessions__name {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
}
.plugin-sessions__tagline {
  font-size: 12px;
  color: var(--tz-text-3);
  margin-top: 2px;
}

/* 新建 */
.plugin-sessions__new {
  padding: 4px 14px 10px;
}
.plugin-sessions__new-btn {
  width: 100%;
  justify-content: center;
  min-height: 40px;
  font-size: 14px;
  border-radius: 10px;
}

/* 会话分组标题 */
.plugin-sessions__section {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 18px 8px;
  color: var(--tz-text-3);
  font-size: 12px;
}
.plugin-sessions__count {
  font-variant-numeric: tabular-nums;
}

/* 列表 */
.plugin-sessions__list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 10px 10px;
}
/* 分组头做成可点的折叠开关：整行都是热区，别只让那枚小箭头可点。 */
.plugin-sessions__group {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 10px 8px 4px;
  color: var(--tz-text-3);
  font-size: 12px;
  text-align: left;
  background: transparent;
  cursor: pointer;
  border-radius: 6px;
}
.plugin-sessions__group:hover {
  color: var(--tz-text-2);
}
.plugin-sessions__group-caret {
  width: 11px;
  height: 11px;
  flex: none;
  transition: transform 0.15s;
}
/* 折叠时箭头转向右侧，一眼看出这组是收着的。 */
.plugin-sessions__group.collapsed .plugin-sessions__group-caret {
  transform: rotate(-90deg);
}
.plugin-sessions__group-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 折起来之后在标题右侧标出压了多少条，省得为了看一眼数量又展开。 */
.plugin-sessions__group-count {
  flex: none;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--tz-panel-2);
  color: var(--tz-text-3);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.plugin-session {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 9px 8px 9px 12px;
  margin-bottom: 2px;
  border-radius: 10px;
  border: 1px solid transparent;
  cursor: pointer;
  user-select: none;
  transition: background 0.15s, border-color 0.15s, box-shadow 0.15s;
}
.plugin-session:hover {
  background: var(--tz-panel-2);
}
.plugin-session.active {
  background: var(--tz-panel);
  border-color: var(--tz-border);
  box-shadow: 0 1px 2px rgba(16, 44, 68, 0.06);
}
.plugin-session.generating .plugin-session__title {
  color: var(--tz-accent);
}
.plugin-session__main {
  flex: 1;
  min-width: 0;
}
.plugin-session__title {
  font-size: 14px;
  line-height: 20px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.plugin-session__gen {
  margin-left: 4px;
  color: var(--tz-accent);
  font-size: 11px;
}
.plugin-session__meta {
  margin-top: 2px;
  color: var(--tz-text-3);
  font-size: 12px;
}
.plugin-session__ops {
  display: none;
  gap: 1px;
  flex: none;
}
.plugin-session:hover .plugin-session__ops,
.plugin-session.active .plugin-session__ops,
.plugin-session.editing .plugin-session__ops {
  display: flex;
}
.plugin-session__op {
  width: 22px;
  height: 22px;
  font-size: 11px;
}
.plugin-session__op--ok {
  color: var(--tz-accent);
  font-weight: 700;
}
.plugin-session__op.confirm {
  color: var(--tz-accent-ink);
  background: var(--tz-danger);
}
/* 就地改名输入框:与标题同高,避免条目高度变化 */
.plugin-session__rename {
  display: block;
  width: 100%;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--tz-accent);
  border-radius: 6px;
  background: var(--tz-panel);
  color: var(--tz-text);
  font-size: 14px;
  line-height: 18px;
  outline: none;
}

.plugin-sessions__empty {
  padding: 26px 10px;
  text-align: center;
  line-height: 1.8;
}
.plugin-sessions__empty-icon {
  margin: 0 0 6px;
  font-size: 30px;
}

/* 底部 */
.plugin-sessions__foot {
  padding: 10px 14px 12px;
  border-top: 1px solid var(--tz-border);
}
.plugin-sessions__foot .plugin-btn {
  width: 100%;
  justify-content: flex-start;
  gap: 8px;
  min-height: 36px;
  background: transparent;
  border-color: transparent;
  color: var(--tz-text-2);
}
.plugin-sessions__foot .plugin-btn:hover {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
.plugin-sessions__setting {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 5px 10px;
  border-radius: 10px;
  color: var(--tz-text-2);
  font-size: 13px;
  transition: background 0.15s, color 0.15s;
}
.plugin-sessions__setting:hover {
  background: var(--tz-panel-2);
  color: var(--tz-text);
}
</style>
