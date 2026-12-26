# 05 本地测试站计划

目标：完全离线/本机用 `ffmpeg` 生成 AES-128 加密 HLS，Express 提供多种鉴权与密钥格式接口，配合 hls.js 播放页，覆盖全部验收场景。

## 1. 目录与依赖

```
tools/test-station/
  server.mjs              # Express 服务（默认 127.0.0.1:8686）
  generate-media.sh       # ffmpeg 生成明文、各清晰度、字幕、独立音轨
  generate-fixtures.mjs   # 打包密钥、生成 m3u8 变体（不同标签/轮换/ByteRange）
  public/
    player.html           # hls.js 播放页（hls.js 从本地 node_modules 或内联）
    login.html            # 登录页，设置 Cookie（demo=ok）
    index.html            # 用例列表
  fixtures/
    plain/                # 原始明文分片与完整参考文件
    v1080/, v720/, v480/  # 各清晰度 m3u8 + 分片
    audio/, subs/         # 独立音轨、字幕
```
依赖：`express`、`hls.js`（页面）以及系统 `ffmpeg`。生成脚本不提交媒体二进制（fixtures 由脚本产物进 `.gitignore`）。

## 2. 媒体生成（ffmpeg）

```bash
# 10 秒 720p 测试片（含测试音）→ 明文 HLS
ffmpeg -y -f lavfi -i testsrc2=size=1280x720:rate=30:duration=10 \
       -f lavfi -i sine=frequency=440:duration=10 \
       -c:v libx264 -preset veryfast -g 30 -keyint_min 30 -sc_threshold 0 \
       -c:a aac -b:a 96k -f hls -hls_time 2 -hls_playlist_type vod \
       -hls_segment_filename fixtures/plain/seg%03d.ts fixtures/plain/index.m3u8

# 加密版（AES-128）：先写 key 文件，再用 -hls_key_info_file
head -c 16 /dev/urandom | base64 > fixtures/keys/raw.key.b64   # 实际保存原始 16B 与 base64 文本
printf 'http://127.0.0.1:8686/keys/public\n%s/keys/raw.key\n\n' "$(pwd)" > keyinfo.txt
# keyinfo 路径按实际 URL 填；ffmpeg 的 hls_key_info_file 需要 key 文件路径，可先生成后分片
ffmpeg -y ... -hls_time 2 -hls_playlist_type vod -hls_key_info_file keyinfo.txt ...
```

> ffmpeg 生成的 `EXT-X-KEY` URI 使用 keyinfo 中的 URL；测试站同时提供相同字节的不同格式变体（见 §3），并在 `generate-fixtures.mjs` 中对 m3u8 做文本变体生成（轮换、显式 IV、BYTERANGE、fMP4）。

- 视频参数：`g=30` 与 `hls_time=2` 保证每片 2 秒从关键帧开始；`-c copy` 合并后时长与音画同步。
- 分辨率：至少 480p/720p/1080p 三档供 Master 变体（快速生成可调低码率）。
- 独立音轨：`-map 0:a -c:a aac -f hls` 或 DASH 场景省略；HLS 独立音轨用 `EXT-X-MEDIA:TYPE=AUDIO` + 独立音频播放列表（AAC 分片可用）；字幕用 `EXT-X-MEDIA:TYPE=SUBTITLES` + WebVTT 分片（或 EXT-X-MEDIA with URI）。
- 直播模拟：不写 ENDLIST 的滚动播放列表（`hls_list_size=6`），每 2 秒追加新分片；或测试站动态生成序号递增的 media playlist。

## 3. 测试服务路由

| 路由 | 行为 | 覆盖 |
| --- | --- | --- |
| `GET /health` | `{ok:true}` | 探活 |
| `POST /login` | 校验 `demo/demo` 后 `Set-Cookie: session=ok; Path=/; HttpOnly` | Cookie 登录 |
| `GET /player?case=<name>` | 返回 hls.js 页面；按 case 设置 Cookie 要求/Referer 要求标记 | 播放页 |
| `GET /keys/public` | 返回原始 16 字节（Content-Type `application/octet-stream`） | 公开 key |
| `GET /keys/base64` | 返回 `base64(key)` 文本（可含换行） | Base64 key |
| `GET /keys/hex` | 返回 32 hex 文本 | Hex key |
| `GET /keys/cookie` | 需要 `session=ok` Cookie，否则 401 | Cookie 鉴权 key |
| `GET /keys/referer` | 需要 `Referer` 以 `/player` 开头，否则 403 | Referer 鉴权 key |
| `GET /keys/rotation/1`, `/2` | 两把不同 key，分别用于前/后分片 | 密钥轮换 |
| `GET /keys/bad-length` | 返回 15 字节 | 错误长度 |
| `GET /keys/drm-info` | 返回 403/标记 JSON（模拟不可得 key，可选） | 不可得 key |
| `GET /hls/:case/index.m3u8` | 按 case 返回对应播放列表（public/base64/hex/cookie/referer/rotation/byrange/iv/fmp4/live/master/audio/subtitles） | 播放列表解析 |
| `GET /hls/:case/segNNN.ts` | 分片；部分 case 校验 Cookie/Referer/Origin，失败 403 | 会话/头回放 |
| `GET /hls/byrange/...` | 支持 `Range: bytes=...`，返回 206 与 `Content-Range` | BYTERANGE / 续传 |
| `GET /hls/slow/...` | 人为 50–300ms 延迟/限速，用于并发与暂停测试 | 并发/超时/ETA |
| `GET /hls/flaky/...` | 前 N 次 500/429/超时后成功 | 重试 |
| `GET /hls/live/index.m3u8` | 滚动直播列表（2 秒一片，持续 N 秒后停止/ENDLIST 可选） | 直播录制 |
| `GET /master/master.m3u8` | 三档 STREAM-INF + AUDIO/SUBTITLES 外链 | Master/音轨/字幕 |
| `GET /drm/mpd`（可选） | 含 `ContentProtection` 的 MPD | DRM/DASH 检测 |
| `GET /drm/sample-aes.m3u8`（可选） | `METHOD=SAMPLE-AES` 或非 identity KEYFORMAT | DRM 拒绝 |

