<script setup lang="ts">
/**
 * 后台登录页。
 *
 * 点「登录」不会直接提交，而是先弹一个滑块拼图窗，拖对了才带着通行票登录、进后台。
 *
 * 出题接口顺带就是开关探测：点登录时打一次 GET /api/admin/auth/captcha，
 * 回一句「没开」就直接提交账号密码，回来一道题就弹窗。所以不必在页面挂载时先探一次——
 * 那会白出一道没人拖的题，而出题走 AUTH_RATE_LIMIT_MAX 那条限流，额度是和撞库共用的。
 *
 * 通行票是一次性的：登录接口无论成败都会核销它（密码填错也一样）。所以登录失败之后
 * 这个窗直接收掉，下次点登录重新出题——留着窗只会让人拿着一张废票再撞一次，
 * 白等一个来回才看到同一句「请先完成滑块验证」。
 *
 * 验证码可以在后台「系统设置 → 登录安全」里关掉，关掉后这一页就退回纯账号密码。
 */
import { message } from 'ant-design-vue'
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SliderCaptcha from '../components/SliderCaptcha.vue'
import { fetchLoginCaptcha } from '../api'
import { login } from '../session'
import type { LoginCaptcha } from '../types'

const route = useRoute()
// 当前路由。
const router = useRouter()
// 路由实例。

const username = ref('')
// 用户名输入。
const password = ref('')
// 密码输入。
const preparing = ref(false)
// 正在取题（点了登录，窗还没弹出来）。
const submitting = ref(false)
// 正在拿票登录。
const captchaOpen = ref(false)
// 滑块窗是否开着。
const challenge = ref<LoginCaptcha | null>(null)
// 窗里那道题。收窗时故意不清空：ant 的关闭动画还要用它渲染最后几帧，
// 而这道题服务端那边已经作废，留着不构成任何风险。

/** 点登录：先探开关顺带取题，关着就直接登录，开着就弹窗。 */
async function handleSubmit(): Promise<void> {
  if (preparing.value || submitting.value || captchaOpen.value) return
  if (!username.value.trim() || !password.value) {
    message.warning('请输入用户名与密码')
    return
  }

  preparing.value = true
  try {
    const next = await fetchLoginCaptcha()
    // 一道题，或者一句"没开"。
    if (!next.enabled) {
      await doLogin()
      return
    }
    challenge.value = next
    captchaOpen.value = true
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '验证码加载失败，请稍后重试')
  } finally {
    preparing.value = false
  }
}

/** 带着通行票登录并跳转到当前角色有权访问的页面。 */
async function doLogin(captchaToken?: string): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  try {
    const profile = await login(username.value.trim(), password.value, captchaToken)
    // 登录成功后的后台身份。
    captchaOpen.value = false
    const redirect = String(route.query.redirect || '')
    // 登录前想去的页面。
    await router.replace(redirect || { name: profile.role === 'developer' ? 'DeveloperPlugins' : 'Dashboard' })
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '登录失败')
    // 票已在服务端核销，这个窗留着也没用了。
    captchaOpen.value = false
  } finally {
    submitting.value = false
  }
}

/** 窗里换题时发现验证码已经被关掉了，那就直接登录。 */
async function onCaptchaUnavailable(): Promise<void> {
  captchaOpen.value = false
  await doLogin()
}
</script>

<template>
  <div class="login">
    <a-card class="card" :bordered="true">
      <div class="head">
        <span class="mark">A</span>
        <h1>ToolZen 后台管理</h1>
        <p class="muted">登录后台管理系统</p>
      </div>

      <a-form layout="vertical" @submit.prevent="handleSubmit">
        <a-form-item label="用户名">
          <a-input v-model:value="username" autocomplete="username" size="large" allow-clear autofocus />
        </a-form-item>

        <a-form-item label="密码">
          <a-input-password
            v-model:value="password"
            autocomplete="current-password"
            size="large"
            @press-enter="handleSubmit"
          />
        </a-form-item>

        <a-button type="primary" size="large" block :loading="preparing || submitting" @click="handleSubmit">
          {{ submitting ? '登录中…' : '登录' }}
        </a-button>
      </a-form>
    </a-card>

    <!--
      拖对了自动登录，所以没有确认按钮，footer 也就没有存在的理由。
      登录请求发出后不许关窗：那一刻票已经交给服务端了，关掉只是让人以为还能取消。
    -->
    <a-modal
      :open="captchaOpen"
      title="安全验证"
      :footer="null"
      :width="352"
      :mask-closable="false"
      :closable="!submitting"
      :keyboard="!submitting"
      :destroy-on-close="true"
      centered
      @cancel="captchaOpen = false"
    >
      <p class="modal-hint">拖动滑块把缺口补上，验证通过后自动登录。</p>
      <SliderCaptcha
        v-if="challenge"
        :key="challenge.id"
        :challenge="challenge"
        :submitting="submitting"
        @pass="doLogin"
        @unavailable="onCaptchaUnavailable"
      />
    </a-modal>
  </div>
</template>

<style scoped>
.login {
  display: grid;
  place-items: center;
  height: 100%;
  padding: 24px;
}

.card {
  width: 100%;
  max-width: 372px;
}

.head {
  text-align: center;
  margin-bottom: 22px;
}

.mark {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin: 0 auto 12px;
  border-radius: 11px;
  background: var(--accent);
  color: #fff;
  font-size: 19px;
  font-weight: 600;
}

h1 {
  margin: 0 0 4px;
  font-size: 17px;
  font-weight: 500;
}

.head p {
  margin: 0;
  font-size: 13px;
}

.modal-hint {
  margin: 0 0 10px;
  color: var(--text-faint);
  font-size: 12px;
}

@media (max-width: 767.98px) {
  .login {
    padding: 16px;
  }
}
</style>
