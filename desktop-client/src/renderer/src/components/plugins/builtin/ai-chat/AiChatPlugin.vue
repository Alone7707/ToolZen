<script setup lang="ts">
// @ts-nocheck —— 实现从独立插件工程整体搬来，保持原样不做类型检查，只要求能被解析与引用。
import { onBeforeUnmount, onMounted, watch } from 'vue'
// 插件的实现（store / providers / 三个协议解析等）整体放在 ./core 下。
// 那个目录刻意不叫 lib：实测在 src 下名为 lib 的目录会让 vue-tsc 解析不出同级 .vue 的类型声明，
// 引用它的组件一律报「找不到模块」，换个名字即恢复正常。
import { state, init, flush, pushDraftText, syncPlatform, detachHandoff, resumeGeneration } from './core/store'
// 网络请求交给宿主主进程代发：插件在渲染层直连会被同源策略挡住（自建网关普遍不给 CORS 头）。
import { setHostFetch } from './core/providers'
import { createHostNetworkFetch } from '../../../../utils/hostNetworkFetch'
import { setToastApi } from './core/toast'
import ChatView from './components/ChatView.vue'
import ImagePanel from './components/ImagePanel.vue'
import VideoPanel from './components/VideoPanel.vue'
import SettingsView from './components/SettingsView.vue'

defineOptions({ name: 'ToolZenAiChat' })

const props = defineProps({
  /** 宿主带入的初始文本。 */
  initialText: { type: String, default: '' },
  /** 当前是否已经跑在独立窗口里。 */
  detached: { type: Boolean, default: false },
  /**
   * 分离时交接过来的那条流（窗口上下文里带过来的）。
   *
   * 独立窗口是一个全新的渲染进程，插件这份单例、AbortController、解析到一半的缓冲都带不过来；
   * 真正在跑的流归主进程所有，所以只要把它挂回来，这一轮就能接着往下出。
   */
  handoff: { type: Object, default: null }
})

const emit = defineEmits(['status', 'detach'])
// 状态提示与分离事件；与其它内置插件同一套契约。

/** 取消订阅宿主的数据变更；未订阅时为空。 */
let removeAppDataListener = null
/** 取消订阅宿主的流交接事件；未订阅时为空。 */
let removeHandoffListener = null

/**
 * 接续一条交接过来的流。
 *
 * 必须先等平台配置同步回来：会话指的正是平台服务商，而 init 只从本地存储读，
 * 平台服务商要等 syncPlatform 拉回来才会出现在列表里（见 applyPlatformProvider），
 * 早一步去解析服务商只会得到「没有可用的服务商」。
 */
async function takeHandoff(handoff) {
  if (!handoff || !handoff.id) return
  await syncPlatform()
  const resumed = await resumeGeneration(handoff)
  // 接不上（流已经结束 / 会话对不上）就说一句：否则用户看到的是一个永远停在那儿的半句话。
  if (!resumed) emit('status', '原来的回答已经结束，未能接续')
}

onMounted(() => {
  // 内置插件直接用 window.toolzen：与远程插件拿到的是同一套能力，只是不必再经 props 转发一层。
  const host = typeof window !== 'undefined' ? window.toolzen : null
  init(host)
  // 内置插件拿到的 window.toolzen 是原始桥接，上面没有 api.network，所以这里自己建一份代发实现
  // （与远程插件的 api.network.fetch 共用同一份代码）。浏览器预览里没有主进程、也没有这些桥接方法，
  // 这时交回浏览器 fetch，插件的行为与之前一致。
  setHostFetch(typeof host?.networkFetchStart === 'function' ? createHostNetworkFetch(() => true) : null)
  // 每次进来都回到对话页。上次离开时可能停在设置或生图上，重新进来还停在那儿，
  // 看起来就像「没退出去」——插件本身没有「上次看到哪」这回事。
  state.view = 'chat'
  // 插件里的短提示走宿主的状态条：BuiltinPluginHost 把 status 事件接到了主窗体的 setStatus 上。
  // 换掉 init 里注入的宿主对象，是为了让 toast 落到这条通道而不是插件自己的页内浮层。
  setToastApi({ toast: (message) => emit('status', String(message)) })
  state.detached = Boolean(props.detached)
  // 回复结束时靠这个判断用户还在不在看对话（生成跑在组件之外，卸载后这一轮还会跑完）。
  state.mounted = true
  pushDraftText(props.initialText || '')
  // 每次进入都重新拉一次平台配置：后台改了模型清单、默认模型或额度，或者起了停某家服务商，
  // 用户退出再进来就能看到，不必重启整个应用。init 只做一次性初始化，不负责这件事。
  if (props.handoff) {
    // 分离过来的：配置要等回来才能接续，所以这里不能只是 void 一下。
    void takeHandoff(props.handoff)
  } else {
    void syncPlatform()
  }
  // 插件已经开着独立窗口时再分离，交接只能作为一条事件推给这个已经跑着的实例。
  removeHandoffListener = host && typeof host.onPluginWindowHandoff === 'function'
    ? host.onPluginWindowHandoff((payload) => { void takeHandoff(payload) })
    : null
  // 登录、登出、换账号都会广播到这里：重新同步一次，否则用户点「去登录」登完回来，
  // 界面还停在登录引导上，得关掉插件重开才认。
  removeAppDataListener = host && typeof host.onAppDataChanged === 'function'
    ? host.onAppDataChanged(() => { void syncPlatform() })
    : null
})

