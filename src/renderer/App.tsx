import { Radar, ShieldCheck } from 'lucide-react';
import { BrowserToolbar } from './BrowserToolbar';

function isBrowserView(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('view') === 'browser';
  } catch {
    return false;
  }
}

function Landing() {
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <Radar size={20} aria-hidden="true" />
          <span>StreamSnifferD</span>
        </div>
        <span className="badge">v0.1.0 · 脚手架</span>
      </header>
      <main className="main">
        <section className="hero">
          <h1>在你的授权会话内嗅探并下载 HLS 视频</h1>
          <p>
            内置 Chromium 会话浏览器为主路径，支持附加 Chrome / Edge / Yandex，仅支持
            AES-128，不提供 DRM 或付费墙绕过。
          </p>
          <button
            className="primary-btn"
            type="button"
            onClick={() => {
              void window.streamsniffer.sniff.openEmbeddedBrowser().catch((error: unknown) => {
                console.error('[sniff] 打开会话浏览器失败：', error);
              });
            }}
          >
            打开会话浏览器
          </button>
        </section>
        <section className="cards">
          <article className="card">
            <Radar size={22} aria-hidden="true" />
            <h2>嗅探与解析</h2>
            <p>m3u8 / key / 分片分类，Master 与 Media 列表解析。</p>
          </article>
          <article className="card">
            <ShieldCheck size={22} aria-hidden="true" />
            <h2>合规边界</h2>
            <p>遇到 DRM、许可证服务器或无法获取密钥时停止并说明原因。</p>
          </article>
        </section>
        <p className="footnote">界面将在 P3 阶段按 docs/07-ui-design.md 完整实现。</p>
      </main>
    </div>
  );
}

export function App() {
  return isBrowserView() ? <BrowserToolbar /> : <Landing />;
}
