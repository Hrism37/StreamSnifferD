# 01 架构与模块职责

## 1. 技术选型

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 桌面壳 | **Electron + TypeScript**（主进程 Node.js） | 一个运行时同时提供内置 Chromium（WebContentsView）、完整 Cookie jar、Chromium 网络栈（`net.request` / `session.fetch`）、CDP 调试器，以及成熟的系统托盘/剪贴板/通知 API。Tauri 用系统 WebView，无法稳定提供「内置 Chromium + 统一 CDP + HTTP 会话栈」；CEF 自建壳工作量远大于 Electron。 |
| 渲染层 | React 19 + Vite + 纯 CSS 设计 token（少量自建组件，lucide-react 图标） | 不引入大型 UI 框架，便于严格执行 `docs/07-ui-design.md` 的设计 token；打包体积小。 |
| 下载/解密 | Node 24 内置 `http/https/undici` + `crypto`（AES-128-CBC） | 32 并发是 I/O 并发，Node 原生足够；crypto 走 libuv 线程池，流式处理不占内存。 |
| 合并/转封装 | 外部 `ffmpeg`（用户/系统提供，可配置路径）；无 ffmpeg 时 TS 拼接降级 | 不在仓库内置二进制，规避体积与许可证问题；`-c copy` 无损 remux。 |
| 存储 | JSON 文件 + 原子重命名（任务/设置/记录），密钥与 Cookie 快照用 Electron `safeStorage` 加密 | 避免 `better-sqlite3` 等原生模块带来的云构建 ABI 问题；数据量级（任务、记录）用文件完全够用。 |
| 测试 | Vitest（单测/集成）+ Playwright Electron（E2E） | CI 上可真实启动 Electron + 本地测试站。 |
| 打包 | electron-builder（GitHub Actions 三平台矩阵） | 见 `docs/08-cloud-build-and-android.md`。 |

非目标：不重新实现浏览器、不内置 DRM、不解协议层的 TLS 指纹反制（采用「页面内 fetch 桥接」继承浏览器自身网络栈来规避）。

## 2. 进程与线程模型

```
┌────────────────────────── Electron 主进程（Node.js） ──────────────────────────┐
│ 引擎：SessionManager / Sniffer / PlaylistParser / KeyManager /               │
│       DownloadScheduler(≤32) / Decryptor / Merger / Remuxer / Store / Logger │
│ 窗口：MainWindow（控制中心）、BrowserWindow（内置会话浏览器）                 │
│       └─ WebContentsView（目标网站，持久 partition）                         │
│ 托盘 / 剪贴板 / 通知                                                          │
└───────────────▲──────────────────────────────▲────────────────────────────────┘
                │ 类型化 IPC（preload contextBridge）│ 子进程 spawn（ffmpeg，参数数组，无 shell）
        ┌───────┴────────┐              ┌────────┴────────┐
        │ 主窗口 Renderer │              │ 浏览器工具栏 UI │
        │ (React, 沙箱)   │              │ (React, 沙箱)   │
        └────────────────┘              └─────────────────┘
```

- 下载并发在**主进程事件循环**中调度，单任务内分片级并行；全局并发池 1–32（默认 8），所有任务共享，最多同时 32 个分片请求在飞。
- 解密/哈希用 `crypto` 流式 API，不阻塞 UI；`ffmpeg` 单独子进程，参数数组传递（不走 shell）。
- 主窗口纯 UI，不具备 Node 权限：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；只通过 preload 暴露的白名单 API 交互。
- 内置会话浏览器使用独立持久分区 `persist:streamsniffer-embedded`，与 UI 渲染隔离。

## 3. 架构图

