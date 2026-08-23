<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { HeartHandshake, Loader2, RefreshCw, TriangleAlert } from 'lucide-vue-next'

/**
 * 打赏。
 *
 * 内容全部来自后台「系统设置 - 打赏」：开关关掉时这一页连菜单都不会出现（由 App.vue 决定），
 * 所以这里只处理「开着但收款码可能没配齐」这几种情况——两张都没配、只配了一张、图片拉不下来。
 *
 * 收款码地址由主进程给：一般已经是本地缓存的 data URL（按远程地址缓存图片字节，落盘），
 * 只有这次没缓存成才是图床外链。图床因此只在后台换了新码时被请求一次，不再是每挂载一次面板都去拉。
 * 「打到废弃账户」这层顾虑靠缓存键兜着：换码就是换地址，缓存必然落空；等不及缓存过期就点「刷新」。
 * 外链那条退路仍然可能加载失败，所以下面接了 @error 兜底，把「图挂了」和「后台没配」分开说。
 */

const props = defineProps<{
  /** 支付宝收款码地址，空串表示后台没配。 */
  alipayQr: string
  /** 微信收款码地址，空串表示后台没配。 */
  wechatQr: string
  /** 配置读取中。 */
  isLoading: boolean
  /** 面板级错误提示，一般是连不上服务端。 */
  error: string
}>()

const emit = defineEmits<{ refresh: [] }>()

const failed = reactive<Record<string, boolean>>({})
// 加载失败的收款码，按渠道记。地址变了由下面那个 watch 清空标记，等价于「换了地址就重新试一次」，
// 而不能按地址记：现在地址通常是几十 KB 的 data URL，拿它当响应式对象的键纯属浪费。

const codes = computed(() =>
  [
    { key: 'alipay', label: '支付宝', app: '支付宝', url: props.alipayQr },
    { key: 'wechat', label: '微信', app: '微信', url: props.wechatQr }
  ].filter((item) => Boolean(item.url))
)
// 实际要展示的收款码。只配了一张就只展示一张，不给另一张留空位。

/**
 * 卡片说明。
 *
 * 分两句是因为「扫下面的码」这半句依赖下面真有码：后台开着开关但还没上传时，
 * 这句话会指向一个不存在的东西。读取中按「有码」算——绝大多数情况下确实有，
 * 免得刚进来这行字先闪一下再换掉。
 */
const cardDesc = computed(() =>
  codes.value.length || props.isLoading
    ? '这个工具一直是免费的，也不打算靠它挣钱。如果它替你省了些事，可以扫下面的码随手打赏一点——纯自愿，不解锁任何功能，不打也一样能用全部能力。'
    : '这个工具一直是免费的，也不打算靠它挣钱——不解锁任何功能，打不打赏都能用全部能力。'
)

// 地址变了就清掉失败标记：上一张挂了不代表新上传的这张也挂。
watch(
  () => [props.alipayQr, props.wechatQr].join('|'),
  () => {
    for (const key of Object.keys(failed)) delete failed[key]
  }
)
</script>

<template>
  <div class="donation-panel">
    <section class="settings-card">
      <h2 class="settings-card-title">
        <HeartHandshake :size="18" /><span>请作者喝杯咖啡</span>
        <button type="button" class="settings-reset-button" :disabled="props.isLoading" @click="emit('refresh')">
          <RefreshCw :size="14" /><span>刷新</span>
        </button>
      </h2>
      <p class="settings-card-desc">{{ cardDesc }}</p>

      <div v-if="props.isLoading && !codes.length" class="feedback-loading">
        <Loader2 :size="18" class="action-spinner" />
        <span>正在读取收款码...</span>
      </div>

      <p v-else-if="props.error" class="feedback-error">
        <TriangleAlert :size="14" /><span>{{ props.error }}</span>
      </p>

      <p v-else-if="!codes.length" class="feedback-empty">收款码还没配置好，先谢过这份心意。</p>

      <div v-else class="donation-codes">
        <figure v-for="code in codes" :key="code.key" class="donation-code">
          <div class="donation-code-frame">
            <img
              v-if="!failed[code.key]"
              :src="code.url"
              :alt="`${code.label}收款码`"
              draggable="false"
              decoding="async"
              @error="failed[code.key] = true"
            />
            <span v-else class="donation-code-fallback">图片没加载出来，<br />检查网络后点上面的「刷新」</span>
          </div>
          <figcaption class="donation-code-caption">
            <strong :class="`is-${code.key}`">{{ code.label }}</strong>
            <small>打开{{ code.app }}扫一扫</small>
          </figcaption>
        </figure>
      </div>
    </section>
  </div>
</template>
