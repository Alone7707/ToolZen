<script setup lang="ts">
import { RouterView } from 'vue-router'
import zhCN from 'ant-design-vue/es/locale/zh_CN'
import { antdThemeConfig } from './stores/theme'

/**
 * 应用根组件：只负责给整棵树套上主题与语言。
 *
 * 外壳（侧边栏 / 顶栏 / 页签）搬到 layout/index.vue，由路由挂载。这样登录页
 * 天然不带外壳，不再需要 isBare 这类判断。
 */
</script>

<template>
  <a-config-provider :theme="antdThemeConfig" :locale="zhCN">
    <RouterView />
  </a-config-provider>
</template>
