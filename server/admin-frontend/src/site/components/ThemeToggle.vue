<script setup lang="ts">
import { toggleTheme } from '../theme'

/**
 * 深浅色切换按钮。
 *
 * 按钮里不放文本，图标由 style.css 里 .theme-toggle::before 按主题生成。
 */
</script>

<template>
  <button class="theme-toggle" type="button" aria-label="切换深浅色主题" @click="toggleTheme"></button>
</template>
