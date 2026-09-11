<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, EditOutlined } from '@ant-design/icons-vue'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import {
  createPluginCategory,
  deletePluginCategory,
  fetchPluginCategories,
  fetchPlugins,
  movePluginCategory,
  renamePluginCategory
} from '../api'
import { STATUS_LABELS, formatTime } from '../format'
import { hasAdminPermission } from '../session'
import { isMobile } from '../stores/responsive'
import type { DevPlugin, PluginCategory, PluginStatus } from '../types'

/**
 * 插件分类。
 *
 * 这份清单就是客户端与官网那排筛选 pill 的来源，也是插件包上传/送审时校验分类的依据——
 * 后台改完立刻生效，不用发客户端版本。顺序即展示顺序。
 *
 * keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
 */
defineOptions({ name: 'PluginCategories' })

const categories = ref<PluginCategory[]>([])
// 当前分类清单。
const loading = ref(false)
// 列表加载状态。
const error = ref('')
// 页面级错误提示。
const busyId = ref(0)
// 正在处理的分类 id；只锁那一行的按钮。
const editing = ref<PluginCategory | null>(null)
// 正在改名的分类；null 表示没有打开改名弹窗。
const creating = ref(false)
// 是否打开新增弹窗。
const formName = ref('')
// 弹窗里的分类名。
const formBusy = ref(false)
// 弹窗提交中。
const deleteTarget = ref<PluginCategory | null>(null)
// 等待确认删除的分类。

const canOperateCategories = computed(() => hasAdminPermission('plugins.operate'))
// 是否可以新增、改名、排序、删除。没有这一项时页面只读。
const pluginsTarget = ref<PluginCategory | null>(null)
// 正在查看插件列表的分类；null 表示抽屉关着。
const categoryPlugins = ref<DevPlugin[]>([])
// 该分类下的插件。
const pluginsLoading = ref(false)
// 抽屉里的加载状态。
const pluginsError = ref('')
// 抽屉里的错误提示。

const PLUGIN_COLUMNS = [
  { title: '插件', key: 'plugin' },
  { title: '版本', key: 'version', width: 110 },
  { title: '状态', key: 'status', width: 100 },
  { title: '更新时间', key: 'updatedAt', width: 170 }
]
// 抽屉里那张插件表的列，与插件审核页同一套渲染方式。

const STATUS_TAG_COLORS: Record<PluginStatus, string> = {
  published: 'green',
  submitted: 'gold',
  rejected: 'red',
  draft: 'default'
}
// 插件状态对应的标签颜色，与插件审核页一致。

const DESKTOP_COLUMNS = [
  { title: '分类名', key: 'name', dataIndex: 'name' },
  { title: '插件数', key: 'pluginCount', dataIndex: 'pluginCount', width: 110 },
  { title: '更新时间', key: 'updatedAt', dataIndex: 'updatedAt', width: 170 },
  { title: '操作', key: 'actions', width: 220 }
]
// 桌面端表格列。
const MOBILE_COLUMNS = [{ title: '', key: 'card' }]
// 手机端卡片表格列。
const columns = computed(() => (isMobile.value ? MOBILE_COLUMNS : DESKTOP_COLUMNS))

/** 拉取分类清单。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    categories.value = await fetchPluginCategories()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '加载分类失败'
  } finally {
    loading.value = false
  }
}

/** 调一次会回新清单的接口，并统一处理错误与忙碌态。 */
async function runAction(id: number, action: () => Promise<PluginCategory[]>): Promise<boolean> {
  busyId.value = id
  error.value = ''
  try {
    categories.value = await action()
    return true
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '操作失败'
    return false
  } finally {
    busyId.value = 0
  }
}

/** 打开新增弹窗。 */
function openCreate(): void {
  creating.value = true
  editing.value = null
  formName.value = ''
}

/** 打开改名弹窗，用当前名字预填。 */
function openRename(category: PluginCategory): void {
  editing.value = category
  creating.value = false
  formName.value = category.name
}

/** 关闭新增 / 改名弹窗。 */
function closeForm(): void {
  if (formBusy.value) return
  creating.value = false
  editing.value = null
  formName.value = ''
}

