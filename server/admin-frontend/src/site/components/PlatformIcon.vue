<script setup lang="ts">
import type { ReleasePlatform } from '../types'

/**
 * 平台图标。三个图形从改造前下载页的内联 SVG 字符串原样搬来。
 *
 * 改造前是拼 HTML 字符串再 innerHTML，这里换成模板里的 v-if：内容是固定的三段字面量，
 * 走 innerHTML 只是把静态图形绕了一圈动态注入。
 */
defineProps<{ platform: ReleasePlatform }>()
</script>

<template>
  <svg v-if="platform === 'win32'" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3" y="4" width="18" height="13" rx="1.5" />
    <path d="M8 21h8m-4-4v4" />
  </svg>
  <svg v-else-if="platform === 'darwin'" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M16.7 12.8c0-2.2 1.8-3.3 1.9-3.4-1-1.5-2.6-1.7-3.2-1.7-1.4-.1-2.7.8-3.4.8-.7 0-1.8-.8-2.9-.8-1.5 0-2.9.9-3.7 2.2-1.6 2.8-.4 7 1.1 9.3.8 1.1 1.6 2.3 2.8 2.2 1.1 0 1.6-.7 3-.7s1.8.7 3 .7c1.2 0 2-1.1 2.7-2.2.9-1.3 1.3-2.7 1.3-2.8-.1 0-2.6-1-2.6-3.6Z"
    />
    <path d="M15.1 5.9c.6-.8 1-1.9.9-2.9-.9 0-2 .6-2.6 1.3-.6.7-1 1.7-.9 2.7 1 .1 2-.4 2.6-1.1Z" />
  </svg>
  <svg v-else viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M12 3c-2.1 0-3 2-3 4.6 0 2.4-.9 3.1-1.9 4.5C6.1 13.4 5.5 15 7 16c1.4.9 2.9.3 3.6-.8.5.8 1.6 1.3 2.8 1.3 1.5 0 2.9-.8 3.4-1.7.5-1-.1-1.8-1-2.6-1.1-1-1.8-2-1.8-4.5C14 5 14.1 3 12 3Z"
    />
    <path d="M8 19c1.5-.7 3.1-1 4.8-1 1.2 0 2.4.2 3.5.7" />
  </svg>
</template>
