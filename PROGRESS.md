# StreamSnifferD 进度看板

## 2027-01-01 双端恢复与功能/UI 补齐

- [x] 桌面 Electron/React 源码、测试、脚本与 `ci.yml` 恢复；`release.yml` 合并为 Windows/macOS/Linux + Android 发布工作流。
- [x] Android 后端补齐：EXT-X-MEDIA 独立音轨/字幕、fMP4(EXT-X-MAP)、直播轮询录制与时长上限、并发 1–32、重试 0–20、超时 5–120 秒、速度/ETA、密钥轮换/BYTERANGE/断点续传、fMP4 .mp4 输出、独立音轨/字幕单独导出（失败不拖垮主视频）。
- [x] Android 会话补齐：Cookie JSON/Netscape 导入导出（私有存储、WebView 同步、下载 Cookie 回退合并）、Chrome/Edge/Yandex 打开当前地址（并明示不共享登录态）、剪贴板 m3u8/mpd 链接识别与导入。
- [x] Android UI 改版为 1DM 风格：下载首页优先；底部 3 项 / ≥600dp NavigationRail；下载列表展示直播/格式/时长/速度/ETA/错误/保存路径与操作；浏览器外部浏览器菜单、可折叠嗅探面板；下载选项弹窗（清晰度/音轨/字幕）；设置页并发/重试/超时/直播上限/Cookie 管理；浅深色独立语义配色。
- [x] `HlsParserTest` 更新 LL-HLS 忽略行为并新增 EXT-X-MEDIA 用例；Android/桌面构建与测试交给 GitHub Actions 云验证。
- [x] Android CI 云端验证通过：run `53076679430`（commit `de57a4b`）`testDebugUnitTest` + `assembleDebug` 成功。
- [x] 桌面 CI 云端验证通过：run `53077034735`（commit `eb63f16`）checks（lint/typecheck/unit+integration/build）与 embedded / cdp / app-ui E2E 全绿；修复候选解析中占位状态被误标为 `parsed` 的竞态（新增 `parsing` 状态）。
- [x] `v0.2.0` Release 云端发布成功：run `53077605558` 全绿，GitHub Release 含 Windows x64 NSIS、macOS universal DMG/zip、Linux AppImage/deb、Android APK 与各平台 `SHA256SUMS`（https://github.com/Hrism37/StreamSnifferD/releases/tag/v0.2.0）；Linux 15s xvfb 启动 smoke、Windows Authenticode 与 macOS codesign 校验均通过。本地核对 APK：v2 签名有效（证书 `CN=StreamSnifferD`，SHA-256 `6a6aa615f941591631e70c88f738f9c13a58578d83ef8b4388ea0690e259ec46`）、`versionName=0.2.0` / `versionCode=3`、包名 `com.streamsnifferd.app`、SHA-256 `67a99a671a2869cb32efb85b42acee9fb06d266f8991e065e17a1920bb14dbbc`；APK 已同步到手机交付目录。**该版本是尚未完成真机验收的测试构建**。
- [x] Android 浏览器页修复（v0.2.1）：地址栏/前进后退/菜单移入 Scaffold topBar，移除 `graphicsLayer`；WebView 常驻组合以保留登录/播放状态，但仅在浏览器标签且已打开页面时可见，空状态显示启动页（搜索、搜索引擎切换、常用网站）；新增 `BrowserSearchTest` 覆盖地址/搜索解析。版本号 `0.2.1` / `versionCode=4`。云端验证通过：Android CI run `53088497281`、CI run `53088497270`（commit `16ac629`）；真机验收待安装 APK。
- [x] `v0.2.1` Release 发布成功：run `53088870694`（tag `v0.2.1` / commit `dd1abf7`）。Android APK 已核对：`versionName=0.2.1` / `versionCode=4`、包名 `com.streamsnifferd.app`、v2 签名证书 `CN=StreamSnifferD`（SHA-256 `6a6aa615f941591631e70c88f738f9c13a58578d83ef8b4388ea0690e259ec46`）、SHA-256 `2b6154722372fd57ca399ba79a2d9a251adcd6834a6c160bdc24f0293f4ef9e1`；已复制到 `/storage/emulated/0/DSH/StreamSnifferD/StreamSnifferD-v0.2.1-android.apk`。同 Release 的桌面产物仍为未改动的 `0.2.0` 文件。**该版本仍待真机验收**。
- [~] Android 浏览器搜索崩溃修复（v0.2.2）：`shouldInterceptRequest` 对普通网页资源直接返回，不再在 WebView 请求线程同步取 Cookie/落盘；播放列表请求优先用请求头 Cookie 与内存仓库；补充 `onRenderProcessGone` 兜底（渲染进程崩溃时不结束 App，清空页面并重建）；主页改为单一顶部地址栏 + 新标签页快捷网站，移除重复搜索框；菜单可切换百度/必应/Google 搜索引擎，网页加载失败给出 Snackbar。版本号 `0.2.2` / `versionCode=5`。云端验证通过：Android CI `53093397355`、CI `53093397314`；Release `53093587300` 全部成功（tag `v0.2.2` / commit `a7fa292`）。APK 已核对：`versionName=0.2.2` / `versionCode=5`、包名 `com.streamsnifferd.app`、签名证书 SHA-256 `6a6aa615f941591631e70c88f738f9c13a58578d83ef8b4388ea0690e259ec46`、SHA-256 `7be075d1b2dfe00be8fb2ff1cdf0c016a3e5fe661bac308aa7773823594a3f8c`；已复制到 `/storage/emulated/0/DSH/StreamSnifferD/StreamSnifferD-v0.2.2-android.apk`。同 Release 桌面产物仍为未改动的 `0.2.0` 文件。**该版本仍待真机确认**。
- [ ] Android 真机/模拟器验证 WebView 嗅探、Cookie 导入、直播录制、MediaStore 导出与分享（未验证，不勾选）。
- [ ] Windows/macOS 实机安装启动验证（云构建通过不等于真机验收）。

