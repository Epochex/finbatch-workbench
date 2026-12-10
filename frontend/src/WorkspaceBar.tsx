import { Button } from "./hud";
import { currentWorkspace, workspaceLink, WORKSPACES } from "./workspace";

export function WorkspaceBar({ notify }: { notify: (message: string) => void }) {
  const current = currentWorkspace();
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(workspaceLink(current));
      notify(`空间 ${String(current).padStart(2, "0")} 链接已复制`);
    } catch { notify("请复制地址栏链接，发给使用这个空间的人"); }
  }
  return (
    <section className="workspace-bar" aria-label="演示空间">
      <div className="workspace-caption"><span className="code">[SPACE]</span><b>独立演示空间</b></div>
      <nav aria-label="选择演示空间">
        {WORKSPACES.map((id) => (
          <a key={id} href={workspaceLink(id)} aria-current={current === id ? "page" : undefined}
            onClick={(event) => { if (current === id) event.preventDefault(); }}
            target={current === id ? undefined : "_blank"} rel="noopener noreferrer"
            aria-label={`空间 ${String(id).padStart(2, "0")}${current === id ? "（当前）" : "（新标签页打开）"}`}>
            {String(id).padStart(2, "0")}{current !== id && <span aria-hidden="true"> ↗</span>}
          </a>
        ))}
      </nav>
      <span className="workspace-note">数据与档案独立 · 三路可同时执行</span>
      <Button onClick={() => void copyLink()}>复制链接</Button>
    </section>
  );
}

export function WorkspaceRecovery({ error }: { error: string }) {
  return (
    <main className="workspace-recovery">
      <span className="code">FINBATCH / SPACE</span><h1>选择演示空间</h1><p>{error}</p>
      <nav aria-label="选择演示空间">{WORKSPACES.map((id) => (
        <a key={id} href={workspaceLink(id)}>进入空间 {String(id).padStart(2, "0")} ↗</a>
      ))}</nav>
    </main>
  );
}
