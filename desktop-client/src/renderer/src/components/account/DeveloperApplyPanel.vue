<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { BadgeCheck, Clock, Loader2, RefreshCw, TriangleAlert, XCircle } from 'lucide-vue-next'

/**
 * 申请插件开发者。
 *
 * 一个面板覆盖三种状态：从未申请（填表）、审核中（只读等待）、已驳回（先看理由再改）。
 * 拆成三个组件的话，「驳回后重新申请」要在两个组件之间搬一遍表单状态，得不偿失。
 *
 * 布局走 .settings-card / .settings-field-block 这套（标签在上、控件在下），而不是
 * 账号资料那套 84px 标签列——后者是给单行短输入设计的，多行文本和胶囊按钮组塞进去
 * 会被压成一条，标签还会垂直居中在一块高文本框旁边。
 */

const props = defineProps<{
  /** 当前账号最近一次申请；从未申请过时为 null。 */
  application: DeveloperApplication | null
  /** 申请状态是否正在加载。 */
  isLoading: boolean
  /** 提交是否进行中。 */
  isSubmitting: boolean
  /** 页面级错误提示。 */
  error: string
}>()

const emit = defineEmits<{
  submit: [payload: DeveloperApplicationInput]
  refresh: []
}>()

const CONTACT_OPTIONS: { value: DeveloperContactType; label: string; placeholder: string }[] = [
  { value: 'qq', label: 'QQ', placeholder: '5-13 位 QQ 号' },
  { value: 'wechat', label: '微信', placeholder: '字母开头，6-20 位字母、数字、下划线或减号' },
  { value: 'phone', label: '手机号', placeholder: '11 位手机号' }
]

const MIN_PLAN_LENGTH = 10
// 与服务端同一口径：低于这个字数的说明审核方无从判断。
const MAX_PLAN_LENGTH = 2000
// 与服务端同一口径的最大长度。

const form = reactive<DeveloperApplicationInput>({ plan: '', contactType: 'qq', contact: '' })
// 申请表单。

/** 审核中：表单锁定，只能等结果。 */
const isPending = computed(() => props.application?.status === 'pending')

/** 已驳回：理由前置展示，表单预填上次内容，改完可以直接再交。 */
const isRejected = computed(() => props.application?.status === 'rejected')

const currentContact = computed(
  () => CONTACT_OPTIONS.find((option) => option.value === form.contactType) || CONTACT_OPTIONS[0]
)
// 当前选中的联系方式选项。

const planLength = computed(() => form.plan.trim().length)
// 已填写的插件说明字数。

/** 字数不足时的提示；够了返回空串。开始输入前不提示，空表单不该一上来就标红。 */
const planHint = computed(() => {
  if (!planLength.value || planLength.value >= MIN_PLAN_LENGTH) return ''
  return `还差 ${MIN_PLAN_LENGTH - planLength.value} 个字`
})

const canSubmit = computed(
  () => !isPending.value
    && !props.isSubmitting
    && planLength.value >= MIN_PLAN_LENGTH
    && planLength.value <= MAX_PLAN_LENGTH
    && Boolean(form.contact.trim())
)
// 是否满足提交条件。服务端还会再校验一遍格式，这里只挡明显填不全的情况。

/** 提交时间的可读形式。 */
const submittedAt = computed(() => {
  const createdAt = props.application?.createdAt
  // 申请提交时间。
  if (!createdAt) return ''
  const date = new Date(createdAt)
  // 解析后的时间。
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
})

/**
 * 被驳回时把上次填的内容回填。
 *
 * 驳回往往只是「说明太笼统」这类局部问题，让人从空白表单重写一遍纯属折腾。
 */
watch(
  () => props.application,
  (application) => {
    if (!application) return
    form.plan = application.plan
    form.contactType = application.contactType
    form.contact = application.contact
  },
  { immediate: true }
)