> 规则：**只有对应验证步骤通过（CI 或明确的本地轻量验证）才允许打勾**。每个阶段完成后更新本文件并在回复中报告。
> 状态图例：`[x]` 已完成并验证；`[~]` 进行中；`[ ]` 未开始；`[!]` 阻塞；`[-]` 不在 MVP（另案）。

## 阶段总览

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| P0 | 设计文档 + 需求追踪 + 进度看板 | `[x]` 文档完成（用户已确认：风格 A · Material 3 原生、公开仓库；开源协议 MIT） |
| P0b | 创建 GitHub 仓库、脚手架、CI 骨架（gh api 推送） | `[x]` 完成：本地 lint/typecheck/test/build 通过，首推成功，CI 绿（run 51921250270） |
| P1 | 测试站 + HLS 解析/AES/下载/解密/合并核心引擎（无 UI）+ 单测/集成测试 | `[x]` 完成：62 测试（7 文件，含 15 个测试站真实 HTTP 集成用例）通过，lint/typecheck 通过，CI 绿 |
| P2 | 会话嗅探：内置 WebContentsView + CDP 观察 + 会话传输（Observe / Refetch / In-page） | `[x]` 完成：13 个单元文件 125 用例 + 9 个 E2E（embedded 3 + CDP 6）通过，CI 绿（run 51932011435） |
| P3 | Electron 壳 + 完整 UI（嗅探、队列、密钥、诊断、设置）+ 托盘/剪贴板/记录 | `[x]` 完成：六页面 UI + 外壳 + 任务服务/诊断/设置/托盘/剪贴板；CI run 51942332358 全流程 E2E 通过 |
| P4 | 外部浏览器切换（Chrome/Edge/Yandex）+ Cookie 导入导出 + 32 并发 + 音轨/字幕/直播 + E2E + 打包 | `[x]` 功能完成：发现/启动 + Cookie + 32 并发 + 多轨/字幕/直播 + E2E + 三平台云打包；CI run 52042762709 全绿（checks + embedded + cdp + app-ui）；release run 52044055317 Windows/macOS/Linux 三平台打包全部成功，Linux 15s 启动 smoke 通过 |
| P5 | 可选本地代理抓包（默认关闭） | `[~]` 仅设计（非 MVP 实现） |
| A | Android 原生版（Kotlin + Compose） | `[~]` MVP 代码完成、Android CI 与签名 APK 云端构建验证通过；真机验证待用户安装（见下方 A 子项） |

