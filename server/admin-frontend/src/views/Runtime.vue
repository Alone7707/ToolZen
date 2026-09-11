<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import PageHeader from '../components/PageHeader.vue'
import SectionBlock from '../components/SectionBlock.vue'
import { fetchDbHealth } from '../api'
import { useSettingEditor } from '../composables/useSettingEditor'
import { formatDuration, formatTime } from '../format'
import { session } from '../session'
import { isMobile } from '../stores/responsive'

/**
 * 运行状态：进程与数据库此刻的事实。
 *
 * 从「系统设置」的第三个页签提升成独立页面，整页只读。
 *
 * 只读的和可改的必须分开摆：这一页要么在进程启动时就绑定了（端口、Node 版本），
 * 要么是刻意留在环境变量里的信任根（JWT 密钥、创始账号播种）。把只读项摆在输入框旁边，
 * 人会反复去试——而它们无论怎么改都不会生效。改得动的那几项在「系统设置」「安全设置」等页面里。
 *
 * 不做自动轮询：后台不是监控面板，运行时长与内存想看新的点刷新即可。
 */

defineOptions({ name: 'Runtime' })

const editor = useSettingEditor()
// 整页数据都来自系统信息接口；这里只用它的 info，不涉及草稿与保存。
// 必须走 computed 而不是 `const info = editor.info`：后者在 setup 期取一次值就定死了，
// 那时接口还没回来，页面会永远停在空状态。
const info = computed(() => editor.info)

const health = ref<{ connected: boolean; driver: string | null; database: string | null; message: string } | null>(null)
// 数据库探活结果。与 info.database 分开：这一项是「此刻连不连得上」，点一次探一次。
const healthLoading = ref(false)
// 正在探活。

/** 描述列表的列数。手机端必须单列，两列在 390px 下每格只剩 90px 左右。 */
const columnCount = computed(() => (isMobile.value ? 1 : 2))

/** 探活按钮的尺寸。手机端不用 small：24px 高的按钮在触屏上按不准。 */
const actionSize = computed<'small' | 'middle'>(() => (isMobile.value ? 'middle' : 'small'))

/** 探一次数据库。失败本身就是答案，所以不往 error 里塞，结果直接显示在卡片上。 */
async function runHealthCheck(): Promise<void> {
  healthLoading.value = true
  try {
    health.value = await fetchDbHealth()
  } catch (caught) {
    // 只有 401 之类会走到这里，探活失败（503）在 fetchDbHealth 里已经收成了正常返回值。
    health.value = {
      connected: false,
      driver: null,
      database: null,
      message: caught instanceof Error ? caught.message : '探活失败'
    }
  } finally {
    healthLoading.value = false
  }
}

/** 页头那个「刷新」刷的是整页：进程快照与数据库探活都要跟着更新。 */
function refreshAll(): void {
  void editor.load()
  void runHealthCheck()
}

onMounted(refreshAll)
</script>

