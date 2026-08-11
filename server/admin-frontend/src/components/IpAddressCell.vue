<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  value?: string | string[] | null
}>()
// IP 原始值，兼容逗号分隔字符串与地址数组。

/**
 * 将 IPv4 映射地址转换为普通 IPv4，并移除 IPv6 地址外层方括号。
 */
function normalizeIpAddress(value: string): string {
  return value
    .trim()
    .replace(/^\[([^\]]+)]$/, '$1')
    .replace(/^::ffff:(?=\d{1,3}(?:\.\d{1,3}){3}$)/i, '')
}

/**
 * 判断地址是否为合法的点分十进制 IPv4。
 */
function isIpv4Address(value: string): boolean {
  const segments = value.split('.')
  // IPv4 的四个十进制段。
  return segments.length === 4 && segments.every((segment) => /^\d{1,3}$/.test(segment) && Number(segment) <= 255)
}

/**
 * 解析、规范化并去重 IP 地址，保持同类地址原有顺序且将 IPv4 排在前面。
 */
function parseIpAddresses(value?: string | string[] | null): string[] {
  const source = Array.isArray(value) ? value : String(value || '').split(',')
  // 原始地址片段。
  const normalized = source
    .flatMap((item) => String(item).split(','))
    .map(normalizeIpAddress)
    .filter(Boolean)
  // 清理映射前缀与空值后的地址。
  const unique = [...new Map(normalized.map((address) => [address.toLowerCase(), address])).values()]
  // 按忽略大小写的地址键去重后的列表。
  return unique.sort((left, right) => Number(isIpv4Address(right)) - Number(isIpv4Address(left)))
}

const addresses = computed(() => parseIpAddresses(props.value))
// 用于展示的规范化 IP 地址列表。
const primaryAddress = computed(() => addresses.value[0] || '—')
// 单元格优先展示的 IPv4 或首个可用地址。
</script>

<template>
  <span class="ip-address-cell">
    <a-tooltip v-if="addresses.length > 1" placement="topLeft">
      <template #title>
        <div class="ip-tooltip-list">
          <div v-for="address in addresses" :key="address" class="ip-tooltip-row">{{ address }}</div>
        </div>
      </template>
      <span class="ip-trigger" tabindex="0">
        <span class="ip-primary">{{ primaryAddress }}</span>
        <span class="ip-more">+{{ addresses.length - 1 }}</span>
      </span>
    </a-tooltip>
    <span v-else class="ip-primary">{{ primaryAddress }}</span>
  </span>
</template>

<style scoped>
.ip-address-cell,
.ip-trigger {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  min-width: 0;
}

.ip-trigger {
  gap: 5px;
  cursor: help;
  outline: none;
}

.ip-primary {
  min-width: 0;
  overflow: hidden;
  font-family: "Cascadia Mono", Consolas, monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ip-more {
  flex: 0 0 auto;
  min-width: 20px;
  padding: 1px 4px;
  color: var(--accent, #2f9bf5);
  font-size: 10px;
  line-height: 16px;
  text-align: center;
  background: color-mix(in srgb, var(--accent, #2f9bf5) 10%, transparent);
  border-radius: 4px;
}

.ip-trigger:focus-visible .ip-primary {
  text-decoration: underline;
  text-decoration-color: var(--accent, #2f9bf5);
}

.ip-tooltip-list {
  display: grid;
  gap: 4px;
}

.ip-tooltip-row {
  font-family: "Cascadia Mono", Consolas, monospace;
  line-height: 20px;
  white-space: nowrap;
}
</style>