### P0 子项
- [x] 六项设计输出：架构与模块 / 会话桥接对比 / 密钥流程图 / MVP 计划 / 测试站 / 风险合规
- [x] UI/UX 设计规范调研（android-app-design、emil-design-eng、mobile-native、multi-agent-discipline 已加载并写入 `docs/07-ui-design.md`）
- [x] 全量需求追踪矩阵
- [x] 用户确认：视觉风格 = A · Material 3 原生；仓库 = public（Hrism37/StreamSnifferD）；开源协议 MIT（2026-12-27 选定，已加 `LICENSE`、`package.json` license=MIT）

### P0b 子项
- [x] 公开仓库 `Hrism37/StreamSnifferD`（`gh api` 创建）
- [x] 脚手架：package.json / tsconfig(node,web) / Vite / ESLint / Vitest / 最小 Electron 主进程+preload+React 壳 / shared types·errors·constants·api
- [x] GitHub Actions CI（lint → typecheck → test → build，ubuntu-latest，安装 ffmpeg）
- [x] 本地轻量验证通过（Node 24 + pnpm 11.28.5；`ELECTRON_SKIP_BINARY_DOWNLOAD=1` 安装；因 `/storage` 不支持符号链接，本地 pnpm 工作副本在 `/root/workspace/streamsnifferd`，源码同步回 DSH 目录）
- [x] 首次提交并推送 → CI 绿（run 51921250270；修复 pnpm 11 需用 `allowBuilds` 声明脚本许可）
- 备注：`pnpm-workspace.yaml` 中 `allowBuilds: {electron: true, electron-winstaller: false}`、`verifyDepsBeforeRun: false`。

### P1 子项
- [x] 测试站：ffmpeg 生成 AES-128 HLS；Express 路由覆盖公开/Cookie/Referer/Base64/Hex/轮换/错误长度/DRM 标记/ByteRange/fMP4/独立音轨/字幕/直播
- [x] HLS 解析器（Master/Media、EXT-X-KEY、MEDIA-SEQUENCE、BYTERANGE、EXT-X-MAP、轮换、直播识别）
- [x] DRM 识别与拒绝
- [x] 密钥：观察/重取/页面内桥接/手动；原始/Base64/Hex 校验 16 字节；IV 规则
- [x] 分片下载器：1–32 并发、重试、超时、Range 续传、失败分片重试
- [x] AES-128-CBC 原生解密（Node crypto）
- [x] 合并 .ts / ffmpeg remux .mp4（缺失 ffmpeg 时明确报错与降级）
- [x] 单测 + 集成测试（含完整性断言：解密+合并结果与明文参考逐字节一致）

### P1 完成记录
- 模块：`src/main/hls/`（解析/属性/DRM）、`src/main/keys/`（KeyManager/keyFormat）、`src/main/session/`（SessionTransport/NodeTransport）、`src/main/download/`（引擎/分片/解密/合并/remux/units）。
- 测试站：`tools/test-station/`（generate-fixtures 生成 AES-128/明文/轮换/显式 IV/fMP4/ByteRange/主列表/直播/音轨/字幕/DRM 夹具；server 提供公开/Base64/Hex/Cookie/Referer/错误长度/慢速/flaky 路由与 hls.js 播放页）。
- 验证：`pnpm fixtures && pnpm test`（62 通过）、`pnpm typecheck`、`pnpm lint`；CI 自动生成夹具后跑单测+集成。
- 下一步：P2 会话嗅探层。

### P2 子项
- [x] 内置会话浏览器窗口（BrowserWindow + WebContentsView，持久 partition）
- [x] 统一 CDP 嗅探（webContents.debugger + 外部 CDP 客户端共用事件模型）
- [x] 请求分类：m3u8 / mpd / ts / m4s / key / license；去重与源标记
- [x] 会话上下文：Cookie jar / 快照 / Referer / UA / Origin / 自定义头（按主机范围回放）
- [x] 会话 HTTP 传输层：Electron session / Node http / CDP 页面内 fetch
- [x] 密钥观察式捕获（播放器已请求的 key 响应直接复用）

