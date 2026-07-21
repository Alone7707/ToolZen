<script setup lang="ts">
import { LogOut } from 'lucide-vue-next'
import type { ProfileFormState } from '../../types/ui'
import AvatarCircleButton from '../common/AvatarCircleButton.vue'

defineProps<{
  currentUser: UserProfile
  profileForm: ProfileFormState
  isAvatarUploading: boolean
}>()

const emit = defineEmits<{
  'pick-avatar': []
  'save-profile': []
  'save-password': []
  logout: []
}>()
</script>

<template>
  <div class="account-panel">
    <div class="account-hero">
      <AvatarCircleButton
        :avatar-url="profileForm.avatar || currentUser.avatar"
        size="lg"
        :uploading="isAvatarUploading"
        @click="emit('pick-avatar')"
      />
      <div>
        <strong>{{ currentUser.nickname || currentUser.username }}</strong>
        <span>{{ currentUser.email || currentUser.username }}</span>
      </div>
      <span class="account-plan">已登录</span>
    </div>

    <section class="account-section account-profile-section">
      <header class="account-section-header">
        <h3>个人资料</h3>
      </header>
      <div class="settings-grid account-fields account-profile-fields">
        <label>当前账号<input :value="currentUser.username" disabled /></label>
        <label>昵称<input v-model="profileForm.nickname" /></label>
        <label>邮箱<input v-model="profileForm.email" /></label>
      </div>
      <div class="settings-inline-actions account-section-actions">
        <button type="button" @click="emit('save-profile')">保存资料</button>
      </div>
    </section>

    <section class="account-section account-security-section">
      <header class="account-section-header">
        <h3>账号安全</h3>
      </header>
      <div class="settings-grid account-fields account-security-fields">
        <label>旧密码<input v-model="profileForm.oldPassword" type="password" autocomplete="current-password" /></label>
        <label>新密码<input v-model="profileForm.newPassword" type="password" autocomplete="new-password" /></label>
      </div>
      <div class="settings-inline-actions account-section-actions">
        <button type="button" @click="emit('save-password')">修改密码</button>
      </div>
    </section>

    <footer class="account-footer">
      <strong>退出登录</strong>
      <button type="button" class="secondary-action" @click="emit('logout')">
        <LogOut :size="16" />退出当前账号
      </button>
    </footer>
  </div>
</template>
