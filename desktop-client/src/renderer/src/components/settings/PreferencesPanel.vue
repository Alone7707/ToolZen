<script setup lang="ts">
import { ref } from 'vue'
import {
  Keyboard,
  Power,
  Link2,
  Cloud,
  Save,
  RefreshCw,
  Download,
  Upload,
  CircleAlert,
  Settings2,
  HardDrive,
  RotateCcw,
  TriangleAlert
} from 'lucide-vue-next'

defineProps<{
  settings: Settings
  isRecordingShortcut: boolean
  shortcutLabel: string
  /** 本机平台默认的标题栏风格，用来在选项上标注哪个是当前系统的风格。 */
  defaultTitleBarStyle: 'mac' | 'win'
  updateAvailable: boolean
  /** 当前版本已低于服务端最低支持线：此时不是「可以升」，而是「必须升」。 */
  updateRequired: boolean
  /** 必须升级的原因（服务端给的说明）。 */
  updateRequiredReason: string
  updateBusy: boolean
  updateProgress: number
  isWebDavBusy: boolean
  webDavBackups: WebDavBackupFile[]
  selectedWebDavBackupPath: string
}>()

const emit = defineEmits<{
  'update:selectedWebDavBackupPath': [value: string]
  'start-shortcut-recording': []
  'save-settings': []
  'test-webdav': []
  'backup-webdav': []
  'refresh-webdav': []
  'restore-webdav': []
  'export-data': []
  'import-data': []
  'check-update': []
  'preview-opacity': [value: number]
  'end-opacity-preview': []
  'apply-opacity': []
  'reset-preferences': []
}>()

const showOpacityTip = ref(false)
// 透明度应用提示是否显示。

/**
 * 规范化透明度百分比。
 */
function normalizeOpacity(value: number): number {
  return Math.min(100, Math.max(30, Math.round(Number(value) || 96)))
}

/**
 * 拖动时更新草稿值并预览窗口透明度。
 */
function handleOpacityInput(event: Event): void {
  const target = event.target as HTMLInputElement
  emit('preview-opacity', normalizeOpacity(Number(target.value)))
}

/**
 * 松开滑块：显示应用提示，让用户决定是否持久化。
 */
function handleOpacityPreviewEnd(): void {
  showOpacityTip.value = true
}

/**
 * 应用透明度：持久化当前透明度值。
 */
function applyOpacity(): void {
  showOpacityTip.value = false
  emit('apply-opacity')
}

/**
 * 取消透明度：恢复窗口到已保存值，关闭提示。
 */
function cancelOpacity(): void {
  showOpacityTip.value = false
  emit('end-opacity-preview')
}
</script>

