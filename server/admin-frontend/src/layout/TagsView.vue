<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CloseOutlined } from '@ant-design/icons-vue'
import {
  closeAll,
  closeOthers,
  closeTag,
  refreshTag,
  tags,
  type TagView
} from '../stores/tagsView'

/**
 * 页签栏（桌面端专用，纯展示 + 交互）。
 *
 * 页签的收录在外壳 layout/index.vue 里做，不在这里：手机端这个组件会被 v-if 掉，
 * 收集逻辑跟着走的话 keep-alive 会静默失效（include 是从 tags 派生的）。
 *
 * 是否缓存由路由 meta.keepAlive 决定，右键菜单里刻意不放缓存开关：
 * 缓存与否是页面自身的属性（有筛选态的值得留，实时看板不该留），
 * 交给用户逐个页签去拨，只会拨出「为什么这页没刷新」的困惑。
 */

const route = useRoute()
// 当前路由。
const router = useRouter()
// 路由实例。

const contextName = ref('')
// 右键命中的页签名。右键菜单里的动作都作用于它，而不是当前激活页。
// 存名字而不是对象：页签被关掉后对象会失效，名字查不到自然就是空操作。

/** 某个页签是否处于激活态。 */
function isActive(tag: TagView): boolean {
  return tag.name === route.name
}

/** 右键菜单当前作用的页签；页签已被关掉时为 null。 */
const contextTag = computed(() => tags.value.find((tag) => tag.name === contextName.value) || null)

/** 点页签跳转。已经在这一页就什么都不做，免得 push 相同路径报警告。 */
function handleSelect(tag: TagView): void {
  if (!isActive(tag)) router.push(tag.fullPath)
}

/** 关闭页签；关掉的是当前页时才需要跳到接替的那一页。 */
function handleClose(tag: TagView): void {
  const wasActive = isActive(tag)
  // 关的是不是当前页。
  const next = closeTag(tag.name)
  // 接替的页签。
  if (wasActive && next) router.push(next.fullPath)
}

/** 刷新页签对应的页面：丢缓存 + 重挂组件。 */
async function handleRefresh(tag: TagView): Promise<void> {
  if (!isActive(tag)) await router.push(tag.fullPath)
  await refreshTag(tag)
}

/** 关闭其他页签，并把当前页切到留下的那一个。 */
function handleCloseOthers(tag: TagView): void {
  closeOthers(tag.name)
  if (!isActive(tag)) router.push(tag.fullPath)
}

/** 关闭所有可关闭的页签，跳到剩下的固定页签。 */
function handleCloseAll(): void {
  const next = closeAll()
  // 剩下的最后一个页签。
  if (next && next.name !== route.name) router.push(next.fullPath)
}
</script>

<template>
  <div class="tags-view">
    <a-dropdown :trigger="['contextmenu']">
      <div class="strip">
        <div
          v-for="tag in tags"
          :key="tag.name"
          class="tag"
          :class="{ active: isActive(tag) }"
          @click="handleSelect(tag)"
          @contextmenu="contextName = tag.name"
        >
          <span class="dot" />
          <span class="label">{{ tag.title }}</span>
          <CloseOutlined v-if="!tag.affix" class="close" @click.stop="handleClose(tag)" />
        </div>
      </div>

      <template #overlay>
        <a-menu>
          <template v-if="contextTag">
            <a-menu-item key="refresh" @click="handleRefresh(contextTag)">刷新页面</a-menu-item>
            <a-menu-item key="close" :disabled="contextTag.affix" @click="handleClose(contextTag)">
              关闭
            </a-menu-item>
            <a-menu-item key="others" @click="handleCloseOthers(contextTag)">关闭其他</a-menu-item>
            <a-menu-item key="all" @click="handleCloseAll">关闭所有</a-menu-item>
          </template>
        </a-menu>
      </template>
    </a-dropdown>
  </div>
</template>

<style scoped>
.tags-view {
  background: var(--tag-bg);
  border-bottom: 1px solid var(--border);
  transition: background-color 0.2s, border-color 0.2s;
}

.strip {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 40px;
  padding: 0 12px;
  overflow-x: auto;
  overflow-y: hidden;
  /* 页签横向溢出时能滑，但不要挤出一条常驻滚动条。 */
  scrollbar-width: none;
}

.strip::-webkit-scrollbar {
  height: 0;
}

.tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-soft);
  color: var(--text-dim);
  font-size: 13px;
  cursor: pointer;
  user-select: none;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.tag:hover {
  color: var(--accent);
  border-color: var(--accent);
}

.tag.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.45;
}

.tag.active .dot {
  opacity: 1;
}

.label {
  white-space: nowrap;
}

.close {
  font-size: 10px;
  border-radius: 50%;
  padding: 2px;
  transition: background 0.15s;
}

.close:hover {
  background: var(--accent);
  color: #fff;
}
</style>
