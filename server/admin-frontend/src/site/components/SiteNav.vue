<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import appIcon from '../../assets/app-icon.png'
import { siteSettings } from '../settings'
import ThemeToggle from './ThemeToggle.vue'

/**
 * 站点导航。官网各页面共用一份。
 *
 * 文档站地址是写死的，没做成后台配置项——改造前也是写死的，这次不扩配置面。
 *
 * 品牌图标复用后台那份 256×256 的 src/assets/app-icon.png，而不是改造前官网自带的
 * 官网与后台共用应用图标资源，构建后由前端站点统一托管。
 */

/** 滚过这个距离就切成粘性形态。取 8px 而不是 0，免得贴顶时的一两像素抖动来回触发。 */
const STICKY_AT = 8
// 导航进入粘性样式的页面滚动距离。
const MOBILE_NAV_BREAKPOINT = 780
// 移动导航切换到桌面导航的宽度阈值。
const menuOpen = ref(false)
// 移动端菜单是否展开。

const stuck = ref(false)
// 导航是否已经进入粘性展示状态。

/**
 * 滚动一次会触发很多次 scroll，每次都写一遍 ref 就等于每帧叫醒一次 Vue 的调度器；
 * 这里先比一下，只有真正跨过阈值才写。绝大多数帧在这一行就返回了。
 *
 * 监听器本身注册成 passive，浏览器就不必等它跑完再决定要不要滚，滚动始终交给合成器线程。
 */
function sync() {
  const next = window.scrollY > STICKY_AT
  // 当前滚动位置对应的粘性导航状态。
  if (next !== stuck.value) stuck.value = next
}

/** 切换移动端导航菜单的展开状态。 */
function toggleMenu(): void {
  menuOpen.value = !menuOpen.value
}

/** 关闭移动端导航菜单。 */
function closeMenu(): void {
  menuOpen.value = false
}

/** 按 Esc 关闭移动端导航菜单。 */
function handleMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && menuOpen.value) closeMenu()
}

/** 视口恢复到桌面宽度时关闭移动端菜单，避免菜单状态残留。 */
function handleViewportChange(): void {
  const isTouchLayout = window.matchMedia('(hover: none) and (pointer: coarse)').matches
  // 当前设备是否仍使用触屏导航布局。
  if (window.innerWidth > MOBILE_NAV_BREAKPOINT && !isTouchLayout) closeMenu()
}

/**
 * 初值必须是 false。组件挂载前无法读取滚动位置，浏览器恢复滚动位置后由这里的 sync() 补齐，
 * 这样首帧不会因为读取滚动状态而产生额外布局变化。
 */
onMounted(() => {
  sync()
  window.addEventListener('scroll', sync, { passive: true })
  window.addEventListener('keydown', handleMenuKeydown)
  window.addEventListener('resize', handleViewportChange)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', sync)
  window.removeEventListener('keydown', handleMenuKeydown)
  window.removeEventListener('resize', handleViewportChange)
})
</script>

<template>
  <nav class="nav" :class="{ 'nav-stuck': stuck }" aria-label="主导航">
    <RouterLink class="brand" to="/" @click="closeMenu">
      <span class="brand-mark"><img :src="appIcon" alt="" /></span>
      <span>{{ siteSettings.SITE_NAME }}</span>
    </RouterLink>
    <div class="nav-links">
      <RouterLink to="/">首页</RouterLink>
      <RouterLink to="/plugins">插件</RouterLink>
      <RouterLink to="/download">下载</RouterLink>
      <a href="https://docs.toolzen.top" rel="noopener">插件开发</a>
    </div>
    <ThemeToggle />
    <RouterLink class="nav-button" to="/download" @click="closeMenu">开始使用</RouterLink>
    <button
      class="nav-menu-toggle"
      type="button"
      :aria-expanded="menuOpen"
      aria-controls="site-mobile-menu"
      :aria-label="menuOpen ? '关闭导航菜单' : '打开导航菜单'"
      :title="menuOpen ? '关闭导航菜单' : '打开导航菜单'"
      @click="toggleMenu"
    >
      <svg v-if="menuOpen" viewBox="0 0 24 24" aria-hidden="true">
        <path d="m6 6 12 12M18 6 6 18" />
      </svg>
      <svg v-else viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 7h16M4 12h16M4 17h16" />
      </svg>
    </button>
    <div v-show="menuOpen" id="site-mobile-menu" class="mobile-menu" aria-label="移动端导航">
      <RouterLink to="/" @click="closeMenu">首页</RouterLink>
      <RouterLink to="/plugins" @click="closeMenu">插件</RouterLink>
      <RouterLink to="/download" @click="closeMenu">下载</RouterLink>
      <a href="https://docs.toolzen.top" rel="noopener" @click="closeMenu">插件开发</a>
    </div>
  </nav>
</template>
