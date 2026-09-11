<script setup lang="ts">
import type { SystemInfo } from '../types'

/**
 * 设置页顶部的全局提示。
 *
 * 两条都是「切到哪个页签都成立」的事实，所以放在页头之下、配置块之上：
 * 一是破窗开关让所有保存都不生效，二是当前账号只有查看权、改不动本页。
 * 少了第二条，只读模式下输入框灰着、保存按钮不出现，人只会以为页面坏了。
 */

defineProps<{
  info: SystemInfo | null
  /** 当前账号缺少本页修改权限时的说明；有权限就传空，不显示。 */
  readOnlyReason?: string
}>()
</script>

<template>
  <a-alert
    v-if="info?.settings.overrideDisabled"
    type="warning"
    show-icon
    class="notice"
    message="后台配置已被停用"
  >
    <template #description>
      服务端设了 <span class="mono">SYSTEM_SETTINGS_DISABLED=true</span>，所有设置页保存的配置都被忽略，
      一切按环境变量生效。这是配错限流或跨域后用来恢复的开关，排查完请去掉它。
    </template>
  </a-alert>

  <a-alert
    v-if="readOnlyReason"
    type="info"
    show-icon
    class="notice"
    message="当前账号仅可查看"
    :description="readOnlyReason"
  />
</template>

<style scoped>
.notice {
  margin-bottom: 14px;
}
</style>
