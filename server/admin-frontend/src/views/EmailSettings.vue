<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import PageHeader from '../components/PageHeader.vue'
import SettingGroupBlock from '../components/SettingGroupBlock.vue'
import SettingsNotices from '../components/SettingsNotices.vue'
import { sendTestEmail } from '../api'
import { useSettingEditor } from '../composables/useSettingEditor'
import { hasAdminPermission } from '../session'

/**
 * 邮件设置：注册验证码走的那套 SMTP。
 *
 * 从「系统设置 → 配置」的「邮件发信」分组独立出来。拆出来的理由是它的验证方式独一份——
 * 别的配置改完只能靠观察生效，这一组有一个当场可验的动作：发一封测试邮件。
 * 测试按钮因此跟着这一组走，改完顺手点一下，不必切页面找入口。
 *
 * 权限也独立了：能改 SMTP 的人才能拿它试发。这个接口绝不接受指定收件人
 * （收件人固定为发起者自己的邮箱），否则它就是一台上好的开放中继。
 */

defineOptions({ name: 'EmailSettings' })

const editor = useSettingEditor()

/** 邮件分组的全部配置项。 */
const items = computed(() => editor.groupItems('email'))

const canManage = computed(() => hasAdminPermission('email.settings'))
// 是否可以修改 SMTP 配置并发送测试邮件。

const sendingTestEmail = ref(false)
// 正在发送测试邮件。
const testError = ref('')
// 测试邮件的失败原因。与页面级的 error 分开：试发失败不该把整页的保存提示顶掉。

/** 还没保存的改动。测试邮件按服务端当前生效的配置发，所以有未保存改动时得先拦住。 */
const pendingChanges = computed(() => editor.dirtyItems(items.value).length)

/**
 * 发一封测试邮件给自己。
 *
 * 收件人由服务端固定为当前登录者的邮箱，这里没有地址可填——能指定收件人的话，
 * 这个接口就是一台开放中继。没绑邮箱时服务端回 400，把文案原样展示。
 */
async function runEmailTest(): Promise<void> {
  sendingTestEmail.value = true
  testError.value = ''
  try {
    const result = await sendTestEmail()
    // 实际收件地址。
    message.success(`测试邮件已发往 ${result.to}，收不到请查垃圾箱`)
  } catch (caught) {
    testError.value = caught instanceof Error ? caught.message : '测试邮件发送失败'
  } finally {
    sendingTestEmail.value = false
  }
}

onMounted(editor.load)
</script>

<template>
  <PageHeader title="邮件设置" subtitle="注册验证码走这套 SMTP，改完可以当场试发">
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
      :read-only-reason="canManage ? '' : '当前账号没有修改邮件配置的权限，请联系创始人在「权限管理」里授予。'"
    />
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />
    <a-alert v-if="testError" type="error" :message="testError" show-icon closable class="alert" @close="testError = ''" />

    <a-spin :spinning="editor.loading">
      <template v-if="editor.info">
        <SettingGroupBlock
          v-if="items.length"
          :editor="editor"
          block-key="email"
          title="SMTP 发信"
          description="主机、账号、密码缺任意一项，验证码都发不出去"
          :items="items"
          :can-manage="canManage"
        >
          <template #actions>
            <a-tooltip
              :title="editor.info.email.configured
                ? '发一封到你自己的邮箱，收件人不可指定'
                : 'SMTP 三项未配齐，发不出去'"
            >
              <a-button
                :loading="sendingTestEmail"
                :disabled="!editor.info.email.configured || pendingChanges > 0"
                @click="runEmailTest"
              >
                发测试邮件
              </a-button>
            </a-tooltip>
          </template>
        </SettingGroupBlock>

        <!-- 未保存时按钮是灰的，得说清为什么，否则只会被当成「SMTP 又配坏了」。 -->
        <p v-if="canManage && pendingChanges" class="pane-note">
          有 {{ pendingChanges }} 项改动尚未保存。测试邮件按服务端当前生效的配置发送，请先保存再试。
        </p>
      </template>

      <div v-else class="placeholder"></div>
    </a-spin>
  </template>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

.pane-note {
  margin: -8px 0 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-dim);
}

.placeholder {
  height: 200px;
}
</style>
