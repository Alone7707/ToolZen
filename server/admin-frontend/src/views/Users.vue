<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message, Modal, type FormInstance } from 'ant-design-vue'
// Rule 没在包根导出，只能从子路径取；纯类型导入，不影响按需打包。
import type { Rule } from 'ant-design-vue/es/form'
import DataCard from '../components/DataCard.vue'
import PageHeader from '../components/PageHeader.vue'
import UserAvatar from '../components/UserAvatar.vue'
import {
  createUser,
  deleteUser,
  downloadUsersCsv,
  fetchDeletedUsers,
  fetchLoginLogs,
  fetchLogs,
  fetchPlugins,
  fetchUserModelLimits,
  fetchUsers,
  purgeUser,
  restoreUser,
  saveBlobAsFile,
  saveUserModelLimits,
  updateUser,
  updateUserRole,
  updateUsersStatus,
  updateUserStatus,
  type AiChatUserModelLimit
} from '../api'
import { ROLE_LABELS, STATUS_LABELS, formatTime, logTypeLabel, loginStatusLabel } from '../format'
import { hasAdminPermission, session, setSessionUser } from '../session'
import { isMobile } from '../stores/responsive'
import type { DeletedUser, DevPlugin, LoginLog, OperationLog, PluginStatus, UserProfile, UserRole } from '../types'

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'Users' })

const users = ref<UserProfile[]>([])
// 用户列表。
const loading = ref(false)
// 加载中标记。
const error = ref('')
// 错误提示。
const keyword = ref('')
// 搜索词。
const roleFilter = ref<'all' | UserRole>('all')
// 角色筛选。
const savingId = ref<number | null>(null)
// 正在保存角色的用户 ID：只禁用那一行的下拉，不锁整张表。
const togglingId = ref<number | null>(null)
// 正在切换状态的用户 ID。与 savingId 分开，两个操作可以各自转圈。

/** 筛选器上列出的角色。含 founder，只为了能筛出创始人那一行。 */
const ROLES: UserRole[] = ['user', 'developer', 'admin', 'founder']

/**
 * 下拉里可选的目标角色。
 *
 * 刻意不含 founder：创始人只在服务端播种或旧库迁移时产生，接口层没有授予入口，
 * 列出来只会让人点了收一个 400。
 */
const ASSIGNABLE_ROLES: UserRole[] = ['user', 'developer', 'admin']

/** 角色标签的配色，与 a-tag 的预设色对齐。 */
const ROLE_TAG_COLORS: Record<UserRole, string> = {
  founder: 'gold',
  admin: 'red',
  developer: 'blue',
  user: 'default'
}

const DESKTOP_COLUMNS = [
  { title: 'ID', key: 'id', dataIndex: 'id', width: 72 },
  { title: '用户名', key: 'username', dataIndex: 'username' },
  { title: '昵称', key: 'nickname', dataIndex: 'nickname' },
  { title: '邮箱', key: 'email', dataIndex: 'email', width: 200 },
  { title: '当前角色', key: 'role', dataIndex: 'role', width: 104 },
  { title: '状态', key: 'status', dataIndex: 'status', width: 108 },
  { title: '最后登录', key: 'lastLoginTime', dataIndex: 'lastLoginTime', width: 140 },
  { title: '修改角色', key: 'assign', width: 150 },
  { title: '操作', key: 'actions', width: 170 }
]
// 桌面端完整列定义，按当前权限移除纯操作列。

/**
 * 手机端只留一列，单元格里渲染一整张卡片。
 *
 * 用同一个 a-table 而不是另起一条渲染路径：loading / emptyText / rowKey / rowClassName
 * （禁用行压暗的 row-disabled）全部沿用，不必为手机端再实现一遍。
 */
const MOBILE_COLUMNS = [{ title: '', key: 'card' }]

const canEditUsers = computed(() => hasAdminPermission('users.manage'))
// 是否可以创建和编辑用户资料。
const canChangeStatus = computed(() => hasAdminPermission('users.status'))
// 是否可以启用或禁用用户。
const canChangeRoles = computed(() => hasAdminPermission('users.roles'))
// 是否可以调整用户角色。
const canDeleteUsers = computed(() => hasAdminPermission('users.delete'))
// 是否可以删除、恢复用户并查看回收站。
const canExportUsers = computed(() => hasAdminPermission('users.export'))
// 是否可以导出用户资料。
const canViewLogs = computed(() => hasAdminPermission('logs.view'))
// 是否可以在详情中读取用户日志。
const canViewPlugins = computed(() => hasAdminPermission('plugins.view'))
// 是否可以在详情中读取用户提交的插件。

const columns = computed(() => {
  if (isMobile.value) return MOBILE_COLUMNS
  return DESKTOP_COLUMNS.filter((column) => column.key !== 'assign' || canChangeRoles.value)
})
// 当前屏幕与权限下实际展示的表格列。

/** 当前登录者能否授予 / 回收管理员。 */
const canManageAdmins = computed(() => Boolean(session.user?.canManageAdmins))

/** 某一行的角色下拉里可选的角色：不能管理管理员的人看不到 admin 选项。 */
function assignableRolesFor(user: UserProfile): UserRole[] {
  if (canManageAdmins.value) return ASSIGNABLE_ROLES
  // 目标本身已是管理员时保留 admin，否则下拉会显示成另一个角色，看着像已经被降级了。
  return ASSIGNABLE_ROLES.filter((role) => role !== 'admin' || user.role === 'admin')
}

/**
 * 该行的角色为什么不能改；返回空串表示可以改。
 *
 * 三条限制与服务端 /api/admin/users/:id/role 一一对应，在界面上直接说清楚，
 * 而不是等用户点完再收一个 400 / 403。
 */
function roleLockReason(user: UserProfile): string {
  if (!canChangeRoles.value) return '没有调整角色权限'
  if (user.isFounder) return '创始人是系统唯一的最高权限账号，角色不可更改'
  if (user.id === session.user?.id) return '不能修改自己的角色，请让创始人操作'
  if (user.role === 'admin' && !canManageAdmins.value) return '只有创始人可以回收管理员权限'
  return ''
}

/** 该行的状态为什么不能切换；返回空串表示可以切换。 */
function statusLockReason(user: UserProfile): string {
  if (!canChangeStatus.value) return '没有启停用户权限'
  if (user.isFounder) return '创始人账号不可禁用'
  if (user.id === session.user?.id) return '不能修改自己的状态'
  return ''
}

/**
 * 该行为什么不能删除；返回空串表示可以删。
 *
 * 与服务端 DELETE /api/admin/users/:id 的两条闸门一一对应：删掉自己就把自己关在门外，
 * 删掉创始人则整库再没有能授予管理员的人。
 */
function deleteLockReason(user: UserProfile): string {
  if (!canDeleteUsers.value) return '没有删除用户权限'
  if (user.isFounder) return '创始人账号不可删除'
  if (user.id === session.user?.id) return '不能删除自己的账号'
  return ''
}

