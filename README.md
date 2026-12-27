# StreamSnifferD

类 IDM 的独立媒体嗅探下载器（桌面 Electron + Android 原生）：内置浏览器会话嗅探 / 附加外部 Chromium（CDP）/ 可选代理抓包，专门解决「浏览器能播，外部下载器拿不到密钥或被鉴权拒绝」的 HLS 问题。

> 当前阶段：**桌面 P0b–P4 已完成（17 个测试文件 156 个单测/集成用例通过 + CI 全绿；三平台云打包产物已生成，Linux 15s 启动 smoke 通过）**；**Android 原生版 v0.1.1 已产出签名 APK（RSA-2048 v2 签名，包名 com.streamsnifferd.app，minSdk 26 / targetSdk 34；内置 WebView 浏览器新增后退/前进、SPA 地址同步、第三方 Cookie 与全屏视频）**。产物见 GitHub Release / Actions Artifacts `streamsnifferd-android`。逐项状态见 `PROGRESS.md`。
> 仓库：`https://github.com/Hrism37/StreamSnifferD`（通过 `gh api` 推送，GitHub Actions 云构建；本地不跑大编译）。

## 合规声明（硬边界）

- 仅处理用户有权访问和下载的内容。
- 只支持基础 HLS **AES-128**；不实现、不绕过 Widevine / FairPlay / PlayReady 等 DRM，不破解付费墙，不伪造授权。
- 遇到 DRM、许可证服务器、无法在授权会话内获取密钥：**明确提示「不支持 DRM / 需授权」并停止**。
- 不复制受许可证限制的第三方代码；设计思想参考 VideoHunter、StreamSniffer 等开源项目，来源会记录在 `NOTICE.md`。

## 产品形态

- 独立桌面应用（Electron + TypeScript + React），Windows / Linux / macOS。
- Android 原生应用（Kotlin + Jetpack Compose，Material 3，minSdk 26 / targetSdk 34）：内置 WebView 嗅探、手动导入、HLS AES-128 分片下载/解密/拼接、前台服务进度通知、历史与分享。
- Android MVP 不包含：DASH（MPD）、fMP4（EXT-X-MAP）、直播流、独立音轨/字幕轨、外部浏览器 CDP 附加（系统限制）、VpnService 代理（设计）。桌面端功能完整。
- 主界面：媒体嗅探 / 下载队列（含下载记录）/ 密钥管理 / 日志诊断 / 设置。
- 系统托盘、剪贴板监听、下载队列、1–32 并发分片、断点续传、速度/进度/剩余时间。
- 浏览器来源可切换：内置 Chromium、Chrome、Edge、Yandex、自定义 Chromium。
- Cookie 导入/导出（Netscape cookies.txt 与 JSON）。

## Android 内置浏览器用法

1. 打开 App 第一页「嗅探」即为内置浏览器。顶部地址栏输入视频网站网址，点 ▶（或键盘 Go）打开。
2. 在页面内登录并播放视频；地址栏左侧 ← → 后退/前进，刷新按钮重新加载，全屏视频按返回键退出。
3. 播放时自动嗅探 `.m3u8` 播放列表，显示在页面下方「嗅探结果」面板；主列表会先弹清晰度选择。
4. 点「下载」，在「下载」页看进度；完成后自动导出到 `手机存储/Download/StreamSnifferD`，也可在下载页分享。
5. 只支持 HLS（基础 AES-128）；DASH、DRM、直播、fMP4 与独立音轨/字幕会标「不支持」。站点不直接暴露 `.m3u8` 时，用右上角「手动导入」填写播放列表链接、Referer/Cookie 兜底。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [PROGRESS.md](PROGRESS.md) | 进度看板 + 全量需求追踪矩阵（逐条对应、逐项打勾） |
| [TODO.md](TODO.md) | 持久待办（跨会话恢复用；新会话先读并把清单同步回 todo_write） |
| [docs/01-architecture.md](docs/01-architecture.md) | 架构图、模块职责、接口、数据流、配置与存储 |
| [docs/02-session-bridge.md](docs/02-session-bridge.md) | 会话桥接方案对比与推荐（内置 Chromium / CDP / 代理 / 手动）、Cookie 导入导出 |
| [docs/03-key-and-decrypt.md](docs/03-key-and-decrypt.md) | 密钥获取与解密流程图、密钥格式、IV、轮换、错误码、断点续传 |
| [docs/04-mvp-plan.md](docs/04-mvp-plan.md) | MVP 范围、P0–P5 分阶段计划、每阶段验证步骤 |
| [docs/05-test-station.md](docs/05-test-station.md) | 本地测试站（ffmpeg 加密流 + Express 密钥接口 + hls.js 播放页）与验收矩阵 |
| [docs/06-risks-compliance.md](docs/06-risks-compliance.md) | 主要风险、技术取舍与合规边界 |
| [docs/07-ui-design.md](docs/07-ui-design.md) | UI/UX 设计：设计原则、token、页面规格、状态、动效、无障碍 |
| [docs/08-cloud-build-and-android.md](docs/08-cloud-build-and-android.md) | GitHub 云构建方案（gh api 推送 / Actions）与 Android 版本说明 |

