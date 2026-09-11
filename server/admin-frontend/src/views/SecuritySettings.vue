<script setup lang="ts">
import { computed, onMounted } from 'vue'
import PageHeader from '../components/PageHeader.vue'
import SectionBlock from '../components/SectionBlock.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import SettingsNotices from '../components/SettingsNotices.vue'
import { useSettingEditor } from '../composables/useSettingEditor'
import { hasAdminPermission } from '../session'
import { isMobile } from '../stores/responsive'

/**
 * 安全设置：把登录口和接口口守住的那几项。
 *
 * 三个分组凑成一页，因为它们回答的是同一个问题——「谁能打进来、打多快、从哪打」：
 * 登录验证码管的是「是不是人」，接口限流管的是「打多快」，跨域白名单与代理层数
 * 管的则是「这个请求到底是谁发的」（限流按真实 IP 计数就得知道前面压了几层代理）。
 * 这三件事分开摆会很难看出彼此的关系：把 TRUST_PROXY_HOPS 配错，限流会把所有人算成同一个 IP。
 *
 * 最后一节是只读的：JWT 密钥与创始账号播种刻意只认环境变量，不做成后台可改。
 * 密钥存进库等于一并进了数据库备份和任何一次 SQL 注入的射程内——环境变量与库是两套泄露面，
 * 密钥留在更窄的那一套里。页面上把这条理由写出来，否则「为什么这项改不了」无从查起。
 */

defineOptions({ name: 'SecuritySettings' })

const editor = useSettingEditor()

/** 登录验证码分组。 */
const securityItems = computed(() => editor.groupItems('security'))
/** 接口限流分组。 */
const rateLimitItems = computed(() => editor.groupItems('rateLimit'))
/** 网络与代理分组。 */
const networkItems = computed(() => editor.groupItems('network'))

const canManage = computed(() => hasAdminPermission('security.settings'))
// 是否可以修改验证码、限流与跨域配置。

/** 描述列表的列数。手机端必须单列，两列在 390px 下每格只剩 90px 左右。 */
const columnCount = computed(() => (isMobile.value ? 1 : 2))

onMounted(editor.load)
</script>

<template>
  <PageHeader title="安全设置" subtitle="登录验证、接口限流与跨域代理">
    <template #actions>
      <a-button :loading="editor.loading" @click="editor.load">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="editor.forbidden" status="403" title="缺少系统查看权限">
    <template #subTitle>
      <p class="muted">当前账号没有查看系统信息的权限。</p>
    </template>
  </a-result>

  <template v-else>
    <SettingsNotices
      :info="editor.info"
      :read-only-reason="canManage ? '' : '当前账号没有修改安全配置的权限，请联系创始人在「权限管理」里授予。'"
    />
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />

    <a-spin :spinning="editor.loading">
      <template v-if="editor.info">
        <a-alert
          v-if="editor.info.security.jwtSecretWeak"
          type="error"
          show-icon
          class="alert"
          message="JWT 密钥仍是默认值"
        >
          <template #description>
            任何人都能用公开的默认密钥伪造出管理员令牌，等于后台没有登录。请设置足够随机的
            <span class="mono">JWT_SECRET</span> 并重启服务；重启后所有人需要重新登录。
            这一项不做成后台可改——密钥进了库就等于进了数据库备份。
          </template>
        </a-alert>

        <SettingGroupBlock
          v-if="securityItems.length"
          :editor="editor"
          block-key="security"
          title="登录验证"
          description="后台登录页的滑块拼图验证码：关掉之后登录接口不再校验通行票"
          :items="securityItems"
          :can-manage="canManage"
        />

        <SettingGroupBlock
          v-if="rateLimitItems.length"
          :editor="editor"
          block-key="rateLimit"
          title="接口限流"
          description="按来访 IP 的固定窗口计数，超出即返回 429"
          :items="rateLimitItems"
          :can-manage="canManage"
        />

        <SettingGroupBlock
          v-if="networkItems.length"
          :editor="editor"
          block-key="network"
          title="网络与代理"
          description="跨域白名单与前置反向代理层数；层数直接影响上面限流按哪个 IP 计数"
          :items="networkItems"
          :can-manage="canManage"
        />

        <SectionBlock title="只认环境变量的几项" description="刻意的信任根与启动期绑定项，后台不提供修改入口">
          <a-descriptions bordered size="small" :column="columnCount">
            <a-descriptions-item label="JWT 密钥">
              <a-tag :color="editor.info.security.jwtSecretWeak ? 'red' : 'green'">
                {{ editor.info.security.jwtSecretWeak ? '默认值，需更换' : '已自定义' }}
              </a-tag>
              <span class="env">JWT_SECRET</span>
              <span class="hint">令牌签名密钥。存进库等于一并进了数据库备份，所以只从环境变量读</span>
            </a-descriptions-item>
            <a-descriptions-item label="创始账号播种">
              <a-tag :color="editor.info.security.founderSeedEnabled ? 'blue' : 'default'">
                {{ editor.info.security.founderSeedEnabled ? '开启' : '关闭' }}
              </a-tag>
              <span class="env">ADMIN_SEED_ENABLED</span>
              <span class="hint">开启时每次启动都会确保创始账号存在</span>
            </a-descriptions-item>
            <a-descriptions-item label="仅环境变量" :span="columnCount">
              <a-tag v-for="key in editor.info.security.envOnlyKeys" :key="key" class="mono">{{ key }}</a-tag>
              <span class="hint">
                这些项要么是信任根（存进库等于一并进了数据库备份），要么在进程启动时就绑定了，
                做成后台可改只会造成「改了就生效」的错觉
              </span>
            </a-descriptions-item>
          </a-descriptions>
        </SectionBlock>
      </template>

      <div v-else class="placeholder"></div>
    </a-spin>
  </template>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

/**
 * 环境变量名与补充说明都独占一行：这两类是「怎么改」和「为什么要在意」的注解，
 * 跟在值后面同行会把描述格撑宽。手机端已经是单列，更不能横着排。
 */
.env,
.hint {
  display: block;
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
}

.env {
  color: var(--text-faint);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.hint {
  color: var(--text-dim);
}

.placeholder {
  height: 200px;
}

@media (max-width: 767.98px) {
  /* 单列下 antd 默认给标签格的宽度会被长标签顶开，值区反而不够用；固定一个窄标签列。 */
  :deep(.ant-descriptions-item-label) {
    width: 96px;
    padding: 8px 10px;
  }

  :deep(.ant-descriptions-item-content) {
    padding: 8px 10px;
  }
}
</style>
