<script setup lang="ts">
import {
  DatabaseOutlined,
  DeleteOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  TableOutlined
} from '@ant-design/icons-vue'
import type { TableColumnType, TablePaginationConfig } from 'ant-design-vue'
import { message } from 'ant-design-vue'
import { computed, onMounted, reactive, ref } from 'vue'
import {
  createSqliteRow,
  deleteSqliteRow,
  fetchSqliteRows,
  fetchSqliteTables,
  updateSqliteRow
} from '../api'
import PageHeader from '../components/PageHeader.vue'
import type {
  SqliteAdminBlob,
  SqliteAdminColumn,
  SqliteAdminRow,
  SqliteAdminTableSummary,
  SqliteAdminTables,
  SqliteAdminValue
} from '../types'

defineOptions({ name: 'SqliteManager' })

type EditorMode = 'value' | 'null' | 'default'

type EditorFieldState = {
  mode: EditorMode
  value: string | number
}

type EditorState = {
  open: boolean
  kind: 'create' | 'edit'
  row: SqliteAdminRow | null
}

const PAGE_SIZE_OPTIONS = ['25', '50', '100']
// SQLite 管理表格允许选择的分页条数。
const tablesInfo = ref<SqliteAdminTables | null>(null)
// 数据库目标与全部业务表摘要。
const tablesLoading = ref(false)
// 数据表摘要加载状态。
const tableFilter = ref('')
// 左侧数据表名称过滤词。
const selectedTableName = ref('')
// 当前选中的业务表名。
const rowsResponse = ref<Awaited<ReturnType<typeof fetchSqliteRows>> | null>(null)
// 当前数据表结构、分页行和总数。
const rowsLoading = ref(false)
// 当前数据表数据加载状态。
const error = ref('')
// 页面级错误提示。
const keywordDraft = ref('')
// 尚未提交的全字段搜索词。
const keyword = ref('')
// 当前生效的全字段搜索词。
const offset = ref(0)
// 当前分页偏移。
const limit = ref(25)
// 当前每页行数。
const sortBy = ref('')
// 当前服务端排序字段。
const sortOrder = ref<'asc' | 'desc'>('desc')
// 当前服务端排序方向。
const showSensitive = ref(false)
// 是否在表格中直接显示敏感字段值。
const structureOpen = ref(false)
// 字段结构抽屉是否打开。
const editor = reactive<EditorState>({ open: false, kind: 'create', row: null })
// 新增与编辑共用的弹窗状态。
const editorFields = reactive<Record<string, EditorFieldState>>({})
// 按字段名保存的编辑模式与输入值。
const editorSaving = ref(false)
// 新增或编辑提交状态。
const deleteTarget = ref<SqliteAdminRow | null>(null)
// 待删除的数据行。
const deleting = ref(false)
// 数据行删除提交状态。

const selectedSummary = computed(() => tablesInfo.value?.tables.find((table) => table.name === selectedTableName.value) || null)
// 当前选中数据表的摘要。
const selectedTable = computed(() => rowsResponse.value?.table || null)
// 当前选中数据表的完整字段结构。
const filteredTables = computed(() => {
  const normalized = tableFilter.value.trim().toLowerCase()
  // 规范化后的数据表过滤词。
  if (!normalized) return tablesInfo.value?.tables || []
  return (tablesInfo.value?.tables || []).filter((table) => (
    table.name.toLowerCase().includes(normalized) || table.comment.toLowerCase().includes(normalized)
  ))
})
// 左侧过滤后的数据表列表。
const currentPage = computed(() => Math.floor(offset.value / limit.value) + 1)
// 当前页码。
const editorTitle = computed(() => editor.kind === 'create' ? `新增 ${selectedTableName.value} 数据` : `编辑 ${selectedTableName.value} 数据`)
// 数据编辑弹窗标题。
const editableColumns = computed(() => (selectedTable.value?.columns || []).filter((column) => !column.hidden))
// 新增与编辑弹窗中可展示的字段。

/** 判断接口值是否为二进制对象。 */
function isBlob(value: SqliteAdminValue | undefined): value is SqliteAdminBlob {
  return Boolean(value && typeof value === 'object' && value.kind === 'blob')
}