/** 按搜索词与角色过滤后的列表。 */
const visibleUsers = computed(() => {
  const text = keyword.value.trim().toLowerCase()
  // 归一化搜索词。
  return users.value.filter((user) => {
    if (roleFilter.value !== 'all' && user.role !== roleFilter.value) return false
    if (!text) return true
    return [user.username, user.nickname, user.email, String(user.id)].join(' ').toLowerCase().includes(text)
  })
})

/** 各角色人数，用于筛选器上的计数。 */
const roleCounts = computed(() => {
  const counts: Record<UserRole, number> = { user: 0, developer: 0, admin: 0, founder: 0 }
  // 分角色计数。
  for (const user of users.value) counts[user.role] += 1
  return counts
})

/** 被禁用的人数，用于顶部提示。 */
const disabledCount = computed(() => users.value.filter((user) => user.status === 0).length)

/** 拉取用户列表。 */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    users.value = await fetchUsers()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '加载用户列表失败'
  } finally {
    loading.value = false
  }
}

/**
 * 改角色。
 *
 * 服务端有三条限制（创始人不可改、不能改自己、非创始人不得动 admin），
 * 这里用 roleLockReason 同步禁用对应行的下拉，把限制在界面上直接说清楚，而不是等 400 / 403。
 *
 * 下拉走 :value 而非 v-model：显示值始终由 users 推导，失败时不改数据即自动回弹，
 * 不必再手工把 select 拨回原值。
 */
async function handleRoleChange(user: UserProfile, nextRole: UserRole): Promise<void> {
  if (nextRole === user.role) return

  savingId.value = user.id
  error.value = ''
  try {
    const updated = await updateUserRole(user.id, nextRole)
    users.value = users.value.map((item) => (item.id === user.id ? updated : item))
    message.success(`已将 ${user.username} 设为${ROLE_LABELS[nextRole]}`)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '修改角色失败'
  } finally {
    savingId.value = null
  }
}

/**
 * 切换账号的启用/禁用状态。
 *
 * 服务端禁止修改自己（把自己禁了就没人能进后台了），也禁止禁用创始人
 * （最高权限被锁在门外后没人能再启用回来），这里用 statusLockReason 同步禁用开关并给出原因。
 */
async function handleToggleStatus(user: UserProfile): Promise<void> {
  if (statusLockReason(user)) return
  const next = user.status === 0 ? 1 : 0
  // 目标状态：0→1 启用，1→0 禁用。

  togglingId.value = user.id
  error.value = ''
  try {
    const updated = await updateUserStatus(user.id, next)
    users.value = users.value.map((item) => (item.id === user.id ? updated : item))
    message.success(next === 0 ? `已禁用 ${user.username}` : `已启用 ${user.username}`)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '修改状态失败'
  } finally {
    togglingId.value = null
  }
}

/** 该行的资料为什么不能改；返回空串表示可以改。 */
function editLockReason(user: UserProfile): string {
  if (!canEditUsers.value) return '没有编辑用户权限'
  // 与服务端一致：改创始人的邮箱＋密码等于夺号，只有本人能动。
  if (user.isFounder && user.id !== session.user?.id) return '创始人的资料只能由本人修改'
  return ''
}

/**
 * 手机端卡片里要明写出来的限制说明。
 *
 * 桌面端这三条挂在 tooltip 上，触屏没有 hover，摸不到就等于没有——只能落成可见文字。
 * 带「状态 / 角色 / 编辑」前缀：动作区里三个控件并排，不点名看不出说的是哪一个。
 */
function lockHints(user: UserProfile): string[] {
  const hints: string[] = []
  // 可见的限制说明。
  const status = canChangeStatus.value ? statusLockReason(user) : ''
  // 状态控件可见时对应的限制。
  const role = canChangeRoles.value ? roleLockReason(user) : ''
  // 角色控件可见时对应的限制。
  const edit = canEditUsers.value ? editLockReason(user) : ''
  // 编辑按钮可见时对应的限制。
  const remove = canDeleteUsers.value ? deleteLockReason(user) : ''
  // 删除按钮可见时对应的限制。
  if (status) hints.push(`状态：${status}`)
  if (role) hints.push(`角色：${role}`)
  if (edit) hints.push(`编辑：${edit}`)
  // 删除与状态的限制常常同时命中且文案雷同，重复一遍只是噪声。
  if (remove && remove !== status) hints.push(`删除：${remove}`)
  return hints
}

// ---- 用户详情 ----

const detailTarget = ref<UserProfile | null>(null)
// 正在查看详情的用户，null 表示抽屉关闭。
const detailLoading = ref(false)
// 详情加载中。
const detailLogins = ref<LoginLog[]>([])
// 该用户最近的登录记录。
const detailLogs = ref<OperationLog[]>([])
// 该用户最近的操作记录。
const detailPlugins = ref<DevPlugin[]>([])
// 该用户提交的插件。

/** 详情里每一块取多少条。够看出「最近在干什么」，再多就该去审计日志页翻了。 */
const DETAIL_LIMIT = 10

/**
 * 打开详情抽屉并拉三份数据。
 *
 * 刻意不做聚合接口：三份数据各有现成的接口且都支持按 userId 过滤，
 * 新开一个聚合端点等于把同样的查询再抄一遍，改口径时要改两处。
 *
 * 三个请求并发发出，任一失败不拖累其余——插件列表对普通用户往往是空的，
 * 不该因为它出错就把登录记录也一起藏掉。
 */
async function openDetail(user: UserProfile): Promise<void> {
  detailTarget.value = user
  detailLoading.value = true
  detailLogins.value = []
  detailLogs.value = []
  detailPlugins.value = []

  const [logins, logs, plugins] = await Promise.allSettled([
    canViewLogs.value ? fetchLoginLogs({ userId: user.id, limit: DETAIL_LIMIT }) : Promise.resolve(null),
    canViewLogs.value ? fetchLogs({ userId: user.id, limit: DETAIL_LIMIT }) : Promise.resolve(null),
    canViewPlugins.value ? fetchPlugins() : Promise.resolve(null)
  ])
  // 三份数据的结果。

  // 抽屉在等待期间可能已经被关掉或换了目标，这时候不能再往里写数据。
  if (detailTarget.value?.id !== user.id) return

  if (logins.status === 'fulfilled' && logins.value) detailLogins.value = logins.value.items
  if (logs.status === 'fulfilled' && logs.value) detailLogs.value = logs.value.items
  // 插件接口没有 userId 过滤（管理员拿到的是全量），在前端按作者筛。
  if (plugins.status === 'fulfilled' && plugins.value) {
    detailPlugins.value = plugins.value.filter((item) => item.authorUserId === user.id)
  }
  detailLoading.value = false
}

// ---- 删除与回收站 ----

