<script setup lang="ts">
import type { AuthFormState } from '../../types/ui'
import AvatarCircleButton from '../common/AvatarCircleButton.vue'

defineProps<{
  authMode: 'login' | 'register'
  authForm: AuthFormState
  authError: string
  isAvatarUploading: boolean
}>()

const emit = defineEmits<{
  'set-login': []
  'set-register': []
  submit: []
  'pick-avatar': []
}>()
</script>

<template>
  <div class="settings-auth">
    <div class="auth-switch">
      <button type="button" :class="{ active: authMode === 'login' }" @click="emit('set-login')">登录</button>
      <button type="button" :class="{ active: authMode === 'register' }" @click="emit('set-register')">注册</button>
    </div>
    <div class="settings-grid auth-fields">
      <label>用户名<input v-model="authForm.username" placeholder="用户名" /></label>
      <label>密码<input v-model="authForm.password" placeholder="密码" type="password" /></label>
      <label v-if="authMode === 'register'">昵称<input v-model="authForm.nickname" placeholder="昵称" /></label>
      <label v-if="authMode === 'register'">邮箱<input v-model="authForm.email" placeholder="邮箱" /></label>
      <div v-if="authMode === 'register'" class="settings-grid-wide avatar-inline-field">
        <span>头像</span>
        <AvatarCircleButton
          :avatar-url="authForm.avatar"
          size="md"
          :uploading="isAvatarUploading"
          @click="emit('pick-avatar')"
        />
      </div>
    </div>
    <div class="settings-inline-actions">
      <button type="button" @click="emit('submit')">
        {{ authMode === 'login' ? '登录账号' : '注册账号' }}
      </button>
    </div>
    <p>{{ authError || '游客模式可使用搜索、网页、内置插件、剪贴板、命令和本地设置。登录后可导入插件并同步账号数据。' }}</p>
  </div>
</template>
