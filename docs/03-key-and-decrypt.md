# 03 密钥获取与解密流程

## 1. 总流程图

```mermaid
flowchart TD
  A["页面请求 .m3u8 / .mpd"] --> B["CDP 观察（内置 debugger / 外部附加）"]
  B --> C{"类型判定"}
  C -->|"m3u8"| D["Network.getResponseBody 取文本<br/>Observe 缓存"]
  C -->|"mpd / license / widevine"| E["标记 DASH / DRM<br/>不可下载，提示原因"]
  C -->|"key 响应"| F["缓存响应体（base64）<br/>来源 = observed"]
  C -->|"分片 (ts/m4s/mp4)"| G["记录候选，User 点击后在会话内重取 playlist"]
  D --> H["HlsParser：Master / Media<br/>STREAM-INF / EXT-X-KEY / IV / BYTERANGE / MAP"]
  H --> I{"METHOD / KEYFORMAT"}
  I -->|"METHOD=NONE"| J["无密钥：分片直接下载合并"]
  I -->|"METHOD=AES-128 且 KEYFORMAT=identity 或省略"| K["KeyManager 获取密钥"]
  I -->|"SAMPLE-AES / SAMPLE-AES-CTR / SAMPLE-AES-CENC / fairplay / widevine / playready"| L["DRM_DETECTED<br/>停止，不提供绕过"]
  K --> K1["① 查找已观察到的 key 响应体"]
  K1 -->|"命中"| V["校验 16 字节"]
  K1 -->|"未命中"| K2["② 原生会话重取：Cookie 域匹配 + UA + Referer + Origin + 观察到的自定义头（同主机）"]
  K2 -->|"200"| V
  K2 -->|"401/403/重定向/超时"| K3["③ 页面内 fetch 桥接（CDP Runtime.evaluate）<br/>仅小响应，页面上下文发起"]
  K3 -->|"成功"| V
  K3 -->|"失败"| K4["④ 提示手动密钥（Base64 / Hex / 文件）或明确错误<br/>KEY_AUTH_REQUIRED / KEY_CORS_BLOCKED"]
  V -->|"字节数≠16"| X["KEY_LENGTH_INVALID 明确报错"]
  V -->|"字节数=16"| Y["KeyInfo 缓存（URI + 来源 + 指纹）"]
  J --> S["DownloadScheduler 入队"]
  Y --> S
  S --> S1["SegmentDownloader：并发 ≤ globalConcurrency（≤32）<br/>BYTERANGE → Range 头<br/>流式写 000001.enc.part"]
  S1 --> S2["Decryptor：AES-128-CBC PKCS#7<br/>IV = EXT-X-KEY 显式 IV 或 128-bit BE mediaSequence<br/>流式解密 → 000001.ts.part → 原子改名"]
  S2 --> S3["Merger 顺序拼接；fMP4 先拼 init"]
  S3 --> S4{"ffmpeg 可用？"}
  S4 -->|"是"| S5["ffmpeg -c copy remux → .mp4<br/>（音轨/字幕/时长校正）"]
  S4 -->|"否"| S6["保留 .ts，提示安装 ffmpeg 或仅可用 TS 播放"]
  S5 --> S7["History / 通知 / 打开文件夹"]
  S6 --> S7
```

## 2. 密钥形状与格式检测

| 输入格式 | 识别规则 | 归一化处理 | 校验 |
| --- | --- | --- | --- |
| Raw 16 字节 | 直接提供 16 字节（文件/二进制） | 原样 | 长度必须 = 16 |
| Base64 | 字符串去除空白后按 Base64 解码 | 允许缺少/多出 `=`（补齐） | 解码后 16 字节；否则 `KEY_FORMAT_INVALID` |
| Hex | 32 个 hex 字符（可带 `0x`/空格/冒号分隔） | 去分隔 → bytes | 32 hex 字符 → 16 字节；长度不对 → `KEY_FORMAT_INVALID` |
| HTTP 响应体 | 来自 key URI | 先按 16 字节 raw；否则尝试 Base64 文本（去空白）；否则视为无效 | 同上 |
| 文本 key 文本文件 | 折叠空白后判定 | 32 hex → hex；否则 base64 | 同上 |