const deleteTarget = ref<UserProfile | null>(null)
// 待确认删除的用户，null 表示确认框关闭。
const deleting = ref(false)
// 删除提交中。

/** 删除一个账号（软删除，进回收站）。 */
async function handleDelete(): Promise<void> {
  const target = deleteTarget.value
  // 删除目标。
  if (!target) return

  deleting.value = true
  error.value = ''
  try {
    await deleteUser(target.id)
    users.value = users.value.filter((item) => item.id !== target.id)
    selectedIds.value = selectedIds.value.filter((id) => id !== target.id)
    message.success(`已删除 ${target.username}，可在回收站恢复`)
    deleteTarget.value = null
    // 回收站已经打开过就顺手刷新，否则那份列表里看不到刚删的这个。
    if (recycleLoaded.value) await loadDeleted()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '删除失败'
  } finally {
    deleting.value = false
  }
}

const recycleOpen = ref(false)
// 回收站抽屉是否打开。
const recycleLoaded = ref(false)
// 是否已加载过回收站：抽屉懒加载，不打开就不发请求。
const deletedUsers = ref<DeletedUser[]>([])
// 回收站里的账号。
const recycleLoading = ref(false)
// 回收站加载中。
const recycleBusyId = ref<number | null>(null)
// 正在恢复 / 彻底删除的账号 ID，只锁那一行的按钮。
const purgeTarget = ref<DeletedUser | null>(null)
// 待确认彻底删除的账号。

/** 当前登录者能否彻底删除账号。与服务端一致：只有创始人可以。 */
const canPurge = computed(() => canDeleteUsers.value && Boolean(session.user?.canManageAdmins))

/** 拉取回收站。 */
async function loadDeleted(): Promise<void> {
  recycleLoading.value = true
  try {
    const res = await fetchDeletedUsers()
    deletedUsers.value = res.items
    recycleLoaded.value = true
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '加载回收站失败')
  } finally {
    recycleLoading.value = false
  }
}

/** 打开回收站抽屉。 */
function openRecycle(): void {
  recycleOpen.value = true
  if (!recycleLoaded.value) loadDeleted()
}

/** 恢复一个账号。恢复后要重新拉主列表——他重新出现在里面了。 */
async function handleRestore(user: DeletedUser): Promise<void> {
  recycleBusyId.value = user.id
  try {
    await restoreUser(user.id)
    deletedUsers.value = deletedUsers.value.filter((item) => item.id !== user.id)
    message.success(`已恢复 ${user.username}`)
    await load()
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '恢复失败')
  } finally {
    recycleBusyId.value = null
  }
}

/** 彻底删除一个账号。 */
async function handlePurge(): Promise<void> {
  const target = purgeTarget.value
  // 彻底删除目标。
  if (!target) return

  recycleBusyId.value = target.id
  try {
    await purgeUser(target.id)
    deletedUsers.value = deletedUsers.value.filter((item) => item.id !== target.id)
    message.success(`已彻底删除 ${target.username}`)
    purgeTarget.value = null
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '彻底删除失败')
  } finally {
    recycleBusyId.value = null
  }
}

// ---- 批量启停 ----

const selectedIds = ref<number[]>([])
// 勾选的用户 ID。
const batching = ref(false)
// 批量操作提交中。

/**
 * 表格的行选择配置。
 *
 * 不禁用创始人与自己那两行：服务端会跳过它们并在 skipped 里说明，
 * 这里再复制一遍禁用规则，两处口径迟早漂。全选也因此不会漏掉任何一行。
 */
const rowSelection = computed(() => ({
  selectedRowKeys: selectedIds.value,
  onChange: (keys: (string | number)[]) => {
    selectedIds.value = keys.map(Number)
  }
}))

/** 批量启用 / 禁用。 */
async function handleBatchStatus(status: 0 | 1): Promise<void> {
  if (!selectedIds.value.length) return

  batching.value = true
  error.value = ''
  try {
    const res = await updateUsersStatus(selectedIds.value, status)
    if (res.changed.length) message.success(`已${status === 1 ? '启用' : '禁用'} ${res.changed.length} 个账号`)
    else message.info('没有账号需要改动')
    // 跳过的逐条说明原因，用 warning 而不是塞进 message：一次可能有好几条。
    if (res.skipped.length) error.value = `已跳过 ${res.skipped.length} 个账号：${res.skipped.join('；')}`
    selectedIds.value = []
    await load()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '批量操作失败'
  } finally {
    batching.value = false
  }
}

// ---- 导出 ----

const exporting = ref(false)
// 导出中。

/** 导出用户 CSV。文件由服务端生成，那边会记一条操作日志。 */
async function handleExport(): Promise<void> {
  exporting.value = true
  error.value = ''
  try {
    const blob = await downloadUsersCsv()
    saveBlobAsFile(blob, `users-${new Date().toISOString().slice(0, 10)}.csv`)
    message.success('已导出用户列表')
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '导出失败'
  } finally {
    exporting.value = false
  }
}

// ---- 新建账号 ----

const createOpen = ref(false)
// 新建弹窗是否打开。
const creating = ref(false)
// 新建提交中。
const createFormRef = ref<FormInstance>()
// 新建表单实例，用来触发校验。
const createForm = ref({ username: '', password: '', nickname: '', email: '', role: 'user' as UserRole })
// 新建表单数据。

/**
 * 新建表单的校验规则，与服务端 assertAuthCredentials / validateEmail 对齐。
 * 前端先拦一道只是为了少一次往返，真正的准入判断仍在服务端。
 */
const createRules: Record<string, Rule[]> = {
  username: [
    { required: true, message: '请填写用户名', trigger: 'blur' },
    { min: 2, max: 50, message: '用户名长度需在 2-50 之间', trigger: 'blur' },
    {
      pattern: /^[a-zA-Z0-9_一-龥.-]+$/,
      message: '用户名只能包含中英文、数字、下划线、点和短横线',
      trigger: 'blur'
    }
  ],
  password: [
    { required: true, message: '请填写初始密码', trigger: 'blur' },
    { min: 6, max: 128, message: '密码长度需在 6-128 之间', trigger: 'blur' }
  ],
  nickname: [{ max: 50, message: '昵称不能超过 50 个字符', trigger: 'blur' }],
  email: [{ type: 'email', message: '邮箱格式不正确', trigger: 'blur' }]
}

/** 打开新建弹窗，顺手清空上一次的残留。 */
function openCreate(): void {
  createForm.value = { username: '', password: '', nickname: '', email: '', role: 'user' }
  createFormRef.value?.clearValidate()
  error.value = ''
  createOpen.value = true
}

/**
 * 提交新建。
 *
 * 角色只给 user / developer：管理员必须建号后再单独授予，那条路上才有「只有创始人能授予管理员」的闸。
 * 新账号不走邮箱验证码——后台建号时邮箱未必在管理员手里，硬要验证码这功能就没法用。
 */