/** 提交新增或改名。 */
async function submitForm(): Promise<void> {
  const name = formName.value.trim()
  // 规范化后的分类名。
  if (!name) {
    message.warning('分类名不能为空')
    return
  }
  formBusy.value = true
  error.value = ''
  let saved = false
  // 这一次提交是否成功（成功才关弹窗）。
  try {
    if (editing.value) {
      const result = await renamePluginCategory(editing.value.id, name)
      categories.value = result.categories
      message.success(result.stalePlugins > 0
        ? `已改名为「${name}」，另有 ${result.stalePlugins} 个插件仍写着旧分类「${result.previousName}」`
        : `已改名为「${name}」`)
    } else {
      categories.value = await createPluginCategory(name)
      message.success(`已新增分类「${name}」`)
    }
    saved = true
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '保存失败'
  } finally {
    formBusy.value = false
  }
  // 关弹窗必须排在解锁之后：closeForm 在提交中会拒绝关闭（防止点取消打断请求），
  // 提交途中直接调它，成功之后弹窗会一直留在屏幕上。
  if (saved) closeForm()
}

/**
 * 打开某个分类的插件列表。
 *
 * 直接用插件审核页那份列表在前端过滤：分类下的插件本来就要按名字精确匹配，
 * 后台的插件总量也就几十上百条，为它单开一个接口只会多一份要维护的口径。
 */
async function openPlugins(category: PluginCategory): Promise<void> {
  pluginsTarget.value = category
  categoryPlugins.value = []
  pluginsError.value = ''
  pluginsLoading.value = true
  try {
    const all = await fetchPlugins()
    // 全部插件记录。
    categoryPlugins.value = all.filter((item) => item.category === category.name)
  } catch (caught) {
    pluginsError.value = caught instanceof Error ? caught.message : '加载插件失败'
  } finally {
    pluginsLoading.value = false
  }
}

/** 上移 / 下移一位，顺序即客户端筛选条的显示顺序。 */
async function move(category: PluginCategory, direction: 'up' | 'down'): Promise<void> {
  await runAction(category.id, () => movePluginCategory(category.id, direction))
}

/** 删除：还有插件在用就先提示，确认之后再带走 force 调一次。 */
async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value
  // 待删除的分类。
  if (!target) return
  const removed = await runAction(target.id, () => deletePluginCategory(target.id, true))
  if (removed) message.success(`已删除分类「${target.name}」`)
  deleteTarget.value = null
}

onMounted(load)
</script>

