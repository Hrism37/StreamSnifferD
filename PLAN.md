# StreamSnifferD 执行计划（Plan）

> 目标：按用户 brief 交付可运行的桌面端 HLS 嗅探下载工具。设计文档已完成并经用户确认：
> UI 风格 **A · Material 3 原生**；GitHub 仓库 **Hrism37/StreamSnifferD（public）**；开源协议待全部完成后由用户选择。
> 开发纪律：本地只做轻量验证（typecheck / lint / Vitest / 测试站），不跑打包与重型 E2E；构建、E2E 由 GitHub Actions 执行。每阶段完成后更新 `PROGRESS.md`。详细逐项状态以 `PROGRESS.md` 为准。

## 0. 已完成
- [x] 设计文档 docs/01–08（架构、会话桥接、密钥解密、MVP 计划、测试站、风险合规、UI、云构建与 Android 另案）
- [x] 需求追踪矩阵 R1–R25 / A1–A8 / 验收场景 S1–S15（见 `PROGRESS.md`）
- [x] 公开仓库已创建：https://github.com/Hrism37/StreamSnifferD
- [x] 风格与范围确认（A、public；许可 MIT）

## 1. P0b 仓库与脚手架（已完成）
- [x] 创建 GitHub 公开仓库
- [x] 脚手架：package.json、tsconfig（node/web）、Vite、ESLint、Vitest、最小 Electron 主进程 + preload + React 渲染壳
- [x] shared：types / errors / constants / api
- [x] GitHub Actions CI 工作流（lint → typecheck → test → build → E2E）
- [x] 本地安装依赖（`ELECTRON_SKIP_BINARY_DOWNLOAD=1`）并跑通 lint / typecheck / test / build
- [x] 首次提交并推送，Actions CI 绿色
**验收**：CI 全绿；`pnpm build` 产出 `dist-node/` 与 `dist/renderer/`。

## 2. P1 测试站 + 核心引擎（已完成）
- [x] 测试站 `tools/test-station`：ffmpeg 生成 AES-128 HLS（多清晰度、独立音轨、字幕、BYTERANGE、fMP4、直播、轮换、显式 IV）、Express 路由（公开 / Cookie / Referer / Base64 / Hex / 轮换 / 错长度 / DRM 标记 / flaky / slow）、hls.js 播放页与登录页
- [x] `HlsParser`：Master / Media、STREAM-INF、EXT-X-KEY（METHOD/URI/IV/KEYFORMAT）、MEDIA-SEQUENCE、BYTERANGE、MAP、DISCONTINUITY、ENDLIST、轮换、直播识别
- [x] `DRMDetector`：SAMPLE-AES / 非 identity KEYFORMAT / SESSION-KEY / license 端点 → `DRM_DETECTED` 并停止
- [x] `KeyManager`：Observe/Refetch/Bridge/Manual 抽象；raw16 / hex32 / base64→16 检测；16 字节校验；IV 规则；密钥轮换；错误码
- [x] 传输抽象 `SessionTransport`：Observed / NodeSnapshot / ElectronSession / CdpInPage
- [x] `DownloadEngine`：全局并发池 1–32、重试/退避/超时、BYTERANGE、Range 续传（206/校验器/200 降级）、暂停/恢复/取消
- [x] `Decryptor`：Node crypto AES-128-CBC + PKCS#7；错误 key 快速失败；明文分片原子改名
- [x] `Merger`：顺序拼接 TS / fMP4 先拼 init；`Remuxer`：ffmpeg `-c copy` → mp4，缺失时降级保留 TS；`TaskFile` JSON 原子写
- [x] `Logger`（级别、轮转、脱敏）、错误码表与提示
- [x] 单元测试 + 集成测试：S2 全流程、S3–S7、S8 DRM、S10 并发/暂停/重试/续传、S13 直播；字节级断言与 ffprobe 校验
**验收**：`pnpm test` 与 `pnpm test:station` 本地通过；CI（含 ffmpeg）通过。

