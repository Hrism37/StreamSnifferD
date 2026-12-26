# 04 MVP 范围与分阶段计划

## 1. MVP 范围（做）与不做

**做（MVP = P0–P4）**
- 内置 Chromium 会话浏览器（WebContentsView + 持久分区 + 工具栏 + 权限默认拒绝 + UA 兼容）。
- 附加外部 Chromium（Chrome / Edge / Yandex / 自定义）CDP 观察与页面内桥接；浏览器切换器；专用 profile 启动。
- 请求嗅探与分类（m3u8 / mpd / ts / m4s / mp4 / key / license），媒体候选库与摘要（清晰度、加密类型、密钥状态、分片数、预计大小）。
- HLS 解析：Master / Media、STREAM-INF、EXT-X-KEY（URI/IV/KEYFORMAT）、MEDIA-SEQUENCE、BYTERANGE、MAP、轮换、VOD/EVENT/直播、独立音轨/字幕（P4）。
- 密钥管理：Observe → Refetch → In-page bridge → Manual；16 字节校验；raw/hex/base64 检测；IV 规则；轮换；错误分类。
- 下载引擎：队列、1–32 全局并发、重试、超时、分片/分片内续传、失败分片重试、暂停/恢复/取消、速度/进度/ETA。
- Node 原生 AES-128-CBC 解密；TS 合并；ffmpeg remux MP4（缺失时保留 TS）；输出元数据与历史记录。
- 本地测试站与自动化验收（P1 先行）。
- 桌面 UI（响应式，手机/平板/桌面窗口尺寸；遵循 `docs/07-ui-design.md`）、托盘、剪贴板监听（仅通知）、通知、历史。
- Cookie 导入/导出（Netscape/JSON）、安全存储、脱敏日志与诊断信息复制/导出。
- CI + 云打包（三平台），`gh api` 推送。

**不做（明确边界）**
- 任何 DRM（Widevine/FairPlay/PlayReady）解密或 key 授权绕过；license 请求自动模拟；付费墙/登录绕过。
- DASH 下载（仅识别并提示不支持）。
- 本地 HTTP/HTTPS 代理抓包实现（仅设计、P5 可选，默认关闭）。
- WebRTC / WebSocket / 直播流除 HLS 直播录制外的类型；HLS `SAMPLE-AES`；`EXT-X-SESSION-KEY` 的 DRM 变体处理（检测到即拒绝）。
- 云转码（只做 `-c copy` remux，不重编码）。
- 内置 ffmpeg 二进制（用户/系统提供路径；或后续单独下载器）。浏览器内置 Widevine 组件。
- Android 客户端编码（另案设计）。

## 2. 阶段计划与验收

### P0 设计文档（已完成）
- 产出 README、PROGRESS 与 docs/01–08。
- 验收：用户确认文档（UI 风格选型见 07）后进入 P0b。

### P0b 仓库与脚手架（不本地打包）
- 内容：GitHub 仓库 `Hrism37/StreamSnifferD`（`gh api` 建库并推送）；目录结构；package.json / tsconfig；ESLint + 规范化；Vitest 与 Playwright Electron 配置；最小 Electron 主进程 + preload + React 渲染；`.github/workflows/ci.yml`（lint、typecheck、单测）；`release.yml`（三平台 electron-builder 打包产物 + 摘要）。
- 验收：GitHub Actions CI 绿；云打包产出可下载（Windows/macOS/Linux）；本机只做轻量 `tsc`/测试，不跑打包。

### P1 本地测试站 + 核心引擎
- 内容：
  - `tools/test-station`：Express 服务 + ffmpeg 生成脚本 + hls.js 播放页 + 登录页（细节见 05）。
  - `src/main/hls`：PlaylistFetcher、HlsParser、DRMDetector。
  - `src/main/keys`：KeyManager、KeyStore。
  - `src/main/download`：DownloadScheduler、SegmentDownloader、Decryptor、Merger、Remuxer、TaskQueue/TaskStore（无 UI，可 CLI/测试驱动）。
  - 单测/集成测试覆盖 HLS 解析全部标签、密钥格式、错误码、并发上限、续传、解密正确性、字节级完整校验。
- 验收（自动化，本机可跑）：
  - `S1` 播放列表解析用例（Master/Media、所有标签、轮换、BYTERANGE、MAP）。
  - `S2` 测试站全流程：从公开 key 的 m3u8 下载、解密、合并，ffprobe 校验时长/编码，分片明文哈希 = 原始明文。
  - `S3–S7` Cookie / Referer / Base64 / Hex / 密钥轮换+IV 全部通过；错长度密钥返回 `KEY_LENGTH_INVALID`；`SAMPLE-AES` / 非 identity KEYFORMAT 返回 `DRM_DETECTED` 且不发起下载。
  - `S10` 并发池上限断言（并发热度 ≤ 32）、暂停/恢复、重试。
  - `S13` 直播限时录制（测试站直播模拟）。