## 关键设计一句话

**嗅探与密钥的第一来源是浏览器自己已经发出的请求**：通过 CDP 观察播放器实际请求的 `.m3u8 / .ts / .m4s / key`，从已完成的响应中直接取播放列表与密钥（Observe）；失败时再用同一会话上下文（Cookie / Referer / UA / Origin / 自定义头）原生重取（Refetch）；仍被 CORS/TLS 指纹拦住时，用页面内 `fetch` 桥接（In-page bridge）只取小体积的 key/playlist。分片下载始终流式落盘，AES-128-CBC 用 Node 原生 crypto 解密，绝不把密钥或 Cookie 明文写进日志。

## 目录规划

```
StreamSnifferD/
├─ README.md  PROGRESS.md  DECISIONS.md
├─ docs/
├─ package.json  pnpm-workspace.yaml  electron-builder.yml
├─ src/
│  ├─ shared/        # 类型、常量、错误码、IPC schema
│  ├─ main/          # Electron 主进程：会话、嗅探、HLS、下载、密钥、存储、托盘……
│  ├─ preload/       # contextBridge 类型化 API
│  └─ renderer/      # React UI（主窗口 + 浏览器工具栏窗口）
├─ android/          # Android 原生版（Kotlin + Compose）
├─ tests/            # unit / integration / e2e
├─ tools/test-station/  # 本地测试站（Express + ffmpeg 生成脚本 + 播放页）
└─ .github/workflows/   # CI 与云打包
```

## 开发与验证

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # 本地轻量验证
pnpm fixtures                              # 生成测试站媒体夹具（需 ffmpeg）
pnpm station                               # 启动本地测试站（默认 8686）
```

- 重型验证由 CI 完成（`ci.yml`：`checks` + `e2e` 三路矩阵 embedded / cdp / app-ui：typecheck / lint / test / build / Playwright Electron E2E）。
- Android：`android.yml` 在改动 `android/**` 时云端跑 `gradle testDebugUnitTest` + `assembleDebug` 并上传 debug APK；`release.yml` 新增 android job，配置了签名 secrets 时产出 release 签名 APK（未配置时回退 debug 签名并警告）。本机无 Android SDK，不在本地编译。
- 云打包：推送 `v*` tag 或手动触发 `Release` 工作流（`release.yml`），在 Windows/macOS/Linux 上生成安装包与 `SHA256SUMS-*.txt`。Windows 安装包/应用使用自签名证书（CN=Hrism37，证书 `build/StreamSnifferD-CodeSigning.crt`，随产物上传）签名，macOS 使用 ad-hoc 签名；系统仍可能提示未知发布者/未公证（需受信任付费证书或 Apple Developer ID 才能消除）；Linux 产物在 CI 内做 15s xvfb 启动 smoke。
- 详见 `docs/08-cloud-build-and-android.md`。

## 已完成范围与已知边界

- 已完成（桌面）：内置 Chromium 会话嗅探、外部 Chrome/Edge/Yandex/自定义 Chromium 的 CDP 嗅探、Observe/Refetch/页面内桥接密钥与分片获取、AES-128-CBC 解密、1–32 并发、断点续传、失败重试、ffmpeg remux、多音轨/字幕合并、直播限时录制、Cookie 导入导出（JSON/Netscape、预览确认、0600、日志脱敏）、手动导入与手动密钥、托盘/剪贴板/下载记录、诊断包、主题与响应式 UI、云打包。
- 已完成（Android MVP）：WebView 会话嗅探（Cookie/Referer/UA）、手动导入、HLS 解析与 AES-128 解密（IV=0x、密钥 hex/Base64）、分片并发（1–8 默认 6）、重试与续传、前台服务、MediaStore 导出与分享、Compose 自适应 UI（NavigationBar/NavigationRail）、持久化历史。
- 不在 MVP 实现：P5 本地代理抓包（默认关闭，仅设计见 `docs/01-architecture.md`、`docs/02-session-bridge.md`）；Android 的 DASH / fMP4 / 直播流 / 独立音轨字幕 / 外部浏览器嗅探（见 `docs/08-cloud-build-and-android.md` §5）。
- 许可协议：MIT（见 `LICENSE`，Copyright © 2026 Hrism37）。
- 代码签名边界：Windows 为自签名证书（CN=Hrism37），在系统信任该证书前 SmartScreen/UAC 仍会提示未知发布者；macOS 仅 ad-hoc 签名且未公证，Gatekeeper 仍提示未识别开发者；Linux 未签名。消除提示需购买受信任的代码签名证书 / Apple Developer ID。Windows/macOS 的启动 smoke 仍需真实机器验证；Linux 的 15s smoke 已在 CI 通过。