// 宿主带着新文本再次进入（例如又从搜索结果点一次）时，把文本追加到输入框。
watch(() => props.initialText, (text) => {
  if (text) pushDraftText(text)
})

// 分离状态归宿主管：双击标题栏分离后，宿主会带着 detached 重新挂载这个组件。
watch(() => props.detached, (value) => {
  state.detached = Boolean(value)
})

/**
 * 请宿主把当前插件分离成独立窗口。
 *
 * 顶栏双击落在 BuiltinPluginHost 身上，但「带走什么」只有插件自己知道，
 * 所以载荷在这里组装，由宿主顺着 ref 调下来。
 *
 * 正在生成时额外带一份流交接描述：独立窗口是全新的渲染进程，这一轮跑到哪儿、后面还要出什么，
 * 只有主进程那条流知道；不把流交过去，新窗口只能显示到分离那一刻为止（见 utils/streamHandoff.ts）。
 */
function requestDetach() {
  if (props.detached) return
  emit('detach', {
    featureCode: 'main',
    initialText: state.draftText || '',
    handoff: detachHandoff()
  })
}

defineExpose({ requestDetach })

onBeforeUnmount(() => {
  // 先落这一笔：卸载之后这一轮的收尾还要问「用户还在不在看」，答案必须已经是「不在」。
  state.mounted = false
  removeAppDataListener?.()
  removeAppDataListener = null
  removeHandoffListener?.()
  removeHandoffListener = null
  flush()
})
</script>

<template>
  <div class="plugin-ai-chat">
    <ChatView v-if="state.view === 'chat'" @detach="requestDetach" />
    <ImagePanel v-else-if="state.view === 'image'" />
    <VideoPanel v-else-if="state.view === 'video'" />
    <SettingsView v-else />
  </div>
</template>