/** 将数据库值转换为紧凑的表格显示文本。 */
function displayValue(value: SqliteAdminValue | undefined, column: SqliteAdminColumn): string {
  if (value === null || value === undefined) return 'NULL'
  if (isBlob(value)) return `BLOB ${value.size} B`
  if (column.sensitive && !showSensitive.value) return '••••••••'
  if (value === '') return '(空字符串)'
  return String(value)
}

/** 将数据库值转换为编辑控件初始值。 */
function editorValue(value: SqliteAdminValue | undefined, column: SqliteAdminColumn): string | number {
  if (isBlob(value)) return value.base64
  if (value === null || value === undefined) return ''
  if (column.affinity === 'INTEGER' || column.affinity === 'REAL' || column.affinity === 'NUMERIC') {
    const numeric = Number(value)
    // 数值字段的编辑初始值。
    return Number.isFinite(numeric) ? numeric : 0
  }
  return String(value)
}

/** 判断字段是否适合使用多行文本框。 */
function isLongTextColumn(column: SqliteAdminColumn): boolean {
  return column.affinity === 'BLOB'
    || column.logicalType === 'text'
    || column.logicalType === 'mediumtext'
    || /json|content|notes|detail|config|permissions|screenshots|features|changelog/i.test(column.name)
}

/** 将主键对象格式化为确认弹窗中的可读文本。 */
function formatRowKey(row: SqliteAdminRow | null): string {
  if (!row) return ''
  return Object.entries(row.key).map(([name, value]) => `${name}=${isBlob(value) ? '[BLOB]' : String(value)}`).join('，')
}

/** 构建动态数据库字段列。 */
const dataColumns = computed<TableColumnType[]>(() => {
  const columns = (selectedTable.value?.columns || []).filter((column) => !column.hidden).map((column): TableColumnType => ({
    title: column.name,
    dataIndex: column.name,
    key: column.name,
    width: column.primaryKey ? 150 : 220,
    ellipsis: true,
    sorter: true,
    sortOrder: sortBy.value === column.name ? (sortOrder.value === 'asc' ? 'ascend' : 'descend') : undefined
  }))
  // 当前表实际字段对应的动态列。
  if (selectedTable.value?.editable) {
    columns.push({ title: '操作', key: '__actions', fixed: 'right', width: 136 })
  }
  return columns
})
// 当前表格的字段列与操作列。

/** 生成 Ant Design Vue 表格分页配置。 */
const pagination = computed<TablePaginationConfig>(() => ({
  current: currentPage.value,
  pageSize: limit.value,
  total: rowsResponse.value?.total || 0,
  showSizeChanger: true,
  pageSizeOptions: PAGE_SIZE_OPTIONS,
  showTotal: (total: number) => `共 ${total} 行`
}))
// 当前表数据的服务端分页配置。

/** 读取数据表摘要并保留或初始化当前选择。 */
async function loadTables(preferredTable = selectedTableName.value): Promise<void> {
  tablesLoading.value = true
  error.value = ''
  try {
    tablesInfo.value = await fetchSqliteTables()
    const preferred = tablesInfo.value.tables.find((table) => table.name === preferredTable)
    // 刷新后仍存在的原选中数据表。
    const next = preferred || tablesInfo.value.tables[0] || null
    // 当前应选中的数据表。
    if (!next) {
      selectedTableName.value = ''
      rowsResponse.value = null
      return
    }
    if (selectedTableName.value !== next.name) {
      selectedTableName.value = next.name
      resetQuery()
    }
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '数据表列表加载失败'
  } finally {
    tablesLoading.value = false
  }
}

/** 读取当前选中数据表的一页数据。 */
async function loadRows(): Promise<void> {
  if (!selectedTableName.value) return
  rowsLoading.value = true
  error.value = ''
  try {
    rowsResponse.value = await fetchSqliteRows(selectedTableName.value, {
      limit: limit.value,
      offset: offset.value,
      keyword: keyword.value,
      sortBy: sortBy.value,
      sortOrder: sortOrder.value
    })
    sortBy.value = rowsResponse.value.sortBy
    sortOrder.value = rowsResponse.value.sortOrder
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '数据表内容加载失败'
  } finally {
    rowsLoading.value = false
  }
}

