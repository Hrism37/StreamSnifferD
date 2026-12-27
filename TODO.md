# StreamSnifferD 待办（持久清单）

> 这是待办的**唯一持久来源**。DSH 的任务清单（todo_write）只在当前会话内保存，清空对话/新会话会丢失；
> 每次恢复或开新会话时，先读本文件并把清单同步回 todo_write，完成一项就同步更新这里和 PROGRESS.md。
> 最后更新：2026-12-27 10:07（+08）

## 进行中

- [ ] **等待最终 CI（run 52042130375，commit 2484ce9 / 远端）全绿**
  - 预期：`checks`、`e2e (app-ui)`、`e2e (cdp)` 已绿；`e2e (embedded)` 需验证 iv 修复后全部通过
- [ ] **等待最终 Release（run 52042153911）三平台产物 + Linux 启动 smoke**
  - 上轮 52037949789：win/mac 成功，Linux 因 `bash -e` 提前退出；已改 `set +e`
- [ ] 更新 PROGRESS.md / PLAN.md / README / docs 反映最终状态（CI 全绿、release smoke、P4 完成）
- [ ] 同步交付物到 `/storage/emulated/0/DSH/StreamSnifferD`（不含 node_modules/dist/.git/fixtures/.work）
- [ ] 最终核对用户 brief 全部需求（S1–S15、A1–A8、合规、许可协议待用户决定）

## 已完成

- [x] P0b 仓库（公开 Hrism37/StreamSnifferD）、脚手架与 CI
- [x] P0–P4 全部设计文档 docs/01–08、PLAN.md、DECISIONS.md、NOTICE.md、README.md、PROGRESS.md
- [x] P1 测试站 + HLS 引擎（解析/AES-128/下载/解密/合并/remux）+ 单测/集成
- [x] P2 内置 Chromium 会话浏览器 + 外部 CDP 嗅探 + 驱动/集成测试
- [x] P3 Electron 外壳、UI 页面（嗅探/队列/历史/密钥/诊断/设置）、托盘、剪贴板、诊断 + UI E2E
- [x] P4 浏览器发现与切换 Chrome/Edge/Yandex/自定义路径
- [x] P4 Cookie 导入导出（JSON/Netscape、预览、0600、日志脱敏）
- [x] P4 32 并发上限测试
- [x] P4 多音轨/字幕选择、合并、直播限时录制 + 集成测试
- [x] P4 云打包配置（electron-builder.yml、release.yml、图标、checksums）
- [x] UI 按 material-design-3-ui + refactoring-ui 复审（token/对比度/状态/自适应/无障碍），本地 typecheck/lint/156 测试/build 通过（提交 cdbc340 → 3f6a15a）
- [x] 持久待办文件 TODO.md（本文件）
- [x] CI 拆分 `checks` + `e2e` 三路矩阵（embedded/cdp/app-ui），避免单 job 超时（c424c92）
- [x] E2E iv 根因修复：expectedOutput 按 iv 分片解密 + Buffer.equals（2484ce9 / 本地 86eb8b5）
- [x] Linux release 产物下载校验：sha256 OK、deb 结构、app.asar 内含主进程/渲染器入口（52029511368）