```mermaid
flowchart TB
  subgraph BrowserLayer["会话层（Session Layer）"]
    EB["内置浏览器<br/>BrowserWindow + WebContentsView<br/>partition: persist:streamsniffer"]
    XB["外部浏览器<br/>Chrome / Edge / Yandex<br/>CDP: 9222"]
    MP["手动导入<br/>URL / Cookie / Referer / UA / Key"]
    PX["本地代理（可选，非 MVP，默认关闭）"]
  end

  subgraph Sniff["观察层（Observe）"]
    CDP["统一 CDP 观察器<br/>Network.requestWillBeSent / responseReceived / loadingFinished"]
    CLS["RequestClassifier<br/>m3u8 / mpd / ts / m4s / key / license"]
    LIB["MediaLibrary 候选媒体库"]
  end

  subgraph Parse["解析层"]
    PF["PlaylistFetcher（会话内）"]
    HP["HlsParser<br/>Master / Media / KEY / BYTERANGE / MAP"]
    DD["DashDetector / DRMDetector"]
  end

  subgraph SessionIO["会话 HTTP 传输层"]
    T1["① 观察到的响应体<br/>（key / playlist 直接复用）"]
    T2["② 原生会话重取<br/>Electron session / Node + Cookie 快照"]
    T3["③ 页面内 fetch 桥接（CDP Runtime.evaluate）"]
  end

  subgraph Engine["下载引擎"]
    TQ["TaskQueue + 调度器（并发 1–32）"]
    KM["KeyManager<br/>观察 / 重取 / 桥接 / 手动<br/>校验 16B / IV / 轮换"]
    SD["SegmentDownloader × N<br/>重试 / 超时 / Range 续传"]
    DEC["Decryptor<br/>AES-128-CBC (crypto)"]
    MRG["Merger<br/>concat .ts / .m4s"]
    FF["ffmpeg remux → .mp4<br/>音轨 / 字幕"]
  end

  subgraph Infra["基础设施"]
    ST["Store（JSON 原子写）<br/>Settings / Tasks / History / Keys(safeStorage)"]
    LG["Logger（JSONL 轮转 + 脱敏）"]
    DI["Diagnostics（复制调试信息 / 导出包）"]
    IPC["类型化 IPC 网关（zod 校验）"]
  end

  UI["主窗口 UI：嗅探 / 队列 / 密钥 / 诊断 / 设置"]
  TRAY["托盘 / 剪贴板 / 通知"]

  EB -->|webContents.debugger| CDP
  XB -->|WebSocket| CDP
  CDP --> CLS --> LIB
  CLS --> PF
  PF --> T1 & T2 & T3
  T1 --> HP
  T2 --> HP
  T3 --> HP
  HP --> DD
  LIB -->|用户选择清晰度/音轨/字幕| TQ
  TQ --> KM
  KM --> T1 & T2 & T3
  TQ --> SD
  SD -->|加密分片 .enc.part| DEC -->|明文分片| MRG --> FF
  TQ --> ST
  KM --> ST
  SD --> LG
  ST --> IPC --> UI
  LG --> DI --> UI
  UI --> IPC --> TQ
  TRAY --> UI
```

## 4. 模块清单与职责

> 路径为规划路径（P0b/P1 开始创建），接口约定见 §5。