### P2 完成记录
- 模块：`src/main/session/`（HeaderScope、NodeTransport cookieProvider、SessionHttp 链、CdpClient、RequestClassifier、MediaLibrary、PlaylistFetcher、SessionSniffer、SessionManager）；`src/main/browser/EmbeddedBrowser.ts`。
- 测试：`tests/unit/` 13 个文件 125 用例；`tests/e2e/embedded.spec.ts`（public/cookie/rotation）+ `tests/e2e/cdp.spec.ts`（public/base64/hex/rotation/cookie/referer），CI 用 xvfb + Playwright Chromium 运行。
- 修复记录：Electron WebContentsView 首次导航前 `debugger.sendCommand()` 不返回 → 先加载 `about:blank` 再附加调试器；CI 原始 Chromium 进程需 `--no-sandbox`。
- 验证：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 本地通过；CI run 51932011435 成功。
- 下一步：P3 Electron 应用外壳与完整 UI。

### P3 子项
- [x] 主窗口 + 浏览器窗口 UI（设计 token、响应式导航、深浅色）
- [x] 嗅探列表（清晰度/音轨/字幕选择、密钥状态、预计大小、DRM 提示）
- [x] 下载队列（进度/速度/剩余时间/并发设置 1–32/暂停/恢复/取消/重试）
- [x] 密钥管理（自动/手动、格式、校验、错误提示、掩码）
- [x] 日志诊断（级别、搜索、复制调试信息、导出诊断包、脱敏）
- [x] 设置（下载目录、并发、重试、超时、ffmpeg、浏览器、剪贴板、托盘、主题）
- [x] 下载记录 / 打开文件夹；手动粘贴 m3u8 与手动填密钥
- [x] 提示与空/错误/加载状态；复制调试信息
- 验证：`tests/e2e/app-ui.spec.ts` 全流程（合规→内置浏览器嗅探→下载→逐字节校验+ffprobe→历史/密钥/诊断/设置/主题/手动导入/Cookie）；CI run 51942332358 通过。`[~]` 三档窗口宽度与 200% 字号全量走查未自动化。

### UI 复审记录（2026-12-27，material-design-3-ui + refactoring-ui）
- [x] token 体系：HSL 灰度 10 阶 / 主色 9 阶 / 强调色 3 阶（明写，不运行时 `color-mix`/`brightness`）、语义角色层（浅/深主题）、五档形状、间距/字号 scale、五级 elevation、控件与触控尺寸、遮罩/禁用/动效 token。
- [x] 对比度：`--text-3` 浅色加深为 `hsl(200 7% 40%)`（surface-2 上 4.64:1），`--outline` 用 grey-600（≥3.4:1）；其余语义前景/容器均 ≥4.5:1（脚本核算）。
- [x] 状态：hover/active/focus-visible/disabled/selected/loading/empty/error 全覆盖；hover 仅在 `(hover:hover)` 下生效；禁用 0.4 不透明度。
- [x] 层级与组件：主/次/ghost/危险按钮；面板去掉卡片包围改为分隔线；空白/错误/警告/日志/对话框/Toast 统一 token。
- [x] 响应式：≥1100 全侧栏；≤1099 80px rail；≤899 抽屉覆盖层；≤759 底部导航；表格横向滚动；compact 密度用 token。
- [x] 无障碍：对话框打开焦点移入 + Tab 陷阱 + 关闭归还；`aria-label`/`aria-current`/`aria-live`；`prefers-reduced-motion` 下动画/过渡 0.01ms。
- [x] 本地验证：typecheck、lint、17 文件 156 测试、build 全部通过；提交 `cdbc340` → 远端 `3f6a15a`。

