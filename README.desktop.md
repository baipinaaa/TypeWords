# TypeWords 桌面版（Tauri 2）

把 TypeWords 打包成 Windows 桌面程序：外壳用 Tauri 2（系统自带 WebView2，体积小），
前端仍是原来的 Nuxt 静态产物（SPA，`ssr: false`），数据继续存在 IndexedDB 里，
只是**数据目录改到程序旁边的 `app-data/`**，可以整体拷贝迁移。

> 本仓库未提交任何构建产物与二进制图标；Windows 安装包全部由 GitHub Actions 产出。

---

## 1. 目录结构

```
TypeWords/
├── app/                      # 原有前端（少量桌面适配）
│   ├── core/utils/desktop.ts          # isDesktop() / openExternal() / umami stub
│   ├── core/hooks/kokoro.ts           # 离线神经语音 Kokoro-82M（WAV blob 缓存/播放，命令 kokoro_speak）
│   ├── core/hooks/dictionary-api.ts   # 单词在线发音：freeDictionaryAPI → 有道 dictvoice 兜底
│   ├── core/hooks/desktop-tts.ts      # 桌面发音音色选择（Kokoro 英式 8 音色，存 localStorage）
│   ├── core/hooks/desktop-data.ts     # 备份文件校验 + 本地落库（无 Supabase）
│   ├── components/desktop/DesktopDataImportWizard.vue  # 首启数据导入向导
│   └── plugins/05.desktop.client.ts   # 桌面端插件：统计 stub、离线守卫、手动导入入口
├── scripts/prune-dist-dicts.mjs  # 桌面构建时从 dist/ 移除 dicts（避免 418MB 词典打进 exe）
├── public/dicts/              # 官方词典数据（194 本单词词典 + 4 本文章书，约 418MB，通过独立数据包发布）
├── src-tauri/                # Tauri 工程（Rust）
│   ├── Cargo.toml
│   ├── build.rs
│   ├── tauri.conf.json       # appDirectoriesOverride: "./app-data"
│   ├── capabilities/default.json
│   ├── icons/                # 空目录，图标在 CI 里用 pnpm tauri icon 生成
│   ├── resources/kokoro/     # sherpa-onnx 运行时 + Kokoro-82M 英式英语模型（CI 下载解包，不入库）
│   └── src/{main.rs,lib.rs}  # 托盘 + 全局快捷键 + kokoro_speak 命令 + dict 自定义协议（读 resources/dicts）
└── .github/workflows/
    ├── release.yml           # 打 tag 出 Windows 安装包
    └── ci.yml                # 前端静态产物 + Rust 编译检查
```

## 2. 怎么构建（推荐：GitHub Actions）

### 2.1 出安装包

1. 把仓库推到 GitHub（需包含 `src-tauri/` 与 `.github/workflows/`）。
2. 打一个 tag 并推送：

   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

3. `.github/workflows/release.yml` 会在 `windows-latest` 上：

   - `pnpm install --no-frozen-lockfile`
   - 用 tag 号覆盖 `src-tauri/tauri.conf.json` 的 `version`
   - 准备 sherpa-onnx 运行时与 Kokoro-82M 英式英语模型（只保留英式子集）
   - `pnpm desktop:icon`（从 `public/favicon.png` 生成 `src-tauri/icons/*`）
   - `pnpm desktop:build` → `tauri build --no-bundle`（其 beforeBuildCommand 为 `pnpm desktop:prepare`：`nuxt generate` 后删掉 `dist/dicts`）
   - 收集 `out/TypeWords/`（`TypeWords.exe` + `resources/kokoro` + `README.desktop.md`）
   - 打两个 7z（LZMA2 极限压缩）：程序主体 `TypeWords-<tag>-windows-x64-portable.7z` 与数据包 `TypeWords-<tag>-windows-x64-dicts.7z`
   - **直接发布到 GitHub Release**（`softprops/action-gh-release`），不上传 Actions artifact

4. 也可以在 Actions 页面手动 `Run workflow`（`workflow_dispatch`），填一个 tag 名（如 `v1.0.0-rc1`，
   不存在时会基于当前提交创建），同样直接发布为 Release 附件。