## 3. P2 会话嗅探层（已完成）
- [x] `EmbeddedBrowser`：BrowserWindow + WebContentsView + 工具栏 + `persist:streamsniffer-embedded` 分区 + 权限默认拒绝 + UA 兼容 + 清除会话
- [x] `CdpClient`：连接 127.0.0.1 调试端口、attach target、Network/Page/Runtime、getResponseBody、getAllCookies、Runtime.evaluate、超时
- [x] `SessionSniffer`：统一消费内置 debugger 与外部 CDP 事件；请求分类；候选媒体去重与状态；捕获 key 响应
- [x] `RequestClassifier` / `MediaLibrary` / `PlaylistFetcher`
- [x] `SessionHttp` 传输与 `HeaderScope` 主机范围回放
- [x] 外部 CDP 附加与基础连接；CDP 断开处理
- [x] 测试：内置浏览器嗅探、Cookie/Referer/Base64/Hex/轮换、头部回放范围断言；CI 中 Playwright Chromium 替代外部浏览器跑 CDP 路径
**验收**：测试站页面在内置浏览器播放后候选出现并可下载解密；外部 CDP（CI）同样通过。

## 4. P3 Electron 外壳与完整 UI（已完成，E2E 覆盖主要流程）
- [x] 主窗口：来源切换器、侧栏导航、状态条；页面：嗅探 / 下载队列 / 历史 / 密钥 / 诊断 / 设置
- [x] 设计 token 落地（docs/07：浅/深主题、Material 3 语义色、三档布局、组件清单）
- [x] 任务队列 UI（进度/速度/ETA/分片状态/暂停恢复取消/重试失败片/打开文件夹/错误详情）；候选详情抽屉（清晰度/音轨/字幕/DRM 警告/下载）
- [x] 密钥页（掩码指纹、手动输入对话框实时校验 16 字节）与诊断页（复制调试信息、导出诊断包 ZIP、日志查看）
- [x] 设置页（下载参数、浏览器、Cookie、外观、关于）+ 设置存储（zod 校验、范围 clamp）
- [x] 托盘、剪贴板监听（仅通知）、通知、单实例；首次启动合规声明
- [x] 日志脱敏 + 诊断导出物扫描（无密钥/Cookie 明文）
- [x] Playwright Electron E2E（CI，xvfb）：登录 → 播放 → 嗅探 → 下载 → 解密 → 合并 → ffprobe
- [~] UI 走查：三档窗口宽度、12 类状态、200% 字号、键盘可达、深色；无 emoji 图标（主要状态已 E2E 覆盖，100% 字号/三档宽度全量走查未自动化）
**验收**：CI 绿（含 E2E）；诊断导出物扫描通过。

## 5. P4 浏览器切换 / Cookie 导入导出 / 进阶 / 打包（功能、E2E 与云打包配置已完成，macOS 产物重跑验证中）
- [x] `ExternalBrowserDiscovery`（Chrome / Edge / Yandex / 自定义；Win/macOS/Linux 路径表 + 单测）
- [x] `CdpLauncher`（专用 user-data-dir + `--remote-debugging-port`）与来源切换器 UI（未安装/未运行/已连接/已附加）
- [x] Cookie 导入/导出（Netscape 与 JSON；预览确认；0600；日志无明文）
- [x] 独立音轨/字幕 remux mux（S14）；32 并发上限与稳定性（S10）
- [x] 直播限时录制（无 ENDLIST 轮询刷新 + 时长上限 + 手动停止）
- [x] E2E 扩展：内置浏览器 iv/referer/base64/hex；手动导入 bad-length/手动密钥；CDP 6 场景
- [x] electron-builder 配置 `electron-builder.yml` + 三平台图标 `build/icon.*` + `release.yml`（Windows NSIS / macOS universal DMG+zip / Linux AppImage+deb + SHA256SUMS）
- [~] 云打包产物验证（checksum 核对、启动 smoke、PROGRESS 记录）：run 52029511368 与 52044055317 均上传三平台产物，本地 Linux checksum/结构核对通过；52044055317 Linux 15s 启动 smoke 通过、Windows/macOS 打包成功（52042153911 的 macOS 曾因 runner 容量取消）；Windows/macOS 启动仍需真实机器
**验收**：CI 与 release 工作流成功；产物可下载。

