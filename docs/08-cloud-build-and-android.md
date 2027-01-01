# 08 GitHub 云构建与 Android 版本说明

## 1. 推送与仓库创建（用 `gh api`，不在本地跑构建）

已确认的账号：运行 `gh api user` 得到登录名 **Hrism37**（`gh auth status` 里显示的 had0721 是配置里的旧名，以 API 返回为准）。计划仓库：`Hrism37/StreamSnifferD`，默认 **public**（免费 Actions 分钟数充足；若用户要求私有则改为 private，但免费额度有限）。

创建与首推（在项目目录执行）：

```bash
# 1) 创建仓库（已存在会返回 422，可忽略或改用 PATCH）
gh api -X POST /user/repos \
  -f name=StreamSnifferD \
  -f description="StreamSnifferD — 桌面端 HLS 媒体嗅探与下载工具（仅授权内容，AES-128）" \
  -F private=false \
  -F auto_init=false
# 2) 初始化本地仓库并首推
git init -b main
git add -A
git commit -m "chore: initial design docs and progress board"
# 3) 配置 remote（推荐用 gh auth setup-git 让 gh 的凭据助手接管，不在 remote URL 里写 token）
git remote add origin "https://github.com/Hrism37/StreamSnifferD.git"
gh auth setup-git
git push -u origin main
```

后续提交用普通 `git push`（remote 已含凭据时不再交互；避免把 token 写进仓库文件）。也可用 `gh api --method PUT /repos/.../contents/<path>` 单独上传文件（小文件），但批量代码用 git push 更可靠。CI 失败从日志排查：

```bash
gh run list --repo Hrism37/StreamSnifferD --limit 5
gh run view <run-id> --repo Hrism37/StreamSnifferD --log-failed
```

## 2. GitHub Actions 工作流

### `.github/workflows/ci.yml`（每次 push / PR）
- 实际落地为两个 job（均 `ubuntu-latest`、Node 24、ffmpeg）：
  - `checks`（timeout 20 分钟）：install → lint → typecheck → fixtures → `pnpm test`（单元 + 测试站集成）→ build。
  - `e2e`（timeout 35 分钟，矩阵并行 `spec: [embedded, cdp, app-ui]`）：install → fixtures → build → 安装 xvfb + Playwright Chromium → `xvfb-run -a pnpm exec playwright test tests/e2e/<spec>.spec.ts`。拆并行原因：单 worker 跑 15 个 Electron E2E 超过单个 job 20 分钟上限（run 52035474171 被取消）。
- 缓存：pnpm store + ffmpeg 不需要缓存；fixtures 每次生成（幂等）。
- 超时：`checks` 20 分钟、`e2e` 每个矩阵 job 35 分钟；concurrency 取消同一 ref 的旧 CI run。
- 2026-12-27 验证记录：CI run 52042762709 全绿（checks + e2e embedded / cdp / app-ui）。此前 run 52037927576 的 embedded 在 iv 场景挂起是 `tests/e2e/expected-output.ts` 参考明文错误导致大 Buffer `toEqual` diff 卡死（已改为按 iv 分片解密参考 + `Buffer.equals`）；run 52042130375 的 app-ui 失败是连续手动导入产生两个同文案 Toast 触发 strict mode（断言改用 `.last()`）。