| 模块 | 规划路径 | 职责 | 阶段 |
| --- | --- | --- | --- |
| **SessionManager** | `src/main/session/SessionManager.ts` | 管理会话来源（embedded / cdp:chrome / cdp:edge / cdp:yandex / cdp:custom / manual），为每个候选媒体记录会话上下文；生命周期与浏览器窗口绑定 | P2/P4 |
| EmbeddedBrowser | `src/main/session/EmbeddedBrowser.ts` | 创建 BrowserWindow + WebContentsView 工具栏；导航/后退/前进/刷新/URL 栏；持久 partition；权限处理器默认拒绝地理位置/通知/摄像头等；UA 兼容模式 | P2 |
| ExternalBrowserDiscovery | `src/main/session/ExternalBrowserDiscovery.ts` | 发现 Chrome/Edge/Yandex/自定义 Chromium 安装路径与版本（Win/macOS/Linux）；列出「运行中 / 可启动」状态 | P4 |
| CdpLauncher | `src/main/session/CdpLauncher.ts` | 以专用 user-data-dir + `--remote-debugging-port` 启动外部浏览器；或附加到用户已开启调试端口的浏览器；**Chrome 136+ 默认 profile 不允许调试端口，必须专用目录** | P4 |
| CdpClient | `src/main/session/CdpClient.ts` | WebSocket 连接 `/json/version`、`Target.attachToTarget`、启用 Network/Page/Runtime；`getResponseBody`、`getAllCookies`、`Runtime.evaluate`；自动重连与超时 | P2/P4 |
| **SessionSniffer** | `src/main/sniffing/SessionSniffer.ts` | 统一消费内置 `webContents.debugger` 与外部 CDP 的 Network 事件；维护「页面 → 请求 → 媒体候选」关联；捕获 key 响应体；去重；发出候选更新事件 | P2 |
| RequestClassifier | `src/main/sniffing/RequestClassifier.ts` | 按 URL/Content-Type/响应首字节识别 master/media playlist、mpd、分片（ts/m4s/mp4/init）、key、license 端点；识别分片所属播放列表 | P2 |
| MediaLibrary | `src/main/sniffing/MediaLibrary.ts` | 候选媒体列表（内存 + 持久化最近记录）；清晰度/音轨/字幕摘要；DRM/错误状态；清理与去重 | P2/P3 |
| PlaylistFetcher | `src/main/hls/PlaylistFetcher.ts` | 通过会话传输取播放列表文本（Observe 失败时 Refetch）；补全相对 URI；大小上限与超时 | P1/P2 |
| **HlsParser** | `src/main/hls/HlsParser.ts` | 解析 Master（STREAM-INF / MEDIA / SESSION-KEY）与 Media（EXTINF / KEY / BYTERANGE / MAP / MEDIA-SEQUENCE / DISCONTINUITY / ENDLIST / PLAYLIST-TYPE）；输出变体、分片、每个分片的有效 Key 与 IV；DRM 标记 | P1 |
| DashDetector | `src/main/sniffing/DashDetector.ts` | 识别 `.mpd` 并标记「DASH 暂不支持下载」（MVP 识别但不下载） | P2 |
| DRMDetector | `src/main/hls/DRMDetector.ts` | METHOD ∈ {SAMPLE-AES, SAMPLE-AES-CTR, SAMPLE-AES-CENC}、非 identity KEYFORMAT（widevine / fairplay / playready UUID）、SESSION-KEY、license 端点、MPD ContentProtection → 返回 `DRM_DETECTED` 并停止 | P1 |
| **SessionHttp** | `src/main/session/SessionHttp.ts` | 三种传输：ObservedBody（缓存）/ ElectronSessionTransport（`net.request` + `useSessionCookies`）/ NodeTransport（显式 Cookie 快照，undici）/ CdpInPageTransport（页面内 fetch，仅小响应）；按主机范围回放头；重定向/状态码处理 | P1/P2 |
| HeaderScope | `src/main/session/HeaderScope.ts` | 只向会话里实际收到该头的同站/同源主机回放 Cookie 与自定义头；跨 CDN 主机默认不带自定义认证头（除 Cookie 域匹配之外）；Referer 按捕获值 | P2 |
| **KeyManager** | `src/main/keys/KeyManager.ts` | 按分片的 KEY 信息获取/校验密钥；优先级：观察响应 → 原生重取 → 页面内桥接 → 手动；16 字节校验；格式检测（raw/hex/base64）；IV 生成；轮换缓存；错误分类 | P1 |
| KeyStore | `src/main/keys/KeyStore.ts` | 密钥记录元数据持久化（URI、来源、状态、掩码）；密钥字节可选加密保存（safeStorage），默认仅内存；可清除 | P1/P3 |
| **DownloadScheduler** | `src/main/download/DownloadScheduler.ts` | 全局并发池（1–32）、任务优先级、暂停/恢复/取消；每任务分片索引与状态机；进度聚合节流（250–500ms） | P1 |
| SegmentDownloader | `src/main/download/SegmentDownloader.ts` | 单分片请求（含 BYTERANGE 的 Range 头）；流式写 `.enc.part`；HTTP Range 续传校验（206 + ETag/Last-Modified/长度）；重试策略；失败分类 | P1 |
| Decryptor | `src/main/download/Decryptor.ts` | AES-128-CBC + PKCS#7；IV = EXT-X-KEY IV 或 128-bit 大端 media sequence；流式解密到 `.ts.part` → 原子改名；未加密分片直接透传；fMP4 init 处理 | P1 |
| Merger | `src/main/download/Merger.ts` | 顺序拼接明文分片；fMP4 需先拼 init；生成 `merge.ts` / `merge.mp4` 与 concat 列表；输出重名处理 | P1 |
| Remuxer | `src/main/download/Remuxer.ts` | 调 ffmpeg `-c copy` remux；无 ffmpeg 时 TS 降级并说明；独立音轨/字幕 mux（P4）；错误收集 | P1/P4 |
| **TaskStore / TaskQueue** | `src/main/tasks/*.ts` | 任务持久化、恢复；直播任务的轮询刷新与限时录制；状态机：queued → resolving-key → downloading → paused → merging → completed / failed / canceled | P1/P3 |
| SettingsStore | `src/main/storage/SettingsStore.ts` | 设置读写、默认值、范围校验（并发 1–32、重试 0–20、超时等） | P1/P3 |
| HistoryStore | `src/main/storage/HistoryStore.ts` | 下载记录（完成/失败、时间、大小、输出路径、来源），搜索与清理 | P3 |
| CookieService | `src/main/session/CookieService.ts` | 导入/导出 Netscape 与 JSON；从内置 session / CDP / 手动 Cookie 头读取；域匹配与校验；权限 0600；显式确认；日志脱敏 | P4 |
| ClipboardWatcher | `src/main/infra/ClipboardWatcher.ts` | 轮询剪贴板（默认开启但仅提示不自动下载），识别 `.m3u8/.mpd` 链接，发通知 | P3/P4 |
| TrayService | `src/main/infra/TrayService.ts` | 托盘菜单（打开/暂停全部/继续全部/退出）、速度提示、关闭到托盘、单实例锁 | P3/P4 |
| Logger / Redactor | `src/main/infra/Logger.ts` | 级别 debug/info/warn/error；JSONL 轮转；内存环形缓冲给 UI；对 Cookie/Authorization/key/token 脱敏；复制调试信息 | P1/P3 |
| Diagnostics | `src/main/infra/Diagnostics.ts` | 汇总环境、设置（脱敏）、任务与错误码、日志尾部 → ZIP（导出）；`copyDebugInfo()` | P3 |
| **IPC 网关** | `src/main/ipc/*` + `src/preload/index.ts` + `src/shared/ipc.ts` | 频道白名单、方向、zod 入参校验、preload 类型化 API；推送事件（sniffer:updated、task:progress、log:appended 等） | P2/P3 |
| Renderer | `src/renderer/**` | 主窗口与浏览器工具栏；页面：嗅探 / 下载 / 密钥 / 诊断 / 设置；设计 token | P3 |
| TestStation | `tools/test-station/**` | Express 密钥/媒体服务、ffmpeg 生成脚本、hls.js 播放页、登录页；所有验收用例 | P1 |
| CI | `.github/workflows/*` | CI 与云打包；gh api 推送 | P0b/P4 |