/** 重置当前数据表的分页、搜索和排序。 */
function resetQuery(): void {
  keywordDraft.value = ''
  keyword.value = ''
  offset.value = 0
  limit.value = 25
  sortBy.value = ''
  sortOrder.value = 'desc'
}

/** 选择左侧业务数据表并读取第一页。 */
async function selectTable(table: SqliteAdminTableSummary): Promise<void> {
  if (selectedTableName.value === table.name && rowsResponse.value) return
  selectedTableName.value = table.name
  resetQuery()
  await loadRows()
}

/** 提交全字段搜索并回到第一页。 */
async function searchRows(): Promise<void> {
  keyword.value = keywordDraft.value.trim()
  offset.value = 0
  await loadRows()
}

/** 清除当前搜索条件并重新加载。 */
async function clearSearch(): Promise<void> {
  keywordDraft.value = ''
  keyword.value = ''
  offset.value = 0
  await loadRows()
}

/** 刷新数据表摘要与当前页数据。 */
async function refreshAll(): Promise<void> {
  await loadTables()
  await loadRows()
}

/** 处理服务端分页与字段排序变化。 */
async function handleTableChange(
  nextPagination: TablePaginationConfig,
  _filters: Record<string, unknown>,
  sorter: { field?: string; order?: 'ascend' | 'descend' | null } | Array<{ field?: string; order?: 'ascend' | 'descend' | null }>
): Promise<void> {
  const pageSize = Number(nextPagination.pageSize || limit.value)
  // 表格切换后的每页行数。
  const page = Number(nextPagination.current || 1)
  // 表格切换后的页码。
  const activeSorter = Array.isArray(sorter) ? sorter[0] : sorter
  // 当前生效的单字段排序项。
  limit.value = pageSize
  offset.value = Math.max(0, page - 1) * pageSize
  if (activeSorter?.field && activeSorter.order) {
    sortBy.value = String(activeSorter.field)
    sortOrder.value = activeSorter.order === 'ascend' ? 'asc' : 'desc'
  }
  await loadRows()
}

/** 清空并初始化新增数据弹窗字段。 */
function openCreateEditor(): void {
  if (!selectedTable.value?.editable) return
  for (const name of Object.keys(editorFields)) delete editorFields[name]
  for (const column of editableColumns.value) {
    if (column.autoIncrement) continue
    const canUseDefault = column.defaultValue !== null || column.nullable
    // 当前新增字段是否可以不显式写入。
    editorFields[column.name] = {
      mode: canUseDefault ? 'default' : 'value',
      value: column.affinity === 'INTEGER' || column.affinity === 'REAL' || column.affinity === 'NUMERIC' ? 0 : ''
    }
  }
  editor.kind = 'create'
  editor.row = null
  editor.open = true
}

/** 用指定行初始化编辑弹窗字段。 */
function openEditEditor(row: SqliteAdminRow): void {
  for (const name of Object.keys(editorFields)) delete editorFields[name]
  for (const column of editableColumns.value) {
    if (column.primaryKey) continue
    const current = row.values[column.name]
    // 当前行的原始字段值。
    editorFields[column.name] = {
      mode: current === null ? 'null' : 'value',
      value: editorValue(current, column)
    }
  }
  editor.kind = 'edit'
  editor.row = row
  editor.open = true
}

/** 关闭数据编辑弹窗。 */
function closeEditor(): void {
  if (editorSaving.value) return
  editor.open = false
  editor.row = null
}

/** 根据字段类型把编辑状态转换为接口值。 */
function buildFieldValue(column: SqliteAdminColumn, state: EditorFieldState): SqliteAdminValue {
  if (state.mode === 'null') return null
  if (column.affinity === 'BLOB') {
    const base64 = String(state.value || '').trim()
    // 待保存的 Base64 二进制内容。
    return { kind: 'blob', base64, size: 0 }
  }
  if (column.affinity === 'INTEGER' || column.affinity === 'REAL' || column.affinity === 'NUMERIC') {
    return Number(state.value)
  }
  return String(state.value ?? '')
}