<style>
/* 主题令牌与全局基础样式。所有选择器都收在 .plugin-ai-chat 之下,避免污染宿主。 */
.plugin-ai-chat {
  /* 配色取自设计稿:主色 #2CB5F1,侧栏 #F4FBFE,主区 #ECF5FB,气泡 #D9EBF7 */
  --tz-bg: #ecf5fb;
  --tz-panel: #ffffff;
  --tz-panel-2: #e3eff8;
  --tz-panel-3: #f7fcff;
  --tz-sidebar: #f4fbfe;
  --tz-border: #dce9f3;
  --tz-text: #1b222a;
  --tz-text-2: #616d7a;
  --tz-text-3: #97a0ab;
  --tz-accent: #2cb5f1;
  --tz-accent-soft: #e4f4fe;
  --tz-accent-ink: #ffffff;
  --tz-danger: #e5484d;
  --tz-danger-soft: #fdecec;
  --tz-user-bubble: #d9ebf7;
  --tz-user-ink: #1b222a;
  --tz-code-bg: #eef6fc;
  --tz-shadow: 0 8px 24px rgba(16, 44, 68, 0.1);
  --tz-shadow-sm: 0 1px 2px rgba(16, 44, 68, 0.05);
  --tz-radius: 12px;
  --tz-radius-lg: 16px;
  --tz-success: #2ca470;
  /* 标题字体:设计稿用 Outfit;本地缺失时回落到系统无衬线 */
  --tz-font-head: 'Outfit', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;

  /* ---- 设置页(设计稿)专用令牌 ---- */
  /* 品牌深色:用于分节小标题、数值、图标,取自设计稿 --brand-deep */
  --tz-brand-deep: #0084c8;
  /* 强调色的透明层:0.15 用于图标底/角标,0.20 用于滑轨,0.40 用于虚线框,0.50 用于悬停描边 */
  --tz-primary-15: rgba(44, 181, 241, 0.15);
  --tz-primary-20: rgba(44, 181, 241, 0.2);
  --tz-primary-40: rgba(44, 181, 241, 0.4);
  --tz-primary-50: rgba(44, 181, 241, 0.5);
  /* 卡片底色:设计稿 --card 以 70% / 55% 透明度叠在页面底色上 */
  --tz-card-70: rgba(255, 255, 255, 0.7);
  --tz-card-55: rgba(255, 255, 255, 0.55);
  /* 弱化区块底色:设计稿 --muted 40% */
  --tz-muted-40: rgba(219, 232, 241, 0.4);
  /* 极浅的交互悬停底色(设计稿 --accent) */
  --tz-accent-tint: #c8e7f8;
  --tz-accent-tint-ink: #034a6d;
  /* 卡片阴影:设计稿 shadow-sm 的两段式 */
  --tz-shadow-card: 0 1px 3px rgba(0, 0, 0, 0.1), 0 1px 2px -1px rgba(0, 0, 0, 0.1);
  /* 分隔线 / 卡片描边:设计稿 border/70 */
  --tz-border-soft: rgba(202, 214, 223, 0.7);
  /* 设置页栅格:左标题列 / 右内容列 */
  --tz-settings-label-col: 240px;

  box-sizing: border-box;
  margin: 0;
  padding: 0;
  border: 0;
  width: 100%;
  height: 100%;
  color: var(--tz-text);
  background: var(--tz-bg);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC',
    'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
  font-size: 13px;
  line-height: 1.55;
  overflow: hidden;
  /*
   * 尺寸不跟内容走，这一条不能删。
   *
   * 宿主那两层是 `.builtin-plugin-host { display: grid; height: 100%; overflow: auto }`，
   * 行高是 auto：给插件算「能有多高」时，里面 `height: 100%` 的百分比还没法解析，
   * 于是一路退成按内容撑高，插件里那张长列表就把行顶到了几千像素——.plugin-page、
   * .workspace 一直到 .app-shell 全被顶破，整页跟着滚，插件内层的滚动区反倒不滚了。
   *
   * contain: size 让本节点按「没有内容」参与父级的尺寸计算，链条到此为止；
   * 主窗口与独立窗口都给得出确定的高度（.workspace 的 1fr 行、.plugin-window-shell 的
   * minmax(0, 1fr) 行），所以这里的 height: 100% 解析得掉，不会塌成 0。
   */
  contain: size;
}

.dark .plugin-ai-chat {
  /* 深色面取自设计稿 .dark 令牌(oklch 12.9% .042 264.7 / 20.8% .042 265.8 等) */
  --tz-bg: #020618;
  --tz-panel: #0f172b;
  --tz-panel-2: #1d293d;
  --tz-panel-3: #131c31;
  --tz-sidebar: #0b1224;
  --tz-border: rgba(255, 255, 255, 0.1);
  --tz-text: #f8fafc;
  --tz-text-2: #90a1b9;
  --tz-text-3: #64748b;
  --tz-accent: #2cb5f1;
  --tz-accent-soft: #10344a;
  --tz-accent-ink: #ffffff;
  --tz-danger: #ef6a64;
  --tz-danger-soft: #3a2426;
  --tz-user-bubble: #1d3b52;
  --tz-user-ink: #e6edf3;
  --tz-code-bg: #131c31;
  --tz-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
  --tz-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.4);
  --tz-success: #3fbf8f;

  /* ---- 设置页(设计稿)专用令牌 · 暗色 ---- */
  /* 暗色下的品牌色保持同一色相,提亮以保证对比度 */
  --tz-brand-deep: #4fc3f7;
  --tz-primary-15: rgba(79, 195, 247, 0.15);
  --tz-primary-20: rgba(79, 195, 247, 0.2);
  --tz-primary-40: rgba(79, 195, 247, 0.4);
  --tz-primary-50: rgba(79, 195, 247, 0.5);
  /* 暗色卡片:设计稿用 --card 叠在 --background 上,这里直接给不透明色 */
  --tz-card-70: #0f172b;
  --tz-card-55: #131c31;
  --tz-muted-40: rgba(255, 255, 255, 0.04);
  --tz-accent-tint: #1d293d;
  --tz-accent-tint-ink: #f8fafc;
  --tz-shadow-card: none;
  --tz-border-soft: rgba(255, 255, 255, 0.1);
}

