# StreamSnifferD 执行计划（Plan）

> 目标：按用户 brief 交付可运行的桌面端 HLS 嗅探下载工具。设计文档已完成并经用户确认：
> UI 风格 **A · Material 3 原生**；GitHub 仓库 **Hrism37/StreamSnifferD（public）**；开源协议待全部完成后由用户选择。
> 开发纪律：本地只做轻量验证（typecheck / lint / Vitest / 测试站），不跑打包与重型 E2E；构建、E2E 由 GitHub Actions 执行。每阶段完成后更新 `PROGRESS.md`。

## 0. 已完成
- [x] 设计文档 docs/01–08（架构、会话桥接、密钥解密、MVP 计划、测试站、风险合规、UI、云构建与 Android 另案）
- [x] 需求追踪矩阵 R1–R25 / A1–A8 / 验收场景 S1–S15（见 `PROGRESS.md`）
- [x] 公开仓库已创建：https://github.com/Hrism37/StreamSnifferD
- [x] 风格与范围确认（A、public；许可后定）

## 1. P0b 仓库与脚手架（进行中）
**任务**
- [x] 创建 GitHub 公开仓库
- [x] 脚手架：package.json、tsconfig（node/web）、Vite、ESLint、Vitest、最小 Electron 主进程 + preload + React 渲染壳
- [x] shared：types / errors / constants / api
- [x] GitHub Actions CI 工作流（lint → typecheck → test → build）
- [ ] 本地安装依赖（跳过 Electron 二进制下载）并跑通 lint / typecheck / test / build
- [ ] 首次提交并推送，验证 Actions CI 绿色
**验收**：CI 全绿；`pnpm build` 产出 `dist-node/` 与 `dist/renderer/`；PROGRESS 打勾并记录 CI 结果。
**说明**：本地依赖安装用 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install`，避免平板下载大二进制；CI 正常安装。

## 2. P1 测试站 + 核心引擎（不依赖 UI/会话层）
**任务**
- [ ] 测试站 `tools/test-station`：ffmpeg 生成 AES-128 HLS（多清晰度、独立音轨、字幕、BYTERANGE、fMP4 变体、直播、轮换、显式 IV）、Express 路由（公开 / Cookie / Referer / Base64 / Hex / 轮换 / 错长度 / DRM 标记 / flaky / slow）、hls.js 播放页与登录页
- [ ] `HlsParser`：Master / Media、STREAM-INF、EXT-X-KEY（METHOD/URI/IV/KEYFORMAT）、MEDIA-SEQUENCE、BYTERANGE、MAP、DISCONTINUITY、ENDLIST、轮换、直播识别
- [ ] `DRMDetector`：SAMPLE-AES / 非 identity KEYFORMAT / SESSION-KEY / license 端点 → `DRM_DETECTED` 并停止
- [ ] `KeyManager`：Observe/Refetch/Bridge/Manual 抽象；raw16 / hex32 / base64→16 检测；16 字节校验；IV 规则；密钥轮换；错误码
- [ ] 传输抽象 `SessionTransport`：`ObservedTransport`、`NodeTransport`（可注入 Cookie/Referer/UA/自定义头）；为 P2 预留 Electron/InPage
- [ ] `DownloadScheduler` + `SegmentDownloader`：全局并发池 1–32、重试/退避/超时、BYTERANGE、Range 续传（206/校验器校验/200 降级）、暂停/恢复/取消
- [ ] `Decryptor`：Node crypto AES-128-CBC + PKCS#7 流式；错误 key 快速失败（TS 同步字节启发）；明文分片原子改名
- [ ] `Merger`：顺序拼接 TS / fMP4 先拼 init；`Remuxer`：ffmpeg `-c copy` → mp4，缺失时降级保留 TS；`TaskStore`（JSON 原子写）、`TaskQueue`
- [ ] `Logger`（级别、JSONL 轮转、脱敏）、错误码表与提示
- [ ] 单元测试 + 集成测试：S2 全流程、S3–S7、S8 DRM、S10 并发/暂停/重试/续传、S13 直播；字节级完整性断言（解密产物 = 明文）与 ffprobe 校验
**验收**：`pnpm test` 与 `pnpm test:station` 本地通过；CI（含 ffmpeg）通过；PROGRESS P1 打勾。

## 3. P2 会话嗅探层（内置浏览器 + 外部 CDP）
**任务**
- [ ] `EmbeddedBrowser`：BrowserWindow + WebContentsView + 工具栏 + `persist:streamsniffer-embedded` 分区 + 权限默认拒绝 + UA 兼容 + 清除会话
- [ ] `CdpClient`：连接 127.0.0.1 调试端口、attach target、Network/Page/Runtime、getResponseBody、getAllCookies、Runtime.evaluate；重连与超时
- [ ] `SessionSniffer`：统一消费内置 debugger 与外部 CDP 事件；请求分类；候选媒体去重与状态；捕获 key 响应
- [ ] `RequestClassifier` / `MediaLibrary` / `PlaylistFetcher`
- [ ] `SessionHttp` 三种传输：Observed / Electron session（net.request + useSessionCookies）/ Node 快照 / CDP In-page fetch；`HeaderScope` 主机范围回放
- [ ] 外部 CDP 附加与「启动并连接（专用 profile）」基础；CDP 断开处理
- [ ] 测试：S1'（内置浏览器嗅探）、S3'–S6'（Cookie/Referer/Base64/Hex/轮换）、头部回放范围断言；CI 中用 Playwright Chromium 替代外部浏览器跑 CDP 路径
**验收**：测试站页面在内置浏览器播放后候选出现并可下载解密；外部 CDP（CI）同样通过；PROGRESS P2 打勾。

## 4. P3 Electron 外壳与完整 UI
**任务**
- [ ] 主窗口：顶栏来源切换器占位、侧栏导航、状态条；页面：嗅探 / 下载队列 / 历史 / 密钥 / 诊断 / 设置
- [ ] 设计 token 落地（docs/07：浅/深主题、Material 3 语义色、三档布局、组件清单）
- [ ] 任务队列 UI（进度/速度/ETA/分片状态/暂停恢复取消/重试失败片/打开文件夹/错误详情）；候选详情抽屉（清晰度/音轨/字幕/DRM 警告/下载）
- [ ] 密钥页（掩码指纹、手动输入对话框实时校验 16 字节）与诊断页（复制调试信息、导出诊断包 ZIP、日志查看）
- [ ] 设置页（下载参数、浏览器、Cookie、外观、关于）+ 设置存储（zod 校验、范围 clamp）
- [ ] 托盘、剪贴板监听（仅通知）、通知、单实例；首次启动合规声明
- [ ] 日志脱敏 + 诊断导出物扫描（无密钥/Cookie 明文）
- [ ] Playwright Electron E2E（CI，xvfb）：登录 → 播放 → 嗅探 → 下载 → 解密 → 合并 → ffprobe
- [ ] UI 走查：三档窗口宽度、12 类状态、200% 字号、键盘可达、深色；无 emoji 图标
**验收**：CI 绿（含 E2E）；诊断导出物扫描通过；PROGRESS P3 打勾。

## 5. P4 浏览器切换 / Cookie 导入导出 / 进阶 / 打包
**任务**
- [ ] `ExternalBrowserDiscovery`（Chrome / Edge / Yandex / 自定义；Win/macOS/Linux 路径表 + 单测）
- [ ] `CdpLauncher`（专用 user-data-dir + `--remote-debugging-port`）与来源切换器 UI（未安装/未运行/已连接/已附加）
- [ ] Cookie 导入/导出（Netscape 与 JSON；预览确认；0600；safeStorage 可用性检测；日志无明文）
- [ ] 独立音轨/字幕 remux mux（S14）；32 并发压力与稳定性（S10'）
- [ ] E2E 全链（含外部浏览器切换的 CI 替代路径）；electron-builder 配置与 release.yml（三平台产物 + SHA256SUMS）
- [ ] 云打包产物验证（下载、启动 smoke、PROGRESS 记录）
**验收**：CI 与 release 工作流成功；产物可下载；PROGRESS P4 打勾。

## 6. P5 / Android（仅设计，不实现）
- [ ] 设计已在 docs/02 §5 与 docs/08 §5 保留；不进入编码。

## 7. 每步工作流
1. 从当前阶段取最小任务 → 先在 main 分支做小改动（单文件/单模块边界清楚）。
2. 本地轻量验证：`pnpm typecheck` → `pnpm lint` → `pnpm test`（重依赖场景等 CI）。
3. `git add/commit`（中文/英文约定式提交均可）→ `git push`（remote 已配好，`gh auth setup-git`）。
4. 用 `gh run watch`/`gh run view --log-failed` 查看 CI；失败即修，修后重推。
5. 更新 `PROGRESS.md` 打勾并写明验证方式（本地 / CI）；向用户简报「已完成 / 未完成 / 未验证项」。

## 8. 依赖、环境与风险
- 当前环境：Node v24.22.3、pnpm 11.28.5、ffmpeg 6.1.1、git 2.43.0；本地 Ubuntu proot（平板）。
- 本地 `ELECTRON_SKIP_BINARY_DOWNLOAD=1` 安装依赖；CI 安装完整 Electron 与 ffmpeg。
- 跨平台路径/窗口能力只在 CI 验证；本地只验证纯 Node 逻辑与测试站。
- 敏感信息：仓库公开，不提交任何 Cookie/密钥/凭据；`.env` 已忽略；日志与诊断脱敏为验收项。
- 如某项因环境限制无法本地验证，在 PROGRESS 中标注「由 CI 验证」，不谎报完成。

## 9. 当前状态（本次对话）
- 已创建仓库并写好脚手架文件；**下一步立即做**：本地安装依赖（跳过 Electron 二进制）→ lint/typecheck/test/build → 首推 → 看 CI 结果 → 更新 PROGRESS。