### `.github/workflows/release.yml`（tag `v*` 或手动 `workflow_dispatch`）
- 矩阵：`windows-latest`（win）/ `macos-latest`（mac）/ `ubuntu-22.04`（linux）。
- 步骤：checkout → pnpm install → `pnpm build` → `pnpm exec electron-builder --publish never --win|--mac|--linux` → `node scripts/checksums.mjs release <platform>` 生成 `SHA256SUMS-<platform>.txt` → Linux 用 `xvfb-run` + `APPIMAGE_EXTRACT_AND_RUN=1` 对 AppImage 做 15s 启动 smoke（超时退出码 124 视为稳定存活，日志出现 FATAL 则失败）→ `actions/upload-artifact` 上传安装包与校验文件；tag 推送时另起 release job 用 `gh release create/upload` 发布到 GitHub Release（`workflow_dispatch` 只上传 Artifact）。
- 配置（已落地 `electron-builder.yml`）：`appId: com.streamsnifferd.app`；`productName: StreamSnifferD`；files 仅 `dist/**/*`、`dist-node/**/*`、`package.json`；`asar: true`；不打包 ffmpeg；图标 `build/icon.{ico,icns,png}`；macOS `hardenedRuntime: false`、`identity: "-"`（ad-hoc 签名）；Linux 目标 AppImage/deb；输出目录 `release/`。
- 代码签名（2026-12-27 用户要求落地）：Windows 使用自签名证书 CN=Hrism37（有效期 10 年，至 2036-12-24；公钥证书 `build/StreamSnifferD-CodeSigning.crt` 在仓库并随产物上传），PFX 只存 GitHub Secrets `WINDOWS_CSC_LINK`（base64）/ `WINDOWS_CSC_KEY_PASSWORD`；`release.yml` 的 Package 步骤注入 `WIN_CSC_LINK`/`CSC_KEY_PASSWORD`（Win 读取 `WIN_CSC_LINK`，macOS 仅读 `CSC_LINK`，这样 mac 不会被空值影响），随后用 `Get-AuthenticodeSignature` 校验 NSIS 安装包与 `win-unpacked/StreamSnifferD.exe` 已签名且签名者 CN 为 Hrism37（自签名受信任前状态为 `UnknownError`，属正常）。macOS 用 `identity: "-"` 做 ad-hoc 签名，CI 用 `codesign --verify --deep --strict` 验证。限制：自签名未受信任仍触发 SmartScreen/UAC 提示；macOS 非 Developer ID 签名、未公证，Gatekeeper 仍提示；Linux 产物未签名。换成真实签名：把 `WINDOWS_CSC_LINK` 替换为真实 PFX；macOS 需配置 Developer ID 证书并去掉 `identity: "-"`、按需配置 notarize。
- 产物（`artifactName: ${productName}-${version}-${os}-${arch}.${ext}`）：`StreamSnifferD-0.1.0-win-x64.exe`、`StreamSnifferD-0.1.0-mac-universal.dmg` / `.zip`、`StreamSnifferD-0.1.0-linux-x64.AppImage` / `.deb` + `SHA256SUMS-<platform>.txt`。下载后本地不构建，直接在目标机器安装验证。
- 2026-12-27 验证记录：release run 52029511368 成功上传 `streamsnifferd-win`（125MB）/ `streamsnifferd-mac`（449MB）/ `streamsnifferd-linux`（235MB）三平台产物；本地下载 Linux 产物并核对 SHA256（deb、AppImage 均 OK），检查 deb 依赖/图标/desktop 与 `app.asar` 内含 `dist-node/main/index.js`、`dist/renderer/index.html`。本机为 Android ARM64 无法运行 x86-64 AppImage，启动 smoke 交由 release.yml 的 Linux xvfb 步骤验证。release run 52042153911：Linux（含 15s smoke）与 Windows 成功，macOS job 排队阶段被 GitHub 取消（check-run 注释 “The job was not acquired by Runner of type hosted even after multiple attempts”，arm64 runner 容量限制）；已改脚本 `set +e` 收 timeout 的 124 退出码，重跑 run 52044055317 三平台（Windows/macOS/Linux）全部成功、Linux 15s 启动 smoke 通过。

## 3. 云构建下的 E2E 注意
- Electron 在 Linux runner 需要 xvfb 与若干库（`libgtk-3-0 libnss3 libasound2 libgbm1` 等）；Playwright 的 Electron 支持可直接 `_electron.launch`。
- 外部浏览器 CDP 场景：用 Playwright 自带 Chromium + `--remote-debugging-port` + 专用 user-data-dir，避免 runner 上没有 Chrome；Windows/macOS 上本步骤可跳过。
- 直播/慢速用例用小参数（10–20s 内完成）；flaky 用例固定种子/确定性延迟；整体 CI < 15 分钟。