**歧义规则**：响应体恰好 16 字节且可打印 ASCII（base64 文本恰好 16 字符）时，以服务器 Content-Type 与页面解密成功为准；MVP 采取「16 字节 raw 优先」，若解密后 TS 头不是 `0x47`（sync byte）且连续 3 个包同步失败 → 尝试把该 16 字符串按 base64 解读（长度 16 → 解码 12 字节，无效），故不存在冲突：**16 字节原样即 key**；Base64 形式的 key 通常为 24 字符（含 `=`）或 22 字符。检测顺序：raw16 → hex32 → base64(解码后=16)。若都失败 → `KEY_FORMAT_INVALID`。

> 不尝试猜测/暴力破解密钥；所有密钥必须来自用户会话的可观察响应、手动输入或本地 16 字节文件。

## 3. IV 规则

1. 若 `EXT-X-KEY` 提供 `IV=0x...`（128-bit hex，允许前导零）→ 使用该 IV。
2. 否则按 RFC 8216：IV = 分片媒体序列号 `mediaSequence`（Media Sequence Number）作为 128-bit 大端无符号整数，高位补零。
3. `mediaSequence = playlist.mediaSequence + segment.index`（EXT-X-MEDIA-SEQUENCE 默认 0；分段轮换列表中同样生效）。
4. IV 只影响解密，不随分片数据变化；记录规则到任务日志便于排障。

实现：`Buffer.alloc(16); writeBigUInt64BE(BigInt(mediaSequence), 8)`（低 64 位即可，高位为 0）。

## 4. 密钥轮换

- 每个 `Segment` 保存其生效的 `KeyInfo`（解析时按 `EXT-X-KEY` 顺序继承/覆盖）。
- 同一 URI 在同一任务内只取一次；KeyManager 缓存以 `(taskSession, uri)` 为键。
- 轮换表现为不同 URI 或同一 URI 过期刷新（401/403 时刷新 Cookie 快照后重取一次）；同一 URI 若内容变化（罕见），以每分片解密校验失败触发「刷新该 URI 一次」的策略处理，避免误杀。
- 每个分片用自身 KeyInfo 解密；分片断点恢复时同时恢复其 Key 指纹。

## 5. 解密与校验细则

- 加密分片长度应为 16 字节倍数；最后一包 PKCS#7 填充（1–16 字节）。解密器使用 `crypto.createDecipheriv('aes-128-cbc', key, iv)` 并**不**调用 `setAutoPadding(false)`（即自动 PKCS#7 反填充）；若填充错误抛出错误 → 该分片 `KEY_FORMAT_INVALID`/数据损坏，重试一次后失败。
- TS 完整性启发：可选校验（≥3 个连续 188 字节同步字节 `0x47`）用于发现「用错 key」的快速失败；不强制所有分片都校验一次（性能），但错误加密分片应能在合并/播放前被识别。对于 fMP4 分片无 TS 同步字节，不做此校验。
- 各传输层流式解密：下载 → 加密 `.enc.part` → 解密流 → 明文 `.ts.part` → 写完后 `rename`。中途失败删除半成品，重下该分片；已完成的明文分片在恢复时校验长度与 SHA-256（或在大小不一致时重下）。
- 未加密分片（`METHOD=NONE`）直接写明文分片，与解密后的分片统一编号。

## 6. 错误码与用户提示

