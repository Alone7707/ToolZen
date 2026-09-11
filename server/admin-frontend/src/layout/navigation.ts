import {
  AppstoreOutlined,
  CloudDownloadOutlined,
  CloudUploadOutlined,
  DatabaseOutlined,
  DashboardOutlined,
  FileTextOutlined,
  MessageOutlined,
  ReadOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  TagsOutlined,
  SolutionOutlined,
  TeamOutlined
} from '@ant-design/icons-vue'
import { computed } from 'vue'
import type { RouteMeta } from 'vue-router'
import router from '../router'
import { hasAdminPermission, session } from '../session'
import type { AdminPermission, UserRole } from '../types'

/**
 * meta.icon 键名到图标组件的映射。
 *
 * 路由里只写字符串，不让 router.ts 依赖组件库；要换图标只改这里一处。
 */
export const NAV_ICONS: Record<string, unknown> = {
  dashboard: DashboardOutlined,
  users: TeamOutlined,
  applications: SolutionOutlined,
  plugins: AppstoreOutlined,
  categories: TagsOutlined,
  upload: CloudUploadOutlined,
  guide: ReadOutlined,
  feedback: MessageOutlined,
  logs: FileTextOutlined,
  system: SettingOutlined,
  releases: CloudDownloadOutlined,
  permissions: SafetyCertificateOutlined,
  sqlite: DatabaseOutlined
}

/**
 * 侧边栏导航项：从路由表推导，不再手抄一份数组。
 *
 * 加一个后台页面只需要在 router.ts 里补一条带 meta.title 的子路由，
 * 侧边栏、面包屑、页签标题会同时生效，不会出现「菜单有页面没有」的错位。
 *
 * 读 options.routes 而不是 getRoutes()：后者按路径特异性排过序，菜单顺序会跟着乱，
 * 前者就是 router.ts 里的书写顺序。
 */

export type NavigationItem = {
  name: string
  path: string
  title: string
  icon: string
  keepAlive: boolean
  affix: boolean
  permission?: AdminPermission
  roles?: UserRole[]
}

/** 外壳父路由的子路由形状。RouteRecordRaw 是联合类型，直接取 children 过不了类型检查。 */
type ShellChild = { name?: unknown; path: string; meta?: RouteMeta }

/**
 * 导航项的判定：有 name、有标题、且没标 hidden。
 *
 * hidden 是给「有页面但不是业务模块」的路由留的口子（如「我的信息」，入口在账号菜单里）。
 * 它仍然要有 meta.title——面包屑和页签的文字都从那里取，去掉标题会让那两处显示成空白，
 * 所以排除它只能另加一个标记，不能靠「不给标题」来实现。
 */

const shellChildren = (router.options.routes.find((record) => record.path === '/admin') as
  | { children?: ShellChild[] }
  | undefined)?.children || []
// 外壳下的业务子路由。

/** 所有出现在导航里的业务页面，按 router.ts 里的书写顺序。 */
export const navigationRoutes: NavigationItem[] = shellChildren
  .filter((child) => Boolean(child.name && child.meta?.title) && !child.meta?.hidden)
  .map((child) => ({
    name: String(child.name),
    // 子路由的 path 是相对的（'users'），拼成绝对路径才能直接 push。
    path: '/admin/' + child.path.replace(/^\//, ''),
    title: String(child.meta?.title),
    icon: String(child.meta?.icon || ''),
    keepAlive: Boolean(child.meta?.keepAlive),
    affix: Boolean(child.meta?.affix),
    permission: child.meta?.permission,
    roles: child.meta?.roles
  }))

/** 判断当前账号是否应看到指定业务导航。 */
function canViewNavigationItem(item: NavigationItem): boolean {
  const role = session.user?.role
  // 当前后台账号角色。
  const roleAllowed = !item.roles?.length || Boolean(role && item.roles.includes(role))
  // 角色是否命中导航白名单。
  return roleAllowed && (!item.permission || hasAdminPermission(item.permission))
}

/** 当前账号实际可见的业务导航。 */
export const visibleNavigationRoutes = computed(() => navigationRoutes.filter(
  canViewNavigationItem
))
