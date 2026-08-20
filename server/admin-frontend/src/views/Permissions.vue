<script setup lang="ts">
import { ReloadOutlined, SaveOutlined, SafetyCertificateOutlined } from '@ant-design/icons-vue'
import { Modal, message } from 'ant-design-vue'
import { computed, onMounted, ref } from 'vue'
import { fetchPermissionsConfig, updateAdminPermissions } from '../api'
import PageHeader from '../components/PageHeader.vue'
import type {
  AdminPermission,
  AdminPermissionDefinition,
  PermissionAdministrator,
  PermissionsConfig
} from '../types'

defineOptions({ name: 'Permissions' })

type PermissionGroup = {
  name: string
  items: AdminPermissionDefinition[]
}

const PERMISSION_DEPENDENCIES: Partial<Record<AdminPermission, AdminPermission>> = {
  'users.manage': 'users.view',
  'users.status': 'users.view',
  'users.roles': 'users.view',
  'users.delete': 'users.view',
  'users.export': 'users.view',
  'developer-applications.review': 'developer-applications.view',
  'plugins.review': 'plugins.view',
  'plugins.publish': 'plugins.view',
  'plugins.operate': 'plugins.view',
  'plugins.official': 'plugins.view',
  'plugins.delete': 'plugins.view',
  'feedback.reply': 'feedback.view',
  'feedback.delete': 'feedback.view',
  'logs.clear': 'logs.view',
  'system.settings': 'system.view',
  'system.backups': 'system.view',
  'releases.manage': 'system.view'
}
// 操作权限依赖的页面查看权限。必须与服务端 admin-permissions.ts 的
// ADMIN_PERMISSION_DEPENDENCIES 一致：这里只负责让勾选框当场联动，
// 少一条不会造成越权（保存时服务端还会补齐），但会让人以为勾了个能用的组合。

const config = ref<PermissionsConfig | null>(null)
// 权限定义与管理员授权状态。
const selectedId = ref<number | null>(null)
// 当前选中的管理员 ID。
const draft = ref<AdminPermission[]>([])
// 当前管理员尚未保存的权限草稿。
const loading = ref(false)
// 页面加载状态。
const saving = ref(false)
// 权限保存状态。
const resetting = ref(false)
// 恢复默认权限状态。
const error = ref('')
// 页面错误提示。

const administrators = computed(() => config.value?.administrators || [])
// 可展示的创始人与管理员列表。
const selectedAdmin = computed(() => administrators.value.find((item) => item.id === selectedId.value) || null)
// 当前选中的管理员。
const permissionGroups = computed<PermissionGroup[]>(() => {
  const groups = new Map<string, AdminPermissionDefinition[]>()
  // 分组名称到权限定义的映射。
  for (const definition of config.value?.definitions || []) {
    const items = groups.get(definition.group) || []
    // 当前分组已有权限项。
    items.push(definition)
    groups.set(definition.group, items)
  }
  return Array.from(groups, ([name, items]) => ({ name, items }))
})
// 按业务模块组织后的权限定义。
const dirty = computed(() => {
  const original = selectedAdmin.value?.permissions || []
  // 当前管理员已保存的权限。
  return original.length !== draft.value.length || original.some((permission) => !draft.value.includes(permission))
})
// 权限草稿是否有未保存改动。

/** 用指定管理员刷新当前选择和权限草稿。 */
function applySelection(admin: PermissionAdministrator): void {
  selectedId.value = admin.id
  draft.value = [...admin.permissions]
}

/** 选择要配置的管理员，存在未保存修改时先确认。 */
function selectAdministrator(admin: PermissionAdministrator): void {
  if (admin.id === selectedId.value) return
  if (!dirty.value) {
    applySelection(admin)
    return
  }
  Modal.confirm({
    title: '放弃未保存的权限修改？',
    content: '切换管理员后，当前勾选状态不会保留。',
    okText: '放弃并切换',
    cancelText: '继续编辑',
    onOk: () => applySelection(admin)
  })
}