.plugin-ai-chat,
.plugin-ai-chat * {
  box-sizing: border-box;
}

.plugin-ai-chat button,
.plugin-ai-chat input,
.plugin-ai-chat textarea,
.plugin-ai-chat select {
  font: inherit;
  color: inherit;
}

.plugin-ai-chat button {
  border: 0;
  cursor: pointer;
  background: none;
}

.plugin-ai-chat textarea,
.plugin-ai-chat input,
.plugin-ai-chat select {
  outline: none;
}

/*
 * 消息里的字要能划选复制。
 *
 * 宿主给整个桌面端设了 user-select: none（见 renderer/src/style.css 里 .app-shell 那条），
 * 放行清单只有 input / textarea / pre / code；而助手回复是 markdown 渲染出的一串 p 与 span，
 * 会继承到 none——回复里常带命令、链接、版本号，选不中等于让人对着屏幕手抄。
 * 这里只解开消息区，插件的按钮与列表项仍按全局约定不给选。
 */
.plugin-ai-chat .plugin-msg,
.plugin-ai-chat .plugin-md {
  user-select: text;
}

/*
 * 下面这些原本是全局裸类。作为远程插件时它们只影响插件自己的文档，但内置插件与宿主
 * 共用同一个文档，不收进 .plugin-ai-chat 就会外溢出去（宿主里任何一个 .plugin-btn 都会被改样）。
 *
 * 用 :where() 收而不是直接嵌套：直接写成 `.plugin-ai-chat .plugin-btn` 会把特异性从 (0,1,0)
 * 抬到 (0,2,0)，反过来盖住组件里那些 scoped 覆盖（它们带一个 data-v 属性，正好也是 (0,2,0)，
 * 于是原本靠源码顺序取胜的规则全部翻盘——输入栏那一行的模型下拉就是这么被顶到第二行的）。
 * :where() 本身不计特异性，包完仍是 (0,1,0)，与插件作为独立文档运行时完全一致。
 */
