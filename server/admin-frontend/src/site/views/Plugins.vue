<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import SiteLink from '../components/SiteLink.vue'
import ThemedShot from '../components/ThemedShot.vue'
import { fetchStorePlugins } from '../api'
import { siteSettings } from '../settings'
import type { StoreFeatureCommand, StorePlugin } from '../types'

/**
 * 插件页。
 *
 * 官网上唯一讲插件实质内容的一页：官方插件逐个详解、插件怎么被唤起、怎么自己写一个并上架。
 *
 * 官方与社区插件均来自公开商店接口，官网不再维护一份官方插件静态镜像。
 */
const plugins = ref<StorePlugin[]>([])
// 公开商店目录。
const loading = ref(false)
// 商店目录加载状态。

/**
 * 读取商店目录并按官方标记拆分展示数据。
 */
onMounted(async () => {
  loading.value = true
  try {
    plugins.value = await fetchStorePlugins()
  } catch {
    plugins.value = []
  } finally {
    loading.value = false
  }
})

const officialPlugins = computed(() => plugins.value.filter((plugin) => plugin.builtin || plugin.official))
// API 返回的官方插件。
const communityPlugins = computed(() => plugins.value.filter((plugin) => !plugin.builtin && !plugin.official))
// API 返回的社区插件。
const PERMISSION_LABELS: Record<string, string> = {
  'clipboard:read': '读剪贴板',
  'clipboard:write': '写剪贴板',
  'network:fetch': '代发网络请求',
  'file:dialog': '文件对话框',
  'file:read': '读文件信息',
  'file:write': '重命名与写文件',
  'screen:capture': '屏幕采集'
}
// 权限编码到中文说明的映射。
const clipboardRules = computed(() =>
  plugins.value.flatMap((plugin) => (plugin.clipboardRules || []).map((rule) => ({ ...rule, from: plugin.name })))
)
// API 返回的全部插件剪贴板识别规则。

/** 将 API 返回的复杂触发指令转为页面上的可读文本。 */
function commandText(command: StoreFeatureCommand): string {
  if (typeof command === 'string') return command
  if (command.type === 'regex') return `regex: ${command.match}`
  if (command.type === 'over') return '长文本'
  return '图片'
}

/** 返回功能点触发指令的稳定渲染键。 */
function commandKey(command: StoreFeatureCommand): string {
  return typeof command === 'string' ? command : `${command.type}:${commandText(command)}`
}

/** 权限编码转中文。白名单外的值原样显示，免得静默吞掉一个新权限。 */
function permissionLabel(code: string): string {
  return PERMISSION_LABELS[code] || code
}

/** 主按钮文案。与首页一致：文案后面缀一个全角空格加箭头。 */
const primaryLabel = computed(() => `${siteSettings.SITE_PRIMARY_CTA}　→`)

/** 将公开目录条目转换为官网卡片副标题。 */
function pluginMeta(plugin: StorePlugin): string {
  const parts = [plugin.category, `v${plugin.version}`]
  // 卡片副标题的各段。
  if (plugin.builtin) parts.push('随客户端内置')
  else if (plugin.author) parts.push(plugin.author)
  return parts.join(' · ')
}
</script>

