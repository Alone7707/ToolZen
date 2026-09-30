/** 主工作区视图键。 */
export type ViewKey = 'search' | 'apps' | 'plugins' | 'logs'

/** 可切换的视图目标，含设置入口。 */
export type ViewTarget = ViewKey | 'settings'

/** 个人中心子页面。developer 一栏按当前账号是否为插件开发者切换内容，donation 一栏由后台开关决定有没有。 */
export type PersonalCenterView = 'account' | 'developer' | 'feedback' | 'donation' | 'settings'

/** 启动项异步动作。 */
export type LauncherAction = () => Promise<void> | void

/** 右键菜单/搜索结果通用启动项。 */
export type LauncherContextItem = {
  itemKey: string
  itemType: LauncherItemType
  title: string
  description: string
  iconUrl?: string
  keyword?: string
  /** 归属插件编码；插件类启动项用它去商店补取图标等元数据。 */
  pluginCode?: string
  applicationPath?: string
  targetPath?: string
  applicationLaunchCommand?: string
  applicationLaunchArgs?: string[]
  historyId?: number
  action: LauncherAction
}

/** 全局搜索结果项。 */
export type SearchResult = LauncherContextItem & {
  id: string
  type: string
  icon?: string
}

/** 搜索排序中间结构。 */
export type SearchRankSource<T> = {
  item: T
  rank: number
  usage: number
  time: number
}

/** 最近使用/固定启动图标卡片。 */
/** 主界面启动项排布方式：grid 为多列图标网格（默认），list 为单列列表。 */
export type LauncherLayout = 'grid' | 'list'

export type LauncherTile = LauncherContextItem & {
  id: string
  detail: string
  icon: string
  tone: string
}

/** 右键菜单状态。 */
export type ContextMenuState = {
  visible: boolean
  x: number
  y: number
  item: LauncherContextItem | null
}

/** 编码助手操作类型。 */
export type EncodingOperation =
  | 'date'
  | 'uuid'
  | 'guid'
  | 'md5'
  | 'sha1'
  | 'sha224'
  | 'sha256'
  | 'sha384'
  | 'sha512'
  | 'base64_encode'
  | 'base64_decode'
  | 'url_encode'
  | 'url_decode'
  | 'unicode_encode'
  | 'unicode_decode'
  | 'number_convert'
  | 'html_encode'
  | 'html_decode'

/** 编码助手操作定义。 */
export type EncodingOperationDefinition = {
  code: EncodingOperation
  label: string
  keywords: string[]
  inputPlaceholder: string
  outputPlaceholder: string
}

/** 登录注册表单。 */
export type AuthFormState = {
  username: string
  password: string
  nickname: string
  email: string
  emailCode: string
}

/** 个人资料表单。 */
export type ProfileFormState = {
  nickname: string
  email: string
  avatar: string
  oldPassword: string
  newPassword: string
}