### P4 子项
- [x] 浏览器发现与切换（Chrome / Edge / Yandex / 自定义，启动/附加，状态 UI）— run 51942332358
- [x] Cookie 导入导出（Netscape / JSON），安全确认、0600 与日志脱敏 — run 51943183915、51944593328
- [x] 32 并发上限校验与压力测试；失败分片重试 — tests/unit/constants.test.ts + download-engine（40 分片 / maxActive=32）
- [x] 直播有限时长录制（轮询刷新、时长上限、手动停止）— run 51961849055 + 集成测试
- [x] 多音轨 / 字幕选择与导出 — run 51961849055 + 集成 ffprobe 三流校验
- [x] 托盘常驻、关闭到托盘、剪贴板监听、通知 — P3
- [x] E2E（Playwright Electron）：内置浏览器 public/cookie/rotation/iv/referer/base64/hex、CDP 6 场景、应用 UI 全流程、手动导入 bad-length/手动密钥 — CI run 52042762709 全绿（checks + e2e embedded + cdp + app-ui）。修复记录：① `tests/e2e/expected-output.ts` 把 `iv` 误并入 `plain` 参考明文（iv 夹具源自 320x180 独立编码，与 plain 640x360 不同），Playwright `toEqual` 对约 1MB 不同 Buffer 做逐字节 diff 导致 worker 卡死（run 52037927576 超时）；现 iv 按 `iv/seg000.ts`、`iv/seg001.ts` 解密作参考（key=`keys/public.key`、IV=`0a0b0c0d0e0f1011121314151617181f`），大 Buffer 比较改为 `actual.equals(expected)`；② app-ui 连续手动导入产生两个同文案 Toast 触发 strict mode，toast 断言改用 `.last()`（run 52042130375 失败）；③ `ci.yml` 拆为 checks + e2e 三路矩阵，单 job 超时上限 20/35 分钟
- [x] GitHub Actions CI 与云打包配置：`.github/workflows/release.yml`、`electron-builder.yml`、`build/icon.*`、`scripts/checksums.mjs`（三平台产物 + SHA256SUMS）— release 工作流 run 52029511368 成功上传 streamsnifferd-win / mac / linux 三平台产物
- [x] 云打包产物下载与完整性：本地下载 `streamsnifferd-linux` 产物的 deb + AppImage，`sha256sum -c SHA256SUMS-linux.txt` 均 OK；deb 元数据/依赖完整，`app.asar` 可读出 `dist-node/main/index.js`、`dist/renderer/index.html` 与资源（39MB、6053 条目）。注：本机为 Android ARM64，x86-64 AppImage 无法本地启动。
- [x] 代码签名（2026-12-27 用户要求）：Windows 自签名证书 CN=Hrism37（公钥 `build/StreamSnifferD-CodeSigning.crt` 随产物上传；PFX 仅存 GitHub Secrets `WINDOWS_CSC_LINK` / `WINDOWS_CSC_KEY_PASSWORD`），`release.yml` 通过 `CSC_LINK`/`CSC_KEY_PASSWORD` 签名并用 `Get-AuthenticodeSignature` 校验安装包与 `win-unpacked/StreamSnifferD.exe`；macOS `identity: "-"` ad-hoc 签名，CI 用 `codesign --verify --deep --strict` 校验。边界：自签名未受信任前 SmartScreen/UAC 仍提示未知发布者；macOS 未 Developer ID 签名、未公证，Gatekeeper 仍提示；Linux 未签名。验证 run：见下方记录。
- [~] 打包产物启动 smoke：`release.yml` 增加了 Linux 下 `xvfb-run` + `APPIMAGE_EXTRACT_AND_RUN` 的 15s 启动 smoke 步骤，release run 52044055317 三平台（Windows/macOS/Linux）打包成功且 Linux smoke 通过（exit 124 = 15s 存活）。此前 52037949789 的 `bash -e` 提前退出已修正为 `set +e`；52042153911 的 macOS job 由于 GitHub arm64 runner 容量排队被取消，重跑成功。Windows/macOS 启动 smoke 仍需实际机器或后续 CI runner 验证（当前仅确认打包成功）。
- [ ] 用户验收场景全部通过（以 CI 报告为准）

### 可选 / 非 MVP
- [~] 本地 HTTP/HTTPS 代理抓包：仅设计，默认关闭，显式授权 + 本地 CA；代码在 P5 后另案
- [~] Android 版本：原“另案设计”已改为实现；见下方 A 子项

