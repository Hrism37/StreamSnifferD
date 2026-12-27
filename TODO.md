# StreamSnifferD 待办（持久清单）

> 这是待办的**唯一持久来源**。DSH 的任务清单（todo_write）只在当前会话内保存，清空对话/新会话会丢失；
> 每次恢复或开新会话时，先读本文件并把清单同步回 todo_write，完成一项就同步更新这里和 PROGRESS.md。
> 最后更新：2026-12-27

## 进行中

- [ ] **按新设计 skill（material-design-3-ui + refactoring-ui）复审并调整渲染器 UI**
  - [x] token 体系：HSL 色阶、语义角色、5 级 elevation、间距/字号 scale、形状 token；去掉运行时 `color-mix` 与 `brightness`
  - [x] 字号/间距改为 token/scale，清理离群字号与间距
  - [x] 文本对比 ≥4.5:1（三级文字加深），控件边框 ≥3:1（浅色 outline 用 grey-600）；`--outline` / `--outline-variant` 拆分
  - [x] 补全交互状态：hover / active / focus-visible / disabled / selected / loading / empty / error
  - [x] M3 组件语义与层级：主/次/破坏性操作层级、去掉“每个区块都是卡片”
  - [x] 自适应：窗口 ≥1100 / 900 / 760 的 rail 与移动底部导航、抽屉、表格横向滚动
  - [x] 无障碍自审：触控目标 48、对话框焦点陷阱与归还、aria、reduced-motion
  - [ ] 更新受影响的 E2E、跑 typecheck/lint/test/build、同步 docs/07 设计说明
- [x] 修复 app-ui 手动导入 E2E（重新导入带 Cookie 后下载）
- [x] embedded iv 场景挂起修复（driver 90s 看门狗 + app-ui 去 teardown 竞态）

## 待办（收尾与交付）

- [ ] 提交并推送 UI 调整 + 待办文件（gh api 推送脚本 `/tmp/gh_push.py`，注意网络偶发不通要重试）
- [ ] 等待 GitHub Actions 全绿（CI 需含新增 iv/referer/base64/hex/手动密钥/直播/多音轨/DRM 场景）
- [ ] 验证 release 工作流三平台产物与校验和（Release run 52029511368 已成功上传 3 平台产物；待核对 checksum 与产物 smoke）
- [ ] 更新 PROGRESS.md / PLAN.md / README / docs 反映 P4 完成、UI 复审与打包结果
- [ ] 同步交付物到 `/storage/emulated/0/DSH/StreamSnifferD`
- [ ] 最终核对用户 brief 全部需求（S1–S15、合规、许可协议待用户决定）

## 已完成

- [x] P0b 仓库、脚手架与 CI
- [x] P1 测试站 + HLS 引擎（解析/密钥/下载/解密/合并/remux）+ 单测/集成
- [x] P2 内置浏览器 + 外部 CDP 嗅探 + 驱动 E2E
- [x] P3 Electron 外壳、UI 页面、托盘、剪贴板、诊断 + UI E2E
- [x] P4 浏览器切换 Chrome/Edge/Yandex/自定义路径 + E2E
- [x] P4 Cookie 导入导出（JSON/Netscape、预览、0600、日志脱敏）+ E2E
- [x] P4 32 并发上限测试
- [x] P4 多音轨/字幕选择、合并、直播限时录制 + 集成测试
- [x] P4 云打包配置（electron-builder.yml、release.yml、图标、校验和、文档）