## 4. 本机（平板）纪律
- 本地只运行：`pnpm typecheck`、`pnpm lint`、单测（Vitest，纯 Node）、测试站（Node + 系统 ffmpeg），以及不依赖 Chromium 的轻量集成测试。
- 不在本机跑：electron-builder 打包、完整 Playwright/Chromium 安装、大规模 E2E。这些由 Actions 执行，结果记录进 `PROGRESS.md` 并附运行链接/结论（不用把 CI 日志全文贴进回复）。
- 若必须在本地验证 E2E，先确认资源并只跑单场景；未跑的场景在进度中标明「由 CI 验证」。

## 5. Android 版本（2026-12-27 已实现 MVP，Kotlin + Jetpack Compose）

> 状态更新：用户要求补齐 Android 原生版后，已按本节设计与 DSH 设计 Skill（android-app-design / material-design-3-ui / refactoring-ui 等）实现 `android/` 模块并接入云端构建。以下是原始设计依据与当前实现边界。

**目标定位**：Android 上同样实现「会话内嗅探 + HLS AES-128 下载/解密/合并」，但受系统限制，实现路径与桌面不同。

### 5.1 技术选型
- **Kotlin + Jetpack Compose**（Material 3，手机/平板自适应，遵循 `android-app-design` 技能）；最低 Android 8.0（API 26），目标 API 34+。
- 内置会话：`WebView`（系统 WebView / Chrome 内核），`WebViewClient.shouldInterceptRequest` 拦截播放列表/key/分片请求并自动附带 WebView 的 Cookie（`CookieManager`）；JS 注入桥接读取播放器已取变量（谨慎，仅用于用户授权内容）。
- 网络：OkHttp（下载/重试/续传）；密钥/分片使用从 WebView 导入的 Cookie 头 + UA + Referer + Origin。
- 下载/解密：OkHttp 流式 + `javax.crypto` AES/CBC/PKCS5Padding；分片写应用私有目录；前台服务（`ForegroundService` + 通知）保证后台不中断；合并用纯 Java 拼接或 MediaMuxer（MP4 remux 可用 MediaMuxer；TS 合并直接文件拼接；音频/字幕 mux 用 MediaMuxer 或 ffmpeg-kit 可选，注意 ffmpeg-kit 已停止维护与许可问题，需评估）。
- 进度/Wi-Fi 锁/省电白名单说明；存储用应用私有目录 + 用户选择的 SAF 导出到公共目录（`MediaStore.Downloads` 或 SAF）。

### 5.2 会话来源与限制
1. **内置 WebView（主路径）**：应用内打开目标页登录/播放；拦截请求 URL/头/响应体（`shouldInterceptRequest` 能读 response stream，但 `WebResourceRequest` 的头/方法在部分 WebView 版本有差异，需实测）。WebView 的 Cookie 可通过 `CookieManager.getCookie(url)` 获取并按域发送。
2. **外部浏览器**：Android 无通用 CDP 接入；无法附加到 Chrome app。替代：用户分享链接到本应用（Intent 接收），或通过本地 VPN 代理（`VpnService`）抓包——需要 MITM CA 与用户显式授权，安全与隐私成本高，仅设计不作 MVP；非 root 下没有其它可靠路径。
3. **手动导入**（兜底）：粘贴 m3u8 URL + Cookie/Referer/UA + 手动 key（Base64/Hex/文件）。
4. 与桌面一致：不提供 DRM 绕过；遇到非 AES-128/非 identity KEYFORMAT 停止并说明。移动网络下分片 32 并发需谨慎限流（默认更保守，如 6–8）。

