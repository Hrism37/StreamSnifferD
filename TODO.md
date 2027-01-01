# StreamSnifferD 待办（持久清单）

## 2027-01-01 双端补齐（进行中）
- [x] 恢复桌面 Electron 工程与桌面 CI，合并双端 release 工作流
- [x] Android 后端：32 并发/重试/超时、fMP4、直播限时录制、独立音轨/字幕单独导出、速度/ETA、Cookie 导入导出、外部浏览器入口、剪贴板导入
- [x] Android UI：1DM 风格下载首页、底部/侧边导航、下载列表操作、浏览器页、下载选项弹窗、设置页、浅深色语义配色
- [x] Android CI `testDebugUnitTest` + `assembleDebug` 通过（run 53076679430，commit de57a4b）
- [x] Desktop checks/E2E 通过（run 53077034735，commit eb63f16）
- [x] tag v0.2.0 云发布产物并核对（release run 53077605558 全绿；5 平台产物 + APK 已发布；APK 签名/版本/哈希本地核对通过）
- [x] 真机验证未做项记录（见 PROGRESS.md / README.md「已知边界与未验证项」；实际真机验证仍未执行）

> 这是待办的**唯一持久来源**。DSH 的任务清单（todo_write）只在当前会话内保存，清空对话/新会话会丢失；
> 每次恢复或开新会话时，先读本文件并把清单同步回 todo_write，完成一项就同步更新这里和 PROGRESS.md。
> 最后更新：2027-01-01 10:50（+08）

## 进行中：Android 原生版（用户 m03633/m03675 明确要求，按全部设计 Skill）

- [x] Gradle 工程（AGP 8.7.3 / Kotlin 2.1.0 / Compose BOM 2024.12.01 / minSdk 26 / targetSdk 34）+ 图标资源
- [x] 纯 Kotlin 核心：HlsParser、KeyFormat、Aes128、Http、SnifferCenter（WebView shouldInterceptRequest + Cookie/Referer/UA）
- [x] DownloadCenter（分片并发 1..8 默认 6、重试、AES-128 解密、断点续传、合并导出 MediaStore/FileProvider 分享）+ DownloadService 前台服务
- [x] Compose UI：嗅探/下载/设置三页，<600dp NavigationBar、≥600dp NavigationRail，手动导入、清晰度选择、空状态/错误文案、无障碍描述
- [x] 子代理 android-tests：HlsParserTest + KeyFormatAndAesTest（42 tests，JVM 编译通过）
- [x] 子代理 android-ci：`.github/workflows/android.yml` + `release.yml` 新增 android job（APK 重命名上传）
- [x] 修复 HlsParser IV=0x 前缀与 Widevine/FairPlay/PlayReady UUID KEYFORMAT 识别，补单测
- [x] 修复 DownloadCenter pause→resume 竞态（join 旧 job 再启动 + CoroutineStart.LAZY）
- [x] 推送 main → Android CI 真实构建（本机无 Android SDK，不在本地编译）；修复 DownloadService flags 变量遮蔽与 IV 测试期望长度，run 52054067042 验证中
- [x] 生成 Android release 签名 keystore 并配置 GitHub secrets（ANDROID_KEYSTORE_BASE64 / ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD；alias `streamsnifferd`）
- [x] 打 tag v0.1.0 触发 Release 产出 APK；下载 APK 核对签名与结构（v2 RSA-2048，证书 SHA-256 6a6aa615…；APK SHA-256 3cceb6aa…）；已放到手机交付目录
- [ ] GitHub Release 页面待 macOS job 完成后由 release job 发布（APK 已可从 Artifacts 下载）
- [ ] 真机/模拟器验证 WebView 嗅探 + 下载（需用户安装 APK 后确认）
- [x] 更新文档（README / PROGRESS / PLAN / docs/08）为 Android 当前状态与已知限制（DASH/fMP4/直播/独立音轨字幕/DRM 不支持）；NOTICE 待补 Android 依赖许可
- [ ] 同步交付物到 `/storage/emulated/0/DSH/StreamSnifferD`

## 待用户决定 / 后续可选

- [x] 开源许可证选择：MIT（2026-12-27 用户确认；已加 `LICENSE`、`package.json` license=MIT）
- [x] 代码签名（自签名 Windows + macOS ad-hoc，2026-12-27）：见 PROGRESS P4 子项
- [ ] 可选：受信任代码签名（需购买 Windows EV/OV 证书与 Apple Developer ID；当前自签名/ad-hoc 仍会触发系统安全提示）
- [ ] Windows / macOS 实机安装启动验证（云打包已成功、产物已上传；CI 只做 Linux 15s xvfb smoke）
- [ ] 可选 P5：本地代理抓包（仅设计，默认关闭，不在 MVP）
- [x] Android 版本：用户要求后已开始按设计 Skill 实现（见上方“进行中”）
- [ ] 三档窗口宽度 / 200% 字号的全量 UI 人工走查（已按设计规范实现并 E2E 覆盖主要流程）

## 已完成（截至 2026-12-27 10:35）

- [x] P0b 公开仓库 Hrism37/StreamSnifferD、脚手架与 CI 骨架
- [x] P0–P4 设计文档 docs/01–08、PLAN.md、DECISIONS.md、NOTICE.md、README.md、PROGRESS.md
- [x] P1 测试站 + HLS 引擎（解析/AES-128/下载/解密/合并/remux）+ 单测/集成
- [x] P2 内置 Chromium 会话浏览器 + 外部 CDP 嗅探 + 驱动/集成测试
- [x] P3 Electron 外壳、UI 页面、托盘、剪贴板、诊断 + UI E2E
- [x] P4 浏览器发现与切换（Chrome/Edge/Yandex/自定义路径）
- [x] P4 Cookie 导入导出（JSON/Netscape、预览、0600、日志脱敏）
- [x] P4 32 并发上限、多音轨/字幕、合并、直播限时录制 + 测试
- [x] P4 云打包配置（electron-builder.yml、release.yml、图标、checksums）
- [x] UI 按 material-design-3-ui + refactoring-ui 复审（token/对比度/状态/自适应/无障碍）
- [x] 持久待办文件 TODO.md
- [x] CI 拆分 `checks` + `e2e` 三路矩阵（embedded/cdp/app-ui）
- [x] E2E 根因修复：iv 参考明文改为 iv 分片解密 + 大 Buffer 用 `Buffer.equals`；app-ui toast 断言 `.last()`；CI run 52042762709 全绿
- [x] Release 三平台成功：run 52044055317（Windows/macOS/Linux 产物 + Linux 15s 启动 smoke 通过）；Linux 产物本地 SHA256/结构核对（run 52029511368）
- [x] 最终文档状态更新（README / PROGRESS / PLAN / docs/08）
- [x] 同步交付物到 `/storage/emulated/0/DSH/StreamSnifferD`（只同步文档/源码/配置，不含 node_modules、dist、release、fixtures）
