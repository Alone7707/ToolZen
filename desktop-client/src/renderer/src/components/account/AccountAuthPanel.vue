<script setup lang="ts">
import { computed } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import type { AuthFormState } from '../../types/ui'
import AvatarCircleButton from '../common/AvatarCircleButton.vue'

const props = defineProps<{
  authMode: 'login' | 'register'
  authForm: AuthFormState
  isAvatarUploading: boolean
  isSubmitting: boolean
}>()

const emit = defineEmits<{
  'set-login': []
  'set-register': []
  submit: []
  'pick-avatar': []
}>()

const isBusy = computed(() => props.isSubmitting || props.isAvatarUploading)
// 提交或头像上传期间锁定整个表单。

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
            :disabled="isSubmitting"
            @keydown.enter="submitOnEnter"
          />
        </label>
        <div v-if="authMode === 'register'" class="settings-grid-wide avatar-inline-field">
          <span>头像</span>
          <AvatarCircleButton
            :avatar-url="authForm.avatar"
            size="md"
            :uploading="isAvatarUploading"
            :disabled="isSubmitting"
            @click="emit('pick-avatar')"
          />
        </div>
      </div>

      <div class="settings-inline-actions">
        <button type="button" :disabled="isBusy" @click="emit('submit')">
          <Loader2 v-if="isSubmitting" :size="14" class="action-spinner" />
          <span>{{ submitLabel }}</span>
        </button>
      </div>
    </div>

    <p class="settings-auth-hint">
      游客模式可使用搜索、网页、内置插件、剪贴板、命令和本地设置。登录后可导入插件并同步账号数据。
    </p>
  </div>
</template>
