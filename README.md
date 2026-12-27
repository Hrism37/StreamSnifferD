# StreamSnifferD

> **状态：桌面版项目已叫停（2026-12-27）。** 用户要求删除原桌面 Electron 工程，只保留可复用于「1DM 式下载管理器 + 内置浏览器」Android 应用的工程文件。后续开发请用新的目标/项目名推进。

本仓库现保留：

| 路径 | 内容 |
| --- | --- |
| `android/` | Kotlin + Jetpack Compose 原生 Android 工程（minSdk 26 / targetSdk 34），内置 WebView 嗅探 HLS、手动导入、AES-128 解密分片下载、前台服务、历史/分享、设置；可直接作为新 Android 项目的起点 |
| `tools/test-station/` | 本地 HLS 测试站：`generate-fixtures.mjs`（ffmpeg 生成加密流/密钥/多场景夹具）、`server.mjs`（Express 路由 + 鉴权/Cookie/Referer/轮换 IV 等场景）、`public/` 页面、`fixtures/`（本地生成，不提交） |
| `docs/03-key-and-decrypt.md`、`docs/05-test-station.md`、`docs/08-cloud-build-and-android.md` | 密钥获取/解密、测试站、云构建与 Android 设计说明 |
| `.github/workflows/android.yml` | Android CI：`gradle testDebugUnitTest` + `assembleDebug`，上传 `streamsnifferd-android-debug` |
| `.github/workflows/release.yml` | Android Release：tag `v*` 触发签名 APK 构建（需要仓库 secrets `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`）并发布 GitHub Release |
| `LICENSE` / `NOTICE.md` | MIT 许可与来源说明 |

已删除：`src/`、`tests/`、`scripts/`、`build/`、`dist/`、`dist-node/`、`node_modules/`、桌面 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`electron-builder.yml`、`tsconfig.*`、`vite.config.mts`、`vitest.config.ts`、`playwright.config.ts`、`eslint.config.mjs`、桌面 CI（`ci.yml`）与桌面 Release 工作流、`PLAN.md`、`PROGRESS.md`、`TODO.md`。

## 合规边界

仅处理用户有权访问和下载的内容；只支持基础 HLS AES-128，不实现、不绕过 Widevine / FairPlay / PlayReady 等 DRM，不破解付费墙，不伪造授权。遇到 DRM、许可证服务器或无法在授权会话内获取密钥时明确提示不支持并停止。

## 下一步方向（用户指定）

把 Android 版改成类似 1DM 的体验：App 主体是下载管理器（任务/历史/设置），内置完整浏览器（多标签、历史/书签、后退前进刷新、主页），网页播放视频时自动嗅探 HLS 并出现「可下载资源」入口，可预览/选清晰度/下载；手机用底部导航、平板自适应。

## 构建

本地不跑大编译；通过 GitHub Actions 云端构建。签名 keystore 存在 GitHub Secrets 中，本地 `android/keystore/` 为空。