前两次跑会比较慢（Rust 依赖要编译 10~20 分钟），之后有 `swatinem/rust-cache` 缓存会快很多。

### 2.2 只做快速体检

`.github/workflows/ci.yml` 的 `web-build` job 只跑 `pnpm generate` 并校验 `dist/` 里的
`dicts/ list/ sound/ libs/ imgs/` 是否齐全；`rust-check` job 跑 `cargo check` + `cargo clippy`。
推 PR 或手动触发都会跑。

### 2.3 本地开发（可选，需要 Rust + pnpm）

```bash
pnpm install
pnpm desktop:dev     # 起 nuxt dev(5567) + tauri dev 窗口
pnpm desktop:build   # 本地出安装包（需要 NSIS，Tauri 会自动下载）
```

仅调试前端时不需要 Rust，直接 `pnpm dev` 即可（浏览器里 `isDesktop()` 返回 false，走原网页逻辑）。

## 3. 产物说明

| 文件 | 说明 |
| --- | --- |
| `TypeWords-<tag>-windows-x64-portable.7z` | 程序主体：`TypeWords.exe` + `resources/kokoro`（sherpa-onnx 运行时约 27MB + Kokoro-82M 模型约 370MB 原始）+ `README.desktop.md` |
| `TypeWords-<tag>-windows-x64-dicts.7z` | 词典/文章数据包：194 本单词词典 + 4 本文章书（解压后约 418MB），解压后得到 `resources/dicts/{en/word,en/article}/*.json` |

使用方式：两个包都解压到同一个**纯英文路径**（如 `D:\TypeWords`），数据包的 `resources/` 会与程序主体的 `resources/` 合并。
程序通过 Tauri 自定义协议 `dict://`（Windows 上即 `http://dict.localhost`）只读加载 `resources/dicts` 下的 JSON，
缺数据包时词典加载会提示「词典数据加载失败」而不是静默空白；列表文件（`/list/*.json`）与 CET4 都在数据包内，
程序主体的 exe 里只内嵌前端 SPA（`dist/`，已裁剪掉 `dicts/`）。

## 4. 数据目录（便携）

`src-tauri/tauri.conf.json` 里设置了：

```json
{ "app": { "appDirectoriesOverride": "./app-data" } }
```

效果：WebView2 的 User Data（含 IndexedDB）、缓存、日志都落在 **exe 同级的 `app-data/`**，
不再写入 `%LOCALAPPDATA%`。想清空数据就直接删这个目录（关掉程序后删）。

> 注意：`app-data/` 里的 `EBWebView/` 是 Chromium 缓存，体积会随使用增长（几十 MB 级），
> 迁移到 U 盘时建议先关程序再拷贝。

## 5. 从网页版迁移数据

桌面版首次启动会弹「导入网页版数据」向导（也可以从控制台 `__TYPEWORDS_OPEN_IMPORT__()` 手动打开）：

1. 网页版 → 设置 → 数据管理 → 导出数据，得到 `TypeWords-User-Data-*.zip`（或 `.json`）。
2. 桌面版向导里选中这个文件。
3. 向导会显示将导入的内容（词典数量、已缓存词条、文章书、练习进度、设置）并提示会覆盖当前数据。
4. 确认导入 → 写入本地 IndexedDB → 自动刷新。

zip 里若带 `mp3/` 目录（自定义文章音频），会一并导入。

之后在桌面版「设置 → 数据管理」里也可以继续用原来的导出/导入按钮做本地备份。

## 6. 桌面端的行为差异

