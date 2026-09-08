<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { resolveSiteUrl } from '../links'

/**
 * 后台可配地址的链接。
 *
 * 首屏两个按钮和底部转化按钮的地址来自后台（SITE_PRIMARY_URL / SITE_SECONDARY_URL），
 * 既可能是站内路径，也可能填成外链或纯锚点。
 *
 * **一律渲染成原生 <a>，不按取值在 RouterLink / a 之间二选一。** 配置地址可能是站内路径、
 * 外链或锚点，固定使用 <a> 可以保持原生链接能力，并由点击拦截补充站内 SPA 跳转。
 *
 * 站内跳转的 SPA 体验靠点击拦截找回来：命中站内路径时 preventDefault 并交给 router，
 * 带修饰键或中键的点击不拦，用户仍然能在新标签页里打开。
 */
const props = defineProps<{ to: string }>()

const router = useRouter()
// 路由实例，站内跳转用。

/** 归一化后的地址。存量配置的兼容规则收在 links.ts 里。 */
const href = computed(() => resolveSiteUrl(props.to, '/'))

/** 是否为站内路径。以单个 / 开头即算，// 开头的是协议相对外链。 */
const internal = computed(() => href.value.startsWith('/') && !href.value.startsWith('//'))

/** 站内路径交给路由跳转，其余交给浏览器默认行为。 */
function navigate(event: MouseEvent): void {
  if (!internal.value) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  router.push(href.value)
}
</script>

<template>
  <a :href="href" @click="navigate"><slot /></a>
</template>
