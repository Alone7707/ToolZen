<script setup lang="ts">
import { Keyboard } from 'lucide-vue-next'

defineProps<{
  settings: Settings
  isRecordingShortcut: boolean
  shortcutLabel: string
  updateMessage: string
  webDavMessage: string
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
  /** 拖动中预览窗口透明度（不落盘）。 */
  'preview-opacity': [value: number]
  /** 松开滑块后结束预览，恢复为已保存透明度。 */
  'end-opacity-preview': []
}>()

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
  // 滑块元素。
  const nextValue = normalizeOpacity(Number(target.value))
  // 规范化后的透明度。
  emit('preview-opacity', nextValue)
}

/**
 * 松开滑块：结束预览，窗口回到上次保存值；表单草稿仍保留当前滑块值。
 */
function handleOpacityPreviewEnd(): void {
  emit('end-opacity-preview')
}
</script>

<template>
  <section class="settings-view settings-preferences-view">
    <header class="settings-view-header">
      <h2>设置</h2>
      <p>调整启动、主题、记录和同步选项</p>
    </header>
    <div class="settings-content-scroll">
      <section class="settings-section">
        <h2>偏好设置</h2>
        <div class="settings-control-group settings-input-group">
          <div class="settings-grid">
            <label class="shortcut-setting settings-grid-wide">快捷键
              <div class="shortcut-recorder" :class="{ recording: isRecordingShortcut }">
                <input
                  :value="isRecordingShortcut ? '请按下组合键...' : shortcutLabel"
                  readonly
                  @click="emit('start-shortcut-recording')"
                  @focus="emit('start-shortcut-recording')"
                />
                <button type="button" @click="emit('start-shortcut-recording')">
                  <Keyboard :size="16" /><span>{{ isRecordingShortcut ? '录制中' : '录制' }}</span>
                </button>
              </div>
            </label>
            <label>主题
              <select v-model="settings.theme">
                <option value="dark">深色</option>
                <option value="light">浅色</option>
                <option value="system">跟随系统</option>
              </select>
            </label>
            <label title="窗口隐藏超过该秒数后，下次唤出时恢复初始搜索状态；0 表示隐藏后立即重置">
              隐藏重置(秒)
              <input v-model.number="settings.sessionResetSeconds" type="number" min="0" max="3600" step="1" />
            </label>
            <label class="settings-grid-wide settings-opacity-field" title="拖动可预览，松开后恢复；点击保存后正式生效">
              <span class="settings-opacity-label">
                <span>透明度</span>
                <em>{{ normalizeOpacity(settings.opacity) }}%</em>
              </span>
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
            </label>
          </div>
        </div>
        <div class="settings-control-group settings-toggle-group">
          <div class="settings-grid">
            <label class="toggle-setting"><span>搜索历史</span><input v-model="settings.searchHistoryEnabled" type="checkbox" /></label>
            <label class="toggle-setting" title="开启后写入系统启动项，下次开机自动运行 AToolBox（打包版最可靠）">
              <span>开机自启</span><input v-model="settings.autoLaunch" type="checkbox" />
            </label>
            <label class="toggle-setting"><span>自动更新</span><input v-model="settings.autoUpdate" type="checkbox" /></label>
          </div>
        </div>
      </section>

      <section class="settings-section">
        <h2>WebDAV 备份</h2>
        <div class="settings-grid">
          <label class="settings-grid-wide">WebDAV 地址
            <input v-model="settings.webdavUrl" data-testid="webdav-url" placeholder="https://dav.example.com/remote.php/dav/files/user" />
          </label>
          <label>用户名<input v-model="settings.webdavUsername" autocomplete="username" /></label>
          <label>密码<input v-model="settings.webdavPassword" type="password" autocomplete="current-password" /></label>
          <label class="settings-grid-wide">远程目录
            <input v-model="settings.webdavRemotePath" data-testid="webdav-remote-path" placeholder="/AToolBox/backups" />
          </label>
        </div>
        <div class="settings-inline-actions">
          <button type="button" data-testid="webdav-test" :disabled="isWebDavBusy" @click="emit('test-webdav')">测试连接</button>
          <button type="button" data-testid="webdav-backup" :disabled="isWebDavBusy" @click="emit('backup-webdav')">
            {{ isWebDavBusy ? '处理中...' : '立即备份' }}
          </button>
        </div>
        <div class="settings-grid">
          <label class="settings-grid-wide">ZIP 备份
            <select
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
        </div>
        <div class="settings-inline-actions secondary-actions">
          <button type="button" data-testid="webdav-refresh" :disabled="isWebDavBusy" @click="emit('refresh-webdav')">刷新备份</button>
          <button type="button" data-testid="webdav-restore" :disabled="isWebDavBusy || !selectedWebDavBackupPath" @click="emit('restore-webdav')">
            还原所选 ZIP
          </button>
        </div>
        <p v-if="webDavMessage">{{ webDavMessage }}</p>
      </section>

      <section class="settings-section">
        <h2>本地数据</h2>
        <div class="settings-inline-actions secondary-actions">
          <button type="button" @click="emit('export-data')">导出本地数据</button>
          <button type="button" @click="emit('import-data')">导入本地数据</button>
          <button type="button" @click="emit('check-update')">检查更新</button>
        </div>
        <p v-if="updateMessage">{{ updateMessage }}</p>
      </section>
    </div>
    <footer class="settings-content-footer">
      <button type="button" @click="emit('save-settings')">保存设置</button>
    </footer>
  </section>
</template>
