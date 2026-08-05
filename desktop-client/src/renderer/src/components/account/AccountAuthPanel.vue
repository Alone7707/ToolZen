<script setup lang="ts">
import { computed } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import type { AuthFormState } from '../../types/ui'

const props = defineProps<{
  authMode: 'login' | 'register'
  authForm: AuthFormState
  isSubmitting: boolean
  isSendingEmailCode: boolean
  emailCodeCountdown: number
}>()

const emit = defineEmits<{
  'set-login': []
  'set-register': []
  submit: []
  'send-email-code': []
}>()

const isBusy = computed(() => props.isSubmitting || props.isSendingEmailCode)
// 提交或发码期间锁定整个表单。

/**
 * 输入框回车直接提交登录 / 注册。
 * 中文输入法组词中的回车用于上屏候选词，必须放过，否则选词会被当成提交。
 */
function submitOnEnter(event: KeyboardEvent): void {
  if (event.isComposing || isBusy.value) return
  event.preventDefault()
  event.stopPropagation()
  // 阻止冒泡，避免个人中心之外的全局回车逻辑同时响应。
  emit('submit')
}
const submitLabel = computed(() => {
  if (props.isSubmitting) return props.authMode === 'login' ? '登录中...' : '注册中...'
  return props.authMode === 'login' ? '登录账号' : '注册账号'
})
// 提交按钮文案。

const emailCodeLabel = computed(() => {
  if (props.isSendingEmailCode) return '发送中'
  if (props.emailCodeCountdown > 0) return `${props.emailCodeCountdown}s`
  return '获取验证码'
})
// 验证码按钮文案：冷却期内显示剩余秒数。
</script>

<template>
  <div class="settings-auth">
    <div class="auth-switch">
      <button
        type="button"
        :class="{ active: authMode === 'login' }"
        :disabled="isBusy"
        @click="emit('set-login')"
      >
        登录
      </button>
      <button
        type="button"
        :class="{ active: authMode === 'register' }"
        :disabled="isBusy"
        @click="emit('set-register')"
      >
        注册
      </button>
    </div>

    <div class="settings-auth-card">
      <div class="settings-grid auth-fields">
        <label class="settings-field-block">
          <span>用户名</span>
          <input
            v-model="authForm.username"
            placeholder="用户名"
            :disabled="isSubmitting"
            @keydown.enter="submitOnEnter"
          />
        </label>
        <label class="settings-field-block">
          <span>密码</span>
          <input
            v-model="authForm.password"
            placeholder="密码"
            type="password"
            :disabled="isSubmitting"
            @keydown.enter="submitOnEnter"
          />
        </label>
        <label v-if="authMode === 'register'" class="settings-field-block">
          <span>昵称</span>
          <input
            v-model="authForm.nickname"
            placeholder="昵称"
            :disabled="isSubmitting"
            @keydown.enter="submitOnEnter"
          />
        </label>
        <label v-if="authMode === 'register'" class="settings-field-block">
          <span>邮箱</span>
          <input
            v-model="authForm.email"
            placeholder="邮箱"
            type="email"
            :disabled="isSubmitting"
            @keydown.enter="submitOnEnter"
          />
        </label>
        <!-- 验证码与发送按钮同行：发码有冷却，按钮上直接显示剩余秒数 -->
        <label v-if="authMode === 'register'" class="settings-field-block settings-grid-wide">
          <span>邮箱验证码</span>
          <div class="auth-code-row">
            <input
              v-model="authForm.emailCode"
              placeholder="6 位验证码"
              inputmode="numeric"
              maxlength="6"
              :disabled="isSubmitting"
              @keydown.enter="submitOnEnter"
            />
            <button
              type="button"
              class="auth-code-button"
              :disabled="isBusy || emailCodeCountdown > 0 || !authForm.email"
              @click="emit('send-email-code')"
            >
              <Loader2 v-if="isSendingEmailCode" :size="14" class="action-spinner" />
              <span>{{ emailCodeLabel }}</span>
            </button>
          </div>
        </label>
      </div>

      <div class="settings-inline-actions">
        <button type="button" :disabled="isBusy" @click="emit('submit')">
          <Loader2 v-if="isSubmitting" :size="14" class="action-spinner" />
          <span>{{ submitLabel }}</span>
        </button>
      </div>
    </div>

    <p class="settings-auth-hint">
      游客模式可使用搜索、网页、内置插件、剪贴板、命令和本地设置。登录后可导入插件并同步账号数据。<template v-if="authMode === 'register'">注册需通过邮箱验证码验证，头像可在注册成功后到个人中心上传。</template>
    </p>
  </div>
</template>
