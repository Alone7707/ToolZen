/** 后台权限定义。 */
export const ADMIN_PERMISSION_DEFINITIONS = [
  { key: 'dashboard.view', group: '概览', label: '查看概览', description: '查看后台统计、趋势、下载排行与待审队列。' },
  { key: 'users.view', group: '用户管理', label: '查看用户', description: '查看用户列表、筛选条件与基础资料。' },
  { key: 'users.manage', group: '用户管理', label: '编辑用户', description: '创建账号、修改昵称、邮箱与重置密码。' },
  { key: 'users.status', group: '用户管理', label: '启停用户', description: '启用、禁用单个或批量用户。' },
  { key: 'users.roles', group: '用户管理', label: '调整角色', description: '调整普通用户与插件开发者角色；管理员角色仍仅限创始人操作。' },
  { key: 'users.delete', group: '用户管理', label: '删除与恢复', description: '软删除账号、查看回收站并恢复账号。' },
  { key: 'users.export', group: '用户管理', label: '导出用户', description: '导出包含用户资料的 CSV 文件。' },
  { key: 'developer-applications.view', group: '开发者申请', label: '查看申请', description: '查看用户提交的插件开发者申请与联系方式。' },
  { key: 'developer-applications.review', group: '开发者申请', label: '审核申请', description: '通过或驳回申请；通过后自动将该账号设为插件开发者。' },
  { key: 'plugins.view', group: '插件审核', label: '查看插件', description: '查看全部插件、详情和审核状态。' },
  { key: 'plugins.review', group: '插件审核', label: '审核插件', description: '通过或驳回开发者提交的插件。' },
  { key: 'plugins.publish', group: '插件审核', label: '上下架插件', description: '发布、重新发布或下架插件。' },
  { key: 'plugins.operate', group: '插件审核', label: '运营配置', description: '修改分类、平台推荐与官方标记。' },
  { key: 'plugins.official', group: '插件审核', label: '上传官方插件', description: '上传官方插件包并直接发布。' },
  { key: 'plugins.delete', group: '插件审核', label: '删除插件', description: '删除他人的插件记录与已上传包文件。' },
  { key: 'developer-guide.manage', group: '开发指南', label: '管理指南', description: '编辑并发布开发者后台展示的插件开发指南。' },
  { key: 'feedback.view', group: '意见反馈', label: '查看反馈', description: '查看用户提交的意见反馈、对话记录与联系方式。' },
  { key: 'feedback.reply', group: '意见反馈', label: '回复反馈', description: '回复用户反馈并标记为已解决或已关闭。' },
  { key: 'feedback.delete', group: '意见反馈', label: '删除反馈', description: '删除垃圾或重复的反馈及其全部对话记录。' },
  { key: 'logs.view', group: '审计日志', label: '查看日志', description: '查看操作日志、登录日志和客户端日志上报。' },
  { key: 'logs.clear', group: '审计日志', label: '清理日志', description: '清空全部或指定用户的操作日志。' },
  { key: 'system.view', group: '系统设置', label: '查看系统', description: '查看运行状态、各设置页的配置状态、备份与应用版本。' },
  { key: 'site.settings', group: '系统设置', label: '修改官网配置', description: '修改官网品牌、首屏文案、主视觉图片、下载区文字与搜索引擎收录设置。' },
  { key: 'email.settings', group: '系统设置', label: '修改邮件配置', description: '修改 SMTP 与验证码有效期，并向自己的邮箱发送测试邮件。' },
  { key: 'security.settings', group: '系统设置', label: '修改安全配置', description: '修改登录验证码、接口限流、跨域白名单与反向代理层数。' },
  { key: 'system.settings', group: '系统设置', label: '修改系统配置', description: '修改图床、备份与日志保留策略；打赏收款码仍仅限创始人。' },
  { key: 'system.backups', group: '系统设置', label: '管理备份', description: '创建和删除数据库备份；整库下载仍仅限创始人。' },
  { key: 'releases.manage', group: '系统设置', label: '发布应用版本', description: '配置发布仓库、创建版本草稿、上传安装包并发布更新。' },
  { key: 'ai.settings', group: '系统设置', label: '修改 AI 配置', description: '配置「AI 对话」插件的内置服务商地址、模型清单与每个模型的每日免费次数；服务密钥仍仅限创始人。' },
  { key: 'permissions.manage', group: '权限管理', label: '分配权限', description: '为管理员配置后台权限，仅创始人拥有且不可转授。' }
] as const
// 后台权限的唯一清单，服务端鉴权与前端配置页共用其接口输出。

/** 后台权限键。 */
export type AdminPermission = (typeof ADMIN_PERMISSION_DEFINITIONS)[number]['key']

export const ADMIN_PERMISSION_KEYS = ADMIN_PERMISSION_DEFINITIONS.map((item) => item.key) as AdminPermission[]
// 全部合法权限键。

const ADMIN_PERMISSION_SET = new Set<string>(ADMIN_PERMISSION_KEYS)
// 权限键白名单，用于过滤数据库与请求中的未知值。

const ADMIN_PERMISSION_DEPENDENCIES: Partial<Record<AdminPermission, AdminPermission>> = {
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
  'site.settings': 'system.view',
  'email.settings': 'system.view',
  'security.settings': 'system.view',
  'system.settings': 'system.view',
  'system.backups': 'system.view',
  'releases.manage': 'system.view',
  'ai.settings': 'system.view'
}
// 操作权限依赖的页面查看权限，避免生成无法进入对应页面的授权组合。

export const DEFAULT_ADMIN_PERMISSIONS = ADMIN_PERMISSION_KEYS.filter((permission) => permission !== 'permissions.manage')
// 普通管理员的默认权限，保持升级前已有后台能力，但不能分配权限。

/** 过滤重复、未知或非字符串的权限值。 */
export function normalizeAdminPermissions(raw: unknown): AdminPermission[] {
  if (!Array.isArray(raw)) return []
  const normalized = raw
    .filter((permission): permission is string => typeof permission === 'string' && ADMIN_PERMISSION_SET.has(permission))
    .filter((permission, index, permissions) => permissions.indexOf(permission) === index) as AdminPermission[]
  // 按定义顺序输出的合法权限集合。
  const expanded = new Set<AdminPermission>(normalized)
  // 补齐依赖后的权限集合。
  for (const permission of normalized) {
    const dependency = ADMIN_PERMISSION_DEPENDENCIES[permission]
    // 当前权限依赖的页面查看权限。
    if (dependency) expanded.add(dependency)
  }
  return ADMIN_PERMISSION_KEYS.filter((permission) => expanded.has(permission))
}

/** 解析账号当前实际生效的后台权限。 */
export function resolveAdminPermissions(
  user: { role?: string; adminPermissions?: AdminPermission[] | null },
  isAdmin: boolean
): AdminPermission[] {
  if (!isAdmin) return []
  if (String(user.role || '') === 'founder') return [...ADMIN_PERMISSION_KEYS]
  if (user.adminPermissions == null) return [...DEFAULT_ADMIN_PERMISSIONS]
  return normalizeAdminPermissions(user.adminPermissions).filter((permission) => permission !== 'permissions.manage')
}