| 项目 | 网页版 | 桌面版 |
| --- | --- | --- |
| 云同步（Supabase） | 设置页 Tab「数据同步」 | **入口与相关代码已删除** |
| 统计（umami） | 注入 `t.js` 上报 | **不注入**，`window.umami` 是 no-op stub |
| Service Worker | 注册 `/service-worker.js` | 不注册（自定义协议下也不支持） |
| 外链 / `window.open` | 新标签页 | **一律不打开**，只弹「桌面版为离线版本」提示 |
| 外链入口（侧边栏「反馈」「文档」、右键菜单「语法分析」「有道翻译」、社交渠道图标、浏览器插件排查、Supabase 文档链接） | 显示 | **代码层面已删除**，无渲染入口 |
| 第三方词典 iframe（有道/金山） | 内嵌 iframe 查词 | **不渲染**，未收录时提示离线不可查 |
| 远程字体（fonts.gstatic.com） | 加载 Garamond | 改为 `local()` 回退系统衬线字体，零请求 |
| 单词发音 | 有道 `dictvoice` 在线音频（美音/英音可选） | **在线词典音频**：先查 freeDictionaryAPI（`api.dictionaryapi.dev`）取词条音频，其音频地址目前 404，失败即改播有道 `dictvoice`（与原版同款音源）；在线音源都失败时回退 Kokoro 离线合成 |
| 桌面发音音色 | 无（网页版只有美音/英音） | **设置里可选 8 个 Kokoro 英式音色**（默认 bf_emma，选择存 localStorage）；该音色用于 Kokoro 合成（例句/文章朗读与单词断网兜底）；网页版的美音/英音选择器在桌面端隐藏 |
| 新手教程（Shepherd 引导 + 收藏引导弹窗） | 首次练习自动弹出 | **桌面端不加载**（`PracticeOnboardingHost` 不渲染） |
| 小程序推广 / IE 提示 | 显示 | 隐藏 |
| 百度网络翻译 | 按钮存在（但 appid/key 从未配置，实为不可用） | 按钮与引擎下拉**已摘除**，保留「拆分句子」与手动翻译 |
| 移动端离屏输入框 | 创建 | **不创建**（规避 WebView2 的 IME/TSF 冻结问题） |
| 关闭窗口 | — | 隐藏到托盘；托盘菜单「退出」才真正退出 |
| 全局快捷键 | — | `Ctrl + Alt + W` 显示/隐藏主窗口 |

发音分工：**例句/文章（句子文本）朗读**与**单词断网兜底**走本地 Kokoro 合成；**单词发音**优先播在线词典音频（freeDictionaryAPI → 有道 dictvoice）：
1. `dictionary-api.ts` 请求 `https://api.dictionaryapi.dev/api/v2/entries/en/<word>`，取 `phonetics[].audio`（英式优先）播放。
   实测该媒体地址（`api.dictionaryapi.dev/media/pronunciations/...`）目前一律 404，本会话内确认后直接改走有道。
2. 有道 `https://dict.youdao.com/dictvoice?audio=<word>&type=1|2`（与原版网页版一致）。
3. 在线音源都不可用（例如断网）时回退到 **Kokoro-82M**（`kokoro-multi-lang-v1_0` 英式英语音色，sherpa-onnx 运行时）—— `src-tauri/resources/kokoro`
4. 最后兜底为 WebView2 系统 `speechSynthesis`（英式 en-GB）

语速跟随设置里的「速度」滑块（Kokoro 映射到 sherpa-onnx 的 `--speed`，基准 165 wpm；在线音频用 `playbackRate` 变速）。

### 离线发音链路

```
app/core/hooks/sound.ts  useTTsPlayAudio()
   └─ playDesktopTtsChain()
        └─ kokoro.ts  playKokoro() ─→ invoke('kokoro_speak', { text, speed, sid })
             └─ src-tauri/src/lib.rs  kokoro_speak()          // spawn_blocking
                  └─ sherpa-onnx-offline-tts.exe --kokoro-model=model.onnx \
                       --kokoro-voices=voices.bin --kokoro-tokens=tokens.txt \
                       --kokoro-data-dir=espeak-ng-data --kokoro-lexicon=lexicon-gb-en.txt \
                       --num-threads=2 --sid=<20..27> --speed=<165/speed> --output-filename=<cache>.wav <text>
        └─ playWithSpeechSynthesis()                              // 最后兜底
   └─ 返回 WAV 字节（tauri::ipc::Response::new）→ Blob URL 缓存 → <audio> 播放
```

- WAV 落在 `app-data/caches/kokoro-wav/<hash>.wav`，同一段文本（同一音色/语速）第二次播放直接读缓存。
- 模型约 310MB，首次合成有数秒加载耗时；之后走缓存。合成失败会在本次会话内停止尝试并回退到 `speechSynthesis`，
  控制台打印 `[kokoro]`，`<app_cache_dir>/tts.log` 与 localStorage `typewords:tts-debug` 记录链路日志。