### A Android 原生版（2026-12-27 用户要求补齐）
- [x] 工程骨架：`android/`（AGP 8.7.3 / Kotlin 2.1.0 / Compose BOM 2024.12.01，minSdk 26 / targetSdk 34），图标、清单、资源
- [x] 核心：`hls/HlsParser.kt`、`keys/KeyFormat.kt`、`keys/Aes128.kt`、`net/Http.kt`、`net/SessionHeaders.kt`、`common/AppException.kt`
- [x] 嗅探：`sniff/SnifferCenter.kt`（WebView shouldInterceptRequest URL 捕获 + Cookie/Referer/UA），手动导入
- [x] 下载：`download/DownloadCenter.kt`（1–8 并发、重试、解密、续传、拼接、MediaStore 导出）+ `DownloadService` 前台服务
- [x] UI：`ui/StreamSnifferAppRoot.kt`（NavigationBar / NavigationRail 自适应）+ `SniffScreen` / `DownloadsScreen` / `SettingsScreen` / `ManualImportDialog` / `VariantDialog` / `Theme.kt`
- [x] 纯 JVM 单测（子代理 android-tests）：`HlsParserTest`（27 tests，新增 IV=0x 与 UUID KEYFORMAT）+ `KeyFormatAndAesTest`（17 tests）；子代理在 /tmp 用 Kotlin 2.1.0 + JUnit 4.13.2 跑通原 42 tests（新增 2 条待 CI 验证）
- [x] 修复：DownloadCenter pause→resume 竞态（join 旧 job + CoroutineStart.LAZY）、DownloadService `flags` 变量遮蔽（CI run 52053247423 报错）
- [x] CI：`.github/workflows/android.yml`（testDebugUnitTest + debug APK）、`release.yml` android job（release APK + 重命名）；子代理编写，YAML 经 python 校验
- [x] 签名 keystore 生成并配置 GitHub secrets：ANDROID_KEYSTORE_BASE64 / ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD（本机备份 `/root/.streamsnifferd-signing/android-release.jks`，权限 600；alias `streamsnifferd`，密码文件同目录 `android-release-password.txt`）
- [x] 云端构建验证：Android CI run 52054067042（9716611）成功（build job：`testDebugUnitTest` 44 tests 全过 + `assembleDebug` 成功）；桌面 CI run 52054067022 三路 E2E 全绿
- [x] 打 tag v0.1.0（本地 6494a81 / 远端 main bd25680 同树）触发 Release run 52054484585；Android job 12:07:35 成功，artifact `streamsnifferd-android` 6603512 bytes（zip）/ `app-release.apk` 7000610 bytes；win/linux artifact 也已上传，macOS job 排队中（GitHub Release 由 release job 在全部构建完成后发布）
- [x] APK 核对：`aapt dump badging` 包名 com.streamsnifferd.app、versionName 0.1.0、versionCode 1、compileSdk 35、minSdk 26、targetSdk 34；`apksigner verify --print-certs` 通过 v2 签名（v1/v3 false）、Signer DN `CN=StreamSnifferD, OU=Android, O=Hrism37, C=CN`、证书 SHA-256 `6a6aa615f941591631e70c88f738f9c13a58578d83ef8b4388ea0690e259ec46` 与本地 keystore 一致（RSA 2048）；APK SHA-256 `3cceb6aa8941c801ce838e08793412033d70e0782a68f67546a679a308f556fa`；已复制到 `/storage/emulated/0/DSH/StreamSnifferD/android/StreamSnifferD-v0.1.0-android.apk`
- [ ] 真机/模拟器验证 WebView 嗅探 + 下载流程
- [ ] 更新 README / PROGRESS / PLAN / docs/08 / TODO 的 Android 状态并同步到 `/storage/emulated/0/DSH/StreamSnifferD`

## 需求追踪矩阵（全量）