/** 提交新增或编辑后的数据行。 */
async function saveEditor(): Promise<void> {
  const table = selectedTable.value
  // 当前编辑的数据表结构。
  if (!table) return
  const values: Record<string, SqliteAdminValue> = {}
  // 待提交的字段值。
  for (const column of editableColumns.value) {
    if (column.autoIncrement || (editor.kind === 'edit' && column.primaryKey)) continue
    const state = editorFields[column.name]
    // 当前字段的编辑状态。
    if (!state || state.mode === 'default') continue
    values[column.name] = buildFieldValue(column, state)
  }

  editorSaving.value = true
  error.value = ''
  try {
    if (editor.kind === 'create') {
      await createSqliteRow(table.name, values)
      message.success('数据行已新增')
    } else if (editor.row) {
      await updateSqliteRow(table.name, editor.row.key, values)
      message.success('数据行已保存')
    }
    editor.open = false
    editor.row = null
    await loadTables(table.name)
    await loadRows()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '数据保存失败'
  } finally {
    editorSaving.value = false
  }
}

/** 删除确认弹窗中的目标数据行。 */
async function removeRow(): Promise<void> {
  const target = deleteTarget.value
  // 待删除的数据行。
  const table = selectedTable.value
  // 当前数据表结构。
  if (!target || !table) return
  deleting.value = true
  error.value = ''
  try {
    await deleteSqliteRow(table.name, target.key)
    deleteTarget.value = null
    const remainingOnPage = Math.max(0, (rowsResponse.value?.rows.length || 1) - 1)
    // 删除后当前页剩余行数。
    if (!remainingOnPage && offset.value > 0) offset.value = Math.max(0, offset.value - limit.value)
    await loadTables(table.name)
    await loadRows()
    message.success('数据行已删除')
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '数据删除失败'
  } finally {
    deleting.value = false
  }
}

/** 返回字段编辑模式允许选择的选项。 */
function fieldModeOptions(column: SqliteAdminColumn): Array<{ value: EditorMode; label: string }> {
  const options: Array<{ value: EditorMode; label: string }> = [{ value: 'value', label: '填写值' }]
  // 当前字段允许的值模式选项。
  if (column.nullable) options.push({ value: 'null', label: 'NULL' })
  if (editor.kind === 'create' && (column.defaultValue !== null || column.nullable)) {
    options.push({ value: 'default', label: '使用默认值' })
  }
  return options
}

/** 初始化页面并加载首张业务表。 */
async function initialize(): Promise<void> {
  await loadTables()
  await loadRows()
}

onMounted(initialize)
</script>

