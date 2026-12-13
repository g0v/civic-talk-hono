<script setup lang="ts">
import { useI18n } from '../../l10n'
import { sourceMetadata } from '../../source'

defineProps<{ target?: '_top' }>()

const { t } = useI18n()
</script>

<template>
  <a v-if="sourceMetadata.sourceUrl" :href="sourceMetadata.sourceUrl" :target="target" rel="noopener noreferrer">{{ t('footer_source') }}</a>
  <span v-else class="text-muted">{{ t('footer_source_unavailable') }}</span>
  <a :href="sourceMetadata.licenseUrl ?? 'https://www.gnu.org/licenses/agpl-3.0.html'" :target="target ?? '_blank'" rel="noopener noreferrer">
    {{ t('footer_license') }}
  </a>
  <a href="/licenses/client.txt" :target="target" :rel="target ? 'noopener noreferrer' : undefined">{{ t('footer_client_licenses') }}</a>
  <a href="/licenses/worker.txt" :target="target" :rel="target ? 'noopener noreferrer' : undefined">{{ t('footer_worker_licenses') }}</a>
</template>
