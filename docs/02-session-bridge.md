# 02 会话桥接方案对比与推荐

> 核心问题：独立桌面应用不能天然继承外部浏览器的 Cookie / Referer / UA / 会话 TLS 状态。目标：**浏览器能播，我们也能在授权会话内取到 key 和分片**。

## 1. 方案对比

| 维度 | ① 内置 Chromium（Electron WebContentsView） | ② 附加外部 Chromium（CDP） | ③ 本地 HTTP/HTTPS 代理抓包 | ④ 手动导入 |
| --- | --- | --- | --- | --- |
| 会话继承 | **完整**：同一持久 partition 的 Cookie jar、缓存、认证状态由 Chromium 自动发送 | **完整**：连接用户真实浏览器，Cookie/请求头/响应体都能读，页面内 fetch 继承其 TLS 指纹 | 完整（所有流量），但依赖证书信任 | 手动复制，易过期、易错 |
| 登录/播放体验 | 应用内打开目标站点并登录、播放；需要重新登录一次 | 用用户已登录的浏览器；**必须**以调试端口启动（Chrome 136+ 需非默认 user-data-dir） | 透明，无感 | 用户自己处理 |
| 实现成本 | 中（窗口 + 工具栏 + debugger + 分区） | 中（CDP 客户端 + 浏览器发现/启动 + 页面内桥接） | **高**（MITM CA、CONNECT、证书安装、TLS 校验、SOCKS、pinning 失败） | 低 |
| 覆盖范围 | 应用内打开的站点 | Chrome / Edge / Yandex / 任意 Chromium（Win/macOS/Linux） | 任意走系统代理的程序 | 任意，只要用户能提供 URL + 密钥 |
| 主要风险 | 站点可能识别 Electron UA；Linux 剪贴板/托盘差异；Chromium 桌面默认不支持原生 HLS（需站点用 hls.js） | 需用户配合启动浏览器；调试端口是本地攻击面；浏览器版本 CDP 差异 | 隐私/安全风险大；证书安装门槛；TLS pinning 页面失败；默认关闭 | 体验差；Cookie/Referer 仍可能拿不到 key |
| 适用时机 | **首选、默认** | **次选、并行可选** | 非 MVP，用户显式授权后可选 | 兜底、始终可用 |
| 推荐结论 | **主路径** | **推荐的外部浏览器路径（满足 Chrome/Edge/Yandex 切换）** | 设计保留，P5 后另案，默认关闭 | 内置于 P3 |

## 2. 推荐组合

**内置 Chromium（主）+ 外部 CDP Chrome/Edge/Yandex（次）+ 手动导入（兜底）**；本地代理只设计不实现（MVP 之外，默认关闭）。两者可同时工作：用户可在顶部「浏览器来源」下拉选择「内置浏览器 / Chrome / Edge / Yandex / 自定义」，列表中的候选媒体带来源徽标；同一个网站既可用内置浏览器登录，也可在外部浏览器登录。

### 关于「像 IDM 一样切换浏览器」

- 设置页/主窗口顶部提供浏览器源切换器；显示每个候选浏览器的发现状态与附加状态：
  - `Chrome 137 · 未运行` / `已连接（1 个标签页）`
  - `Edge 138 · 未安装`
  - `Yandex 25.6 · 可启动`
  - `自定义 Chromium…`（选择可执行文件路径）
- 点击「在 Chrome 中打开」：
  - 若该浏览器已有开启调试的实例：连接并打开/聚焦新标签页；
  - 否则以专用资料目录启动：`<browser> --remote-debugging-port=<port> --user-data-dir=<appData>/browser-profiles/<browser>`；
  - 用户登录后，应用自动附加并嗅探。**不会读取/复制用户日常 profile 的 Cookie**；如需继承日常登录态，可由用户自行以调试端口启动浏览器（需先退出该浏览器），应用附加即可（Chrome 136+ 对此限制为必须非默认 user-data-dir，故日常 profile 无法直接带调试端口启动，这一点在 UI 中说明）。
- 浏览器发现（P4）：
  - Windows：`%ProgramFiles%\Google\Chrome\Application\chrome.exe`、`%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe`、`%LOCALAPPDATA%\Yandex\YandexBrowser\Application\browser.exe`；
  - macOS：`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`、`Microsoft Edge.app`、`Yandex.app`；
  - Linux：`google-chrome`、`chromium`、`microsoft-edge`、`yandex-browser`（`which` + 常见安装路径）。
  - 都支持自定义路径；启动失败给出明确日志。

## 3. 内置 Chromium 方案细节

- **窗口**：独立「会话浏览器」窗口（单例）。顶部 48px 工具栏由一个小型 React 渲染器绘制，下方是 `WebContentsView`（目标网站）。
- **分区**：`session.fromPartition('persist:streamsniffer-embedded')`，Cookie/缓存持久化在应用数据目录；「清除会话」按钮可清理（需确认）。
- **嗅探**：`webContents.debugger.attach('1.3')`，启用 `Network`/`Page`/`Runtime`，消费 `Network.responseReceived`、`loadingFinished`；播放列表与 key 的响应体用 `Network.getResponseBody` 读取。与外部 CDP 使用同一套事件归一化代码（`SessionSniffer`）。
- **会话下载/取 key**：用 Electron `net.request` 绑定同一 `session`，`useSessionCookies: true`，因此 Cookie 由 Chromium 自动发送；Referer/Origin/UA/观察到的自定义头按 §7 策略回放。亦可用 `session.fetch()`。
- **UA 兼容**：默认设置 `session.setUserAgent(<Chrome 兼容 UA>)`（去掉 `Electron/xx` 标记）以提升站点兼容性，可在设置中关闭；这属于兼容性设定，不涉及伪造授权。
- **权限**：`session.setPermissionRequestHandler` 默认全部拒绝，并给 UI 提示（避免站点请求摄像头/位置等）。DRM 播放（EME/Widevine）不在支持范围，也不会安装 Widevine 组件。
- **HLS 播放**：Electron 的 Chromium 桌面版不原生播放 HLS，测试站因此用 hls.js 播放页（与真实多数网页一致）。若站点依赖原生 HLS/Safari 播放，则改走外部真实浏览器（CDP）或手动导入。
- **网络捕获范围**：当前 WebContentsView 主 frame 及其子资源；Service Worker/独立 worker 的请求可通过 CDP `Target.setAutoAttach` 增强（P2 备注，不阻塞 MVP）。WebRTC/WebSocket 媒体不在范围。