<template>
  <PageHeader title="SQLite 管理" subtitle="直接查看和修改服务端业务数据，仅创始人可访问">
    <template #actions>
      <a-button :loading="tablesLoading || rowsLoading" @click="refreshAll">
        <ReloadOutlined />
        刷新
      </a-button>
    </template>
  </PageHeader>

  <a-alert
    v-if="error"
    type="error"
    :message="error"
    show-icon
    closable
    class="page-alert"
    @close="error = ''"
  />

  <div class="database-meta">
    <DatabaseOutlined />
    <span class="mono break">{{ tablesInfo?.database || '正在读取数据库…' }}</span>
  </div>

  <div class="manager-layout">
    <aside class="tables-pane">
      <div class="pane-heading">
        <strong>数据表</strong>
        <span>{{ tablesInfo?.tables.length || 0 }}</span>
      </div>
      <a-input v-model:value="tableFilter" allow-clear placeholder="筛选数据表" class="table-filter">
        <template #prefix><SearchOutlined /></template>
      </a-input>
      <a-spin :spinning="tablesLoading" class="tables-spin">
        <div class="table-list">
          <button
            v-for="table in filteredTables"
            :key="table.name"
            type="button"
            class="table-item"
            :class="{ active: selectedTableName === table.name }"
            @click="selectTable(table)"
          >
            <TableOutlined />
            <span class="table-item-copy">
              <strong class="mono">{{ table.name }}</strong>
              <small>{{ table.comment || '业务数据表' }}</small>
            </span>
            <span class="row-count">{{ table.rowCount }}</span>
          </button>
          <a-empty v-if="!tablesLoading && !filteredTables.length" description="没有匹配的数据表" />
        </div>
      </a-spin>
    </aside>

    <main class="data-pane">
      <template v-if="selectedTableName">
        <div class="data-head">
          <div class="data-title">
            <div class="title-line">
              <h2 class="mono">{{ selectedTableName }}</h2>
              <a-tag>{{ rowsResponse?.total ?? selectedSummary?.rowCount ?? 0 }} 行</a-tag>
              <a-tag v-if="!selectedTable?.editable" color="orange">无主键，只读</a-tag>
            </div>
            <p>{{ selectedTable?.comment || selectedSummary?.comment || '业务数据表' }}</p>
          </div>
          <div class="head-actions">
            <a-button @click="structureOpen = true">字段结构</a-button>
            <a-button
              v-if="selectedTable?.editable"
              type="primary"
              :disabled="rowsLoading"
              @click="openCreateEditor"
            >
              <PlusOutlined />
              新增数据
            </a-button>
          </div>
        </div>

        <div class="data-toolbar">
          <a-input-search
            v-model:value="keywordDraft"
            allow-clear
            placeholder="搜索该表全部字段"
            class="row-search"
            @search="searchRows"
            @press-enter="searchRows"
          />
          <a-button v-if="keyword" @click="clearSearch">清除搜索</a-button>
          <a-tooltip :title="showSensitive ? '隐藏敏感字段值' : '显示敏感字段值'">
            <a-button class="sensitive-toggle" @click="showSensitive = !showSensitive">
              <EyeInvisibleOutlined v-if="showSensitive" />
              <EyeOutlined v-else />
            </a-button>
          </a-tooltip>
        </div>

        <a-table
          :columns="dataColumns"
          :data-source="rowsResponse?.rows || []"
          :loading="rowsLoading"
          :pagination="pagination"
          :row-key="(row: SqliteAdminRow) => JSON.stringify(row.key)"
          :scroll="{ x: Math.max(900, dataColumns.length * 190) }"
          size="small"
          class="data-table"
          @change="handleTableChange"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === '__actions'">
              <div class="row-actions">
                <a-button size="small" @click="openEditEditor(record)">编辑</a-button>
                <a-button size="small" danger @click="deleteTarget = record">
                  <DeleteOutlined />
                </a-button>
              </div>
            </template>
            <template v-else>
              <a-tooltip
                :title="displayValue(record.values[String(column.dataIndex)], selectedTable!.columns.find((item) => item.name === column.dataIndex)!)"
              >
                <span
                  class="cell-value"
                  :class="{
                    null: record.values[String(column.dataIndex)] == null,
                    sensitive: selectedTable!.columns.find((item) => item.name === column.dataIndex)?.sensitive && !showSensitive
                  }"
                >
                  {{ displayValue(record.values[String(column.dataIndex)], selectedTable!.columns.find((item) => item.name === column.dataIndex)!) }}
                </span>
              </a-tooltip>
            </template>
          </template>
          <template #emptyText>
            <a-empty :description="keyword ? '没有匹配的数据行' : '该表暂无数据'" />
          </template>
        </a-table>
      </template>
      <a-empty v-else description="没有可管理的数据表" />
    </main>
  </div>

  <a-drawer
    :open="structureOpen"
    title="字段结构"
    width="min(720px, 92vw)"
    @close="structureOpen = false"
  >
    <template v-if="selectedTable">
      <a-descriptions bordered size="small" :column="1" class="structure-summary">
        <a-descriptions-item label="数据表"><span class="mono">{{ selectedTable.name }}</span></a-descriptions-item>
        <a-descriptions-item label="主键">
          <span class="mono">{{ selectedTable.primaryKeys.join(', ') || '无主键' }}</span>
        </a-descriptions-item>
      </a-descriptions>
      <a-table
        :data-source="selectedTable.columns"
        :pagination="false"
        :row-key="(column: SqliteAdminColumn) => column.name"
        size="small"
        class="structure-table"
      >
        <a-table-column title="字段" data-index="name" key="name">
          <template #default="{ text, record }">
            <span class="mono">{{ text }}</span>
            <a-tag v-if="record.primaryKey" color="blue" class="column-tag">主键</a-tag>
          </template>
        </a-table-column>
        <a-table-column title="类型" data-index="physicalType" key="physicalType" />
        <a-table-column title="可空" key="nullable" width="72">
          <template #default="{ record }">{{ record.nullable ? '是' : '否' }}</template>
        </a-table-column>
        <a-table-column title="默认值" key="defaultValue">
          <template #default="{ record }"><span class="mono">{{ record.defaultValue ?? '无' }}</span></template>
        </a-table-column>
        <a-table-column title="说明" data-index="comment" key="comment" />
      </a-table>
      <h3 class="sql-title">建表 SQL</h3>
      <pre class="sql-source">{{ selectedTable.sql }}</pre>
    </template>
  </a-drawer>

  <a-modal
    :open="editor.open"
    :title="editorTitle"
    ok-text="保存"
    cancel-text="取消"
    width="min(780px, 94vw)"
    :confirm-loading="editorSaving"
    @ok="saveEditor"
    @cancel="closeEditor"
  >
    <a-alert
      v-if="editor.kind === 'create'"
      type="info"
      message="使用默认值的字段不会写入 INSERT，由 SQLite 应用字段默认值。"
      show-icon
      class="editor-alert"
    />
    <div class="editor-fields">
      <div v-for="column in editableColumns" :key="column.name" class="editor-field">
        <div class="field-head">
          <div>
            <strong class="mono">{{ column.name }}</strong>
            <a-tag v-if="column.primaryKey" color="blue">主键</a-tag>
            <a-tag v-if="column.autoIncrement">自增</a-tag>
            <span class="field-type">{{ column.physicalType }}</span>
          </div>
          <span class="field-comment">{{ column.comment }}</span>
        </div>

        <a-input
          v-if="editor.kind === 'edit' && column.primaryKey"
          :value="displayValue(editor.row?.values[column.name], column)"
          disabled
        />
        <a-input
          v-else-if="column.autoIncrement"
          value="由 SQLite 自动生成"
          disabled
        />
        <template v-else-if="editorFields[column.name]">
          <div class="field-control-row">
            <a-select v-model:value="editorFields[column.name].mode" class="mode-select">
              <a-select-option
                v-for="option in fieldModeOptions(column)"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </a-select-option>
            </a-select>
            <a-input-number
              v-if="editorFields[column.name].mode === 'value' && column.affinity === 'INTEGER'"
              v-model:value="editorFields[column.name].value"
              :precision="0"
              class="field-input"
            />
            <a-input-number
              v-else-if="editorFields[column.name].mode === 'value' && (column.affinity === 'REAL' || column.affinity === 'NUMERIC')"
              v-model:value="editorFields[column.name].value"
              class="field-input"
            />
            <a-textarea
              v-else-if="editorFields[column.name].mode === 'value' && isLongTextColumn(column)"
              v-model:value="editorFields[column.name].value"
              :rows="column.affinity === 'BLOB' ? 5 : 4"
              :placeholder="column.affinity === 'BLOB' ? 'Base64 二进制内容' : ''"
              class="field-input"
            />
            <a-input
              v-else-if="editorFields[column.name].mode === 'value'"
              v-model:value="editorFields[column.name].value"
              :type="column.sensitive ? 'password' : 'text'"
              class="field-input"
            />
            <div v-else class="mode-placeholder">
              {{ editorFields[column.name].mode === 'null' ? '将写入 NULL' : `使用 SQLite 默认值${column.defaultValue !== null ? `：${column.defaultValue}` : ''}` }}
            </div>
          </div>
        </template>
      </div>
    </div>
  </a-modal>

  <a-modal
    :open="Boolean(deleteTarget)"
    title="删除数据行"
    ok-text="确认删除"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="deleting"
    @ok="removeRow"
    @cancel="deleteTarget = null"
  >
    <p class="confirm-copy">
      将从 <strong class="mono">{{ selectedTableName }}</strong> 删除主键为
      <span class="mono break">{{ formatRowKey(deleteTarget) }}</span> 的数据行。
    </p>
    <p class="muted">此操作直接修改底层数据库且不可撤销，相关联的数据不会自动清理。</p>
  </a-modal>