## 6. P5（仅设计）/ Android 原生版（MVP 已实现）
- [x] P5 设计已在 docs/02 §5 保留；不进入编码。
- [ ] Android 原生 MVP（用户要求补齐，Kotlin + Jetpack Compose）：
  - [x] 工程 `android/` + 纯 Kotlin 核心（HlsParser / KeyFormat / Aes128 / Http）
  - [x] WebView 嗅探 + 手动导入 + 下载中心（并发/重试/续传/解密/拼接/MediaStore）+ 前台服务
  - [x] Compose 三页 UI（NavigationBar/NavigationRail 自适应，Material 3）
  - [x] 纯 JVM 单测 44 条（HlsParserTest 27 + KeyFormatAndAesTest 17）
  - [x] `android.yml`（debug APK）+ `release.yml` android job（签名 release APK / 回退 debug）
  - [~] 云端构建与签名验证：run 52054067042（9716611）进行中；完成后打 tag v0.1.0
  - [ ] 真机/模拟器验证 WebView 嗅探 + 下载；更新文档并同步手机目录

## 7. 每步工作流
1. 从当前阶段取最小任务 → 先在 main 分支做小改动（单文件/单模块边界清楚）。
2. 本地轻量验证：`pnpm typecheck` → `pnpm lint` → `pnpm test`（重依赖场景等 CI）。
3. `git add/commit` → 推送（`git push` 失败时用 `gh api` 脚本 `/tmp/gh_push.py` 按树推送）→ `gh run view` 看 CI。
4. 更新 `PROGRESS.md` 打勾并写明验证方式（本地 / CI）；向用户简报「已完成 / 未完成 / 未验证项」。

## 8. 依赖、环境与风险
- 当前环境：Node v24.22.3、pnpm 11.28.5、ffmpeg 6.1.1、git 2.43.0；本地 Ubuntu proot（平板）。
- 本地 `ELECTRON_SKIP_BINARY_DOWNLOAD=1` 安装依赖；CI 安装完整 Electron 与 ffmpeg。
- 跨平台路径/窗口能力只在 CI 验证；本地只验证纯 Node 逻辑与测试站。
- 敏感信息：仓库公开，不提交任何 Cookie/密钥/凭据；`.env` 已忽略；日志与诊断脱敏为验收项。
- GitHub 网络不稳：git push 常 TLS/端口超时，可用 `/tmp/gh_push.py`（`gh api` 构建提交）推送。

## 9. 当前状态
- 桌面 P0b–P4 已完成（见下）；Android 原生 MVP 代码已于 2026-12-27 完成并推送，云端构建/签名验证进行中（见 PROGRESS.md A 子项）。
- P0b–P4 功能已完成：17 个测试文件 156 个单测/集成用例通过（含多轨/字幕合并、直播限时、32 并发、DRM 拒绝）；CI run 52042762709 全绿（checks + e2e embedded 7 场景 / cdp 6 场景 / app-ui 2 条全流程含手动导入/坏长度/手动密钥）。
- UI 已于 2026-12-27 按 material-design-3-ui + refactoring-ui 复审（token/对比度/状态/焦点陷阱/响应式/减少动效），本地 typecheck + lint + 156 测试 + build 通过（提交 cdbc340 → 远端 3f6a15a）。
- 云打包 run 52029511368 与 52044055317 均上传 Win/macOS/Linux 三平台产物，本地已核对 Linux deb/AppImage SHA256 与包结构；52044055317 Linux 15s xvfb 启动 smoke 通过、Windows/macOS 打包成功；最终同步交付到手机目录。