### 5.3 阶段建议（另案）
- A1（2–3 周）：Compose 骨架 + 内置 WebView 嗅探 + HLS 解析/AES-128 解密/合并（用同一测试站远端版）+ 队列/通知；仅 CPU/内存受限时测试。
- A2：Cookie/手动 key UI、历史、导出 SAF、前台服务恢复；平板布局。
- A3（可选）：VpnService 代理抓包（需独立安全评审与用户确认）或改用「分享链接到应用」的受限路径。
- 长期：不承诺与桌面 100% 功能对等（尤其外部浏览器附加）。

### 5.4 与桌面共享
- HLS 解析、密钥格式检测、IV/轮换规则、错误码表、测试矩阵可作为跨端契约（Kotlin 重写或通过 Kotlin Multiplatform 共享纯逻辑，MVP 桌面不引入 KMP 复杂度）。
- 测试站（`tools/test-station`）可被 Android 模拟器/真机通过局域网访问（注意绑定地址与 CORS 配置）。

### 5.5 当前实现（android/ 模块）
> 2027-01-01 更新：本节旧的「1–8 并发、不支持 fMP4/直播/多轨」描述已过时，最新实现边界见文末 §7。
- 工程：AGP 8.7.3 / Kotlin 2.1.0 / Compose BOM 2024.12.01，minSdk 26 / targetSdk 34；Gradle 由 CI 的 `gradle/actions/setup-gradle@v4`（8.9）驱动，仓库不提交 wrapper jar；本机无 Android SDK，不在本地编译。
- 纯 Kotlin 核心：`hls/HlsParser.kt`（主/媒体播放列表解析、BYTERANGE、EXT-X-MAP、AES-128 key/IV；`IV=0x...` 已支持）、`keys/KeyFormat.kt` + `keys/Aes128.kt`（hex/Base64/data URI、IV 显式或 media sequence 大端、AES/CBC/PKCS5Padding）、`net/Http.kt`（OkHttp + Cookie/Referer/UA/Origin 会话头）。
- 嗅探：`sniff/SnifferCenter.kt` 通过内置 WebView 的 `shouldInterceptRequest` 捕获 `.m3u8` / `.mpd` / 许可地址；行为是 URL 级拦截（不读取响应体），随后用 WebView 的 `CookieManager.getCookie` 与拦截头去重取播放列表；DASH/DRM 直接标为不支持。另有手动导入对话框（URL/Referer/Cookie/UA/手动 key）。
- 下载：`download/DownloadCenter.kt` 分片并发（默认 6，可 1–8）、最多 3 次重试（仅 retryable，400×attempt² ms 退避）、Range 下载、AES-128 解密、逐分片落盘可续传、顺序拼接导出到应用外部下载目录 + MediaStore（Android 10+）「下载/StreamSnifferD」；`DownloadService` 前台服务 + 通知。暂不支持 fMP4/EXT-X-MAP、直播流（缺 EXT-X-ENDLIST）、独立音轨/字幕、DRM。
- UI：`ui/StreamSnifferAppRoot.kt` 三页（嗅探/下载/设置），<600dp 用 NavigationBar、≥600dp 用 NavigationRail；嗅探页 WebView 常驻（切页仅透明度 0 + 清语义 + 拦截触摸）以保持登录/播放状态；MaterialTheme 语义色（浅色/深色）；`ManualImportDialog` / `VariantDialog`；设置页并发、清除 Cookie/WebStorage/嗅探/历史；下载任务状态、进度、暂停/继续/重试/取消/分享。
- 测试：`android/app/src/test/.../hls/HlsParserTest.kt`（27 tests）与 `keys/KeyFormatAndAesTest.kt`（17 tests），CI 的 `gradle testDebugUnitTest` 运行；APK 由 `android.yml`（debug）与 `release.yml` 的 android job（release，配置 `ANDROID_KEYSTORE_*` secrets 时使用上传的 keystore + alias `streamsnifferd` 签名，否则 debug 签名并警告）构建。
- 已知限制（MVP）：DASH、fMP4、直播、独立音轨/字幕、DRM 明确提示不支持；Android 无法附加外部 Chrome（无通用 CDP）；VpnService 抓包仅设计；未在真实设备上人工验证 WebView 嗅探/DL 流程（等待真机/模拟器验证）。

