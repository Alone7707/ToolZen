<script setup lang="ts">
import { message } from 'ant-design-vue'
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
const submitting = ref(false)
// 提交中标记。

/** 登录后台并跳转到当前角色有权访问的页面。 */
async function handleSubmit(): Promise<void> {
  if (submitting.value) return
  if (!username.value.trim() || !password.value) {
    message.warning('请输入用户名与密码')
    return
  }

  submitting.value = true
  try {
    const profile = await login(username.value.trim(), password.value)
    // 登录成功后的后台身份。
    const redirect = String(route.query.redirect || '')
    // 登录前想去的页面。
    await router.replace(redirect || { name: profile.role === 'developer' ? 'DeveloperPlugins' : 'Dashboard' })
  } catch (caught) {
    message.error(caught instanceof Error ? caught.message : '登录失败')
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

@media (max-width: 767.98px) {
  .login {
    padding: 16px;
  }
}
</style>