<template>
  <section class="plugin-hero">
    <div class="eyebrow"><i class="eyebrow-dot"></i>插件生态</div>
    <h1>把<em>你自己的工具</em>装进启动器</h1>
    <p class="intro">
      插件不是附加功能，是 {{ siteSettings.SITE_NAME }} 的主体。官方内置四个插件，覆盖编解码、JSON、取色与贴图；每个插件暴露的功能点都能在启动器里直接搜到。你也可以用 Vue 3 写一个，上传后经审核发布到插件商店。
    </p>
    <div class="actions">
      <RouterLink class="button button-primary" to="/download">下载客户端　→</RouterLink>
      <a class="button button-secondary" href="https://docs.toolzen.top" rel="noopener">阅读开发文档</a>
    </div>
  </section>

  <ThemedShot
    light="/plugin-store-light.png"
    dark="/plugin-store-dark.png"
    alt="ToolZen 插件商店的全部插件列表"
    :width="1505"
    :height="1015"
    caption="客户端内置插件商店：分类筛选、推荐排序、一键安装，装过的插件会跟着账号同步。"
    eager
  />

  <section id="official" class="section">
    <div class="section-head">
      <span class="kicker">Built in</span>
      <h2>官方插件，装好就在</h2>
      <p>
        随客户端交付，不需要下载。下面每一条功能点都是启动器里可以直接搜到的一项，标成代码片的就是能敲的关键字——敲前缀也算命中，输入「js」就能找到 JSON。
      </p>
    </div>

    <div v-if="loading" class="plugin-loading">正在读取插件目录...</div>
    <div v-else-if="!officialPlugins.length" class="plugin-loading">暂无官方插件</div>
    <div v-else class="plugin-grid">
      <article v-for="plugin in officialPlugins" :key="plugin.code" class="plugin-card">
        <header class="plugin-card-head">
          <span class="plugin-icon">{{ plugin.icon }}</span>
          <div class="plugin-card-meta">
            <h3>{{ plugin.name }}</h3>
            <span>{{ pluginMeta(plugin) }}</span>
          </div>
        </header>

        <p class="plugin-card-desc">{{ plugin.description }}</p>

        <div class="plugin-perms">
          <span v-if="!plugin.permissions?.length" class="plugin-perm plugin-perm-none">不申请任何权限</span>
          <span v-for="code in plugin.permissions || []" :key="code" class="plugin-perm">
            {{ permissionLabel(code) }}
          </span>
        </div>

        <ul v-if="plugin.features?.length" class="plugin-features">
          <li v-for="feature in plugin.features" :key="feature.code || feature.name" class="plugin-feature">
            <div class="plugin-feature-head">
              <strong>{{ feature.name }}</strong>
              <span v-if="feature.cmds?.length" class="plugin-cmds">
                <code v-for="cmd in feature.cmds" :key="commandKey(cmd)" class="plugin-cmd">{{ commandText(cmd) }}</code>
              </span>
            </div>
            <span class="plugin-feature-desc">{{ feature.description }}</span>
          </li>
        </ul>
      </article>
    </div>

    <ThemedShot
      light="/plugin-detail-light.png"
      dark="/plugin-detail-dark.png"
      alt="插件商店里的插件详情，列出功能、权限与剪贴板规则"
      :width="1505"
      :height="1015"
      caption="装之前就能看全：一个插件有哪些功能、申请了哪些权限、会对剪贴板里的什么内容做出反应，商店详情里逐条写清。"
    />
  </section>

  <section v-if="communityPlugins.length" id="community" class="section">
    <div class="section-head">
      <span class="kicker">From the store</span>
      <h2>来自开发者的插件</h2>
      <p>以下内容在你打开这一页时从插件商店实时读取，都是已经通过审核发布的版本。</p>
    </div>

    <div class="plugin-grid">
      <article v-for="plugin in communityPlugins" :key="plugin.id" class="plugin-card plugin-card-compact">
        <header class="plugin-card-head">
          <span class="plugin-icon">{{ plugin.icon || '◆' }}</span>
          <div class="plugin-card-meta">
            <h3>{{ plugin.name }}</h3>
            <span>{{ pluginMeta(plugin) }}</span>
          </div>
        </header>
        <p class="plugin-card-desc">{{ plugin.description }}</p>
        <div v-if="plugin.permissions?.length" class="plugin-perms">
          <span v-for="code in plugin.permissions" :key="code" class="plugin-perm">
            {{ permissionLabel(code) }}
          </span>
        </div>
        <ul v-if="plugin.features?.length" class="plugin-features">
          <li v-for="feature in plugin.features" :key="feature.code || feature.name" class="plugin-feature">
            <div class="plugin-feature-head">
              <strong>{{ feature.name }}</strong>
              <span v-if="feature.cmds?.length" class="plugin-cmds">
                <code v-for="cmd in feature.cmds" :key="commandKey(cmd)" class="plugin-cmd">{{ commandText(cmd) }}</code>
              </span>
            </div>
            <span class="plugin-feature-desc">{{ feature.description }}</span>
          </li>
        </ul>
      </article>
    </div>
  </section>

  <section id="trigger" class="section">
    <div class="section-head">
      <span class="kicker">Triggers</span>
      <h2>插件怎么被唤起</h2>
      <p>
        插件不用一个个去菜单里翻。每个功能点都可以声明自己在什么情况下该出现在候选列表里，一共四种形态，同一个功能点最多声明 12 条。
      </p>
    </div>

    <div class="spec-grid">
      <div class="spec">
        <h3>关键字</h3>
        <code>'json'</code>
        <p>最常用的一种。与输入内容互为前缀就算命中，所以敲「js」也能找到 JSON，中文关键字同样可以。</p>
      </div>
      <div class="spec">
        <h3>正则</h3>
        <code>type: 'regex'</code>
        <p>输入内容匹配上正则就出这个功能，适合识别 URL、订单号这类有形状的文本。表达式不超过 300 字符且必须能编译。</p>
      </div>
      <div class="spec">
        <h3>长文本</h3>
        <code>type: 'over'</code>
        <p>按输入长度触发，可以给上下界。粘一整段日志进来时，处理长文本的插件自己会浮上来。</p>
      </div>
      <div class="spec">
        <h3>图片</h3>
        <code>type: 'img'</code>
        <p>剪贴板里或直接粘进来的是图片时进入候选栏——官方的「悬浮图片」用的就是这一条。</p>
      </div>
    </div>

    <ThemedShot
      light="/launcher-search-light.png"
      dark="/launcher-search-dark.png"
      alt="启动器里搜索关键词后列出插件命令"
      :width="1505"
      :height="756"
      caption="搜一个「编」字，出来的全是编码助手暴露的命令。装一个插件等于多一串可以直接搜的功能，而不是多一个要点开的图标。"
    />

    <h3 class="subhead">剪贴板自动匹配</h3>
    <p class="subhead-copy">
      唤出主窗口的那一刻，客户端会看一眼剪贴板：内容对上了某个插件声明的规则，就直接把它推到最前面，连关键字都不用敲。声明规则时给一个匹配类型（<code>json</code> / <code>regex</code> / <code>url</code> / <code>timestamp</code> / <code>color</code> / <code>image</code>），官方四个插件一共声明了下面这些：
    </p>

    <ul class="rules">
      <li v-for="rule in clipboardRules" :key="rule.from + rule.name" class="rule">
        <div class="rule-name">
          <strong>{{ rule.name }}</strong>
          <span class="rule-type">{{ rule.matchType }}</span>
        </div>
        <div class="rule-body">
          <span class="rule-line"><i>匹配</i>{{ rule.pattern }}</span>
          <span class="rule-line"><i>示例</i><code>{{ rule.example }}</code></span>
          <span class="rule-line"><i>行为</i>{{ rule.action }} · 来自「{{ rule.from }}」</span>
        </div>
      </li>
    </ul>

    <ThemedShot
      light="/plugin-clipboard-light.png"
      dark="/plugin-clipboard-dark.png"
      alt="插件详情里的剪贴板自动识别规则列表"
      :width="1505"
      :height="1015"
      caption="规则不是藏在代码里的：每条的匹配条件、示例和触发后的行为都摊在插件详情页上，装之前就知道它会在什么时候动。"
    />
  </section>

  <section id="develop" class="section">
    <div class="section-head">
      <span class="kicker">Build your own</span>
      <h2>自己写一个插件</h2>
      <p>
        插件就是一个 Vue 3 组件，用 Vite 打成远程 ESM 包。宿主会先把 Vue 挂到全局再动态 import 你的入口，所以<strong>不要把 Vue 打进包里</strong>——打进去会出现两份运行时。
      </p>
    </div>

    <ThemedShot
      light="/plugin-json-light.png"
      dark="/plugin-json-dark.png"
      alt="JSON 插件运行中的界面"
      :width="1505"
      :height="1120"
      caption="插件运行时的样子。最上面那条标题栏由宿主渲染（返回、分离成独立窗口、关闭都在里面），插件只负责它下面的区域，不用自己画窗口控件。"
    />

    <h3 class="subhead">宿主提供什么</h3>
    <div class="spec-grid">
      <div class="spec">
        <h3>运行时</h3>
        <p>宿主注入 <code>window.Vue</code>，用 <code>defineAsyncComponent</code> 挂载你的入口，20 秒没加载完算超时。标题栏、独立窗口、深浅色主题都由宿主接管。</p>
      </div>
      <div class="spec">
        <h3>进入参数</h3>
        <p>挂载时拿到四样东西：插件自己的配置、触发时输入框里的文本、触发方式（关键字 / 正则 / 长文本 / 图片），以及一组宿主 API。</p>
      </div>
      <div class="spec">
        <h3>宿主 API</h3>
        <p>近 20 个方法：读写剪贴板、系统通知、隐藏主窗口、分离成独立窗口、屏幕取色、打开外部链接、本地键值存储、查询当前是否深色、进入与退出事件回调。</p>
      </div>
      <div class="spec">
        <h3>权限</h3>
        <p>要用敏感能力得先声明，一共四项：读剪贴板、写剪贴板、访问网络、文件对话框。白名单以外的值上传时直接被拒；声明了什么，用户在商店详情里就看得到什么。</p>
      </div>
    </div>

    <h3 class="subhead">从零到上架</h3>
    <ol class="flow">
      <li class="flow-step">
        <span class="flow-index">1</span>
        <strong>生成脚手架</strong>
        <span>用仓库里的 create-plugin 起一个 Vue 3 + Vite 工程，装好依赖后 <code>pnpm dev</code> 起本地服务。</span>
      </li>
      <li class="flow-step">
        <span class="flow-index">2</span>
        <strong>在客户端里调</strong>
        <span>客户端「开发者专区」选中你的构建目录，宿主会给它一个临时入口地址，改完刷新就能看到效果。</span>
      </li>
      <li class="flow-step">
        <span class="flow-index">3</span>
        <strong>上传插件包</strong>
        <span>校验通过后托管在服务端，入口地址带上版本号，用户装的永远是确定的那一版。</span>
      </li>
      <li class="flow-step">
        <span class="flow-index">4</span>
        <strong>送审发布</strong>
        <span>草稿 → 送审 → 管理员发布。上传新版本会回到草稿态，但已发布的旧版本继续可用，用户不会突然没得装。</span>
      </li>
    </ol>

    <h3 class="subhead">打包限制</h3>
    <p class="subhead-copy">
      这些是服务端硬校验的，超了直接拒收——插件是要发到每个用户机器上跑的远程代码，包越小越可控。
    </p>
    <div class="limit-grid">
      <div class="limit"><span class="limit-value">20</span><span class="limit-label">文件数上限</span></div>
      <div class="limit"><span class="limit-value">512 KB</span><span class="limit-label">单文件上限</span></div>
      <div class="limit"><span class="limit-value">2 MB</span><span class="limit-label">整包上限</span></div>
      <div class="limit"><span class="limit-value">3 层</span><span class="limit-label">目录深度上限</span></div>
      <div class="limit"><span class="limit-value">11 种</span><span class="limit-label">扩展名白名单</span></div>
      <div class="limit"><span class="limit-value">不可覆盖</span><span class="limit-label">已发布的版本号</span></div>
    </div>
  </section>

  <section class="download">
    <div>
      <span class="kicker">Ready when you are</span>
      <h2>装上客户端，四个插件已经在里面</h2>
      <p>先用官方插件跑一遍，再决定要不要写自己的那一个。</p>
    </div>
    <SiteLink class="button button-primary" :to="siteSettings.SITE_PRIMARY_URL">{{ primaryLabel }}</SiteLink>
  </section>
</template>