/** 提交申请。 */
function handleSubmit(): void {
  if (!canSubmit.value) return
  emit('submit', { plan: form.plan.trim(), contactType: form.contactType, contact: form.contact.trim() })
}
</script>

<template>
  <div class="developer-panel">
    <div v-if="isLoading && !application" class="developer-loading">
      <Loader2 :size="18" class="action-spinner" />
      <span>正在读取申请状态...</span>
    </div>

    <template v-else>
      <!-- 状态条只在有过申请时出现；首次申请的人不该先看到一块空状态。 -->
      <section v-if="isPending" class="settings-card developer-status developer-status-pending">
        <h2 class="settings-card-title">
          <Clock :size="18" /><span>申请审核中</span>
        </h2>
        <p class="settings-card-desc">
          <template v-if="submittedAt">已于 {{ submittedAt }} 提交。</template>
          管理员通过后，这一栏会变成开发者专区。
        </p>
        <div class="settings-inline-actions">
          <button type="button" :disabled="props.isLoading" @click="emit('refresh')">
            <RefreshCw :size="15" /><span>刷新状态</span>
          </button>
        </div>
      </section>

      <section v-else-if="isRejected" class="settings-card developer-status developer-status-rejected">
        <h2 class="settings-card-title">
          <XCircle :size="18" /><span>上次申请被驳回</span>
        </h2>
        <p class="developer-reject-note">{{ application?.reviewNote || '管理员未填写理由' }}</p>
        <p class="settings-card-desc">按上面的意见修改后，可以直接在下方重新提交。</p>
      </section>

      <section class="settings-card">
        <h2 class="settings-card-title">
          <BadgeCheck :size="18" /><span>{{ isRejected ? '重新填写申请' : '填写申请信息' }}</span>
        </h2>
        <p class="settings-card-desc">
          通过后即可登录插件开发者后台上传插件包、提交审核，并在这里加载本地插件目录进行调试。
        </p>

        <label class="settings-field-block developer-plan-field">
          <span class="developer-field-head">
            <span>打算开发什么插件</span>
            <span class="developer-counter" :class="{ 'developer-counter-warn': planHint }">
              <template v-if="planHint">{{ planHint }}</template>
              <template v-else>{{ planLength }} / {{ MAX_PLAN_LENGTH }}</template>
            </span>
          </span>
          <textarea
            v-model="form.plan"
            class="developer-textarea"
            :maxlength="MAX_PLAN_LENGTH"
            :disabled="isPending || props.isSubmitting"
            placeholder="介绍插件的功能、使用场景，以及你打算解决什么问题。写得具体一些，审核会更快。"
          ></textarea>
        </label>

        <div class="settings-field-block developer-contact-field">
          <span>联系方式</span>
          <div class="developer-contact-types" role="group" aria-label="联系方式类型">
            <button
              v-for="option in CONTACT_OPTIONS"
              :key="option.value"
              type="button"
              class="developer-contact-type"
              :class="{ active: form.contactType === option.value }"
              :disabled="isPending || props.isSubmitting"
              @click="form.contactType = option.value"
            >
              {{ option.label }}
            </button>
          </div>
          <input
            v-model="form.contact"
            :placeholder="currentContact.placeholder"
            :disabled="isPending || props.isSubmitting"
            maxlength="100"
            :aria-label="currentContact.label"
          />
        </div>

        <p v-if="props.error" class="developer-error">
          <TriangleAlert :size="14" />
          <span>{{ props.error }}</span>
        </p>

        <div class="developer-submit-row">
          <button type="button" class="account-save-button" :disabled="!canSubmit" @click="handleSubmit">
            <Loader2 v-if="props.isSubmitting" :size="14" class="action-spinner" />
            <span>{{ props.isSubmitting ? '提交中...' : (isPending ? '审核中' : '提交申请') }}</span>
          </button>
        </div>
      </section>
    </template>
  </div>
</template>