## 6. 许可与 NOTICE
- 应用与代码采用 MIT 许可（2026-12-27 用户确认；见仓库根 `LICENSE`，Copyright © 2026 Hrism37；`package.json` `license` 为 `MIT`）。
- 依赖许可：Electron（MIT）、React（MIT）、hls.js（Apache-2.0，仅测试页）、Express（MIT）、undici（MIT）、lucide-react（ISC）、zod（MIT）。electron-builder（MIT）。
- 若参考了任何开源项目设计思路，在 `NOTICE.md` 注明项目与用途，不复制受限代码。

## 7. 2027-01-01 双端恢复与补齐

- 桌面端：恢复被 8769b59 删除的 Electron/React 源码、测试、脚本与桌面 workflow；`release.yml` 合并为 Windows/macOS/Linux + Android 的完整发布流程，`ci.yml` 恢复 lint/typecheck/单测集成/build 与 embedded/cdp/app-ui 三路 E2E。
- Android 后端：HLS 解析支持 EXT-X-MEDIA 独立音轨/字幕与 fMP4（EXT-X-MAP）；移除 LL-HLS 标签拒绝逻辑（忽略不完整分片标签，仅下载完整分片）；直播播放列表轮询录制并支持时长上限/15 秒无新分片停止；AES-128 手动密钥、密钥轮换、BYTERANGE、断点续传、失败重试。
- Android 下载：并发 1–32（默认 8）、重试 0–20（默认 5）、超时 5–120 秒（默认 30）、直播最长录制 1–86400 秒（默认 1800）；fMP4 输出 .mp4，TS 输出 .ts；独立音轨与 WebVTT 字幕分别导出（不混流），附加轨道失败只记录警告、不让主视频失败；速度/ETA/格式/直播/音轨字幕路径写入任务与历史 JSON。
- Android 会话：新增 `CookieStore`（JSON/Netscape 导入导出、同步 WebView、私有存储、下载请求回退合并）、`BrowserLauncher`（Chrome/Edge/Yandex 打开当前地址，安装包名查询）、`ClipboardMonitor`（仅识别剪贴板中的 m3u8/mpd 链接）；外部浏览器不共享 App 登录态已在 UI 明示。
- Android UI：改为 1DM 风格下载首页优先，底部/侧边导航为「下载 / 浏览器 / 设置」；下载页列表化并显示状态、进度、速度、ETA、格式、直播、音轨/字幕分享；浏览器页保留常驻 WebView，新增剪贴板/手动导入、外部浏览器菜单与可折叠嗅探面板；下载选项弹窗支持清晰度、音轨、字幕选择；设置页支持并发/重试/超时/直播上限、Cookie 导入（文本/文件）/导出/清除、隐私与历史；浅深色独立语义配色，触控目标≥48dp，宽屏内容限宽约 720dp。
- 版本：桌面 `package.json` 与 Android `versionName` 升至 `0.2.0`（Android `versionCode = 3`）。
- 未验证项：未在本地编译/运行 Android；真机 WebView 嗅探、MediaStore 导出、分享、直播录制与文件播放需安装 APK 后人工确认；Windows/macOS 安装启动仍需真实机器验证；CI 仅验证编译、测试与 Linux 15 秒 smoke。

## 8. 2027-01-01 Android 浏览器页修复（0.2.1）

