<script setup lang="ts">
import { APP_NAME } from '@/core/config/env.ts'
</script>

<template>
  <h1>{{ APP_NAME }}</h1>
  <div class="w-120">
    <p class="text-xl">
      {{ $t('about_thanks') }}
    </p>
    <div class="flex flex-col gap-2 mt-20">
      <div class="">常见问题： <RouterLink to="/help">常见问题解答</RouterLink></div>
      <div class="color-gray">桌面版为离线版本，不提供在线反馈与交流渠道。</div>
    </div>
  </div>
</template>

<style scoped lang="scss"></style>