:where(.plugin-ai-chat) {
  /* 通用按钮 */
  .plugin-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 32px;
    padding: 5px 14px;
    border-radius: 10px;
    border: 1px solid transparent;
    white-space: nowrap;
    transition: background 0.15s, border-color 0.15s, color 0.15s, opacity 0.15s;
    user-select: none;
  }
  .plugin-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .plugin-btn--primary {
    background: var(--tz-accent);
    color: var(--tz-accent-ink);
  }
  .plugin-btn--primary:not(:disabled):hover {
    filter: brightness(1.06);
  }
  .plugin-btn--ghost {
    background: var(--tz-panel);
    color: var(--tz-text-2);
    border-color: var(--tz-border);
  }
  .plugin-btn--ghost:not(:disabled):hover {
    background: var(--tz-panel-2);
    color: var(--tz-text);
  }
  .plugin-btn--danger {
    color: #fff;
    background: var(--tz-danger);
  }
  .plugin-btn--danger:not(:disabled):hover {
    filter: brightness(1.05);
  }
  .plugin-btn--sm {
    min-height: 26px;
    padding: 3px 10px;
    font-size: 12px;
    border-radius: 8px;
  }
  .plugin-btn--xs {
    min-height: 22px;
    padding: 2px 8px;
    font-size: 11px;
    border-radius: 7px;
  }
  
  /* 图标小按钮 */
  .plugin-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    color: var(--tz-text-2);
    font-size: 14px;
    line-height: 1;
  }
  .plugin-icon-btn:hover {
    background: var(--tz-panel-2);
    color: var(--tz-text);
  }
  
  /* 输入与选择 */
  .plugin-input,
  .plugin-textarea,
  .plugin-select {
    width: 100%;
    background: var(--tz-panel);
    border: 1px solid var(--tz-border);
    border-radius: 7px;
    padding: 6px 9px;
    transition: border-color 0.15s;
  }
  .plugin-input:focus,
  .plugin-textarea:focus,
  .plugin-select:focus {
    border-color: var(--tz-accent);
  }
  .plugin-textarea {
    resize: vertical;
    min-height: 54px;
    line-height: 1.6;
  }
  .plugin-select {
    height: 32px;
    appearance: none;
    padding-right: 26px;
    background-image: linear-gradient(45deg, transparent 50%, var(--tz-text-3) 50%),
      linear-gradient(135deg, var(--tz-text-3) 50%, transparent 50%);
    background-position: calc(100% - 13px) 13px, calc(100% - 8px) 13px;
    background-size: 5px 5px;
    background-repeat: no-repeat;
  }
  .plugin-field-label {
    display: block;
    margin: 0 0 5px;
    color: var(--tz-text-2);
    font-size: 12px;
  }
  .plugin-hint {
    color: var(--tz-text-3);
    font-size: 11px;
    line-height: 1.6;
  }
  
  /* 面板 */
  .plugin-card {
    background: var(--tz-panel);
    border: 1px solid var(--tz-border);
    border-radius: var(--tz-radius);
  }
  
  /* 状态点 */
  .plugin-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex: none;
    background: var(--tz-text-3);
  }
  .plugin-dot--ok {
    background: var(--tz-success);
  }
  
  /* 滚动条 */
  .plugin-scroll::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }
  .plugin-scroll::-webkit-scrollbar-thumb {
    background: var(--tz-panel-2);
    border-radius: 4px;
  }
  .plugin-scroll::-webkit-scrollbar-thumb:hover {
    background: var(--tz-text-3);
  }
  .plugin-scroll::-webkit-scrollbar-track {
    background: transparent;
  }
  
  /* Markdown 渲染(md 输出经 v-html 插入,必须使用全局样式) */
  .plugin-md {
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  .plugin-md > :first-child {
    margin-top: 0;
  }
  .plugin-md > :last-child {
    margin-bottom: 0;
  }
  .plugin-md p,
  .plugin-md h1,
  .plugin-md h2,
  .plugin-md h3,
  .plugin-md h4,
  .plugin-md h5,
  .plugin-md h6,
  .plugin-md ul,
  .plugin-md ol,
  .plugin-md pre,
  .plugin-md blockquote {
    margin: 10px 0;
  }
  .plugin-md .tz-md-h1,
  .plugin-md h1 {
    font-size: 17px;
  }
  .plugin-md .tz-md-h2,
  .plugin-md h2 {
    font-size: 16px;
  }
  .plugin-md .tz-md-h3,
  .plugin-md h3 {
    font-size: 15px;
  }
  .plugin-md .tz-md-h4,
  .plugin-md h4 {
    font-size: 14px;
  }
  .plugin-md .tz-md-h5,
  .plugin-md h5,
  .plugin-md h6 {
    font-size: 13px;
  }
  .plugin-md ul,
  .plugin-md ol {
    padding-left: 22px;
  }
  .plugin-md li {
    margin: 2px 0;
  }
  .plugin-md code.tz-md-inline {
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--tz-code-bg);
    font-family: Consolas, 'Cascadia Code', 'SF Mono', Menlo, monospace;
    font-size: 0.92em;
    word-break: break-all;
  }
  /* 代码块外层:定位容器,复制按钮钉在它的右上角。 */
  .plugin-md .tz-md-codeblock {
    position: relative;
    margin: 8px 0;
  }
  .plugin-md pre.tz-md-code {
    margin: 0;
    padding: 10px 12px;
    overflow-x: auto;
    border-radius: 8px;
    background: var(--tz-code-bg);
    border: 1px solid var(--tz-border);
    /*
     * 必须显式清掉 min-height。
     *
     * 宿主 style.css 里有一条顶层 `pre { min-height: 160px }`(那是给配置编辑器那类多行
     * 输入用的)。本文件是非 scoped 样式,插件的 markdown 又和宿主共用同一个文档,于是这条
     * 也落到了这里的代码块上:短代码块被硬撑到 160px 高,底下多出大片空白——就是用户看到的
     * 「代码块不是自适应内容」。上面那些声明只改了 margin/padding/背景,唯独没碰 min-height,
     * 所以它一直是生效的那一份。归零之后高度才真正跟着代码走。
     */
    min-height: 0;
  }
  .plugin-md pre.tz-md-code code {
    display: block;
    font-family: Consolas, 'Cascadia Code', 'SF Mono', Menlo, monospace;
    font-size: 12px;
    line-height: 1.6;
    white-space: pre;
  }
  /* 复制按钮:平时藏着,鼠标移到代码块上才浮出来,免得每块代码顶上都挂个图标。 */
  .plugin-md .tz-md-copy {
    position: absolute;
    top: 6px;
    right: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: 6px;
    border: 1px solid var(--tz-border);
    background: var(--tz-panel);
    color: var(--tz-text-2);
    opacity: 0;
    cursor: pointer;
    transition: opacity 0.15s, color 0.15s, background 0.15s;
  }
  .plugin-md .tz-md-copy svg {
    width: 14px;
    height: 14px;
  }
  .plugin-md .tz-md-codeblock:hover .tz-md-copy,
  .plugin-md .tz-md-copy:focus-visible {
    opacity: 1;
  }
  .plugin-md .tz-md-copy:hover {
    background: var(--tz-panel-2);
    color: var(--tz-text);
  }
  /* 复制成功后就地给个反馈,不再另弹 toast——手指正停在按钮上,眼睛也在那儿。 */
  .plugin-md .tz-md-copy.is-copied {
    opacity: 1;
    color: var(--tz-success);
    border-color: var(--tz-success);
  }
  .plugin-md blockquote.tz-md-quote {
    margin: 7px 0;
    padding: 5px 12px;
    color: var(--tz-text-2);
    border-left: 3px solid var(--tz-border);
  }
  .plugin-md hr.tz-md-hr {
    margin: 10px 0;
    border: 0;
    border-top: 1px solid var(--tz-border);
  }
  /*
   * 表格。
   *
   * 外层那个 wrap 负责横向滚动:模型给的表格列数不定,窄窗口下宁可让表格自己滚,
   * 也不要把整个气泡撑宽(气泡一宽,整段对话的排版都跟着乱)。
   * 圆角与边框画在 wrap 上、表格本身 border-collapse:separate + 0 间距,
   * 否则 collapse 会把外框吃掉一半,圆角就看不出来。
   */
  .plugin-md .tz-md-table-wrap {
    margin: 8px 0;
    overflow-x: auto;
    border: 1px solid var(--tz-border);
    border-radius: 8px;
  }
  .plugin-md table.tz-md-table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    font-size: 13px;
    line-height: 1.6;
  }
  .plugin-md table.tz-md-table th,
  .plugin-md table.tz-md-table td {
    padding: 7px 12px;
    text-align: left;
    vertical-align: top;
    /* 单元格之间用细线分隔;外框由 wrap 提供,所以这里只画内侧。 */
    border-bottom: 1px solid var(--tz-border);
    border-right: 1px solid var(--tz-border);
  }
  .plugin-md table.tz-md-table th:last-child,
  .plugin-md table.tz-md-table td:last-child {
    border-right: 0;
  }
  .plugin-md table.tz-md-table tbody tr:last-child td {
    border-bottom: 0;
  }
  .plugin-md table.tz-md-table thead th {
    background: var(--tz-panel-2);
    color: var(--tz-text);
    font-weight: 600;
    white-space: nowrap;
  }
  .plugin-md table.tz-md-table tbody tr:nth-child(even) {
    background: var(--tz-panel-3);
  }
  /* 单元格里的行内代码别把行撑高。 */
  .plugin-md table.tz-md-table code.tz-md-inline {
    padding: 0 4px;
  }
  .plugin-md a.tz-md-link {
    color: var(--tz-accent);
    text-decoration: none;
  }
  .plugin-md a.tz-md-link:hover {
    text-decoration: underline;
  }
  .plugin-md strong {
    font-weight: 600;
  }
}
</style>