<template>
  <PageHeader title="运行状态" subtitle="进程与数据库此刻的事实，整页只读">
    <template #actions>
      <a-button :loading="editor.loading" @click="refreshAll">刷新</a-button>
    </template>
  </PageHeader>

  <a-result v-if="editor.forbidden" status="403" title="缺少系统查看权限">
    <template #subTitle>
      <p class="muted">
        当前账号（<span class="mono">{{ session.user?.username }}</span>）没有查看系统信息的权限。
      </p>
    </template>
  </a-result>

  <template v-else>
    <a-alert v-if="editor.error" type="error" :message="editor.error" show-icon closable class="alert" @close="editor.error = ''" />

    <a-spin :spinning="editor.loading">
      <template v-if="info">
        <!-- 数据库断了是整页最大的事实：下面所有计数都来自内存快照，不先说清会以为是真数据。 -->
        <a-alert
          v-if="!info.database.connected"
          type="warning"
          show-icon
          class="alert"
          message="数据库未连接"
          :description="info.database.pingError || '服务正在用内存快照运行，重启后新数据会丢失。'"
        />

        <SectionBlock title="运行时" description="进程启动时就绑定的事实，要改得动 .env 并重启">
          <a-descriptions bordered size="small" :column="columnCount">
            <a-descriptions-item label="运行环境">
              <a-tag :color="info.runtime.nodeEnv === 'production' ? 'blue' : 'orange'">
                {{ info.runtime.nodeEnv }}
              </a-tag>
              <span class="env">NODE_ENV</span>
            </a-descriptions-item>
            <a-descriptions-item label="监听端口">
              <span class="mono">{{ info.runtime.port }}</span>
              <span class="env">PORT</span>
            </a-descriptions-item>
            <a-descriptions-item label="Node 版本">
              <span class="mono">{{ info.runtime.nodeVersion }}</span>
            </a-descriptions-item>
            <a-descriptions-item label="系统平台">
              <span class="mono">{{ info.runtime.platform }}</span>
            </a-descriptions-item>
            <a-descriptions-item label="已运行">{{ formatDuration(info.runtime.uptimeSeconds) }}</a-descriptions-item>
            <a-descriptions-item label="启动于">{{ formatTime(info.runtime.startedAt) }}</a-descriptions-item>
            <a-descriptions-item label="常驻内存">{{ info.runtime.memoryMb }} MB</a-descriptions-item>
            <a-descriptions-item label="发信状态">
              <a-tag :color="info.email.configured ? 'green' : 'default'">
                {{ info.email.configured ? '可发信' : '不可发信' }}
              </a-tag>
              <!-- 这一项是「邮件设置」页里那三项 SMTP 的结果，不是另一处开关。 -->
              <span class="hint">SMTP 主机 / 账号 / 密码三项齐全才算可发信，在「邮件设置」页里改</span>
            </a-descriptions-item>
          </a-descriptions>
        </SectionBlock>

        <SectionBlock
          title="数据库"
          description="下面的连接状态来自页面加载时的那一次快照；「探活」是此刻现探的"
        >
          <template #actions>
            <a-button :size="actionSize" :loading="healthLoading" @click="runHealthCheck">探活</a-button>
          </template>

          <a-descriptions bordered size="small" :column="columnCount">
            <a-descriptions-item label="连接状态">
              <a-tag :color="info.database.connected ? 'green' : 'red'">
                {{ info.database.connected ? '已连接' : '未连接' }}
              </a-tag>
            </a-descriptions-item>
            <a-descriptions-item label="实时探活">
              <template v-if="health">
                <a-tag :color="health.connected ? 'green' : 'red'">
                  {{ health.connected ? '通' : '不通' }}
                </a-tag>
                <span v-if="health.driver" class="mono">{{ health.driver }}</span>
                <span v-if="health.message" class="hint">{{ health.message }}</span>
              </template>
              <span v-else class="muted">—</span>
            </a-descriptions-item>
            <a-descriptions-item label="存储位置">
              <span class="mono break">{{ info.database.target }}</span>
              <span class="env">DATA_DIR / DB_SQLITE_FILE</span>
            </a-descriptions-item>
            <a-descriptions-item label="用户数">{{ info.database.counts.users }}</a-descriptions-item>
            <a-descriptions-item label="插件数">{{ info.database.counts.plugins }}</a-descriptions-item>
            <a-descriptions-item label="日志条数" :span="columnCount">
              {{ info.database.counts.logsInSnapshot }}
              <!-- 这个数字来自内存快照，服务端只装最近 500 条。不写清楚会被当成全站总量，
                   看到「日志一直是 500」时反而以为是日志没在写。 -->
              <span class="hint">仅内存快照内的条数（最多 500），不是全库总量；完整日志见「审计日志」页</span>
            </a-descriptions-item>
          </a-descriptions>
        </SectionBlock>
      </template>

      <!-- 首次加载还没拿到数据时给 a-spin 一点高度，否则转圈会贴在页头上。 -->
      <div v-else class="placeholder"></div>
    </a-spin>
  </template>
</template>

<style scoped>
.alert {
  margin-bottom: 14px;
}

/**
 * 环境变量名与补充说明都独占一行：这两类是「怎么改」和「为什么要在意」的注解，
 * 跟在值后面同行会把描述格撑宽。手机端已经是单列，更不能横着排。
 */
.env,
.hint {
  display: block;
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
}

.env {
  color: var(--text-faint);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.hint {
  color: var(--text-dim);
}

/* 库路径是不含空格的长串，不断词会把描述表撑出横向滚动条。 */
.break {
  word-break: break-all;
}

.placeholder {
  height: 200px;
}

@media (max-width: 767.98px) {
  /* 单列下 antd 默认给标签格的宽度会被长标签顶开，值区反而不够用；固定一个窄标签列。 */
  :deep(.ant-descriptions-item-label) {
    width: 96px;
    padding: 8px 10px;
  }

  :deep(.ant-descriptions-item-content) {
    padding: 8px 10px;
  }
}
</style>