### 原始需求
| 编号 | 要点 | 阶段 | 状态 |
| --- | --- | --- | --- |
| R1 | 仅处理有权内容；仅 AES-128；不碰 DRM/付费墙/伪造授权；DRM 明确拒绝 | P1 | `[x]` 引擎明确拒绝 DRM，仅 AES-128 |
| R2 | 独立桌面应用、类 IDM；托盘、剪贴板、队列、多线程、续传、记录、速度/进度/ETA | P3/P4 | `[x]` UI/托盘/队列/32 并发/续传/速度/ETA 已实现，E2E 覆盖 |
| R3 | 主界面：嗅探、队列、密钥、日志诊断、设置 | P3 | `[x]` 六页面完成，app-ui E2E 通过 |
| R4 | 内置 Chromium 会话浏览器（WebContentsView），拦截 .m3u8/.mpd/.ts/.m4s/key/license | P2 | `[x]` embedded E2E 7 场景全部通过（public/cookie/rotation/iv/referer/base64/hex，CI run 52042762709） |
| R5 | 外部 Chromium CDP：监听 Network、读取 Cookie/请求头/响应体 | P2/P4 | `[x]` CDP 6 场景 E2E + 浏览器发现/启动 UI（run 51942332358） |
| R6 | 可选本地代理抓包：默认关闭、显式授权、本地证书、仅授权流量 | P5 | `[~]` 设计 |
| R7 | 手动导入：粘贴 m3u8 URL、Cookie、Referer、UA、密钥 | P3 | `[x]` UI 手动导入 + 手动密钥 + 单测 + app-ui E2E（run 52042762709） |
| R8 | 嗅探解析：Master/Media、EXT-X-KEY（METHOD/URI/IV/KEYFORMAT）、MEDIA-SEQUENCE、BYTERANGE、多码率、音轨、字幕 | P1 | `[x]` 解析器完成 |
| R9 | 直播/点播识别；直播有限时长录制 | P1/P4 | `[x]` 直播轮询刷新 + 时长上限 + 手动停止（集成 + run 51961849055） |
| R10 | 密钥自动使用当前会话请求（Cookie/Referer/UA/Origin/自定义头） | P2 | `[x]` HeaderScope 回放 + cookie/referer E2E 通过 |
| R11 | 密钥返回：16B 原始二进制 / Base64 / Hex；手动输入 Base64/Hex/本地文件并严格校验 16B | P1 | `[x]` 格式校验 + 手动密钥 API + UI 输入完成 |
| R12 | IV：优先 EXT-X-KEY，否则按媒体序列号（128-bit 大端） | P1 | `[x]` |
| R13 | 密钥轮换：不同分片不同 KEY URI/IV 分别处理 | P1 | `[x]` 集成测试覆盖 |
| R14 | 密钥失败诊断：403/401/CORS/格式/长度/DRM | P1/P3 | `[x]` KeyManager 错误码 + 队列/候选 UI 错误详情展示 |
| R15 | 分片队列、并发、重试、超时、断点续传、失败重试 | P1 | `[x]` |
| R16 | AES-128-CBC 原生加密库解密，不依赖 Web Crypto | P1 | `[x]` Node crypto |
| R17 | 合并 .ts 或 remux .mp4（本地 ffmpeg 或内置封装库） | P1 | `[x]` TS 合并 + ffmpeg remux（缺失时明确报错并降级） |
| R18 | 导出：文件名、进度、速度、剩余时间、错误日志 | P3 | `[x]` UI 队列/历史/日志展示，E2E 通过 |
| R19 | UI 嗅探面板：加密类型、密钥状态、分片数、预计大小；清晰度/音轨/字幕；手动粘贴/填密钥；复制调试信息；打开文件夹/下载记录 | P3/P4 | `[x]` 全部实现（音轨/字幕多轨合并 S14 已过；手动导入 E2E run 52042762709 通过） |
| R20 | 测试站：ffmpeg 生成 AES-128 HLS；Express/Nginx 模拟密钥接口：公开、Cookie、Referer、Base64、Hex、轮换、错误长度 | P1 | `[x]` 测试站与集成用例完成 |
| R21 | 验收：内置浏览器可播放 + 自动嗅探 + 继承会话 + 取密钥 + 下载 + 解密 + 合并可播放；Cookie/Referer 场景成功；错误密钥明确报错；DRM 标记拒绝并提示 | P4 | `[x]` E2E + 集成覆盖（CI run 52042762709 全绿；DRM 拒绝由单测/集成验证） |
| R22 | 架构：Electron+TS（采用）；模块划分完整；数据流明确；Cookie/Referer/UA/CORS/代理证书/权限/续传/并发/重试处理 | P1–P4 | `[x]` docs/01–03 + 实现一致 |
| R23 | 代码：错误处理、类型定义、日志级别、可配置并发/重试/超时 | P1–P3 | `[x]` 严格 TS + 错误码表 + JSONL 日志 + 设置 clamp |
| R24 | 先输出六项设计、确认后编码、按阶段给可运行代码与验证步骤 | P0–P4 | `[x]` 设计先行确认，分阶段交付与验证 |
| R25 | 系统托盘常驻、剪贴板监听、下载记录 | P3/P4 | `[x]` P3 实现 |