- 问题：Android「浏览器」页在真机上只看到空白内容/空状态提示，看不到地址栏和导航。原实现把 WebView 与工具栏放在带 `graphicsLayer` 的同一浏览器组合中，启动页也仅覆盖在空白 WebView 之上，容易互相遮挡。
- 修复：`StreamSnifferAppRoot` 去掉 `graphicsLayer`；浏览器标签页顶部改由 Scaffold `topBar` 承载 `BrowserTopBar`（地址栏、前往、前进/后退、菜单：刷新/回到首页/手动导入/清空嗅探结果/外部浏览器）；切到其他标签页时用不透明 `Surface` 覆盖，并以 `INVISIBLE` 保留 WebView 登录/播放状态；`SniffScreen` 始终保留 WebView 组合，但在 `pageUrl` 为空时隐藏 WebView 并显示 `BrowserStartPage`（搜索、搜索引擎切换、常用网站）；`SnifferCenter` 新增 `clearPage()` 并在 `about:blank` 时清空页面地址。
- 版本：Android `versionCode = 4` / `versionName = 0.2.1`。
- 单测：新增 `BrowserSearchTest`，覆盖空白输入、http/https/about、域名/IP/localhost 自动补 https，以及中英文搜索词按所选搜索引擎编码。
- 云端验证：Android CI run `53088497281`、CI run `53088497270`（commit `16ac629`）通过；`testDebugUnitTest` + `assembleDebug` 成功，桌面检查与三路 E2E 通过。
- 发布：tag `v0.2.1`（commit `dd1abf7`）的 Release run `53088870694` 成功；Android APK `StreamSnifferD-v0.2.1-android.apk` 为 `0.2.1` / `versionCode 4`，SHA-256 `2b6154722372fd57ca399ba79a2d9a251adcd6834a6c160bdc24f0293f4ef9e1`，已同步到手机交付目录。桌面产物未改代码，仍为 `0.2.0` 文件。
- 未验证项：真机 WebView 显示、键盘与导航栏层级需安装 APK 人工确认。

## 9. 2027-01-01 Android 浏览器搜索崩溃修复（0.2.2）

- 问题：真机反馈点搜索/打开网页时 App 直接退出，无法返回网页内容。定位到 WebView 的 `shouldInterceptRequest` 会对每个普通资源请求调用 `SnifferCenter.onWebRequest`（同步取 Cookie、写 CookieStore），阻塞 WebView 网络线程；同时未处理 WebView 渲染进程崩溃，默认行为会结束宿主 App。
- 修复：`shouldInterceptRequest` 仅对 m3u8/m3u/mpd/DRM 许可地址进入嗅探；`SnifferCenter.onWebRequest` 同样先做 URL 快筛，播放列表请求优先使用请求头 Cookie 与内存仓库，不在请求线程调用 WebView CookieManager；新增 `onRenderProcessGone` 返回 `true`，清理页面后重建 Activity；浏览器仍是系统 Android System WebView（Chromium 内核），不是自研渲染引擎。
- UI：移除新标签页里重复的搜索框和搜索引擎按钮，统一使用顶部地址栏（后退/前进/地址/搜索/菜单）；菜单增加搜索引擎切换（百度/必应/Google）；快捷网站保留；主框架网页加载失败显示错误提示。
- 版本：Android `versionCode = 5` / `versionName = 0.2.2`。
- 云端验证：Android CI `53093397355`、CI `53093397314` 通过（commit `a7fa292`）；Release `53093587300` 成功（tag `v0.2.2`）。
- 发布：APK `StreamSnifferD-v0.2.2-android.apk`，`versionName=0.2.2` / `versionCode=5`，SHA-256 `7be075d1b2dfe00be8fb2ff1cdf0c016a3e5fe661bac308aa7773823594a3f8c`，已同步到 `/storage/emulated/0/DSH/StreamSnifferD/`；桌面产物未改代码，仍为 `0.2.0` 文件。
- 未验证项：真机搜索加载、WebView 渲染崩溃兜底与中文输入法需安装 APK 人工确认。