<template>
  <section class="settings-view settings-preferences-view">
    <header class="settings-view-header">
      <h2>设置</h2>
      <p>调整启动、主题和同步选项</p>
    </header>

    <div class="settings-content-scroll">
      <!--
        必须升级：说清楚「为什么」和「不升会怎样」，而不是只亮个红点。
        放在滚动区最顶部而不是「应用更新」那一行旁边：侧栏红点会把用户带到这一页，
        但提示条原先落在页面 1600px 开外，点进来还得自己翻很久才看到原因——那等于没提示。
        刻意不做成不可关闭的弹窗：强更会得罪人，且旧版本仍能用，只是生态里的新插件用不了。
      -->
      <div v-if="updateRequired" class="settings-update-required">
        <TriangleAlert :size="16" />
        <div class="settings-update-required-body">
          <strong>当前客户端需要升级</strong>
          <p>{{ updateRequiredReason || '当前版本已低于最低支持版本，部分插件将无法使用。' }}</p>
          <p class="settings-update-required-hint">旧版本仍可正常使用，升级后即可安装与打开新插件。</p>
        </div>
      </div>

      <section class="settings-card settings-section">
        <h2 class="settings-card-title">
          <Keyboard :size="16" :stroke-width="1.75" /><span>启动器</span>
          <button
            type="button"
            class="settings-reset-button"
            title="恢复默认设置"
            @click="emit('reset-preferences')"
          >
            <RotateCcw :size="15" /><span>恢复默认</span>
          </button>
        </h2>

        <div class="settings-row">
          <span class="settings-row-label">全局唤起快捷键</span>
          <button
            type="button"
            class="settings-shortcut-chip"
            :class="{ recording: isRecordingShortcut }"
            @click="emit('start-shortcut-recording')"
          >
            <Keyboard :size="15" />
            <kbd v-if="!isRecordingShortcut">{{ shortcutLabel }}</kbd>
            <span v-else>请按下组合键…</span>
          </button>
        </div>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row">
          <span class="settings-row-label">启动项排列</span>
          <select v-model="settings.launcherLayout" class="settings-inline-select" data-testid="launcher-layout-select">
            <option value="grid">图标网格</option>
            <option value="list">列表</option>
          </select>
        </label>

      </section>

      <section class="settings-card settings-section">
        <h2 class="settings-card-title">
          <Settings2 :size="16" :stroke-width="1.75" /><span>外观与窗口</span>
        </h2>
        <label class="settings-row">
          <span class="settings-row-label">主题模式</span>
          <select v-model="settings.theme" class="settings-inline-select">
            <option value="light">浅色</option>
            <option value="dark">深色</option>
            <option value="system">跟随系统</option>
          </select>
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <!-- 只影响插件独立窗口与开发者专区窗口的自绘标题栏；主窗体没有这套标题栏。 -->
        <label class="settings-row">
          <span class="settings-row-label">窗口标题栏</span>
          <select v-model="settings.titleBarStyle" class="settings-inline-select" data-testid="titlebar-style-select">
            <option value="mac">mac 风格{{ defaultTitleBarStyle === 'mac' ? '（当前系统）' : '' }}</option>
            <option value="win">win 风格{{ defaultTitleBarStyle === 'win' ? '（当前系统）' : '' }}</option>
          </select>
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <div class="settings-row settings-opacity-row">
          <span class="settings-row-label">窗口透明度</span>
          <!-- 滑块、数值与提示气泡位于同一个右侧控件区域。 -->
          <div class="settings-opacity-control settings-opacity-inline">
            <input
              v-model.number="settings.opacity"
              class="settings-opacity-range"
              type="range"
              min="30"
              max="100"
              step="1"
              @input="handleOpacityInput"
              @change="handleOpacityPreviewEnd"
              @pointerup="handleOpacityPreviewEnd"
              @keyup="handleOpacityPreviewEnd"
            />
            <em class="settings-opacity-badge">{{ normalizeOpacity(settings.opacity) }}%</em>
            <div v-if="showOpacityTip" class="settings-opacity-tip" role="dialog">
              <span class="settings-opacity-tip-text">
                是否应用 {{ normalizeOpacity(settings.opacity) }}% 的窗口透明度？
              </span>
              <div class="settings-opacity-tip-actions">
                <button type="button" class="settings-opacity-tip-cancel" @click="cancelOpacity">取消</button>
                <button type="button" class="settings-opacity-tip-confirm" @click="applyOpacity">应用</button>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row" title="窗口隐藏超过该秒数后，下次唤出时恢复初始搜索状态；0 表示隐藏后立即重置">
          <span class="settings-row-label">隐藏后重置（秒）</span>
          <input
            v-model.number="settings.sessionResetSeconds"
            class="settings-inline-number"
            type="number"
            min="0"
            max="3600"
            step="1"
          />
        </label>

      </section>

      <section class="settings-card settings-section">
        <h2 class="settings-card-title">
          <Power :size="16" :stroke-width="1.75" /><span>系统与桌面</span>
        </h2>
        <label class="settings-row settings-toggle-row" title="开启后写入系统启动项，下次开机自动运行 ToolZen（打包版最可靠）">
          <span class="settings-row-label">开机自启</span>
          <input v-model="settings.autoLaunch" type="checkbox" />
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row settings-toggle-row">
          <span class="settings-row-label">自动检查更新</span>
          <input v-model="settings.autoUpdate" type="checkbox" />
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row settings-toggle-row" title="桌面上常驻一颗圆形悬浮球：单击呼出主窗体，右键有显示主窗体、设置、隐藏悬浮球、重新启动、退出">
          <span class="settings-row-label">显示悬浮球</span>
          <input v-model="settings.floatBallEnabled" type="checkbox" />
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row settings-toggle-row" title="下次启动 ToolZen 时是否自动打开悬浮球。关掉之后，启动时不显示悬浮球，需要时再从托盘图标右键打开">
          <span class="settings-row-label">启动时打开悬浮球</span>
          <input v-model="settings.floatBallAutoStart" type="checkbox" />
        </label>
      </section>

      <section class="settings-card settings-section settings-webdav-card">
        <h2 class="settings-card-title">
          <Cloud :size="18" /><span>WebDAV 备份</span>
        </h2>
        <p class="settings-card-desc">配置 WebDAV 服务器以备份和同步您的数据。</p>

        <label class="settings-row settings-field-row">
          <span class="settings-row-label">服务器地址 URL</span>
          <div class="settings-row-control settings-input-with-icon">
            <Link2 :size="16" class="settings-input-icon" />
            <input
              v-model="settings.webdavUrl"
              data-testid="webdav-url"
              placeholder="https://dav.example.com/remote.php/dav/files/user"
            />
          </div>
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row settings-field-row">
          <span class="settings-row-label">用户名</span>
          <input v-model="settings.webdavUsername" class="settings-row-control" autocomplete="username" />
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row settings-field-row">
          <span class="settings-row-label">密码</span>
          <input v-model="settings.webdavPassword" class="settings-row-control" type="password" autocomplete="current-password" />
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row settings-field-row">
          <span class="settings-row-label">远程目录</span>
          <input
            v-model="settings.webdavRemotePath"
            class="settings-row-control"
            data-testid="webdav-remote-path"
            placeholder="/ToolZen/backups"
          />
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <div class="settings-row settings-action-row">
          <span class="settings-row-label">连接状态</span>
          <button type="button" data-testid="webdav-test" :disabled="isWebDavBusy" @click="emit('test-webdav')">
            <RefreshCw :size="15" /><span>测试连接</span>
          </button>
        </div>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <div class="settings-row settings-action-row">
          <span class="settings-row-label">云端备份</span>
          <button type="button" data-testid="webdav-backup" :disabled="isWebDavBusy" @click="emit('backup-webdav')">
            <Cloud :size="15" /><span>{{ isWebDavBusy ? '处理中...' : '立即备份' }}</span>
          </button>
        </div>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <label class="settings-row settings-field-row">
          <span class="settings-row-label">ZIP 备份</span>
          <select
            class="settings-row-control"
            :value="selectedWebDavBackupPath"
            data-testid="webdav-backup-select"
            :disabled="isWebDavBusy || webDavBackups.length === 0"
            @change="emit('update:selectedWebDavBackupPath', ($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ webDavBackups.length === 0 ? '暂无远程备份' : '请选择备份' }}</option>
            <option v-for="backup in webDavBackups" :key="backup.remotePath" :value="backup.remotePath">
              {{ backup.fileName }}
            </option>
          </select>
        </label>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <div class="settings-row settings-action-row">
          <span class="settings-row-label">备份列表</span>
          <button type="button" data-testid="webdav-refresh" :disabled="isWebDavBusy" @click="emit('refresh-webdav')">
            刷新备份
          </button>
        </div>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <div class="settings-row settings-action-row">
          <span class="settings-row-label">恢复数据</span>
          <button
            type="button"
            data-testid="webdav-restore"
            :disabled="isWebDavBusy || !selectedWebDavBackupPath"
            @click="emit('restore-webdav')"
          >
            还原所选 ZIP
          </button>
        </div>
      </section>

      <section class="settings-card settings-section">
        <h2 class="settings-card-title">
          <HardDrive :size="18" /><span>本地数据</span>
        </h2>
        <div class="settings-row settings-action-row">
          <span class="settings-row-label">导出数据</span>
          <button type="button" @click="emit('export-data')">
            <Upload :size="15" /><span>导出本地数据</span>
          </button>
        </div>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <div class="settings-row settings-action-row">
          <span class="settings-row-label">导入数据</span>
          <button type="button" @click="emit('import-data')">
            <Download :size="15" /><span>导入本地数据</span>
          </button>
        </div>

        <div class="settings-row-divider" aria-hidden="true"></div>

        <div class="settings-row settings-action-row">
          <span class="settings-row-label">应用更新</span>
          <button
            type="button"
            class="settings-update-check"
            :disabled="updateBusy"
            @click="emit('check-update')"
          >
            <RefreshCw :size="15" :class="{ 'action-spinner': updateBusy }" />
            <span>{{ updateBusy ? (updateProgress > 0 ? `下载 ${updateProgress}%` : '处理中...') : '检查更新' }}</span>
            <i v-if="updateAvailable || updateRequired" class="application-update-dot" aria-label="有新版本"></i>
          </button>
        </div>
      </section>

      <section class="settings-card settings-danger-card">
        <div class="settings-danger-icon" aria-hidden="true">
          <CircleAlert :size="20" />
        </div>
        <div class="settings-danger-body">
          <h4>保存提示</h4>
          <p>修改偏好与 WebDAV 配置后，请点击底部「保存设置」写入本地并生效。</p>
        </div>
      </section>
    </div>

    <footer class="settings-content-footer">
      <button type="button" class="settings-save-primary" @click="emit('save-settings')">
        <Save :size="15" /><span>保存设置</span>
      </button>
    </footer>
  </section>
</template>
