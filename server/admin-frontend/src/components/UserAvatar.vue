<script setup lang="ts">
import { computed } from 'vue'
import defaultAvatarUrl from '../assets/default-avatar.png'

/**
 * 用户头像：有图显示用户头像，空地址或加载失败时显示统一默认头像。
 *
 * 抽成组件是因为多处都要这套「用户头像 + 默认头像兜底」：顶栏账号区、用户管理列表、我的信息页。
 * 各写一遍的话，头像地址失效时的表现会各不相同——而这恰恰是最容易发生的情况：
 * 头像存的是外部图床的 URL，图床换域名、令牌过期、文件被清，库里的地址都还在。
 *
 * 加载失败的兜底不用自己写：a-avatar 内部的 handleImgLoadError 会在图挂掉时改渲染
 * 默认插槽（也就是这里的默认头像），并且 watch 到 src 变化时重新给新地址一次机会。
 * 它没有 error 事件可监听，只有 loadError 这个「返回 false 就阻止兜底」的 prop——
 * 我们要的正是它的默认行为，所以不传。
 */

const props = defineProps<{
  /** 头像地址，取自 UserProfile.avatar。 */
  src?: string | null
  /** 头像辅助名称，调用方可继续传昵称或用户名。 */
  name?: string | null
  /** 直径像素。默认 32，列表里用 28，我的信息页用 64。 */
  size?: number
}>()

/** a-avatar 的 src 只收 string，null 要转成 undefined，否则控制台会报 prop 类型不符。 */
const url = computed(() => props.src || undefined)

</script>

<template>
  <a-avatar :src="url || defaultAvatarUrl" :size="size || 32" class="user-avatar">
    <img :src="defaultAvatarUrl" alt="" aria-hidden="true" />
  </a-avatar>
</template>

<style scoped>
/*
 * 底色用主题的强调色，与顶栏原来手写的那颗头像保持一致；
 * a-avatar 自带的灰底在深色主题下会和卡片背景糊在一起。
 * 有图时 antd 会把 img 铺满整个圆，这个底色只在首字模式下露出来。
 */
.user-avatar {
  flex-shrink: 0;
  background: transparent;
}

.user-avatar :deep(img) {
  object-fit: cover;
}
</style>