async function handleCreate(): Promise<void> {
  try {
    await createFormRef.value?.validate()
  } catch {
    // 校验失败时 antd 已在表单里标红，这里不再重复提示。
    return
  }

  creating.value = true
  error.value = ''
  try {
    const created = await createUser({
      username: createForm.value.username.trim(),
      password: createForm.value.password,
      nickname: createForm.value.nickname.trim() || undefined,
      email: createForm.value.email.trim() || undefined,
      role: createForm.value.role as 'user' | 'developer'
    })
    users.value = [...users.value, created]
    message.success(`已创建账号 ${created.username}`)
    createOpen.value = false
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '创建账号失败'
  } finally {
    creating.value = false
  }
}

// ---- 修改资料 ----

const editTarget = ref<UserProfile | null>(null)
// 正在编辑的用户，null 表示弹窗关闭。
const editing = ref(false)
// 编辑提交中。
const editFormRef = ref<FormInstance>()
// 编辑表单实例。
/**
 * 弹一个「你在改自己」的确认框，返回用户是否点了确认。
 *
 * 用命令式 Modal 而不是 Popconfirm：确认要落在「点保存」这一下上，而 Popconfirm 得挂在按钮上，
 * 和表单校验、payload 计算的先后顺序也不好对齐——那样会出现「校验没过却已经问过一遍」。
 */
function confirmSelfEdit(): Promise<boolean> {
  return new Promise((resolve) => {
    Modal.confirm({
      title: '正在修改你自己的账号',
      content: '改完密码请记好，本次登录不会失效。确定要保存吗？',
      okText: '确认修改',
      cancelText: '取消',
      onOk: () => resolve(true),
      onCancel: () => resolve(false)
    })
  })
}

const editForm = ref({ nickname: '', email: '', password: '', aiChatDailyLimit: null as number | null, aiTranslateDailyLimit: null as number | null })
// 编辑表单数据。password 留空表示不重置。

/** 编辑表单的校验规则。密码非必填，但填了就得合规。 */
const editRules: Record<string, Rule[]> = {
  nickname: [
    { required: true, message: '请填写昵称', trigger: 'blur' },
    { max: 50, message: '昵称不能超过 50 个字符', trigger: 'blur' }
  ],
  email: [{ type: 'email', message: '邮箱格式不正确', trigger: 'blur' }],
  password: [{ min: 6, max: 128, message: '密码长度需在 6-128 之间', trigger: 'blur' }]
}

// ---------- 按模型单独设的每日次数 ----------
const modelLimits = ref<AiChatUserModelLimit[]>([])
// 当前编辑对象逐个模型的次数设定。
const modelLimitDraft = ref<Record<string, number | null>>({})
// 表单里填的值，按模型标识索引；null 表示留空。
const modelLimitsLoading = ref(false)
// 正在拉取。
const modelLimitsError = ref('')
// 拉取失败的原因；失败只影响这一块，不挡资料本身的修改。

/** 留空时这个模型会落到几次：拿表单里当前的账号上限现算，而不是用服务端那份快照。 */
function fallbackLimitOf(item: AiChatUserModelLimit): number {
  const account = editForm.value.aiChatDailyLimit
  // 表单里正在编辑的账号总上限；null 表示不额外限制。
  const layers = [account, item.modelLimit].filter(
    (value): value is number => value !== null && Number.isFinite(value) && value >= 0
  )
  // 参与取严的层。
  return layers.length ? Math.min(...layers) : -1
}

/** 输入框里的灰字：告诉管理员留空等于几次。 */
function fallbackLimitText(item: AiChatUserModelLimit): string {
  const value = fallbackLimitOf(item)
  // 留空时的实际次数。
  return value < 0 ? '默认不限量' : `默认 ${value} 次`
}

/** 已经单独设过的模型个数，用来在标题上标一下。 */
const modelLimitSetCount = computed(
  () => modelLimits.value.filter((item) => (modelLimitDraft.value[item.id] ?? null) !== null).length
)

/** 拉这个账号逐个模型的次数。失败只记下来，不影响资料修改。 */
async function loadModelLimits(userId: number): Promise<void> {
  modelLimits.value = []
  modelLimitDraft.value = {}
  modelLimitsError.value = ''
  modelLimitsLoading.value = true
  try {
    const snapshot = await fetchUserModelLimits(userId)
    // 服务端给的那一份。
    modelLimits.value = snapshot.items
    const draft: Record<string, number | null> = {}
    // 预填的表单值。
    for (const item of snapshot.items) draft[item.id] = item.limit
    modelLimitDraft.value = draft
  } catch (caught) {
    modelLimitsError.value = caught instanceof Error ? caught.message : '读取模型次数失败'
  } finally {
    modelLimitsLoading.value = false
  }
}

/** 挑出真正改动过的那几个模型：服务端按「传了才改」处理，全量提交会把没碰过的也写一遍。 */
function collectModelLimitChanges(): { id: string; limit: number | null }[] {
  return modelLimits.value
    .filter((item) => (modelLimitDraft.value[item.id] ?? null) !== item.limit)
    .map((item) => ({ id: item.id, limit: modelLimitDraft.value[item.id] ?? null }))
}

/** 打开编辑弹窗，用当前值预填。 */
function openEdit(user: UserProfile): void {
  editTarget.value = user
  editForm.value = { nickname: user.nickname || '', email: user.email || '', password: '', aiChatDailyLimit: user.aiChatDailyLimit ?? null, aiTranslateDailyLimit: user.aiTranslateDailyLimit ?? null }
  editFormRef.value?.clearValidate()
  error.value = ''
  void loadModelLimits(user.id)
}

/**
 * 提交资料修改。
 *
 * 只提交实际变动的字段：服务端按「传了才改」处理，全量提交会把没碰过的字段也记进操作日志，
 * 审计时看不出到底改了什么。
 */
