import { computed, reactive, readonly } from 'vue'
import { clearToken, fetchProfile, getToken, login as loginRequest, setToken } from './api'
import { resetTags } from './stores/tagsView'
import type { AdminPermission, UserProfile } from './types'

/**
 * 会话状态。
 *
 * 刷新页面后 localStorage 里只有 token，拿不到身份，所以 restore() 要回打
 * /api/admin/auth/profile 补齐。整个后台只有一处会话，直接用模块级单例，不引 pinia。
 */

type SessionState = {
  user: UserProfile | null
  /** restore() 是否还在进行中：未完成前不要根据 user 为空就判定未登录。 */
  loading: boolean
}

const state = reactive<SessionState>({
  user: null,
  loading: false
})

export const session = readonly(state)

/** 当前账号是否具备管理员权限（服务端算好的实际权限，不是 role 的同义词）。 */
export const isAdmin = computed(() => Boolean(state.user?.isAdmin))

/** 当前账号是否为系统创始人。 */
export const isFounder = computed(() => Boolean(state.user?.isFounder))

/** 当前账号是否为开发者角色。 */
export const isDeveloper = computed(() => state.user?.role === 'developer')

/** 判断当前账号是否具备指定后台权限。 */
export function hasAdminPermission(permission: AdminPermission): boolean {
  return Boolean(state.user?.adminPermissions?.includes(permission))
}

/** 登录并载入身份。开启滑块验证码时先判题拿通行票，作为第三个参数传入。 */
export async function login(username: string, password: string, captchaToken?: string): Promise<UserProfile> {
  const result = await loginRequest(username, password, captchaToken)
  // 登录结果。
  setToken(result.token)
  state.user = result.userInfo
  return result.userInfo
}

/**
 * 退出登录：只清本地票据，服务端 JWT 无状态，登出接口非必需。
 *
 * 页签一并清掉。放在这里而不是顶栏的按钮里：令牌过期时 api 层的 401 处理器
 * 也走这条路，两处各写一遍迟早漏一处。
 */
export function logout(): void {
  clearToken()
  state.user = null
  resetTags()
}

/**
 * 覆盖当前会话的身份信息。
 *
 * 给「在用户管理里改了自己的资料」这种场景用：接口已返回最新 profile，
 * 不同步进来的话侧边栏会一直显示旧昵称，直到下次刷新页面。
 */
export function setSessionUser(user: UserProfile): void {
  state.user = user
}

/** 用已存令牌恢复会话；令牌无效时静默清票。 */
export async function restore(): Promise<void> {
  if (!getToken() || state.user) return
  state.loading = true
  try {
    state.user = await fetchProfile()
  } catch {
    // 令牌过期、账号停用或后台角色被回收时统一清理后台会话。
    clearToken()
    state.user = null
    resetTags()
  } finally {
    state.loading = false
  }
}
