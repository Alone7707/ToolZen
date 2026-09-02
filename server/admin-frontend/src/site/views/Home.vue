<script setup lang="ts">
import { computed } from 'vue'
import ProductPreview from '../components/ProductPreview.vue'
import SiteLink from '../components/SiteLink.vue'
import { siteSettings, splitHeroTitle } from '../settings'

/**
 * 官网首页。
 *
 * 结构与文案 1:1 沿用改造前的 index.html。三块「能力」卡片和首屏那三项指标是写死的，
 * 改造前也是写死的——它们不在后台配置面里，这次不顺手扩。
 */
const heroTitle = computed(() => splitHeroTitle(siteSettings.SITE_HERO_TITLE))
// 拆成常规行与强调行的首屏标题。

/** 主按钮文案。改造前在文案后面缀了一个全角空格加箭头，照旧。 */
const primaryLabel = computed(() => `${siteSettings.SITE_PRIMARY_CTA}　→`)
</script>

<template>
  <section class="hero">
    <div>
      <div class="eyebrow">
        <span class="eyebrow-dot"></span>
        <span>{{ siteSettings.SITE_HERO_NOTE }}</span>
      </div>
      <h1 class="hero-title">
        <span>{{ heroTitle.lead }}</span>
        <em>{{ heroTitle.emphasis }}</em>
      </h1>
      <p class="hero-copy">{{ siteSettings.SITE_HERO_SUBTITLE }}</p>
      <div class="actions">
        <SiteLink class="button button-primary" :to="siteSettings.SITE_PRIMARY_URL">{{ primaryLabel }}</SiteLink>
        <SiteLink class="button button-secondary" :to="siteSettings.SITE_SECONDARY_URL">
          {{ siteSettings.SITE_SECONDARY_CTA }}
        </SiteLink>
      </div>
      <div class="metrics">
        <div>
          <span class="metric-label">启动耗时</span>
          <strong class="metric-value">&lt; 1s</strong>
        </div>
        <div>
          <span class="metric-label">支持平台</span>
          <strong class="metric-value">3 端</strong>
        </div>
        <div>
          <span class="metric-label">插件接口</span>
          <strong class="metric-value">开放</strong>
        </div>
      </div>
    </div>
    <ProductPreview />
  </section>

  <section id="features" class="section">
    <div class="section-head">
      <span class="kicker">One workspace, many wins</span>
      <h2>{{ siteSettings.SITE_FEATURE_TITLE }}</h2>
      <p>{{ siteSettings.SITE_FEATURE_SUBTITLE }}</p>
    </div>
    <div class="feature-grid">
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">⌘</div>
        <h3>常用工具，一键可达</h3>
        <p>编码、解码、哈希与格式转换集中在桌面入口，不必在网页标签之间来回寻找。</p>
      </article>
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">⌗</div>
        <h3>插件让工作流生长</h3>
        <p>从官方插件到团队自研扩展，按自己的节奏组合出专属的工作台。</p>
      </article>
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">♧</div>
        <h3>本地优先，权限清晰</h3>
        <p>配置与数据默认留在本机，重要内容始终在你的掌控之中。</p>
      </article>
    </div>
  </section>

  <section class="download">
    <div>
      <span class="kicker">Ready when you are</span>
      <h2>{{ siteSettings.SITE_DOWNLOAD_TITLE }}</h2>
      <p>{{ siteSettings.SITE_DOWNLOAD_SUBTITLE }}</p>
    </div>
    <SiteLink class="button button-primary" :to="siteSettings.SITE_PRIMARY_URL">{{ primaryLabel }}</SiteLink>
  </section>
</template>