async function handleEdit(): Promise<void> {
  const target = editTarget.value
  // 编辑目标。
  if (!target) return

  try {
    await editFormRef.value?.validate()
  } catch {
    return
  }

  const payload: { nickname?: string; email?: string; password?: string; aiChatDailyLimit?: number | null; aiTranslateDailyLimit?: number | null } = {}
  // 变动字段。
  const nickname = editForm.value.nickname.trim()
  // 新昵称。
  const email = editForm.value.email.trim()
  // 新邮箱，允许清空。
  if (nickname !== (target.nickname || '')) payload.nickname = nickname
  if (email !== (target.email || '')) payload.email = email
  if (editForm.value.password) payload.password = editForm.value.password
  // 空值表示「不额外限制」，与 0（一次都不给）和 -1（不限量）都不同，所以要和原值分开比。
  const nextLimit = editForm.value.aiChatDailyLimit
  // 表单里填的额度。
  if (nextLimit !== (target.aiChatDailyLimit ?? null)) payload.aiChatDailyLimit = nextLimit
  // 翻译那笔账同理：空值、0、-1 三者含义各不相同，必须和原值分开比。
  const nextTranslateLimit = editForm.value.aiTranslateDailyLimit
  // 表单里填的翻译额度。
  if (nextTranslateLimit !== (target.aiTranslateDailyLimit ?? null)) payload.aiTranslateDailyLimit = nextTranslateLimit

  const limitChanges = collectModelLimitChanges()
  // 改动过的模型次数。
  if (!Object.keys(payload).length && !limitChanges.length) {
    message.info('没有需要保存的修改')
    editTarget.value = null
    return
  }

  // 改的是自己时先弹一次确认再动手。
  //
  // 原先这里是在弹窗底部挂一条常驻提示，但那句话只在「真要保存」的那一刻才起作用：
  // 挂在表单底下，改完密码点保存时人已经不太看它了，而这个操作不会踢掉当前登录，
  // 一不留神就把自己锁在外面。改成确认框，正好落在需要它的那一步上。
  if (target.id === session.user?.id && Object.keys(payload).length) {
    const confirmed = await confirmSelfEdit()
    // 用户在确认框里是否点了确认。
    if (!confirmed) return
  }

  editing.value = true
  error.value = ''
  try {
    if (Object.keys(payload).length) {
      const updated = await updateUser(target.id, payload)
      // 服务端回的那一份最新资料。
      users.value = users.value.map((item) => (item.id === target.id ? updated : item))
      // 改的是自己就同步一份到会话，否则侧边栏还显示旧昵称。
      if (target.id === session.user?.id) setSessionUser(updated)
    }
    // 模型次数不属于用户资料，走的是另一条接口。
    if (limitChanges.length) await saveUserModelLimits(target.id, limitChanges)
    message.success(`已更新 ${target.username} 的${Object.keys(payload).length ? '资料' : '模型次数'}`)
    editTarget.value = null
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '修改资料失败'
  } finally {
    editing.value = false
  }
}

onMounted(load)
</script>