| code | 触发条件 | 用户提示 | 可操作建议 |
| --- | --- | --- | --- |
| `KEY_DRM_UNSUPPORTED` / `DRM_DETECTED` | 非 AES-128 的 METHOD；非 identity KEYFORMAT（Widevine/FairPlay/PlayReady UUID）；SESSION-KEY；license 端点被观察到；MPD ContentProtection | 该视频使用 DRM 保护（Widevine/FairPlay 等），本工具不支持下载 | 说明合规边界，不提供绕过 |
| `KEY_AUTH_REQUIRED` | key 返回 401 | 密钥接口需要登录会话 | 在内置浏览器登录后重试，或导入 Cookie 后重试 |
| `KEY_FORBIDDEN` | key 返回 403（可能 Referer 或权限） | 密钥接口拒绝了会话请求 | 在浏览器中重新播放一次以获取响应体，或检查 Referer |
| `KEY_CORS_BLOCKED` | 页面内桥接失败但原生请求失败原因显示 CORS/桥接超时 | 浏览器阻止了跨域密钥请求且直接请求失败 | 说明页面播放可能也受限；尝试在页面里重新播放/手动 key |
| `KEY_FORMAT_INVALID` | 无法识别为 raw16 / hex32 / base64→16 | 密钥格式无效 | 手动粘贴 Base64/Hex 或 16 字节文件 |
| `KEY_LENGTH_INVALID` | 解码后长度 ≠ 16 | 密钥长度必须是 16 字节 | 重新获取 key，确认是 AES-128 |
| `KEY_FETCH_FAILED` | 网络/HTTP 其他错误 | 获取密钥失败（HTTP xxx） | 重试；查看诊断 |
| `KEY_TIMEOUT` | 超时 | 获取密钥超时 | 重试或增大超时 |
| `PLAYLIST_UNSUPPORTED` | 解析中遇到不支持的标签/编码 | 播放列表包含暂不支持的语法 | 上报诊断信息 |
| `PLAYLIST_FETCH_FAILED` | 播放列表重取失败 | 获取播放列表失败 | 重新播放/检查会话 |
| `SEGMENT_HTTP` | 分片 HTTP 错误/403 等 | 分片下载失败（第 N 片，HTTP xxx） | 自动重试后提示重试任务 |
| `SEGMENT_TIMEOUT` | 分片超时 | 分片超时 | 自动重试 |
| `SEGMENT_RANGE_UNSUPPORTED` | 续传请求 Range 返回 200 或 206 校验失败 | 服务器不支持分片续传，将重新下载该分片 | 自动降级 |
| `FFMPEG_MISSING` | 未找到 ffmpeg | 未找到 ffmpeg，已保留合并后的 TS 文件 | 安装 ffmpeg 或设置路径 |
| `FFMPEG_FAILED` | ffmpeg 非零退出 | 转封装失败（已保留 TS） | 展示 stderr 尾部 |
| `LIVE_PLAYLIST_CHANGED` | 直播刷新异常/结束 | 直播列表已结束或变化异常 | 保留已录制内容 |
| `TASK_CANCELED` | 用户取消 | 已取消（已产生的临时文件已清理） | 无 |
| `INTERNAL` | 未预期 | 内部错误 | 复制调试信息上报 |

**诊断输出**：key 相关错误 detail 含「来源=Observe/Refetch/Bridge/Manual、HTTP 状态、响应字节数、响应体指纹前 4 位（base64/hex）、是否被脱敏」；**绝不含密钥字节与 Cookie 值**。

## 7. 断点续传与并发

- **分片级续传**：任务状态文件记录每片状态与长度/哈希；已完成分片跳过。中间分片若残缺 → 重新下载该分片（除非服务器支持 Range 且校验器匹配）。
- **分片内续传**：使用 HTTP Range，请求 `Range: bytes=<offset>-<end>`。
  - 仅当首次响应为 200 且记录 `ETag`/`Last-Modified`/总长度时启用。
  - 续传响应必须为 206、`Content-Range` 起点匹配、校验器一致；否则放弃 `.enc.part` 重下整片。
  - 若分片为 BYTERANGE（播放列表内偏移），续传 Range 基于文件偏移取并集（注意播放列表 BYTERANGE offset 从媒体资源起点计算，而非分片字节偏移）。
  - 不支持 Range（返回 200）→ `SEGMENT_RANGE_UNSUPPORTED` 类降级 → 重下整片。
- **并发**：全局并发池上限 `min(32, settings.concurrency)`（默认 8）；每个任务内部的分片请求亦受该池约束；请求正在飞的数量严格 ≤ 上限。暂停时取消在飞请求并保留 `.enc.part`；恢复时按上述规则续传。
- **重试**：失败（网络/5xx/429/超时/部分解密填充错误）按 400ms × 2^n + 抖动 退避，最多 `settings.maxRetries`（默认 5）；4xx（除 408/429）不重试；401/403 时尝试刷新 Cookie 快照一次再重试；第 N 次后标记该分片失败，任务失败并保留已成功分片（UI 提供「重试失败分片」）。
- **落盘**：流式写入，不在内存累积全部分片；统计（速度/ETA）按 500ms 聚合。
