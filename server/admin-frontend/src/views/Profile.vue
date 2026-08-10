<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { message, type FormInstance } from 'ant-design-vue'
// Rule 没在包根导出，只能从子路径取；纯类型导入，不影响按需打包。
import type { Rule } from 'ant-design-vue/es/form'
import { UploadOutlined } from '@ant-design/icons-vue'
import PageHeader from '../components/PageHeader.vue'
import UserAvatar from '../components/UserAvatar.vue'
import { ApiError, updateOwnPassword, updateOwnProfile, uploadAvatar } from '../api'
import { ROLE_LABELS, formatTime } from '../format'
import { session, setSessionUser } from '../session'
import type { UserRole } from '../types'

/**
 * 我的信息：改自己的头像、昵称、邮箱与密码。
 *
 * 与「用户管理」里的编辑弹窗是两条不同的路：那条要管理员权限、改的是别人，走 /api/admin/users/:id；
 * 这条谁都能用、只改自己，走 /api/user/profile。所以本页不做任何权限判断，
 * 也不该出现 403——普通用户登进后台看不到其他页面，但自己的资料总要能改。
 *
 * 资料与密码分成两个表单、各自一个保存按钮，不合成一个：
 * 改密码要验原密码且失败率明显更高，混在一起的话改昵称也得先把原密码填对。
 */

// keep-alive 的 include 按组件名匹配，必须与路由 name 一致，否则缓存会静默失效。
defineOptions({ name: 'Profile' })

const savingProfile = ref(false)
// 资料保存中。
const savingPassword = ref(false)
// 密码保存中。
const uploading = ref(false)
// 头像上传中。
const error = ref('')
// 页面级错误提示。

const profileFormRef = ref<FormInstance>()
// 资料表单实例。
const passwordFormRef = ref<FormInstance>()
// 密码表单实例。

const profileForm = reactive({ nickname: '', email: '' })
// 资料表单模型。

const passwordForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' })
// 密码表单模型。

/**
 * 表单初值跟着会话身份走。
 *
 * 用 watch + immediate 而不是 onMounted：刷新页面时 session.user 是 restore() 异步补回来的，
 * 直接进 /profile 的话 onMounted 那一刻它还是 null，表单会是空的。
 */
watch(
  () => session.user,
  (user) => {
    profileForm.nickname = user?.nickname || ''
    profileForm.email = user?.email || ''
  },
  { immediate: true }
)

/** 当前头像地址。上传成功后立刻更新，不等保存。 */
const avatar = computed(() => session.user?.avatar || null)

/** 角色标签。带外管理员的 role 仍是 user，所以额外标一句。 */
const roleLabel = computed(() => ROLE_LABELS[(session.user?.role || 'user') as UserRole])

const profileRules: Record<string, Rule[]> = {
  nickname: [{ required: true, message: '昵称不能为空' }, { max: 50, message: '昵称不超过 50 个字符' }],
  email: [{ type: 'email', message: '邮箱格式不正确' }]
}

const passwordRules: Record<string, Rule[]> = {
  oldPassword: [{ required: true, message: '请输入原密码' }],
  newPassword: [{ required: true, message: '请输入新密码' }, { min: 6, max: 128, message: '密码长度需在 6-128 之间' }],
  confirmPassword: [
    { required: true, message: '请再次输入新密码' },
    // 校验器读的是 reactive 上的当前值，不能捕获闭包外的旧值，所以写成函数而不是常量比较。
    {
      validator: async (_rule: Rule, value: string) => {
        if (value !== passwordForm.newPassword) throw new Error('两次输入的新密码不一致')
      }
    }
  ]
}

/** 把接口错误转成页面提示。 */
function report(err: unknown, fallback: string): void {
  error.value = err instanceof ApiError ? err.message : fallback
}

/**
 * 选中文件后立刻上传并落库。
 *
 * before-upload 返回 false 是 antd 里「我自己传，你别动」的写法。
 * 上传与落库分两步（图床返回 url → PUT 资料），中间失败只是图床上多一张没人引用的图，
 * 库里仍是旧头像，重试一次即可，不会出现「库里指着一个不存在的地址」。
 */
async function handleAvatar(file: File): Promise<boolean> {
  error.value = ''
  uploading.value = true
  try {
    const uploaded = await uploadAvatar(file)
    // 图床返回的地址。
    const updated = await updateOwnProfile({ avatar: uploaded.url })
    // 落库后的最新资料。
    setSessionUser(updated)
    message.success('头像已更新')
  } catch (err) {
    report(err, '头像上传失败')
  } finally {
    uploading.value = false
  }
  return false
}

/** 保存昵称与邮箱。 */
async function handleSaveProfile(): Promise<void> {
  error.value = ''
  try {
    await profileFormRef.value?.validate()
  } catch {
    return
  }

  savingProfile.value = true
  try {
    // 邮箱传空串是「清空」，与服务端口径一致；不传则保持原值。
    const updated = await updateOwnProfile({
      nickname: profileForm.nickname.trim(),
      email: profileForm.email.trim()
    })
    // 保存后的最新资料。
    setSessionUser(updated)
    message.success('资料已保存')
  } catch (err) {
    report(err, '保存失败')
  } finally {
    savingProfile.value = false
  }
}

/** 修改密码。 */
async function handleSavePassword(): Promise<void> {
  error.value = ''
  try {
    await passwordFormRef.value?.validate()
  } catch {
    return
  }

  savingPassword.value = true
  try {
    await updateOwnPassword(passwordForm.oldPassword, passwordForm.newPassword)
    // 清空表单：新密码留在输入框里没有意义，还会被下一次误提交。
    passwordFormRef.value?.resetFields()
    message.success('密码已修改，本次登录不会失效')
  } catch (err) {
    report(err, '修改密码失败')
  } finally {
    savingPassword.value = false
  }
}
</script>

