<script setup lang="ts">
import { computed } from 'vue'
import { Loader2, LogOut, Mail, BadgeCheck, Shield, UploadCloud } from 'lucide-vue-next'
import type { ProfileFormState } from '../../types/ui'
import AvatarCircleButton from '../common/AvatarCircleButton.vue'

const props = defineProps<{
  currentUser: UserProfile
  profileForm: ProfileFormState
  isAvatarUploading: boolean
  isProfileSaving: boolean
  isPasswordSaving: boolean
  isLoggingOut: boolean
  isUploadingLogs: boolean
}>()

const emit = defineEmits<{
  'pick-avatar': []
  'save-profile': []
  'save-password': []
  logout: []
  'upload-logs': []
}>()

const isBusy = computed(
  () => props.isProfileSaving || props.isPasswordSaving || props.isLoggingOut || props.isAvatarUploading || props.isUploadingLogs
)
// 任一账号操作进行中时，锁定其余账号操作，避免并发写同一份账号数据。
</script>

<template>
  <div class="account-panel">
    <div class="account-hero">
      <AvatarCircleButton
        :avatar-url="profileForm.avatar || currentUser.avatar"
        :fallback-label="currentUser.nickname || currentUser.username"
        size="lg"
        :uploading="isAvatarUploading"
        :disabled="isProfileSaving || isPasswordSaving || isLoggingOut"
        @click="emit('pick-avatar')"
      />
      <div class="account-hero-meta">
        <strong>{{ currentUser.nickname || currentUser.username }}</strong>
        <span class="account-hero-email">
          <Mail :size="15" />
          {{ currentUser.email || currentUser.username }}
        </span>
        <span class="account-plan">
          <i class="account-plan-dot" aria-hidden="true"></i>
          已登录
        </span>
      </div>
      <div class="account-hero-actions">
        <button type="button" class="account-logout-button" :disabled="isBusy" @click="emit('logout')">
          <Loader2 v-if="isLoggingOut" :size="16" class="action-spinner" />
          <LogOut v-else :size="16" />
          <span>{{ isLoggingOut ? '退出中...' : '退出登录' }}</span>
        </button>
      </div>
    </div>

    <section class="account-section account-profile-section">
      <header class="account-section-header">
        <h3><BadgeCheck :size="18" /><span>个人资料</span></h3>
      </header>
      <div class="account-fields account-profile-fields">
        <div class="account-field-row">
          <span class="account-field-label">当前账号</span>
          <div class="account-field-value">{{ currentUser.username }}</div>
        </div>
        <div class="account-field-divider" aria-hidden="true"></div>
        <label class="account-field-row">
          <span class="account-field-label">昵称</span>
          <input
            v-model="profileForm.nickname"
            class="account-field-input"
            placeholder="设置昵称"
            :disabled="isProfileSaving"
          />
        </label>
        <div class="account-field-divider" aria-hidden="true"></div>
        <label class="account-field-row">
          <span class="account-field-label">邮箱</span>
          <input
            v-model="profileForm.email"
            class="account-field-input"
            type="email"
            placeholder="可选邮箱"
            :disabled="isProfileSaving"
          />
        </label>
      </div>
    </section>

    <section class="account-section account-security-section">
      <header class="account-section-header">
        <h3><Shield :size="18" /><span>账号安全</span></h3>
      </header>
      <div class="account-fields account-security-fields">
        <label class="account-field-row">
          <span class="account-field-label">旧密码</span>
          <input
            v-model="profileForm.oldPassword"
            class="account-field-input"
            type="password"
            autocomplete="current-password"
            placeholder="当前密码"
            :disabled="isPasswordSaving"
          />
        </label>
        <div class="account-field-divider" aria-hidden="true"></div>
        <label class="account-field-row">
          <span class="account-field-label">新密码</span>
          <input
            v-model="profileForm.newPassword"
            class="account-field-input"
            type="password"
            autocomplete="new-password"
            placeholder="新密码"
            :disabled="isPasswordSaving"
          />
        </label>
      </div>
      <div class="account-section-actions">
        <button type="button" class="secondary-action" :disabled="isBusy" @click="emit('save-password')">
          <Loader2 v-if="isPasswordSaving" :size="14" class="action-spinner" />
          <span>{{ isPasswordSaving ? '修改中...' : '修改密码' }}</span>
        </button>
      </div>
    </section>

    <footer class="account-footer">
      <button type="button" class="secondary-action" :disabled="isBusy" @click="emit('upload-logs')">
        <Loader2 v-if="isUploadingLogs" :size="14" class="action-spinner" />
        <UploadCloud v-else :size="14" />
        <span>{{ isUploadingLogs ? '上报中...' : '上传应用日志' }}</span>
      </button>
      <button type="button" class="account-save-button" :disabled="isBusy" @click="emit('save-profile')">
        <Loader2 v-if="isProfileSaving" :size="14" class="action-spinner" />
        <span>{{ isProfileSaving ? '保存中...' : '保存修改' }}</span>
      </button>
    </footer>
  </div>
</template>