<template>
  <PageHeader title="用户管理" subtitle="建号、改资料、授予或回收插件开发者与管理员权限（管理员由创始人授予）">
    <template #actions>
      <a-button :loading="loading" @click="load">刷新</a-button>
      <a-button v-if="canExportUsers" :loading="exporting" @click="handleExport">导出 CSV</a-button>
      <a-button v-if="canDeleteUsers" @click="openRecycle">回收站</a-button>
      <a-button v-if="canEditUsers" type="primary" @click="openCreate">新建用户</a-button>
    </template>
  </PageHeader>

  <div class="toolbar">
    <a-input-search v-model:value="keyword" class="search" placeholder="搜索用户名 / 昵称 / 邮箱 / ID" allow-clear />

    <!-- 手机端换下拉：5 个带计数的按钮横排轻松超过 400px，a-radio-group 内部又不换行。 -->
    <a-select v-if="isMobile" v-model:value="roleFilter" class="role-filter">
      <a-select-option value="all">全部 {{ users.length }}</a-select-option>
      <a-select-option v-for="role in ROLES" :key="role" :value="role">
        {{ ROLE_LABELS[role] }} {{ roleCounts[role] }}
      </a-select-option>
    </a-select>
    <a-radio-group v-else v-model:value="roleFilter" button-style="solid">
      <a-radio-button value="all">全部 {{ users.length }}</a-radio-button>
      <a-radio-button v-for="role in ROLES" :key="role" :value="role">
        {{ ROLE_LABELS[role] }} {{ roleCounts[role] }}
      </a-radio-button>
    </a-radio-group>
  </div>

  <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />
  <a-alert
    v-if="disabledCount"
    type="warning"
    :message="`有 ${disabledCount} 个账号处于禁用状态，禁用期间无法登录。`"
    show-icon
    class="alert"
  />

  <!-- 勾选后才出现，避免常态下多一条占位的空工具条。 -->
  <div v-if="canChangeStatus && selectedIds.length" class="batch-bar">
    <span class="batch-count">已选 {{ selectedIds.length }} 个账号</span>
    <a-button size="small" :loading="batching" @click="handleBatchStatus(1)">批量启用</a-button>
    <a-button size="small" danger :loading="batching" @click="handleBatchStatus(0)">批量禁用</a-button>
    <a-button size="small" type="text" @click="selectedIds = []">取消选择</a-button>
  </div>

  <a-table
    :columns="columns"
    :data-source="visibleUsers"
    :loading="loading"
    :pagination="false"
    :row-selection="canChangeStatus ? rowSelection : undefined"
    row-key="id"
    size="middle"
    :show-header="!isMobile"
    :scroll="isMobile ? undefined : { x: 'max-content' }"
    :class="{ 'card-table': isMobile }"
    :row-class-name="(record: UserProfile) => (record.status === 0 ? 'row-disabled' : '')"
  >
    <template #emptyText>
      <span class="empty">{{ users.length ? '没有匹配的用户' : '暂无用户' }}</span>
    </template>

    <template #bodyCell="{ column, record }">
      <template v-if="column.key === 'card'">
        <DataCard>
          <template #title>
            <div class="identity">
              <UserAvatar :src="record.avatar" :name="record.nickname || record.username" :size="32" />
              <span class="identity-name">{{ record.username }}</span>
              <a-tag v-if="record.id === session.user?.id" class="self">本人</a-tag>
            </div>
          </template>
          <template #extra>
            <div class="card-tags">
              <a-tag :color="ROLE_TAG_COLORS[record.role as UserRole]" class="card-role">
                {{ ROLE_LABELS[record.role as UserRole] }}
              </a-tag>
            </div>
          </template>

          <div class="field">
            <span class="field-key">昵称</span>
            <span class="field-value">{{ record.nickname || '—' }}</span>
          </div>
          <div class="field">
            <span class="field-key">邮箱</span>
            <span class="field-value">{{ record.email || '—' }}</span>
          </div>
          <div class="field">
            <span class="field-key">最后登录</span>
            <span class="field-value">{{ formatTime(record.lastLoginTime) }}</span>
          </div>

          <template #actions>
            <a-switch
              v-if="canChangeStatus"
              :checked="record.status === 1"
              :loading="togglingId === record.id"
              :disabled="Boolean(statusLockReason(record))"
              checked-children="正常"
              un-checked-children="禁用"
              @change="handleToggleStatus(record)"
            />
            <a-tag v-else :color="record.status === 1 ? 'green' : 'red'">
              {{ record.status === 1 ? '正常' : '禁用' }}
            </a-tag>
            <a-select
              v-if="canChangeRoles && !roleLockReason(record)"
              :value="record.role"
              :loading="savingId === record.id"
              :disabled="savingId === record.id"
              class="role-select"
              @change="(value: unknown) => handleRoleChange(record, value as UserRole)"
            >
              <a-select-option v-for="role in assignableRolesFor(record)" :key="role" :value="role">
                {{ ROLE_LABELS[role] }}
              </a-select-option>
            </a-select>
            <!-- 卡片里的按钮不用 size="small"：24px 高的触摸目标偏小。 -->
            <a-button @click="openDetail(record)">详情</a-button>
            <a-button v-if="canEditUsers" :disabled="Boolean(editLockReason(record))" @click="openEdit(record)">编辑</a-button>
            <a-button v-if="canDeleteUsers" danger :disabled="Boolean(deleteLockReason(record))" @click="deleteTarget = record">
              删除
            </a-button>
            <div v-for="hint in lockHints(record)" :key="hint" class="hint">{{ hint }}</div>
          </template>
        </DataCard>
      </template>

      <template v-else-if="column.key === 'id'">
        <span class="mono">{{ record.id }}</span>
      </template>

      <!-- 头像不单开一列：多一列就多一份表格宽度，而它离用户名最近才最有用。 -->
      <template v-else-if="column.key === 'username'">
        <div class="identity">
          <UserAvatar :src="record.avatar" :name="record.nickname || record.username" :size="28" />
          <span class="identity-name">{{ record.username }}</span>
          <a-tag v-if="record.id === session.user?.id" class="self">本人</a-tag>
        </div>
      </template>

      <template v-else-if="column.key === 'nickname'">{{ record.nickname || '—' }}</template>

      <!-- 邮箱定宽 200：长地址省略而不是把列撑开，完整值挂 title 供悬停查看。 -->
      <template v-else-if="column.key === 'email'">
        <span class="muted email-cell" :title="record.email || ''">{{ record.email || '—' }}</span>
      </template>

      <template v-else-if="column.key === 'role'">
        <a-tag :color="ROLE_TAG_COLORS[record.role as UserRole]">{{ ROLE_LABELS[record.role as UserRole] }}</a-tag>
      </template>

      <template v-else-if="column.key === 'status'">
        <a-tooltip v-if="canChangeStatus" :title="statusLockReason(record)">
          <a-switch
            :checked="record.status === 1"
            :loading="togglingId === record.id"
            :disabled="Boolean(statusLockReason(record))"
            checked-children="正常"
            un-checked-children="禁用"
            @change="handleToggleStatus(record)"
          />
        </a-tooltip>
        <a-tag v-else :color="record.status === 1 ? 'green' : 'red'">
          {{ record.status === 1 ? '正常' : '禁用' }}
        </a-tag>
      </template>

      <template v-else-if="column.key === 'lastLoginTime'">
        <span class="muted nowrap">{{ formatTime(record.lastLoginTime) }}</span>
      </template>

      <template v-else-if="column.key === 'assign'">
        <a-tooltip v-if="roleLockReason(record)" :title="roleLockReason(record)">
          <span class="lock">{{ record.isFounder ? '不可更改' : '无权限' }}</span>
        </a-tooltip>
        <a-select
          v-else
          :value="record.role"
          :loading="savingId === record.id"
          :disabled="savingId === record.id"
          class="role-select"
          @change="(value: unknown) => handleRoleChange(record, value as UserRole)"
        >
          <a-select-option v-for="role in assignableRolesFor(record)" :key="role" :value="role">
            {{ ROLE_LABELS[role] }}
          </a-select-option>
        </a-select>
      </template>

      <template v-else-if="column.key === 'actions'">
        <div class="actions-cell">
          <a-button size="small" type="link" class="detail-btn" @click="openDetail(record)">详情</a-button>
          <a-tooltip v-if="canEditUsers" :title="editLockReason(record)">
            <a-button size="small" :disabled="Boolean(editLockReason(record))" @click="openEdit(record)">
              编辑
            </a-button>
          </a-tooltip>
          <a-tooltip v-if="canDeleteUsers" :title="deleteLockReason(record)">
            <a-button
              size="small"
              danger
              class="delete-btn"
              :disabled="Boolean(deleteLockReason(record))"
              @click="deleteTarget = record"
            >
              删除
            </a-button>
          </a-tooltip>
        </div>
      </template>
    </template>
  </a-table>

  <a-modal
    :open="createOpen"
    title="新建用户"
    ok-text="创建"
    cancel-text="取消"
    :confirm-loading="creating"
    @ok="handleCreate"
    @cancel="createOpen = false"
  >
    <a-form ref="createFormRef" :model="createForm" :rules="createRules" layout="vertical" class="form">
      <a-form-item label="用户名" name="username" required>
        <a-input v-model:value="createForm.username" placeholder="登录用的账号，创建后不可修改" autocomplete="off" />
      </a-form-item>

      <a-form-item label="初始密码" name="password" required>
        <a-input-password v-model:value="createForm.password" placeholder="6-128 位，建议让本人首次登录后自行修改" autocomplete="new-password" />
      </a-form-item>

      <a-form-item label="昵称" name="nickname">
        <a-input v-model:value="createForm.nickname" placeholder="留空则与用户名相同" />
      </a-form-item>

      <a-form-item label="邮箱" name="email">
        <a-input v-model:value="createForm.email" placeholder="可留空。后台建号不发验证码，此处直接生效" />
      </a-form-item>

      <a-form-item label="角色" name="role">
        <a-select v-model:value="createForm.role">
          <a-select-option value="user">{{ ROLE_LABELS.user }}</a-select-option>
          <a-select-option value="developer">{{ ROLE_LABELS.developer }}</a-select-option>
        </a-select>
        <div class="hint">管理员不能在这里直接建，需先建号再由创始人在列表里授予。</div>
      </a-form-item>
    </a-form>
  </a-modal>

  <a-modal
    :open="Boolean(editTarget)"
    :title="`修改资料 · ${editTarget?.username || ''}`"
    ok-text="保存"
    cancel-text="取消"
    :confirm-loading="editing"
    @ok="handleEdit"
    @cancel="editTarget = null"
  >
    <a-form ref="editFormRef" :model="editForm" :rules="editRules" layout="vertical" class="form">
      <a-form-item label="昵称" name="nickname" required>
        <a-input v-model:value="editForm.nickname" />
      </a-form-item>

      <a-form-item label="邮箱" name="email">
        <a-input v-model:value="editForm.email" placeholder="留空表示清除该账号的邮箱" allow-clear />
      </a-form-item>

      <a-form-item label="重置密码" name="password">
        <a-input-password v-model:value="editForm.password" placeholder="留空则不修改密码" autocomplete="new-password" />
        <div class="hint">重置后对方的登录票据仍然有效，直到自然过期。</div>
      </a-form-item>

      <a-form-item label="AI 每日次数" name="aiChatDailyLimit">
        <a-input-number
          v-model:value="editForm.aiChatDailyLimit"
          :min="-1"
          :max="100000"
          placeholder="留空则不额外限制"
          class="limit-input"
        />
        <div class="hint">填 -1 表示不限量；留空表示这个账号不额外设限，按「AI 服务」页里每个模型各自的次数算。两边都填了则取更严的那个。</div>
      </a-form-item>

      <a-form-item label="翻译每日次数" name="aiTranslateDailyLimit">
        <a-input-number
          v-model:value="editForm.aiTranslateDailyLimit"
          :min="-1"
          :max="100000"
          placeholder="留空则按全局默认"
          class="limit-input"
        />
        <div class="hint">填了就以这里为准：-1 不限量、0 完全不给翻，填得比全局默认大就是给这个人放开。留空则按「AI 服务」页里的「翻译每日免费次数」算。它不影响上面那个「AI 每日次数」，也不占其它插件的额度。</div>
      </a-form-item>

      <a-form-item v-if="modelLimitsLoading || modelLimits.length || modelLimitsError">
        <template #label>
          按模型单独设
          <a-tag v-if="modelLimitSetCount" color="blue" class="model-limit-count">{{ modelLimitSetCount }} 个已设</a-tag>
        </template>
        <a-alert v-if="modelLimitsError" type="warning" :message="modelLimitsError" show-icon class="model-limit-alert" />
        <a-spin :spinning="modelLimitsLoading">
          <div class="model-limits">
            <div v-for="item in modelLimits" :key="item.id" class="model-limit">
              <div class="model-limit-name">
                <span class="model-limit-label">
                  {{ item.label }}
                  <a-tag v-if="item.kind === 'image'" class="model-limit-kind">生图</a-tag>
                  <a-tag v-else-if="item.kind === 'video'" class="model-limit-kind">生视频</a-tag>
                  <a-tag v-if="!item.providerEnabled" color="orange" class="model-limit-kind">服务商已停用</a-tag>
                </span>
                <span class="model-limit-meta">{{ item.providerName }} · 今日已用 {{ item.usedToday }} 次</span>
              </div>
              <a-input-number
                v-model:value="modelLimitDraft[item.id]"
                :min="-1"
                :max="100000"
                :placeholder="fallbackLimitText(item)"
                class="limit-input"
              />
            </div>
          </div>
        </a-spin>
        <div class="hint">
          这里填了就以它为准，连上面那个总上限也一并盖掉——给某人某个模型多放几次或单独掐掉，都靠它。
          留空则按灰字里那个默认值走；填 -1 不限量，填 0 是一次都不给。
        </div>
      </a-form-item>
    </a-form>
  </a-modal>

  <a-drawer
    :open="Boolean(detailTarget)"
    :title="`用户详情 · ${detailTarget?.username || ''}`"
    :width="isMobile ? '100%' : 620"
    placement="right"
    @close="detailTarget = null"
  >
    <a-descriptions :column="isMobile ? 1 : 2" size="small" bordered class="detail-desc">
      <a-descriptions-item label="ID">{{ detailTarget?.id }}</a-descriptions-item>
      <a-descriptions-item label="角色">
        {{ detailTarget ? ROLE_LABELS[detailTarget.role] : '—' }}
      </a-descriptions-item>
      <a-descriptions-item label="昵称">{{ detailTarget?.nickname || '—' }}</a-descriptions-item>
      <a-descriptions-item label="状态">
        <a-tag :color="detailTarget?.status === 1 ? 'green' : 'red'">
          {{ detailTarget?.status === 1 ? '正常' : '已禁用' }}
        </a-tag>
      </a-descriptions-item>
      <a-descriptions-item label="邮箱">{{ detailTarget?.email || '—' }}</a-descriptions-item>
      <a-descriptions-item label="注册时间">{{ formatTime(detailTarget?.createdAt) }}</a-descriptions-item>
      <a-descriptions-item label="最后登录" :span="2">
        {{ formatTime(detailTarget?.lastLoginTime) }}
      </a-descriptions-item>
    </a-descriptions>

    <a-spin :spinning="detailLoading">
      <template v-if="canViewLogs">
        <h4 class="detail-heading">最近登录（{{ detailLogins.length }}）</h4>
        <a-empty v-if="!detailLogins.length" :image="null" description="暂无登录记录" />
        <div v-for="item in detailLogins" :key="item.id" class="detail-row">
          <a-tag :color="item.status === 1 ? 'green' : 'red'">{{ loginStatusLabel(item.status) }}</a-tag>
          <span class="detail-main">{{ item.status === 1 ? item.ip || '—' : item.reason || '—' }}</span>
          <span class="detail-time">{{ formatTime(item.createdAt) }}</span>
        </div>

        <h4 class="detail-heading">最近操作（{{ detailLogs.length }}）</h4>
        <a-empty v-if="!detailLogs.length" :image="null" description="暂无操作记录" />
        <div v-for="item in detailLogs" :key="item.id" class="detail-row">
          <a-tag>{{ logTypeLabel(item.type) }}</a-tag>
          <span class="detail-main">{{ item.detail || item.target || '—' }}</span>
          <span class="detail-time">{{ formatTime(item.createdAt) }}</span>
        </div>
      </template>

      <template v-if="canViewPlugins">
        <h4 class="detail-heading">提交的插件（{{ detailPlugins.length }}）</h4>
        <a-empty v-if="!detailPlugins.length" :image="null" description="没有提交过插件" />
        <div v-for="item in detailPlugins" :key="item.id" class="detail-row">
          <a-tag>{{ STATUS_LABELS[item.status as PluginStatus] || item.status }}</a-tag>
          <span class="detail-main">{{ item.name }} · v{{ item.version }}</span>
          <span class="detail-time">{{ formatTime(item.updatedAt) }}</span>
        </div>
      </template>
    </a-spin>
  </a-drawer>

  <a-modal
    :open="Boolean(deleteTarget)"
    title="删除账号"
    ok-text="确认删除"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="deleting"
    @ok="handleDelete"
    @cancel="deleteTarget = null"
  >
    <p class="confirm">
      确认删除 <strong>{{ deleteTarget?.username }}</strong>？
    </p>
    <ul class="confirm-list">
      <li>账号进入回收站，插件、设置与日志一行不动，随时可以恢复。</li>
      <li>对方会立即掉线，未过期的登录票据也一并失效。</li>
      <li>用户名与邮箱仍被占用，要腾出来得先在回收站里彻底删除。</li>
    </ul>
  </a-modal>

  <!--
    回收站做成抽屉而不是新页面：底部标签栏 5 项已满（见 TabBar.vue），
    第 6 项宽度不足 64px 点不准，而回收站是低频入口，不值得挤掉一个常用模块。
  -->
  <a-drawer
    :open="recycleOpen"
    title="回收站"
    :width="isMobile ? '100%' : 620"
    placement="right"
    @close="recycleOpen = false"
  >
    <template #extra>
      <a-button size="small" :loading="recycleLoading" @click="loadDeleted">刷新</a-button>
    </template>

    <a-alert
      type="info"
      show-icon
      class="alert"
      message="已删除的账号保留全部数据"
      description="恢复后插件、设置、日志都还在。彻底删除会连带清掉该账号的插件与设置，且不可撤销——操作日志与登录日志按审计要求保留。"
    />

    <a-spin :spinning="recycleLoading">
      <a-empty v-if="!deletedUsers.length" description="回收站是空的" />

      <div v-for="item in deletedUsers" :key="item.id" class="trash-item">
        <div class="trash-main">
          <div class="trash-title">
            <span class="trash-name">{{ item.username }}</span>
            <a-tag>{{ ROLE_LABELS[item.role as UserRole] || item.role }}</a-tag>
          </div>
          <div class="trash-meta">
            <span>uid {{ item.id }}</span>
            <span>{{ item.nickname || '—' }}</span>
            <span>{{ item.email || '无邮箱' }}</span>
          </div>
          <div class="trash-meta">删除于 {{ formatTime(item.deletedAt) }}</div>
        </div>
        <div class="trash-actions">
          <a-button size="small" :loading="recycleBusyId === item.id" @click="handleRestore(item)">恢复</a-button>
          <a-tooltip :title="canPurge ? '' : '只有创始人可以彻底删除账号'">
            <a-button size="small" danger :disabled="!canPurge" @click="purgeTarget = item">彻底删除</a-button>
          </a-tooltip>
        </div>
      </div>
    </a-spin>
  </a-drawer>

  <a-modal
    :open="Boolean(purgeTarget)"
    title="彻底删除账号"
    ok-text="彻底删除"
    cancel-text="取消"
    :ok-button-props="{ danger: true }"
    :confirm-loading="recycleBusyId === purgeTarget?.id"
    @ok="handlePurge"
    @cancel="purgeTarget = null"
  >
    <p class="confirm">
      确认彻底删除 <strong>{{ purgeTarget?.username }}</strong>？此操作<strong>不可撤销</strong>。
    </p>
    <ul class="confirm-list">
      <li>该账号提交的插件、个人设置与插件配置会一并删除。</li>
      <li>他的操作日志与登录日志保留，作为审计轨迹只是显示不出用户名。</li>
      <li>删除后用户名 <strong>{{ purgeTarget?.username }}</strong> 与其邮箱可以重新注册。</li>
    </ul>
  </a-modal>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.search {
  max-width: 300px;
}