<template>
  <PageHeader title="我的信息" subtitle="改自己的头像、昵称、邮箱与密码" />

  <a-alert v-if="error" type="error" :message="error" show-icon closable class="alert" @close="error = ''" />

  <a-spin :spinning="session.loading">
    <section class="block">
      <div class="block-head">
        <div class="block-title">
          <h2>基本信息</h2>
          <p class="block-desc">用户名是登录用的账号，建好之后不能改</p>
        </div>
      </div>

      <div class="panel">
        <div class="avatar-row">
          <UserAvatar :src="avatar" :name="session.user?.nickname || session.user?.username" :size="64" />
          <div class="avatar-side">
            <a-upload :show-upload-list="false" accept="image/*" :before-upload="handleAvatar">
              <a-button :loading="uploading">
                <UploadOutlined />
                更换头像
              </a-button>
            </a-upload>
            <p class="hint">支持 JPG / PNG / WebP / GIF，不超过 8MB，选中后立即生效</p>
          </div>
        </div>

        <a-form ref="profileFormRef" :model="profileForm" :rules="profileRules" layout="vertical" class="form">
          <a-form-item label="用户名">
            <a-input :value="session.user?.username || ''" disabled />
          </a-form-item>

          <a-form-item label="昵称" name="nickname" required>
            <a-input v-model:value="profileForm.nickname" placeholder="显示在顶栏与用户列表里" />
          </a-form-item>

          <a-form-item label="邮箱" name="email">
            <a-input v-model:value="profileForm.email" placeholder="留空表示不绑定邮箱" allow-clear />
            <div class="hint">注册验证码发到这个地址，同一个邮箱不能被两个账号占用。</div>
          </a-form-item>

          <a-form-item class="submit">
            <a-button type="primary" :loading="savingProfile" @click="handleSaveProfile">保存</a-button>
          </a-form-item>
        </a-form>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <div class="block-title">
          <h2>修改密码</h2>
          <p class="block-desc">要先填对原密码；改完当前登录不会掉线</p>
        </div>
      </div>

      <div class="panel">
        <a-form ref="passwordFormRef" :model="passwordForm" :rules="passwordRules" layout="vertical" class="form">
          <a-form-item label="原密码" name="oldPassword" required>
            <a-input-password v-model:value="passwordForm.oldPassword" autocomplete="current-password" />
          </a-form-item>

          <a-form-item label="新密码" name="newPassword" required>
            <a-input-password v-model:value="passwordForm.newPassword" autocomplete="new-password" />
          </a-form-item>

          <a-form-item label="确认新密码" name="confirmPassword" required>
            <a-input-password v-model:value="passwordForm.confirmPassword" autocomplete="new-password" />
          </a-form-item>

          <a-form-item class="submit">
            <a-button type="primary" :loading="savingPassword" @click="handleSavePassword">修改密码</a-button>
          </a-form-item>
        </a-form>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <div class="block-title">
          <h2>账号</h2>
          <p class="block-desc">这几项只能由管理员改，改不动是正常的</p>
        </div>
      </div>

      <div class="fields">
        <div class="field">
          <span class="field-key">用户 ID</span>
          <span class="field-value mono">{{ session.user?.id ?? '—' }}</span>
        </div>
        <div class="field">
          <span class="field-key">角色</span>
          <span class="field-value">
            {{ roleLabel }}
            <!-- role 是 user 但实际有管理员权限，说明来自 STORE_ADMIN_USER_IDS，标出来免得看着像 bug。 -->
            <a-tag v-if="session.user?.isAdmin && session.user.role === 'user'" color="red" class="tag">带外管理员</a-tag>
          </span>
        </div>
        <div class="field">
          <span class="field-key">注册时间</span>
          <span class="field-value">{{ formatTime(session.user?.createdAt) }}</span>
        </div>
        <div class="field">
          <span class="field-key">最后登录</span>
          <span class="field-value">{{ formatTime(session.user?.lastLoginTime) }}</span>
        </div>
      </div>
    </section>
  </a-spin>
</template>

<style scoped>
.alert {
  margin-bottom: 12px;
}

.block {
  margin-bottom: 22px;
}

.block:last-child {
  margin-bottom: 0;
}

.block-head {
  margin-bottom: 10px;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
}

.block-desc {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-dim);
}

.panel {
  padding: 16px 18px;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.avatar-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding-bottom: 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border);
}

.avatar-side {
  min-width: 0;
}

/*
 * 表单不铺满整行：输入框拉到 1440px 宽既难看也难填，
 * 420px 与系统设置页的 .control 同宽，两页并排看时对得上。
 */
.form {
  max-width: 420px;
}

.submit {
  margin-bottom: 0;
}

.hint {
  margin: 4px 0 0;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.5;
}

/* 只读事实用分隔线列表，与系统设置页的「运行与安全」一致，不再套一层卡片。 */
.fields {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

.field {
  display: flex;
  gap: 12px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}

.field:last-child {
  border-bottom: none;
}

.field-key {
  flex-shrink: 0;
  width: 88px;
  color: var(--text-faint);
}

.field-value {
  min-width: 0;
  color: var(--text-dim);
  overflow-wrap: anywhere;
}

.tag {
  margin-left: 6px;
  margin-inline-end: 0;
}

@media (max-width: 767.98px) {
  .panel {
    padding: 14px;
  }

  .form {
    max-width: none;
  }

  /* 64px 头像 + 按钮 + 说明在 390px 上横排会把说明压成每行三四个字。 */
  .avatar-row {
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
  }
}
</style>
