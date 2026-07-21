<script setup lang="ts">
import { FolderOpen, Pin, PinOff, Shield, Trash2 } from 'lucide-vue-next'
import type { LauncherContextItem } from '../../types/ui'

defineProps<{
  visible: boolean
  styleObject: Record<string, string>
  item: LauncherContextItem | null
  canDeleteRecent: boolean
  isPinned: boolean
  isApplication: boolean
}>()

const emit = defineEmits<{
  'delete-recent': []
  'toggle-pin': []
  'show-in-folder': []
  'open-as-admin': []
}>()
</script>

<template>
  <div
    v-if="visible && item"
    class="context-menu"
    :style="styleObject"
    @click.stop
    @contextmenu.prevent.stop
  >
    <button :disabled="!canDeleteRecent" @click="emit('delete-recent')">
      <Trash2 :size="18" /><span>从“使用记录”中删除</span>
    </button>
    <button @click="emit('toggle-pin')">
      <component :is="isPinned ? PinOff : Pin" :size="18" />
      <span>{{ isPinned ? '取消固定' : '固定到“搜索框”' }}</span>
    </button>
    <button :disabled="!isApplication" @click="emit('show-in-folder')">
      <FolderOpen :size="18" /><span>打开文件位置</span>
    </button>
    <button :disabled="!isApplication" @click="emit('open-as-admin')">
      <Shield :size="18" /><span>以管理员身份打开</span>
    </button>
  </div>
</template>