服务默认仅绑定 `127.0.0.1`；CORS 头可配置（用于测试页面内桥接：部分 case 加 `Access-Control-Allow-Origin: <page origin>` 与凭据；另一些不加，以测试原生 Refetch 与 CORS 错误路径）。

## 4. 播放页

- `player.html` 加载 `hls.js`，`new Hls({ xhrSetup: xhr => { withCredentials = true } })`（Cookie case），`hls.loadSource('/hls/<case>/index.m3u8')`；页面内提供「重新播放」按钮，使 key/分片请求再次发生。
- 登录：`login.html` 提交后由服务端设置 Cookie；或页面按钮调用 `/login`。
- 通过查询参数与页面内脚本设置 `Referer`（浏览器自动发送当前页 URL；Referer 测试中播放页地址为 `/player?case=referer`，其 referrer policy 允许 `/player` 前缀）。
- 外部 CDP 场景：CI 用 Playwright 启动 Chromium 打开同一 URL。

## 5. 测试矩阵（与验收对应）

| 场景 | 播放列表 | key 路由 | 期望 |
| --- | --- | --- | --- |
| S2 公开 key | `/hls/public/index.m3u8` | `/keys/public` | 下载解密合并，ffprobe 通过，明文哈希与 fixtures 一致 |
| S3 Cookie | `/hls/cookie/index.m3u8` | `/keys/cookie` | 无 Cookie 失败（401）；登录后 Observe/Refetch 成功 |
| S4 Referer | `/hls/referer/index.m3u8` | `/keys/referer` | 带 Referer 成功，缺失失败（403） |
| S5 格式 | `/hls/base64`、`/hls/hex` | `/keys/base64`、`/keys/hex` | 自动识别成功 |
| S6 轮换/IV | `/hls/rotation`、`/hls/iv` | `/keys/rotation/1,2` | 每片正确 key；显式 IV 生效 |
| S7 错长度 | `/hls/bad-length` | `/keys/bad-length` | 任务失败，`KEY_LENGTH_INVALID`，无下载 |
| S8 DRM | `/drm/sample-aes.m3u8`、`/drm/mpd` | — | `DRM_DETECTED`/`PLAYLIST_UNSUPPORTED`，不发起下载 |
| S9 手动导入 | 任意 m3u8 URL + 手动 key | — | 无会话时也能用粘贴 key 解密 |
| S10 并发/暂停/重试 | `/hls/slow`、`/hls/flaky` | `/keys/public` | 并发上限 ≤ 设置值；暂停续传；重试成功；429 退避 |
| S11 外部 CDP | Cookie 或 Referer case | `/keys/cookie` | 附加 Chromium 嗅探成功 |
| S12 Cookie 导入导出 | — | — | 导出 Netscape/JSON → 导入后 Cookie case 成功；日志无明文 |
| S13 直播 | `/hls/live/index.m3u8` | `/keys/public` | 限时录制产出可播放 TS |
| S14 音轨/字幕 | `/master/master.m3u8` | `/keys/public` | remux 后含音频/字幕轨（ffprobe 断言） |
| S15 打包 | — | — | Actions 产物可下载并启动 |
| 续传 | `/hls/byrange` | `/keys/public` | 服务端支持 206 时续传；返回 200 时降级重下 |

## 6. 运行方式

```bash
cd tools/test-station
pnpm install
pnpm generate          # 调 ffmpeg 生成 fixtures（幂等，已存在则跳过；可 --force）
pnpm start             # 启动 127.0.0.1:8686
# 集成测试（从仓库根）
pnpm test:station
```
CI 中：安装 `ffmpeg` + `pnpm generate` + `pnpm start &` + `pnpm test:station`。fixtures 不提交仓库（或仅提交极小规模）。

## 7. 机密与清理
- fixtures 中的 key 是测试专用随机值，仅用于本地测试；不含用户数据。
- 测试结束删除临时输出目录；服务不写日志到公共目录。
