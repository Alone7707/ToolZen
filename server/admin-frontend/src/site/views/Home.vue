<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import ProductPreview from '../components/ProductPreview.vue'
import SiteLink from '../components/SiteLink.vue'
import ThemedShot from '../components/ThemedShot.vue'
import { siteSettings, splitHeroTitle } from '../settings'

/**
 * 官网首页。
 *
 * 骨架与首屏文案 1:1 沿用改造前的 index.html，但「能力」那一段的卡片换过了：改造前是三张
 * 泛泛的宣传卡（「常用工具，一键可达」这种），跟客户端真正做到的事对不上。现在这六张
 * 一一对应 docs/requirements-audit.md 里已验证为 Done 的功能，改功能时这里要跟着改。
 *
 * 卡片文案和首屏那三项指标一样是写死的，不进后台配置——它们讲的是产品事实，
 * 前提是代码先改；隔着一张配置表改反而更容易忘。
 *
 * 「本地应用扫描」那张明确写了 Windows：开始菜单与桌面快捷方式的扫描是 Windows 特有的实现，
 * 三端通用的说法在 mac / Linux 上是空头承诺。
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
        <h3>一个输入框问到底</h3>
        <p>全局快捷键唤出，插件、插件命令、搜索历史与本机应用在同一个列表里排序，精确、前缀、模糊、常用度与最近用过一起参与打分。</p>
      </article>
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">⌗</div>
        <h3>装一个插件，多一串命令</h3>
        <p>插件暴露的每个功能点都能直接搜到，不用先点开插件再翻菜单。官方四个随客户端内置，社区插件审核通过后进商店。</p>
      </article>
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">⊞</div>
        <h3>本机应用一起搜</h3>
        <p>Windows 上扫描开始菜单与桌面快捷方式，读出真实目标与原生图标，卸载、帮助、说明文档这类条目自动过滤掉。</p>
      </article>
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">⇄</div>
        <h3>剪贴板自动接上</h3>
        <p>唤出窗口时看一眼剪贴板：JSON、URL 参数、时间戳、颜色、图片各自对上插件声明的规则，对得上就把它推到最前面。</p>
      </article>
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">▣</div>
        <h3>插件可以拆出去</h3>
        <p>常用的插件从主窗口分离成独立窗口单独摆着，主窗口收起来也不影响它，回头还能原样接回来。</p>
      </article>
      <article class="feature">
        <div class="feature-icon" aria-hidden="true">♧</div>
        <h3>本地优先，权限清晰</h3>
        <p>不登录也能用搜索、本机应用与内置插件，配置留在本机。插件申请了哪些权限逐条列在商店里；登录只为同步和装第三方插件。</p>
      </article>
    </div>
  </section>

  <section id="plugins" class="section">
    <div class="section-head">
      <span class="kicker">Plugin ecosystem</span>
      <h2>插件不是附加功能，是主体</h2>
      <p>启动器只提供入口与排序，真正干活的是插件。官方内置四个，剩下的交给你和其他开发者。</p>
    </div>
    <div class="funnel">
      <ThemedShot
        light="/plugin-store-light.png"
        dark="/plugin-store-dark.png"
        alt="ToolZen 客户端内置的插件商店"
        :width="1505"
        :height="1015"
      />
      <div>
        <ul class="funnel-points">
          <li>
            <strong>四个官方插件随客户端交付</strong>
            <span>编解码、JSON、取色、贴图，装好就在，不需要另外下载。</span>
          </li>
          <li>
            <strong>装之前就看得清它要什么</strong>
            <span>功能点、申请的权限、会对剪贴板里什么内容做出反应，商店详情里逐条列出。</span>
          </li>
          <li>
            <strong>自己写一个，一个 Vue 组件的量</strong>
            <span>Vue 3 + Vite 打成远程 ESM 包，声明要用的权限，审核通过就进商店。</span>
          </li>
        </ul>
        <RouterLink class="button button-primary funnel-cta" to="/plugins">看插件能做什么　→</RouterLink>
      </div>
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