</template>

<style scoped>
.page-alert {
  margin-bottom: 14px;
}

.database-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  margin-bottom: 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-soft);
  color: var(--text-dim);
  font-size: 12px;
}

.manager-layout {
  display: grid;
  grid-template-columns: 250px minmax(0, 1fr);
  min-height: 620px;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-elevated);
}

.tables-pane {
  display: flex;
  min-width: 0;
  flex-direction: column;
  border-right: 1px solid var(--border);
  background: var(--bg-soft);
}

.pane-heading,
.data-head,
.data-toolbar,
.field-head,
.field-control-row,
.title-line,
.head-actions,
.row-actions {
  display: flex;
  align-items: center;
}

.pane-heading {
  justify-content: space-between;
  padding: 14px 14px 8px;
  color: var(--text);
}

.pane-heading span,
.row-count {
  color: var(--text-dim);
  font-size: 12px;
}

.table-filter {
  width: auto;
  margin: 0 10px 10px;
}

.tables-spin {
  min-height: 300px;
}

.table-list {
  max-height: 690px;
  padding: 0 6px 10px;
  overflow-y: auto;
}

.table-item {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 54px;
  padding: 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-dim);
  text-align: left;
  cursor: pointer;
}

.table-item:hover {
  background: var(--bg-elevated);
}