## 5. 核心类型与接口（`src/shared/`）

```ts
export type SessionSource =
  | 'embedded' | 'cdp:chrome' | 'cdp:edge' | 'cdp:yandex' | 'cdp:custom'
  | 'manual' | 'clipboard';

export type TransportKind = 'observed' | 'electron-session' | 'node' | 'cdp-inpage';

/** 会话上下文：一次嗅探/下载所需的所有授权会话信息 */
export interface SessionContext {
  source: SessionSource;
  browserName?: string;         // 'Chrome 137' / 'Edge 138' / 'Yandex 25.x'
  pageUrl?: string;             // 播放页 URL（用于 Referer/Origin）
  userAgent: string;
  /** 仅在会话中实际观察到、且只对匹配主机回放 */
  hostHeaders: Record<string, Record<string, string>>; // host -> headers（不含 Cookie）
  cookieDomainHint?: string;
  cdp?: { wsUrl: string; targetId: string; sessionId?: string };
  partition?: string;           // 内置浏览器：persist:streamsniffer-embedded
}

export interface KeyInfo {
  method: 'AES-128' | 'NONE';
  uri?: string;                 // 绝对化后的 key URI
  ivHex?: string;               // 显式 IV（32 hex），未提供则 undefined
  keyFormat?: string;           // 'identity' 默认
  declaredDrm?: boolean;        // 非 AES-128 / 非 identity 时为 true
}

export interface Segment {
  index: number;
  mediaSequence: number;
  uri: string;
  duration: number;
  byteRange?: { length: number; offset: number };
  key?: KeyInfo;                // undefined = 不加密；轮换：每个分片独立
  discontinuity?: boolean;
  map?: { uri: string; byteRange?: { length: number; offset: number } };
}

export interface MediaPlaylist {
  kind: 'media';
  targetDuration: number;
  mediaSequence: number;
  endList: boolean;
  playlistType?: 'VOD' | 'EVENT';
  segments: Segment[];
  totalDuration: number;
  drm: DrmInfo | null;
}

export interface MasterPlaylist {
  kind: 'master';
  variants: Variant[];          // BANDWIDTH / RESOLUTION / CODECS / AUDIO / SUBTITLES
  audioRenditions: Rendition[];
  subtitleRenditions: Rendition[];
  drm: DrmInfo | null;
}

export interface MediaCandidate {
  id: string;
  url: string;
  kind: 'hls' | 'dash' | 'fragment' | 'key' | 'license';
  source: SessionSource;
  discoveredAt: number;
  session: SessionContext;
  playlist?: MasterPlaylist | MediaPlaylist;
  summary?: { resolution?: string; bandwidth?: number; segmentCount?: number;
              durationSec?: number; estimatedBytes?: number; encrypted: boolean };
  drm?: DrmInfo | null;
  status: 'parsed' | 'unsupported' | 'error';
  error?: AppError;
}

export interface AppError {
  code: ErrorCode;
  message: string;              // 面向用户的中文可诊断信息
  detail?: string;              // 技术细节（已脱敏）
  httpStatus?: number;
  retryable?: boolean;
}

export type ErrorCode =
  | 'KEY_DRM_UNSUPPORTED' | 'DRM_DETECTED'
  | 'KEY_AUTH_REQUIRED' | 'KEY_FORBIDDEN' | 'KEY_CORS_BLOCKED'
  | 'KEY_FORMAT_INVALID' | 'KEY_LENGTH_INVALID' | 'KEY_FETCH_FAILED'
  | 'KEY_TIMEOUT' | 'PLAYLIST_UNSUPPORTED' | 'PLAYLIST_FETCH_FAILED'
  | 'SEGMENT_HTTP' | 'SEGMENT_TIMEOUT' | 'SEGMENT_RANGE_UNSUPPORTED'
  | 'FFMPEG_MISSING' | 'FFMPEG_FAILED' | 'LIVE_PLAYLIST_CHANGED'
  | 'TASK_CANCELED' | 'INTERNAL';
```

