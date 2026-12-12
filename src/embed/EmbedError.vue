<script setup lang="ts">
import { useI18n } from '../l10n'
import GeneralSourceLicenseLinks from '../components/GeneralSourceLicenseLinks.vue'

defineProps<{ status: 400 | 404 | 405 | 503 }>()
const { t } = useI18n()
</script>

<template>
  <main class="issue-embed page-container py-6">
    <h1 class="font-serif text-2xl font-bold">Civic Talk · {{ status }}</h1>
    <p class="mt-2">{{ status === 404 ? t('nf_title') : t('vol_toast_load_fail') }}</p>
    <a href="/" target="_top" rel="noopener noreferrer" class="btn btn-secondary mt-4">{{ t('nf_home_btn') }}</a>
  </main>
  <footer class="issue-embed page-container flex flex-wrap gap-4 py-4 text-sm">
    <GeneralSourceLicenseLinks target="_top" />
  </footer>
</template>