.self {
  margin-left: 6px;
}

/*
 * 头像 + 用户名一行。桌面端在「用户名」列里，手机端在卡片标题里，同一套样式。
 * 用户名要能被压缩（min-width: 0 + ellipsis），否则长用户名会把整列撑宽，
 * 桌面端的 scroll.x = max-content 会照单全收。
 */
.identity {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.identity-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.identity .self {
  margin-left: 0;
  flex-shrink: 0;
}

.lock {
  color: var(--text-faint);
  font-size: 12px;
  cursor: help;
}

.role-select {
  width: 112px;
}

/*
 * 操作列三个按钮钉死在一行。a-table 的单元格默认允许换行，列宽 170 只是
 * 建议值，碰上容器挤压仍可能把按钮挤断；white-space: nowrap 让它们宁可
 * 撑出列宽走横向滚动，也不折行。
 */
.actions-cell {
  white-space: nowrap;
}

/* 「2026-08-11 14:30」这种中间带空格的时间戳，不加约束会在空格处断成两行。 */
.nowrap {
  white-space: nowrap;
}

/* 定宽列里的长邮箱：省略号收尾，完整值靠 title 提示。 */
.email-cell {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.alert {
  margin-bottom: 12px;
}

/* 桌面端三个按钮并排，用左边距分开；手机端卡片的 actions 槽自带 gap，不受影响。 */
.delete-btn {
  margin-left: 8px;
}

/* 文字按钮自带内边距，再加边距会离用户名太远。 */
.detail-btn {
  padding-inline: 0;
  margin-right: 8px;
}

/* ---------- 用户详情 ---------- */

.detail-desc {
  margin-bottom: 18px;
}

.detail-heading {
  margin: 18px 0 8px;
  font-size: 13px;
  font-weight: 600;
}

/*
 * 一行一条记录：标签 + 主信息 + 时间。主信息占满剩余宽度并省略，
 * 时间靠 flex-shrink: 0 固定在右侧，长详情不会把它挤出抽屉。
 */
.detail-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.06));
  font-size: 13px;
}