会话 HTTP 抽象：

```ts
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
  contentLength?: number;
}

export interface SessionTransport {
  readonly kind: TransportKind;
  request(url: string, init: {
    headers?: Record<string, string>;
    host: string;
    range?: { start: number; end: number };
    signal?: AbortSignal;
    maxBytes?: number;          // 仅限小响应（key/playlist）
  }): Promise<HttpResponse>;
}
```

## 6. 端到端数据流

1. **会话建立**：用户打开内置浏览器（或在 Chrome/Edge/Yandex 中开启调试端口并由本应用附加）。SessionManager 生成 `SessionContext`（UA、页面 URL、主机头表）。
2. **观察**：统一 CDP 观察器持续收到 `Network.requestWillBeSent` / `responseReceived` / `loadingFinished`；RequestClassifier 按 URL / Content-Type / 首字节分类；对 `.m3u8` 请求在响应完成时 `Network.getResponseBody` 取文本；对 key 请求在响应完成时取出响应体缓存（Observe）。`license`、widevine/fairplay 端点直接标记 DRM 并视为不可下载。
3. **解析**：PlaylistFetcher 用会话传输补齐（Observe 已有则直接用）；HlsParser 解析 Master/Media；生成 `MediaCandidate` 推送 UI（来源、清晰度、加密类型、密钥状态、分片数、预计大小、DRM 警告）。
4. **选择**：用户选择清晰度/音轨/字幕（直播另有录制时长），点击「下载 / 录制」；若是 Master 或直播，此时重新取一次最新 Media Playlist 以拿到最新分片。
5. **入队**：建立 `DownloadTask`（快照：候选 URL、SessionContext、分片列表、每个分片的 Key 信息、输出文件名）；TaskQueue 持久化并入队。
6. **密钥**：KeyManager 对每个不同的 key URI 解析：先查缓存/观察到的响应体 → 原生会话重取 → 页面内 fetch 桥接 → 手动密钥（用户已配置时优先于自动失败后的提示）。校验 16 字节，记录 IV 规则；任何 DRM 标记在此处终止任务并给出明确错误。
7. **分片下载**：DownloadScheduler 全局并发池（≤32）调度分片；SegmentDownloader 用与 key 相同的会话传输（Cookie 域匹配 + Referer + UA + Origin + 观察到的自定义头）；流式写 `.enc.part`；支持 HTTP Range 续传；429/5xx/超时按退避重试。
8. **解密**：Decryptor 流式 AES-128-CBC(PKCS#7) 解密为 `.ts.part` 并原子改名为明文分片；密钥轮换按分片 Key 处理；失败重试该分片。未加密分片直接落盘。
9. **合并/导出**：所有分片完成后 Merger 顺序拼接；Remuxer 调 ffmpeg `-c copy` 生成 `.mp4`（含音轨/字幕处理）；写 HistoryStore；UI 显示完成、打开文件夹。
10. **失败/诊断**：所有错误以 `AppError.code` 记录到任务与 Logger（脱敏）；UI 给出可操作提示；「复制调试信息 / 导出诊断包」包含环境、设置、任务状态、日志尾部（无密钥/Cookie 值）。

## 7. 会话 HTTP 与「头回放」策略

| 数据 | 来源 | 规则 |
| --- | --- | --- |
| Cookie（内置） | Electron session cookie jar | 由 Chromium 自动按域发送，不导出到任务 JSON |
| Cookie（CDP） | `Network.getAllCookies` 快照 + 可选 `Network.getCookies` 刷新 | 仅在内存/加密快照；按域匹配后以 `Cookie` 头发送；任务持久化不存明文 |
| Referer | 触发播放的页面 URL / 捕获的 m3u8 请求 Referer | 缺失时用 pageUrl；不跨站伪造来源 |
| UA | 会话实际 UA（外部浏览器原生 UA；内置浏览器默认 Chrome 兼容 UA，可关） | 下载与密钥请求保持一致 |
| Origin | 捕获到（或 pageUrl 的 origin）且仅用于 CORS 语义相关主机 | 不向任意第三方主机发送 |
| 自定义头 | 该主机在会话中实际收到过的头（如 X-Token） | 只回放到同一主机或会话中同样收到过该头的域；不扩散到新 CDN 主机 |
| Range | 分片 BYTERANGE / 续传 | 仅对分片请求 |

CORS 说明：Node/Electron 网络栈发起请求不受浏览器 CORS 限制；服务端若校验 `Origin`/`Sec-Fetch-*`，按上表回放。若服务端绑定 TLS 指纹或浏览器特有头导致 Refetch 失败，走页面内 fetch 桥接（真正由页面上下文发起，仅用于 key/playlist 小响应）。

## 8. 存储与目录

```
app.getPath('userData')/StreamSnifferD/
  settings.json                 # 设置（公开）
  library.json                  # 最近候选媒体摘要（不含 Cookie/Key）
  tasks/<taskId>.json           # 任务状态、分片状态、错误、输出路径
  history.json                  # 下载记录
  secrets/                      # safeStorage 加密：cookie 快照、持久密钥（可选）
  logs/streamsniffer.log(.N)    # JSONL 轮转（默认 5 × 5MB）
  live/<taskId>/state.json      # 直播刷新游标（合并进 task 亦可）
下载目录（默认 app.getPath('downloads')/StreamSnifferD，可配置）：
  <taskId>/segments/000001.enc.part
  <taskId>/segments/000001.ts（已完成明文分片）
  <taskId>/init.mp4
  <taskId>/merge.ts | merge.mp4
  <输出名>.mp4
```

原子写：`*.tmp` → `fs.rename`；每个完成分片记录 `{length, sha256}`，恢复时校验，缺失/不匹配则重下；`.enc.part` 若存在且服务器支持 Range，记录 `offset` 与校验器后做分片内续传，否则重下该分片。

## 9. 配置默认值（设置页可改，范围校验）

| 项 | 默认 | 范围 |
| --- | --- | --- |
| 并发分片数 | 8 | 1–32（硬上限 32） |
| 每分片最大重试 | 5 | 0–20 |
| 连接/响应超时 | 20s | 5–120s |
| 空闲读取超时 | 30s | 5–300s |
| 直播最长录制 | 600s | 60–7200s |
| 重试退避 | 400ms × 2^n + 抖动 | — |
| 嗅探类型 | HLS / MPD / 分片 / key | — |
| 剪贴板监听 | 开（仅通知，不自动下载） | — |
| 关闭窗口到托盘 | 开 | — |
| 主题 | 跟随系统 | system / light / dark |
| 本地代理抓包 | 关 | 非 MVP 不实现 |

## 10. 日志与错误

- 级别：`debug` / `info` / `warn` / `error`；每条含 `ts, level, scope, message, detail?, taskId?`。
- 脱敏（写入前 + UI 展示前）：`Cookie`、`Set-Cookie`、`Authorization`、`Proxy-Authorization`、`X-Auth-*`、查询参数 `token|key|sig|signature|expires`、疑似 32-hex 密钥、16 字节 base64 密钥、`safeStorage` 密文；只保留前 4 位 + `***` 的指纹用于排障。
- 密钥字节不进入任何日志/错误 detail；UI 密钥页默认掩码，仅显示指纹。
- 诊断包：环境版本、设置（脱敏）、任务摘要与错误码、最近日志尾部；不含 Cookie 值、密钥值。
- 错误码到 UI 文案见 `docs/03-key-and-decrypt.md` §6。

## 11. 安全设计要点

- 渲染层沙箱 + contextIsolation + preload 白名单 + zod 校验；不使用 `remote` 模块；不向渲染层暴露任意文件/网络能力。
- 内置浏览器默认拒绝敏感权限（摄像头、麦克风、定位、通知、剪贴板读取、MIDI 等）；HTML 页面不解析远程内容到主窗口。
- 外部 CDP 仅连接 `127.0.0.1`（自定义远程地址需明确确认并告警）；调试端口不监听 0.0.0.0。
- 本地代理（未实现前设置项隐藏/禁用）：开启需显式确认、说明证书安装方式、只监听本机、关闭即销毁；绝不在后台静默启用。
- Cookie 导入/导出：显式确认；导出文件权限 0600 且 UI 警告；导入前预览域与数量；不自动上传任何数据。
- ffmpeg：参数数组、路径可配置、仅接受本机可执行文件；不使用 shell；输出路径做目录逃逸校验。
- 合规：UI 首次启动显示合规声明；DRM 检测命中时停止并提供「为什么无法下载」的说明，不提供绕过项。
