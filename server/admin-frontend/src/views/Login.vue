<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { login } from '../session'

const route = useRoute()
// 当前路由。
const router = useRouter()
// 路由实例。

const username = ref('')
// 用户名输入。
const password = ref('')
// 密码输入。
const error = ref('')
// 错误提示。
const submitting = ref(false)
// 提交中标记。

/**
 * 登录提交。
 *
 * 不在前端拦截「非管理员」：能不能进后台由服务端每个接口自己判定，
 * 这里放进去，各页面拿到 403 会显示明确的权限提示，比登录时含糊报错好定位。
 */
async function handleSubmit(): Promise<void> {
  if (submitting.value) return
  error.value = ''
  if (!username.value.trim() || !password.value) {
    error.value = '请输入用户名与密码'
    return
  }

  submitting.value = true
  try {
    await login(username.value.trim(), password.value)
    const redirect = String(route.query.redirect || '')
    // 登录前想去的页面。
    await router.replace(redirect || { name: 'Dashboard' })
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '登录失败'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="login">
    <a-card class="card" :bordered="true">
      <div class="head">
        <span class="mark">A</span>
        <h1>AToolBox 后台管理</h1>
        <p class="muted">用管理员账号登录</p>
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

        <a-alert v-if="error" type="error" :message="error" show-icon class="alert" />

        <a-button type="primary" size="large" block :loading="submitting" @click="handleSubmit">
          {{ submitting ? '登录中…' : '登录' }}
        </a-button>
      </a-form>
    </a-card>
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

.alert {
  margin-bottom: 14px;
}

@media (max-width: 767.98px) {
  .login {
    padding: 16px;
  }
}
</style>
