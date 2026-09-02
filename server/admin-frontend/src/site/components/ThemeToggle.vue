<script setup lang="ts">
import { toggleTheme } from '../theme'

/**
 * 深浅色切换按钮。
 *
 * 按钮里刻意不放任何内容——图标是 style.css 里 .theme-toggle::before 的 content，
 * 由 html[data-theme] 决定。理由见那条 CSS 规则上方的注释（避免预渲染的 hydration mismatch）。
 */
</script>

<template>
  <button class="theme-toggle" type="button" aria-label="切换深浅色主题" @click="toggleTheme"></button>
</template>
