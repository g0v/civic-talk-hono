<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ readonly snapshot: string }>()

/**
 * 這裡刻意使用「內容快照」，而不是回查並複製完整的 ct_* 業務資料：
 * AI 複核與申訴需要看到模型判定當下實際收到的投稿欄位，不能讓內容後續被編輯、
 * 解除隱藏或刪除後改變審核依據。快照也讓 issue／material／opinion／briefing
 * 共用同一種稽核格式，且不額外複製作者資料、同意紀錄與狀態等非審查必要資訊。
 * AI 審查快照是 JSON；舊資料或帳號停權申訴則不保證是 JSON。
 */
function parseSnapshot(snapshotJSON: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(snapshotJSON) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function snapshotSummary(snapshotJSON: string): string {
  const summary = parseSnapshot(snapshotJSON)?.summary
  return typeof summary === 'string' && summary.trim() ? summary : snapshotJSON
}

const summary = computed(() => snapshotSummary(props.snapshot))
</script>

<template>
  <pre class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-2 text-xs">{{ summary }}</pre>
</template>
