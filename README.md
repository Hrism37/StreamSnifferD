# StreamSnifferD

类 1DM 的跨端 HLS 媒体嗅探与下载器：桌面端（Electron + React + TypeScript）与 Android 原生端（Kotlin + Jetpack Compose）共用同一套功能目标与本地测试站。

> 仅处理你有权访问和保存的内容；只支持基础 HLS AES-128，不实现、不绕过任何 DRM，不破解付费墙，不伪造授权。遇到 SAMPLE-AES、Widevine、FairPlay、PlayReady、SESSION-KEY 或许可证服务器会明确提示不支持并停止。

## 功能

- **嗅探**：内置浏览器（桌面 Chromium WebContentsView / Android WebView）自动捕获 m3u8、MPD 与许可地址；桌面额外支持外部 Chrome / Edge / Yandex CDP 附着；两端均支持手动导入 m3u8（URL、Cookie、Referer、UA、手动 AES-128 密钥）。
- **下载**：最多 32 并发、重试与超时配置、BYTERANGE、断点续传、暂停/继续/取消/重试、速度与 ETA；TS 顺序合并，fMP4（EXT-X-MAP）先写初始化段再合并为 .mp4。
- **直播**：无 ENDLIST 的播放列表会持续轮询录制，达到设置的时长上限、遇到 ENDLIST 或长时间没有新分片时停止并保存已录内容。
- **多轨**：解析 HLS 主列表的独立音轨与字幕；Android 无内置 ffmpeg，音轨与 WebVTT 字幕单独导出（不混流）；桌面可调用本地 ffmpeg remux/封装。
- **Cookie**：JSON 与 Netscape cookie.txt 导入导出；Android 使用私有存储，桌面 0600 权限与预览确认；日志脱敏。Android 外部浏览器不共享 App 内登录会话（系统限制），可用显式 Cookie 导入或剪贴板/手动导入播放列表链接。
- **界面**：1DM 风格；Android 默认进入下载首页，手机底部「下载 / 浏览器 / 设置」，≥600dp 使用 NavigationRail；桌面六页面 + 托盘/剪贴板/诊断。浅色与深色独立语义配色，空/错误/加载状态完整。

## 下载

- **v0.2.2 云构建测试包**：[GitHub Releases](https://github.com/Hrism37/StreamSnifferD/releases/tag/v0.2.2) — Android 修复浏览器点搜索/打开网页时崩溃：普通网页请求不再进入嗅探回调，媒体与 DRM 请求才嗅探；WebView 渲染进程崩溃后清理并重建而不是退出 App；地址栏成为唯一搜索入口，新标签页保留常用网站，菜单可切换百度/必应/Google，加载失败会提示。浏览器内核是系统 Android System WebView（Chromium），不是自研渲染引擎。Android APK 版本为 `0.2.2`（`versionCode 5`）；同 Release 中的桌面包未重新改版，仍是 `0.2.0` 文件（Windows x64 NSIS、macOS universal DMG/zip、Linux AppImage/deb），附各平台 SHA256SUMS。
- **v0.2.0 历史测试包**：[GitHub Releases](https://github.com/Hrism37/StreamSnifferD/releases/tag/v0.2.0)。
- 以上版本尚未完成真机验收；Windows 为自签名证书、macOS 为 ad-hoc 签名且未公证、Linux 未签名，Android APK 使用项目发布密钥签名（非应用商店发布）。

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/`、`tests/`、`scripts/` | 桌面 Electron 主进程、preload、React 渲染层与 Vitest/Playwright 测试 |
| `android/` | Kotlin + Jetpack Compose 原生 Android 工程（minSdk 26 / targetSdk 34，当前 0.2.1） |
| `tools/test-station/` | 本地 HLS 测试站：生成 AES-128/明文/轮换/IV/fMP4/BYTERANGE/主列表/直播/音轨/字幕/DRM 夹具；Express 路由与 hls.js 播放页 |
| `docs/` | 架构、会话桥接、密钥解密、MVP 计划、测试站、风险合规、UI、云构建与 Android |
| `.github/workflows/` | `ci.yml` 桌面检查 + 三路 E2E；`android.yml` Android 单测 + debug APK；`release.yml` 双端构建与 GitHub Release |
| `PLAN.md` / `PROGRESS.md` / `TODO.md` | 计划、进度看板与持久待办 |

## 构建与测试

不在本机跑编译、打包或重型 E2E；由 GitHub Actions 云端构建：

- `.github/workflows/ci.yml`：pnpm install → lint → typecheck → fixtures → 单元/集成测试 → build；E2E 矩阵 `[embedded, cdp, app-ui]`。
- `.github/workflows/android.yml`：Gradle 8.9 + JDK 17 → `testDebugUnitTest` → `assembleDebug` → 上传 debug APK。
- `.github/workflows/release.yml`：tag `v*` 触发 Windows NSIS / macOS universal DMG+zip / Linux AppImage+deb + Android release APK；按平台生成 SHA256SUMS，Android APK 需仓库 secrets `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。

本地轻量验证（不把日志/产物提交仓库）：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`node tools/test-station/generate-fixtures.mjs`。Android 单测与 APK 构建见 `android/app/src/test` 与云端 Actions。

## 已知边界与未验证项

- 不支持 DASH（MPD）、SAMPLE-AES/Widevine/FairPlay/PlayReady 等 DRM、把独立音轨混流进视频。
- Android 无法附着外部 Chrome/Edge/Yandex 浏览器会话（系统沙箱无扩展/CDP），外部浏览器仅用于打开当前地址；登录态通过内置 WebView + Cookie 导入显式获取。
- Android 直播录制时长上限默认 1800 秒，可在设置中调整。
- Linux 产物只做 15 秒启动 smoke；Windows/macOS 真实机器安装启动、Android 真机/模拟器安装与完整嗅探下载流程仍需人工验证，CI 通过不代表已真机验收。

## 许可

MIT，见 `LICENSE`；第三方来源与参考见 `NOTICE.md`。