.detail-main {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-time {
  flex-shrink: 0;
  color: var(--text-faint);
  font-size: 12px;
}

/* 批量工具条：勾选后才渲染，与表格之间留一档间距。 */
.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  margin-bottom: 12px;
  border-radius: 8px;
  background: var(--fill-subtle, rgba(0, 0, 0, 0.03));
}

.batch-count {
  font-size: 13px;
  margin-right: 4px;
}

.confirm {
  margin: 0 0 8px;
}

.confirm strong {
  font-weight: 500;
}

.confirm-list {
  margin: 0;
  padding-left: 20px;
  color: var(--text-faint);
  font-size: 13px;
  line-height: 1.8;
}

/* ---------- 回收站 ---------- */

.trash-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.06));
}

.trash-main {
  min-width: 0;
}

.trash-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.trash-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 元信息横排，窄屏靠 wrap 自然折行。 */
.trash-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.8;
}

.trash-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

/* 弹窗表单本身不留底部间距，交给 antd 的 modal body padding。 */
.form :deep(.ant-form-item:last-child) {
  margin-bottom: 0;
}

.hint {
  color: var(--text-faint);
  font-size: 12px;
  margin-top: 4px;
  line-height: 1.5;
}

/* 额度输入框：默认会撑满整行，这里收窄到够放五位数即可。 */
.limit-input {
  width: 160px;
}

/* ---------- 按模型单独设的次数 ---------- */

.model-limit-count {
  margin-inline-start: 6px;
}

.model-limit-alert {
  margin-bottom: 8px;
}

/* 模型多起来时这块会很长，给它自己一条滚动条，别把保存按钮顶出屏幕。 */
.model-limits {
  max-height: 260px;
  overflow-y: auto;
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 8px;
}

.model-limit {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
}

.model-limit + .model-limit {
  border-top: 1px solid var(--border-color, #e5e7eb);
}

.model-limit-name {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.model-limit-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-limit-kind {
  margin-inline-start: 4px;
}

.model-limit-meta {
  color: var(--text-faint);
  font-size: 12px;
}

/* ---------- 手机端卡片 ---------- */

/* extra 里可能有两个标签，竖排右对齐。 */
.card-tags {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}

.card-role {
  margin-inline-end: 0;
}

@media (max-width: 767.98px) {
  .toolbar {
    display: block;
  }

  .search {
    max-width: none;
    margin-bottom: 10px;
  }

  .role-filter {
    width: 100%;
  }

  /* 回收站条目在 390px 下横排会把按钮挤成两行字，改成上下两段。 */
  .trash-item {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>