- 网页版完全不受影响：`isKokoroAvailable()` 在非 Tauri 环境恒为 `false`，走的还是原来的系统 TTS。

### 零联网保证（三道闸）

1. **CSP**（`src-tauri/tauri.conf.json` → `app.security.csp`）：`default-src 'self'` + `frame-src 'none'`，
   只放行单词发音所需的 `connect-src https://api.dictionaryapi.dev` 与 `media-src https://api.dictionaryapi.dev https://dict.youdao.com`，
   其余远程脚本/样式/图片/媒体/字体/连接一律被 WebView2 直接拒绝。
2. **运行时守卫**（`app/plugins/05.desktop.client.ts` 的 `installOfflineGuard`）：劫持
   `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource`，除 `api.dictionaryapi.dev` 外的外部地址一律阻断并 `console.warn`
   （便于定位漏网的调用点）。
3. **代码层短路**：不注入 `t.js`（51.LA）、不注册 Service Worker、查词接口直接返回空、
   例句/文章朗读走本地 Kokoro-82M、外链只提示。

验证方式：打开 DevTools（`Ctrl+Shift+I` 在打包版被禁用时，可用系统代理或抓包工具）确认
除 `http://tauri.localhost` 与单词发音的 `api.dictionaryapi.dev` / `dict.youdao.com` 外没有任何出站请求。

## 7. 手工验收清单

装完包后按这个顺序过一遍（脚本无法覆盖的部分）：

- [ ] 干净 Win10 1803+ / Win11 上安装后能启动主窗口
- [ ] 深链不 404：直接打开 `http://tauri.localhost/words`、`/practice-words/<id>`、`/setting`
- [ ] `app-data/EBWebView` 生成，`%LOCALAPPDATA%` 下没有新增 TypeWords 目录
- [ ] 关闭再启动，词典选择/学习进度/练习缓存都在
- [ ] 首启导入向导能用网页版导出的 zip 完整恢复数据
- [ ] 跟写/默写/听写/自测四种模式各跑一组，跟写每 7 词插入的默写组正常，结算后 `fsrsData` 落库
- [ ] 中文输入法在练习输入框里不卡死（重点回归项）
- [ ] 单词发音是英式神经语音（Kokoro-82M，可在设置里切换 8 个英式音色），例句朗读同样有声，断网仍可用；调节语速滑块后语速跟着变
- [ ] 只解压程序主体（不装 dicts 数据包）时：首页词典加载给出可读提示
- [ ] 两个包解压到同一目录后，`resources/dicts/en/word/CET4_T.json` 与 `GaoKao_3500.json` 存在，194 本词典都能打开
- [ ] `app-data/caches/kokoro-wav/` 下生成了 wav 缓存文件
- [ ] `goYoudao` 等外链点击后只弹「离线」提示，不打开浏览器、不留空白窗口
- [ ] 页面里看不到外链入口：侧边栏无「反馈」「文档」，文档页只说离线、练习右键菜单无「语法分析/有道翻译」、帮助页无问卷/群二维码、设置页无 Supabase
- [ ] 托盘「显示主窗口 / 退出」正常，`Ctrl+Alt+W` 能切出窗口
- [ ] 把 `TypeWords.exe` + `resources/` + `app-data/` 拷到另一台机器，数据随行

## 8. 已知问题

- **IME**：Tauri 在 Windows 上的中文输入依赖 WebView2 的 TSF 集成，历史上出现过「首次聚焦输入框卡死」
  （tauri#15436）。本项目已通过「不创建离屏 input」规避，但若仍有异常，先在设置里切换「输入模式」再试。
- **自定义协议 + Service Worker**：Tauri 自定义协议下 SW 不可用（tauri#12214），本项目不使用 SW，无影响。
- **图标**：仓库里没有提交二进制图标，`src-tauri/icons/` 为空时 `cargo check` 会失败，
  所以 CI 一定会先跑 `pnpm desktop:icon`。本地开发同理。
- **自动更新**：暂未接入（P2）。升级方式：下载新 exe 覆盖，保留 `app-data/`。
