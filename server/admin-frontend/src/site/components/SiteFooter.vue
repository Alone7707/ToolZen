<script setup lang="ts">
import { currentYear, siteSettings } from '../settings'

/** 站点页脚。左侧是后台可配的一句话，右侧是版权年份与品牌名。 */
const year = currentYear()
// 当前版权年份。
</script>

<template>
  <footer>
    <span>{{ siteSettings.SITE_FOOTER_TEXT }}</span>
    <span>© {{ year }} {{ siteSettings.SITE_NAME }}</span>
  </footer>
</template>