/** 拉取权限配置并选择首个普通管理员。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    config.value = await fetchPermissionsConfig()
    const first = config.value.administrators.find((item) => !item.isFounder)
      || config.value.administrators[0]
    // 默认选中的普通管理员；没有普通管理员时展示创始人只读权限。
    if (first) applySelection(first)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '权限配置加载失败'
  } finally {
    loading.value = false
  }
}

/** 设置单个权限的勾选状态。 */
function setPermission(permission: AdminPermission, enabled: boolean): void {
  if (selectedAdmin.value?.isFounder) return
  const permissions = new Set(draft.value)
  // 去重后的权限草稿集合。
  if (enabled) {
    permissions.add(permission)
    const dependency = PERMISSION_DEPENDENCIES[permission]
    // 当前操作权限依赖的页面权限。
    if (dependency) permissions.add(dependency)
  } else {
    permissions.delete(permission)
    for (const [child, parent] of Object.entries(PERMISSION_DEPENDENCIES) as [AdminPermission, AdminPermission][]) {
      if (parent === permission) permissions.delete(child)
    }
  }
  draft.value = Array.from(permissions)
}

/** 判断分组权限是否已全部选中。 */
function isGroupChecked(group: PermissionGroup): boolean {
  return group.items.every((item) => draft.value.includes(item.key))
}

/** 判断分组权限是否处于部分选中状态。 */
function isGroupIndeterminate(group: PermissionGroup): boolean {
  const selected = group.items.filter((item) => draft.value.includes(item.key)).length
  // 当前分组已选权限数量。
  return selected > 0 && selected < group.items.length
}

/** 批量设置一个业务分组内的全部权限。 */
function setGroup(group: PermissionGroup, enabled: boolean): void {
  for (const item of group.items) setPermission(item.key, enabled)
}

/** 保存当前管理员的自定义权限。 */
async function save(): Promise<void> {
  const admin = selectedAdmin.value
  // 当前待保存的管理员。
  if (!admin || admin.isFounder || !dirty.value) return
  saving.value = true
  try {
    const updated = await updateAdminPermissions(admin.id, draft.value)
    // 服务端返回的最新授权摘要。
    if (config.value) {
      config.value.administrators = config.value.administrators.map((item) => item.id === updated.id ? updated : item)
    }
    draft.value = [...updated.permissions]
    message.success('管理员权限已保存')
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '权限保存失败')
  } finally {
    saving.value = false
  }
}

/** 恢复当前管理员的默认权限。 */
function resetToDefault(): void {
  const admin = selectedAdmin.value
  // 当前待恢复默认权限的管理员。
  if (!admin || admin.isFounder) return
  Modal.confirm({
    title: '恢复默认管理员权限？',
    content: '该管理员将重新继承平台默认权限，后续默认权限调整也会自动生效。',
    okText: '恢复默认',
    cancelText: '取消',
    onOk: async () => {
      resetting.value = true
      try {
        const updated = await updateAdminPermissions(admin.id, null)
        // 恢复默认后的授权摘要。
        if (config.value) {
          config.value.administrators = config.value.administrators.map((item) => item.id === updated.id ? updated : item)
        }
        draft.value = [...updated.permissions]
        message.success('已恢复默认权限')
      } catch (caught) {
        message.error(caught instanceof Error ? caught.message : '恢复默认权限失败')
      } finally {
        resetting.value = false
      }
    }
  })
}

onMounted(load)
</script>

