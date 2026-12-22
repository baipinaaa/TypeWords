<script setup lang="ts">
import { useSettingStore } from '@/core/stores/setting.ts'
import { useRouter } from 'vue-router'
import { IS_DEV } from '@/core/config/env'
import { isDesktop } from '@/core/utils/desktop'
import { withAppBaseURL } from '@/core/utils/base-url'

const settingStore = useSettingStore()
const router = useRouter()
const darkLogoSrc = withAppBaseURL('/imgs/logo/logo-text-black.png')
const lightLogoSrc = withAppBaseURL('/imgs/logo/logo-text-white.png')

function goHome() {
  // 桌面版纯离线：原实现用 location.href 跳官网（base64 混淆），会让 WebView 直接离站；
  // 改成站内回首页，避免用户点 logo 后看到网页版全量词典列表（误以为离线词典丢了）
  if (IS_DEV || isDesktop()) {
    router.push('/')
  } else {
    location.href = window.atob('aHR0cHM6Ly90eXBld29yZHMuY2M=')
  }
}
</script>

<template>
  <div class="center" @click="goHome">
    <img v-show="settingStore.theme === 'dark'" :src="lightLogoSrc" alt="" />
    <img v-show="settingStore.theme !== 'dark'" :src="darkLogoSrc" alt="" />
  </div>
</template>

<style scoped lang="scss">
img {
  cursor: pointer;
  height: 2rem;
}
</style>
