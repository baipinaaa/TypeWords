<script setup lang="ts">
import { watch } from 'vue'
import { BaseButton, Dialog } from '@/base'
import { useExport } from '@/core/hooks/export'

const model = defineModel()

const { loading: backupLoading, exportData } = useExport()

let backupTriggered = $ref(false)

watch(model, visible => {
  if (!visible) backupTriggered = false
})

async function onBackup() {
  backupTriggered = true
  await exportData('已自动备份数据', 'TypeWords数据备份.zip')
}
</script>

<template>
  <Dialog v-model="model" title="数据备份">
    <div class="flex flex-col gap-3 p-4 w-100">
      <div>
        进行下一步操作前，建议先备份数据：可点<span class="text-red font-bold"> 数据备份 </span
        >导出 zip 文件，或直接复制程序目录下的 <span class="font-bold">app-data</span> 文件夹整体备份
      </div>

      <div class="flex justify-end mt-4">
        <BaseButton size="large" :loading="backupLoading" @click="onBackup">数据备份</BaseButton>
        <slot :disabled="!backupTriggered"></slot>
      </div>
    </div>
  </Dialog>
</template>
