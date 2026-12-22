// 桌面构建（tauri beforeBuildCommand = `pnpm desktop:prepare`）专用：
// `nuxt generate` 会把 public/ 全量拷进 dist/，其中包括 ~418MB 的 dicts 数据。
// 桌面端的词典/文章改由独立数据包提供（Tauri 自定义协议 dict:// 读取程序目录下的 resources/dicts），
// 因此这里把 dist/dicts 删掉，避免被打进程序主体；Web 版 `pnpm generate` 不受影响。
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const distDicts = resolve(process.cwd(), 'dist', 'dicts')

if (!existsSync(distDicts)) {
  console.log('[prune-dist-dicts] dist/dicts 不存在，跳过')
  process.exit(0)
}

rmSync(distDicts, { recursive: true, force: true })
console.log('[prune-dist-dicts] 已从 dist 移除 dicts 数据（桌面端改由独立数据包提供）')