<template>
  <PageHeader title="权限管理" subtitle="为普通管理员分配后台模块与操作权限">
    <template #actions>
      <a-button :loading="loading" @click="load">
        <template #icon><ReloadOutlined /></template>
        刷新
      </a-button>
    </template>
  </PageHeader>

  <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

  <a-spin :spinning="loading">
    <div v-if="config" class="permission-layout">
      <aside class="administrator-list">
        <h2>管理员</h2>
        <button
          v-for="admin in administrators"
          :key="admin.id"
          type="button"
          class="administrator-item"
          :class="{ active: admin.id === selectedId }"
          @click="selectAdministrator(admin)"
        >
          <span class="avatar">{{ (admin.nickname || admin.username).slice(0, 1).toUpperCase() }}</span>
          <span class="administrator-main">
            <span class="administrator-name">{{ admin.nickname || admin.username }}</span>
            <span class="administrator-meta">{{ admin.username }} · uid {{ admin.id }}</span>
          </span>
          <a-tag v-if="admin.isFounder" color="gold">创始人</a-tag>
          <a-tag v-else-if="admin.usesDefault" color="blue">默认</a-tag>
          <a-tag v-else>自定义</a-tag>
        </button>
        <a-empty v-if="!administrators.length" description="暂无管理员" />
      </aside>

      <main v-if="selectedAdmin" class="permission-editor">
        <header class="editor-head">
          <div>
            <div class="editor-title">
              <SafetyCertificateOutlined />
              {{ selectedAdmin.nickname || selectedAdmin.username }}
            </div>
            <div class="muted">
              {{ selectedAdmin.isFounder ? '创始人固定拥有全部权限' : selectedAdmin.usesDefault ? '当前继承默认管理员权限' : '当前使用自定义权限' }}
            </div>
          </div>
          <div v-if="!selectedAdmin.isFounder" class="editor-actions">
            <a-button :disabled="selectedAdmin.usesDefault || saving" :loading="resetting" @click="resetToDefault">
              <template #icon><ReloadOutlined /></template>
              恢复默认
            </a-button>
            <a-button type="primary" :disabled="!dirty || resetting" :loading="saving" @click="save">
              <template #icon><SaveOutlined /></template>
              保存权限
            </a-button>
          </div>
        </header>

        <section v-for="group in permissionGroups" :key="group.name" class="permission-group">
          <div class="group-head">
            <a-checkbox
              :checked="isGroupChecked(group)"
              :indeterminate="isGroupIndeterminate(group)"
              :disabled="selectedAdmin.isFounder"
              @change="setGroup(group, $event.target.checked)"
            >
              {{ group.name }}
            </a-checkbox>
            <span>{{ group.items.filter((item) => draft.includes(item.key)).length }} / {{ group.items.length }}</span>
          </div>
          <div class="permission-items">
            <label v-for="item in group.items" :key="item.key" class="permission-item">
              <a-checkbox
                :checked="draft.includes(item.key)"
                :disabled="selectedAdmin.isFounder"
                @change="setPermission(item.key, $event.target.checked)"
              />
              <span>
                <strong>{{ item.label }}</strong>
                <small>{{ item.description }}</small>
              </span>
            </label>
          </div>
        </section>
      </main>
    </div>
  </a-spin>
</template>

<style scoped>
.alert {
  margin-bottom: 16px;
}

.permission-layout {
  display: grid;
  grid-template-columns: minmax(220px, 280px) minmax(0, 1fr);
  min-height: 520px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  overflow: hidden;
}

.administrator-list {
  padding: 18px 12px;
  border-right: 1px solid var(--border);
  background: var(--bg-soft);
}

.administrator-list h2 {
  margin: 0 8px 12px;
  font-size: 15px;
}

.administrator-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 58px;
  padding: 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.administrator-item:hover {
  background: var(--accent-soft);
}

.administrator-item.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.avatar {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  font-weight: 700;
}

.administrator-main {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
}

.administrator-name,
.administrator-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.administrator-name {
  font-weight: 600;
}

.administrator-meta {
  color: var(--text-faint);
  font-size: 12px;
}

.permission-editor {
  min-width: 0;
  padding: 20px 24px 28px;
}

.editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
}

.editor-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 18px;
  font-weight: 700;
}

.editor-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.permission-group {
  padding: 18px 0;
  border-bottom: 1px solid var(--border-soft);
}

.permission-group:last-child {
  border-bottom: 0;
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  color: var(--text-faint);
  font-size: 12px;
}

.group-head :deep(.ant-checkbox-wrapper) {
  color: var(--text);
  font-size: 14px;
  font-weight: 700;
}

.permission-items {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 24px;
}

.permission-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  padding: 9px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.permission-item:hover {
  background: var(--accent-soft);
}

.permission-item > span:last-child {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.permission-item strong {
  font-size: 14px;
}

.permission-item small {
  margin-top: 2px;
  color: var(--text-faint);
  line-height: 1.5;
}

@media (max-width: 760px) {
  .permission-layout {
    display: block;
    border: 0;
    background: transparent;
    overflow: visible;
  }

  .administrator-list {
    margin-bottom: 12px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .permission-editor {
    padding: 16px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated);
  }

  .editor-head {
    flex-direction: column;
  }

  .editor-actions {
    width: 100%;
  }

  .editor-actions :deep(.ant-btn) {
    flex: 1;
  }

  .permission-items {
    grid-template-columns: 1fr;
  }
}
</style>