### P2 会话嗅探层（内置浏览器 + 外部 CDP）
- 内容：EmbeddedBrowser（WebContentsView、工具栏 UI、persist 分区、权限处理、UA 兼容、清除会话）；CdpClient；SessionSniffer（debugger + CDP 统一事件归一化）；RequestClassifier；MediaLibrary；SessionHttp（Observed / ElectronSession / Node(I) / CdpInPage）；HeaderScope。
- 验收：
  - `S1'` 内置浏览器打开测试站 → 播放 → 候选自动出现（媒体类型/清晰度/加密/密钥状态/分片数/预计大小）。
  - `S3'` 测试站 Cookie 鉴权 key：内置浏览器登录后，Observe 直接拿到 key 或 Refetch 200；清除 Cookie 后失败提示。
  - `S5'` Base64/Hex key 响应自动识别；`S6'` 轮换。
  - 外部 CDP：CI 中用 Playwright/Chromium（专用 profile + 远程调试）替代 Chrome/Edge，跑通嗅探+key+下载；浏览器断开时优雅提示。
  - 所有请求回放头部符合 `docs/01` §7（测试断言不向无关主机发送自定义头）。

### P3 Electron 应用外壳与完整 UI
- 内容：主窗口（嗅探/下载/密钥/诊断/设置）、任务队列与历史 UI、托盘、剪贴板监听、通知、单实例、日志与诊断导出、设置存储、Cookie 服务、设计 token 落地。
- 验收：
  - Playwright Electron E2E：登录 → 播放 → 嗅探 → 选清晰度 → 下载 → 解密 → 合并 → 输出；ffprobe 校验。
  - 设计走查：紧凑/中等/扩展窗口宽度下 12 条 UX 状态（空、加载、成功、失败、禁用、选中、聚焦、长文本、大字号 200%、深色、局部失败、确认对话框）；无 emoji 图标；可键盘操作。
  - 诊断导出不含密钥/Cookie 明文（测试用正则扫描导出物）。
  - 托盘/剪贴板/通知冒烟（E2E 可选）。

### P4 浏览器切换、Cookie 导入导出、进阶与打包
- 内容：ExternalBrowserDiscovery、CdpLauncher、浏览器切换器 UI（Chrome/Edge/Yandex/自定义，含安装/运行/连接状态）；Cookie 导入/导出（Netscape/JSON、预览、0600、safeStorage）；独立音轨/字幕 mux；32 并发与压力测试；E2E 全链；electron-builder 三平台打包与签名说明。
- 验收：
  - `S11` 在 CI（Linux + Chromium）验证 CDP 附加与「在 Chrome 中打开」路径；浏览器发现单测覆盖 Win/mac/Linux 路径表。
  - `S12` Cookie 导出→导入往返一致；日志/任务/诊断扫描无明文。
  - `S14` 独立音轨/字幕输出 mp4 含多音轨或字幕轨（ffprobe 断言）。
  - `S15` 三平台云打包产物可下载、启动后能自检（最小 smoke）。
  - `S10'` 32 并发压力：吞吐与稳定性（无泄漏/句柄耗尽），暂停/恢复不损坏分片。

### P5 可选：本地代理（仅设计，MVP 外）
- 设计保留在 `docs/02` §5；后续另案实现要求：仅 127.0.0.1、显式开启 + 用户确认、不静默安装证书、仅记录声明域名、pinning 失败自动放弃、不采集无关流量。

### Android（另案设计）
- 仅在 `docs/08` 给出技术选型、会话来源、限制与阶段建议；不在 MVP 交付。

## 3. 每阶段完成标准（Definition of Done）
- 代码：类型完整、无 `any` 滥用、错误处理覆盖、关键路径有测试；配置项有范围校验；日志脱敏。
- 测试：对应验收场景有自动化（单元/集成/E2E 视阶段）；CI 绿。
- 文档：更新 `PROGRESS.md` 勾选与 `docs/` 变更；接口变更同步 `src/shared` 类型。
- 人工：本机轻量验证（不打包），记录实际运行结果与未验证项。

## 4. 本地验证命令规划（轻量）
- `pnpm typecheck`、`pnpm lint`、`pnpm test`（Vitest，不含 E2E 重型依赖）。
- `pnpm test:station`：启动测试站并跑集成用例（只需 Node + ffmpeg）。
- E2E（`pnpm test:e2e`）建议在 CI 或本机允许时跑；若本机资源不足，标明「由 CI 验证」。
- 不执行 `electron-builder` / 安装 Windows 工具链等重型步骤。

## 5. 里程碑顺序与依赖
```
P0 docs ─▶ P0b repo+CI ─▶ P1 test-station & core engine ─▶ P2 sniffing layer ─▶ P3 shell+UI ─▶ P4 browser switch/cookie/packaging ─▶ P5(optional)
```
P1 的引擎接口（`SessionTransport`、`PlaylistFetcher`）先以手工导入/测试站 HTTP 实现，P2 时替换为会话传输，不返工核心下载/解密逻辑。
