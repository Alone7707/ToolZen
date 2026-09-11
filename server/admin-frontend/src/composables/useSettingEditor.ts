import { reactive, ref } from 'vue'
import { message } from 'ant-design-vue'
import { ApiError, fetchSystemInfo, saveSystemSettings } from '../api'
import { isSettingDirty } from '../settings'
import type { SaveSettingsResult, SettingGroup, SettingItem, SystemInfo } from '../types'

/**
 * 设置页的编辑态。
 *
 * 「拉配置 → 灌草稿 → 算哪些改过 → 按块保存 → 撤销单项」这一整套原先独占在 System.vue 里，
 * 配置拆成官网 / 邮件 / 安全等几个页面之后每个页面都要一份。复制六遍意味着以后改一处要跟六处，
 * 而这里恰是最不该分叉的地方——草稿与服务端不一致会直接写成脏数据。
 *
 * 保存与撤销的粒度是**一组配置项**，不是一个分组：官网那 26 项在页面上按品牌、主视觉、下载区、
 * SEO 分成四小节各带一个保存按钮，但它们服务端都归 site 组。按项集合来，
 * 「整组保存」与「分节保存」两种用法就都成立——把要管的那几项传进来即可。
 *
 * 分组这个概念只留在取项这一步（groupItems / pickItems），往后全是项集合。
 */
export function useSettingEditor() {
  const info = ref<SystemInfo | null>(null)
  // 系统信息与全量配置项。
  const loading = ref(false)
  // 首屏加载中。
  const error = ref('')
  // 页面级错误提示。
  const forbidden = ref(false)
  // 是否因缺少 system.view 而整页不可用。
  const savingKey = ref('')
  // 正在保存的块标识，用于只给那一块的按钮转圈。由调用方给每一块起一个唯一名字。
  const revertingKey = ref('')
  // 正在恢复的配置键，用于只给那一行的链接转圈。

  /**
   * 编辑中的值，按键存字符串。
   *
   * 全按字符串存而不是各自的原生类型：服务端也是按字符串存的，两边同一套表示，
   * 省掉「数字输入框给了 null 该存什么」这类只在类型转换处才出现的边界。
   */
  const draft = reactive<Record<string, string>>({})

  /** 服务端返回的全部配置项；没加载完时为空。 */
  function allItems(): SettingItem[] {
    return info.value?.settings.items || []
  }

  /** 取某一分组的全部配置项。 */
  function groupItems(group: SettingGroup): SettingItem[] {
    return allItems().filter((item) => item.group === group)
  }

  /**
   * 按给定顺序取一批配置键对应的项。
   *
   * 认不出来的键直接跳过，而不是补一个空壳：页面上按小节列了键名，够不到的那些
   * （如打赏那几项对非创始人不返回）自然就不出现在小节里，不必在页面上再判一遍权限。
   */
  function pickItems(keys: string[]): SettingItem[] {
    const byKey = new Map(allItems().map((item) => [item.key, item]))
    // 配置键到配置项的索引。
    return keys
      .map((key) => byKey.get(key))
      .filter((item): item is SettingItem => Boolean(item))
  }

  /** 把服务端返回的配置项灌进编辑态，丢弃未保存的改动。 */
  function syncDraft(items: SettingItem[]): void {
    for (const key of Object.keys(draft)) delete draft[key]
    for (const item of items) {
      // 密钥项一律从空开始：留空即不修改。
      draft[item.key] = item.secret ? '' : item.value
    }
  }

  /** 用保存结果刷新本地状态。返回体自带全量最新项，不必再拉一次 GET。 */
  function applyResult(result: SaveSettingsResult): void {
    if (!info.value) return
    info.value = {
      ...info.value,
      settings: { overrideDisabled: result.overrideDisabled, items: result.items }
    }
    syncDraft(result.items)
  }

  /** 该项是否被改动过。判定在 settings.ts，与 SettingFields 共用一份。 */
  function isDirty(item: SettingItem): boolean {
    return isSettingDirty(item, draft)
  }

  /** 一批项里改动过的那些。 */
  function dirtyItems(items: SettingItem[]): SettingItem[] {
    return items.filter(isDirty)
  }

  /** 撤销一批项的改动。 */
  function resetItems(items: SettingItem[]): void {
    for (const item of items) draft[item.key] = item.secret ? '' : item.value
  }

  /** 提交一批改动。 */
  async function submit(patch: Record<string, string | null>): Promise<boolean> {
    error.value = ''
    try {
      applyResult(await saveSystemSettings(patch))
      return true
    } catch (caught) {
      error.value = caught instanceof Error ? caught.message : '保存配置失败'
      return false
    }
  }

  /**
   * 保存一批项里改动过的那些。
   *
   * blockKey 只用来定位按钮的转圈状态，不参与提交——提交的是 items 里所有改动过的项，
   * 与页面上是哪一块、块的名字叫什么无关。
   */
  async function saveItems(blockKey: string, items: SettingItem[]): Promise<void> {
    const targets = dirtyItems(items)
    // 该块改动过的项。
    if (!targets.length) {
      message.info('没有需要保存的修改')
      return
    }

    const patch: Record<string, string | null> = {}
    // 待提交的补丁。
    for (const item of targets) patch[item.key] = draft[item.key] ?? ''

    savingKey.value = blockKey
    try {
      if (await submit(patch)) message.success(`已保存 ${targets.length} 项配置`)
    } finally {
      savingKey.value = ''
    }
  }

  /** 删除某一项的后台覆盖，让它回落到环境变量（环境变量没配则回落到默认值）。 */
  async function revert(item: SettingItem): Promise<void> {
    revertingKey.value = item.key
    try {
      if (await submit({ [item.key]: null })) {
        message.success(item.envConfigured
          ? `${item.label} 已恢复为环境变量的值`
          : `${item.label} 的后台配置已清除`)
      }
    } finally {
      revertingKey.value = ''
    }
  }

  /** 拉取系统信息。所有设置页加载的都是同一个接口，各页自己按分组取用。 */
  async function load(): Promise<void> {
    loading.value = true
    error.value = ''
    forbidden.value = false
    try {
      const loaded = await fetchSystemInfo()
      // 最新系统信息。
      info.value = loaded
      syncDraft(loaded.settings.items)
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 403) {
        forbidden.value = true
      } else {
        error.value = caught instanceof Error ? caught.message : '加载系统信息失败'
      }
    } finally {
      loading.value = false
    }
  }

  /*
   * 用 reactive 包一层再返回，而不是把裸对象交出去。
   *
   * 裸对象里的 ref 在调用方的模板里不会自动解包——那边写的是 editor.loading，
   * 拿到的是一个 Ref 对象，`editor.loading === true` 恒为 false 且不报错，
   * 表现为「按钮的转圈从来不出现」，排查起来要绕一圈。包成 reactive 之后
   * 属性访问即取值，模板与脚本里都是 editor.loading，不再有 .value 这层。
   *
   * 函数不受影响，reactive 只代理属性访问。
   */
  return reactive({
    info,
    loading,
    error,
    forbidden,
    savingKey,
    revertingKey,
    draft,
    groupItems,
    pickItems,
    isDirty,
    dirtyItems,
    resetItems,
    saveItems,
    revert,
    load
  })
}

/** 共享编辑态的返回类型，供配置块组件声明 props 用。 */
export type SettingEditor = ReturnType<typeof useSettingEditor>