<template>
  <PageHeader title="插件分类" subtitle="客户端与官网的筛选条按这份清单渲染，插件包上传也按它校验——改完立刻生效，不用发客户端版本">
    <template #actions>
      <a-button v-if="canOperateCategories" type="primary" @click="openCreate">新增分类</a-button>
      <a-button :loading="loading" @click="load">刷新</a-button>
    </template>
  </PageHeader>

  <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

  <a-table
    :columns="columns"
    :data-source="categories"
    :loading="loading"
    :pagination="false"
    row-key="id"
    size="middle"
    :show-header="!isMobile"
    :scroll="isMobile ? undefined : { x: 'max-content' }"
    :class="{ 'card-table': isMobile }"
  >
    <template #emptyText>
      <span class="empty">还没有分类，点右上角「新增分类」建一个</span>
    </template>

    <template #bodyCell="{ column, record, index }">
      <template v-if="column.key === 'card'">
        <DataCard>
          <template #title>
            <div>{{ record.name }}</div>
          </template>
          <template #extra>
            <a-button type="link" size="small" class="count-link" @click="openPlugins(record)">
              {{ record.pluginCount }} 个插件
            </a-button>
          </template>
          <div class="field">
            <span class="field-key">更新时间</span>
            <span class="field-value">{{ formatTime(record.updatedAt) }}</span>
          </div>
          <template #actions>
            <a-space v-if="canOperateCategories" :size="4">
              <a-button size="small" :disabled="index === 0 || busyId === record.id" @click="move(record, 'up')">上移</a-button>
              <a-button size="small" :disabled="index === categories.length - 1 || busyId === record.id" @click="move(record, 'down')">下移</a-button>
              <a-button size="small" @click="openRename(record)">改名</a-button>
              <a-button size="small" danger @click="deleteTarget = record">删除</a-button>
            </a-space>
          </template>
        </DataCard>
      </template>

      <template v-else-if="column.key === 'name'">
        <strong>{{ record.name }}</strong>
      </template>

      <template v-else-if="column.key === 'pluginCount'">
        <a-button type="link" size="small" class="count-link" @click="openPlugins(record)">
          {{ record.pluginCount }} 个
        </a-button>
      </template>

      <template v-else-if="column.key === 'updatedAt'">
        <span class="muted">{{ formatTime(record.updatedAt) }}</span>
      </template>

      <template v-else-if="column.key === 'actions'">
        <a-space v-if="canOperateCategories" :size="4">
          <a-tooltip title="上移一位">
            <a-button size="small" :disabled="index === 0 || busyId === record.id" @click="move(record, 'up')">
              <template #icon><ArrowUpOutlined /></template>
            </a-button>
          </a-tooltip>
          <a-tooltip title="下移一位">
            <a-button size="small" :disabled="index === categories.length - 1 || busyId === record.id" @click="move(record, 'down')">
              <template #icon><ArrowDownOutlined /></template>
            </a-button>
          </a-tooltip>
          <a-button size="small" @click="openRename(record)">
            <template #icon><EditOutlined /></template>
            改名
          </a-button>
          <a-button size="small" danger @click="deleteTarget = record">
            <template #icon><DeleteOutlined /></template>
            删除
          </a-button>
        </a-space>
        <span v-else class="muted">只读</span>
      </template>
    </template>
  </a-table>

  <a-drawer
    :open="Boolean(pluginsTarget)"
    :width="720"
    :title="pluginsTarget ? `分类「${pluginsTarget.name}」下的插件` : ''"
    @close="pluginsTarget = null"
  >
    <a-alert v-if="pluginsError" type="error" :message="pluginsError" show-icon class="alert" />
    <a-table
      :columns="PLUGIN_COLUMNS"
      :data-source="categoryPlugins"
      :loading="pluginsLoading"
      :pagination="false"
      row-key="code"
      size="small"
    >
      <template #emptyText>
        <span class="empty">这个分类下还没有插件</span>
      </template>
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'plugin'">
          <div><strong>{{ record.name }}</strong></div>
          <div class="mono muted">{{ record.code }}</div>
        </template>
        <template v-else-if="column.key === 'version'">
          <span class="mono">{{ record.version }}</span>
        </template>
        <template v-else-if="column.key === 'status'">
          <a-tag :color="STATUS_TAG_COLORS[record.status as PluginStatus]">
            {{ STATUS_LABELS[record.status as PluginStatus] }}
          </a-tag>
        </template>
        <template v-else-if="column.key === 'updatedAt'">
          <span class="muted">{{ formatTime(record.updatedAt) }}</span>
        </template>
      </template>
    </a-table>
    <p class="muted drawer-hint">
      要改动这些插件的分类，去「插件审核」页用「运营属性」逐个改；这里只做查看。
    </p>
  </a-drawer>

  <a-modal
    :open="creating || Boolean(editing)"
    :title="editing ? `改分类名：${editing.name}` : '新增分类'"
    ok-text="保存"
    cancel-text="取消"
    :confirm-loading="formBusy"
    @ok="submitForm"
    @cancel="closeForm"
  >
    <a-input v-model:value="formName" :maxlength="20" placeholder="分类名，最多 20 字" @pressEnter="submitForm" />
    <p class="muted form-hint">
      顺序即客户端筛选条里的顺序，保存后用列表上的 ↑ ↓ 调整。
      <template v-if="editing">改名只改这份清单，已经写着旧名字的插件不会被自动改掉。</template>
    </p>
  </a-modal>

  <a-modal
    :open="Boolean(deleteTarget)"
    title="删除分类"
    ok-text="确认删除"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="Boolean(deleteTarget && busyId === deleteTarget.id)"
    @ok="confirmDelete"
    @cancel="deleteTarget = null"
  >
    <p>
      将删除分类 <strong>{{ deleteTarget?.name }}</strong>。
      <template v-if="deleteTarget && deleteTarget.pluginCount > 0">
        还有 <strong>{{ deleteTarget.pluginCount }}</strong> 个插件在用这个分类，删掉之后它们会保留原来的分类文字，
        在客户端的「所有分类」下仍然看得到，但不再出现在筛选条里。
      </template>
      <template v-else>当前没有插件在用这个分类。</template>
    </p>
  </a-modal>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

.empty {
  color: var(--muted);
}

.form-hint {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
}

/* 插件数是个入口而不是数字，链接按钮的默认内边距会把这一列撑宽，收一收。 */
.count-link {
  height: auto;
  padding: 0;
}

.drawer-hint {
  margin: 14px 0 0;
  font-size: 12px;
  line-height: 1.6;
}
</style>