## 4. 外部 CDP 方案细节

- **连接**：读取 `http://127.0.0.1:<port>/json/version` 获取 browser WebSocket；`Target.getTargets` 找到 page；`Target.attachToTarget{flatten:true}`；发 `Network.enable`、`Page.enable`、`Runtime.enable`（携带 sessionId）。默认端口 9222，可配置；端口扫描只限本机。
- **捕获**：
  - `Network.requestWillBeSent`：URL、method、headers、initiator、frameId、timestamp；注意 Cookie 常在 `requestWillBeSentExtraInfo`/浏览器内部，不依赖它，Cookie 用 `Network.getAllCookies`。
  - `Network.responseReceived`：mimeType、status、headers、remoteIP。
  - `Network.loadingFinished` + `Network.getResponseBody`：m3u8 文本、key 字节（base64 编码返回）。key 响应体是「页面自己取的密钥」，直接复用（Observe）。
  - `Runtime.evaluate`（页面主世界或隔离世界）：页面内 `fetch` 桥接（In-page），仅取 key/playlist 小响应；返回 `{status, headers, bodyBase64}`。同源 key 或允许 CORS 的 key 可直接取；CORS 被拦时页面本来也会播放失败，因此与本机播放失败一致。
- **Cookie 快照**：`Network.getAllCookies`（或 `Storage.getCookies`）拿全部 Cookie，按域匹配发送；任务运行期间定时刷新（默认 60s 或遇到 401/403 时立即刷新一次）。
- **下载导流**：下载由本应用（Node）发起，携带快照 Cookie 和捕获的头；不需要在浏览器里执行大文件 fetch（避免内存与 DevTools 负载）。key 和分片若被 TLS 指纹类反爬拒绝，key 走页面内桥接；分片若也被拒，MVP 记录明确错误（P5 可考虑浏览器下载域 `Browser.setDownloadBehavior` 或 Service Worker 代理域，不在 MVP）。
- **CDP 限制**：Chrome 136+ 默认 profile 不能带 `--remote-debugging-port`；浏览器需用户登录（专用 profile 首次登录）；调试端口本地暴露需用户知情（设置中说明只在 127.0.0.1）；标签页关闭、浏览器退出时嗅探暂停并通知。

## 5. 本地代理模式（非 MVP；设计保留）

- 默认关闭且 MVP 不提供可执行的抓包能力；P5 后另案实现时：
  - 仅监听 127.0.0.1；显式开启 + 用户阅读说明并确认；
  - 生成本地 CA（仅本机私钥），提供安装/移除说明；不静默安装证书；
  - 仅记录用户声明的域名/流量；不采集无关流量；不落盘完整请求体；
  - TLS pinning / 证书错误自动失败并提示，不绕过；
  - 与合规边界一致：仅用户有权访问的流量。

## 6. 手动导入（兜底）

- 粘贴 m3u8 URL（可选：Cookie、Referer、UA、Origin、自定义头）。表单默认折叠高级项；保存时提示「仅在你被授权保存的内容上使用」。
- 对 Master Playlist 需要再取子播放列表：此时只能用粘贴的 Cookie/Referer/UA 重取；若失败提示补全或改用内置浏览器。
- 手动密钥：Base64 / Hex / 本地 16 字节文件；绑定到任务的 key URI（留空表示适用于全部分片）；校验 16 字节；不通过则禁止保存并显示长度/格式错误。

## 7. Cookie 导入/导出（追加要求 A3）

- **导出格式**：
  - `Netscape cookies.txt`：`domain\tTRUE/FALSE\tpath\tTRUE/FALSE(secure)\texpiry\tname\tvalue`（`#HttpOnly_` 前缀支持）；可被 curl/yt-dlp 等标准工具读取。
  - `JSON`：`[{name, value, domain, path, expires, httpOnly, secure, sameSite}]`（Chrome DevTools / Playwright 通用形状）。
- **导出范围**：当前内置会话或已连接浏览器的 Cookie；可按域名筛选；导出前弹确认（说明明文敏感），默认不含 HttpOnly? 选择项：为兼容需要可包含；文件系统权限 0600；不自动上传。
- **导入**：解析并校验（域名/字段/过期），先预览「将导入 N 个域、M 个 Cookie」，确认后写入内置会话（`session.cookies.set`）或作为「手动会话快照」使用；过期 Cookie 可选择跳过。
- **安全**：日志/诊断/任务 JSON 永不包含 Cookie 值；快照落盘用 `safeStorage` 加密；提供「清除所有会话 Cookie」按钮；导入不当来源的 Cookie 需用户自行确认授权。