### 追加要求
| 编号 | 要点 | 阶段 | 状态 |
| --- | --- | --- | --- |
| A1 | 像 IDM 一样切换浏览器：Chrome / Yandex / Edge（及自定义 Chromium） | P4 | `[x]` 发现/启动/附加 + UI，run 51942332358 |
| A2 | 多线程下载，最多 32 线程（设置上限 32、校验与压测） | P1/P4 | `[x]` clamp 1..32 + 40 分片压力用例（maxActive=32） |
| A3 | 允许导入和导出 Cookie（Netscape / JSON，显式确认、权限 0600、脱敏） | P4 | `[x]` Netscape/JSON + 预览确认 + 0600 + 日志脱敏，E2E 冒烟 |
| A4 | 阅读并遵循设计规范 Skill 设计 UI/UX/排版 | P0/P3 | `[x]` 已加载 4 个相关 Skill，设计写入 docs/07 并按 token 实现；2026-12-27 追加 material-design-3-ui + refactoring-ui 复审（见 UI 复审记录） |
| A5 | 阅读并遵循子代理规范 Skill，按需部署子代理 | P1–P4 | `[x]` 已加载；本轮未部署子代理（由主代理完成，无委派记录） |
| A6 | 使用 gh api 推送到 GitHub，云打包/云编译，不在本地大编译 | P0b/P4 | `[x]` CI 云端构建已通；gh api 推送（/tmp/gh_push.py）；release.yml 三平台打包成功（52029511368 与 52044055317 均上传三平台产物，后者 Linux 启动 smoke 通过）；Linux 产物 checksum/结构已核对 |
| A7 | 工程文件放在本地 DSH 文件夹 | P0 | `[x]` `/storage/emulated/0/DSH/StreamSnifferD` |
| A8 | 设计目标与进度；每完成一项标记已完成；不遗漏要点 | 全程 | `[x]` 本看板建立 |

## 验收场景清单（最终以 CI 报告为准）

- [x] S1 内置浏览器打开测试站播放页，hls.js 播放成功，应用自动列出媒体（E2E）
- [x] S2 公开密钥：一键下载 → 解密 → 合并 → ffprobe 可播放（E2E + 集成）
- [x] S3 密钥需 Cookie：未登录失败提示 401/403；登录后成功（集成 + E2E cookie）
- [x] S4 密钥需 Referer：正确携带成功（CDP + embedded E2E + 集成）
- [x] S5 Base64 / Hex 密钥：均成功（CDP + embedded E2E + 集成）
- [x] S6 密钥轮换 / IV（显式 + 序列号推导）：分片正确解密（集成 + E2E rotation）
- [x] S7 错误长度密钥：明确 `KEY_LENGTH_INVALID`（16 字节校验）并停止（集成 + app-ui 手动导入 E2E）
- [x] S8 DRM 标记（SAMPLE-AES / KEYFORMAT：widevine 等）：明确拒绝并提示「不支持 DRM / 需授权」（集成 + 单测）
- [x] S9 手动粘贴 m3u8 + 手动密钥：成功（app-ui 手动导入 E2E + 手动密钥单测）
- [x] S10 并发上限 32 生效；暂停/恢复/断点续传/失败分片重试（单测 + 集成）
- [x] S11 外部浏览器（Chrome/Edge/Yandex，CI 以 Chromium 代替）CDP 附着并捕获（CDP E2E）
- [x] S12 Cookie 导入/导出往返正确、日志无明文 Cookie/密钥（单测 + app-ui E2E）
- [x] S13 直播录制限时停止并导出（集成 + 单测）
- [x] S14 音轨/字幕选择生效（集成 ffprobe 三流校验）
- [x] S15 云打包产物生成（GitHub Actions Artifact）— release run 52029511368 与 52044055317 均成功上传 win/mac/linux 三平台产物；Linux 产物 SHA256 核对通过，52044055317 Linux 15s 启动 smoke 通过