.table-item.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.table-item-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.table-item-copy strong,
.table-item-copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.table-item-copy small {
  color: var(--text-dim);
}

.data-pane {
  min-width: 0;
  padding: 16px;
}

.data-head {
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.data-title {
  min-width: 0;
}

.title-line {
  flex-wrap: wrap;
  gap: 8px;
}

.title-line h2 {
  margin: 0;
  color: var(--text);
  font-size: 18px;
  line-height: 1.4;
}

.data-title p {
  margin: 3px 0 0;
  color: var(--text-dim);
  font-size: 12px;
}

.head-actions,
.row-actions {
  flex: none;
  gap: 8px;
}

.data-toolbar {
  gap: 8px;
  margin-bottom: 12px;
}

.row-search {
  max-width: 420px;
}

.sensitive-toggle {
  width: 32px;
  padding: 0;
}

.data-table :deep(.ant-table-cell) {
  vertical-align: middle;
}

.cell-value {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.cell-value.null {
  color: var(--text-faint);
  font-style: italic;
}

.cell-value.sensitive {
  letter-spacing: 0;
}

.structure-summary,
.structure-table {
  margin-bottom: 18px;
}

.column-tag {
  margin-left: 6px;
}

.sql-title {
  margin: 20px 0 8px;
  font-size: 14px;
}

.sql-source {
  max-height: 280px;
  margin: 0;
  padding: 12px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-soft);
  color: var(--text);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
}

.editor-alert {
  margin-bottom: 12px;
}

.editor-fields {
  max-height: 62vh;
  padding-right: 4px;
  overflow-y: auto;
}

.editor-field {
  padding: 12px 0;
  border-bottom: 1px solid var(--border-soft);
}

.editor-field:last-child {
  border-bottom: none;
}

.field-head {
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 7px;
}

.field-head > div {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.field-type,
.field-comment {
  color: var(--text-dim);
  font-size: 12px;
}

.field-comment {
  text-align: right;
}

.field-control-row {
  align-items: flex-start;
  gap: 8px;
}

.mode-select {
  width: 128px;
  flex: none;
}

.field-input {
  min-width: 0;
  flex: 1;
  width: 100%;
}

.mode-placeholder {
  display: flex;
  align-items: center;
  min-height: 32px;
  flex: 1;
  padding: 0 10px;
  border: 1px dashed var(--border);
  border-radius: 6px;
  color: var(--text-dim);
  font-size: 12px;
}

.confirm-copy {
  margin: 0 0 8px;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.break {
  word-break: break-all;
}

.muted {
  color: var(--text-dim);
}

@media (max-width: 900px) {
  .manager-layout {
    display: flex;
    min-height: 0;
    flex-direction: column;
  }

  .tables-pane {
    border-right: none;
    border-bottom: 1px solid var(--border);
  }

  .table-list {
    display: flex;
    max-height: none;
    padding: 0 10px 10px;
    gap: 6px;
    overflow-x: auto;
  }

  .table-item {
    min-width: 210px;
  }
}

@media (max-width: 600px) {
  .data-pane {
    padding: 12px;
  }

  .data-head,
  .data-toolbar,
  .field-head,
  .field-control-row {
    align-items: stretch;
    flex-direction: column;
  }

  .head-actions > :deep(.ant-btn),
  .row-search,
  .mode-select {
    width: 100%;
    max-width: none;
  }

  .sensitive-toggle {
    width: 32px;
  }

  .field-comment {
    text-align: left;
  }
}
</style>
