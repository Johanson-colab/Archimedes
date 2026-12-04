import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, FileCode, LoaderCircle, MoreHorizontal, PackageMinus, Pin, PinOff, Play, RefreshCw, Square, Terminal, Trash, Check, Undo2 } from "lucide-react";
import { useUISettings } from "./i18n";
import { researchAppCategories } from "./research-apps";
import { researchAppContext } from "./research-app-context";
import { StateView } from "./StateView";
import { MenuItem, MenuSurface } from "./Menu";
import "./research-app-runtime.css";

function CreatedAppActions({ name, disabled, onDelete }: { name: string; disabled: boolean; onDelete: () => void }) {
  const { t } = useUISettings();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={anchor} type="button" className="created-apps-action created-app-menu" disabled={disabled} aria-label={`${t("App actions")}: ${name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}><MoreHorizontal size={16} /></button>
    <MenuSurface open={open} onClose={() => setOpen(false)} anchorRef={anchor} placement="bottom-end" minWidth={180} ariaLabel={t("App actions")}>
      <MenuItem danger icon={<Trash size={14} />} disabled={disabled} onClick={() => { setOpen(false); onDelete(); }}>{t("Delete app…")}</MenuItem>
    </MenuSurface>
  </>;
}

export default function ResearchAppsView({ bridge, workspace, projectId, apps, appId, onRefresh, onOpen, onBack }: {
  bridge: ResearchDeskBridge;
  workspace: string;
  projectId?: string | null;
  apps: GeneratedResearchApp[];
  appId?: string;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  onBack: () => void;
}) {
  const { t, language } = useUISettings();
  const app = apps.find((item) => item.id === appId);
  const [runtime, setRuntime] = useState<ResearchAppRuntimeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState("");
  const [settingUp, setSettingUp] = useState(false);
  const [repairBackend, setRepairBackend] = useState("codex");
  const deliveryBusy = ["preparing", "checking", "repairing"].includes(app?.delivery?.status || "");
  const verified = app?.delivery?.status === "ready";
  const [error, setError] = useState("");
  const [logsOpen, setLogsOpen] = useState(false);
  const [frameVersion, setFrameVersion] = useState(0);
  const alive = useRef(true);
  const frame = useRef<HTMLIFrameElement>(null);
  const attempted = useRef("");
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setRuntime(app ?? null); }, [app?.id, app?.status, app?.url, app?.error]);
  const deleteApp = useCallback(async (id: string) => {
    if (busy || deletingId) return;
    setBusy(true); setDeletingId(id); setError("");
    try {
      const result = await bridge.deleteResearchApp(workspace, id, language);
      if (result.deleted && alive.current) {
        onRefresh();
        if (id === appId) { setRuntime(null); onBack(); }
      }
    } catch (reason) {
      if (alive.current) setError(t(String(reason).replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^Error:\s*/, "")));
    } finally { if (alive.current) { setBusy(false); setDeletingId(""); } }
  }, [appId, bridge, busy, deletingId, language, onBack, onRefresh, t, workspace]);
  const action = useCallback(async (operation: "start" | "stop" | "setup" | "install" | "pin" | "remove" | "validate" | "repair" | "restore" | "cancel-validation") => {
    if (!app) return;
    setBusy(true); setError("");
    try {
      if (operation === "validate" || operation === "repair") await bridge.validateResearchApp(workspace, app.id, operation === "repair" ? repairBackend : undefined);
      else if (operation === "restore") { await bridge.restoreResearchApp(workspace, app.id); setRuntime(null); setFrameVersion(value => value + 1); }
      else if (operation === "cancel-validation") await bridge.cancelResearchAppValidation(workspace, app.id);
      else if (operation === "start" || operation === "stop") {
        if (operation === "start") setRuntime({ status: "starting", url: null, logs: "", error: "" });
        const result = await (operation === "start" ? bridge.startResearchApp(workspace, app.id) : bridge.stopResearchApp(workspace, app.id));
        if (alive.current) setRuntime(result);
      } else if (operation === "setup") {
        setSettingUp(true);
        await bridge.setupResearchApp(workspace, app.id);
        const result = await bridge.stopResearchApp(workspace, app.id);
        if (alive.current) setRuntime(result);
      }
      else if (operation === "install") await bridge.installResearchApp(workspace, app.id);
      else if (operation === "pin") await bridge.pinResearchApp(workspace, app.id, !app.pinned);
      else await bridge.removeResearchApp(workspace, app.id);
      onRefresh();
    } catch (reason) { if (alive.current) setError(String(reason).replace(/^Error invoking remote method '[^']+':\s*/, "")); }
    finally { if (alive.current) { setBusy(false); setSettingUp(false); } }
  }, [app, bridge, workspace, onRefresh, repairBackend]);
  useEffect(() => {
    const key = `${workspace}:${app?.id}`;
    if (!app || attempted.current === key) return;
    attempted.current = key;
    if (app.installed && app.pinned && verified && !app.needsSetup && app.status === "stopped") void action("start");
  }, [app, workspace, action, verified]);
  useEffect(() => {
    if (!logsOpen || !appId) return;
    let active = true;
    const update = () => { void bridge.researchAppStatus(workspace, appId).then((value) => { if (active) setRuntime(value); }).catch(() => undefined); };
    update();
    const timer = window.setInterval(update, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [logsOpen, appId, bridge, workspace]);
  const state = runtime ?? app;
  const agentsKey = app?.agents?.join(",") || "";
  useEffect(() => {
    if (!state?.url || state.status !== "running" || !appId) return;
    const origin = new URL(state.url).origin;
    let current = true;
    const sendContext = () => frame.current?.contentWindow?.postMessage({ ...researchAppContext(language), projectId: projectId || null }, origin);
    const observer = new MutationObserver(sendContext);
    observer.observe(document.documentElement, { attributes: true }); observer.observe(document.body, { attributes: true });
    const element = frame.current; element?.addEventListener("load", sendContext); sendContext();
    const receive = (event: MessageEvent) => {
      const data = event.data;
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || !data) return;
      if (data.type === "archimedes:context-request") { sendContext(); return; }
      if (data.type === "archimedes:publish-context" && typeof data.requestId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(data.requestId)) {
        const target = frame.current?.contentWindow;
        const result = projectId ? bridge.publishResearchAppContext(workspace, appId, projectId, data.record) : Promise.reject(new Error("Select a project before sharing App content."));
        void result.then(
          () => { if (current && target === frame.current?.contentWindow) target?.postMessage({ type: "archimedes:context-saved", requestId: data.requestId }, origin); },
          reason => { if (current && target === frame.current?.contentWindow) target?.postMessage({ type: "archimedes:context-saved", requestId: data.requestId, error: String(reason).slice(0, 2000) }, origin); },
        );
        return;
      }
      if (data.type !== "archimedes:agent-request" || typeof data.requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(data.requestId) || typeof data.backend !== "string" || !app?.agents?.includes(data.backend) || typeof data.prompt !== "string" || !data.prompt.trim() || data.prompt.length > 12000) return;
      const target = frame.current?.contentWindow;
      void bridge.runResearchAppAgent(workspace, appId, { backend: data.backend, prompt: data.prompt, projectId }).then(
        (result) => { if (current && target === frame.current?.contentWindow) target?.postMessage({ type: "archimedes:agent-result", requestId: data.requestId, result }, origin); },
        (reason) => { if (current && target === frame.current?.contentWindow) target?.postMessage({ type: "archimedes:agent-result", requestId: data.requestId, error: String(reason).slice(0, 2000) }, origin); },
      );
    };
    window.addEventListener("message", receive);
    return () => { current = false; observer.disconnect(); element?.removeEventListener("load", sendContext); window.removeEventListener("message", receive); };
  }, [state?.url, state?.status, appId, agentsKey, bridge, workspace, projectId, language]);
  if (!appId) return <section className="created-apps-view">
    <header className="created-apps-heading"><div><p>{t("CREATE / YOUR WORKSPACE")}</p><h1>{t("Created Research Apps")}</h1><span>{t("Preview an app, then choose whether to install and pin it.")}</span></div><button className="created-apps-action" onClick={onRefresh}><RefreshCw size={14} />{t("Refresh")}</button></header>
    {error && <p className="research-app-error" role="alert">{error}</p>}
    {!apps.length ? <StateView icon={<FileCode size={24} />} title={t("No Research Apps yet")} description={t("Ask Create to save an app with research-app.json inside research-apps/<app-id>. Refresh here when it is ready.")} /> : <div className="created-apps-list">{apps.map((item) => <article key={item.id} className="created-app-card" aria-busy={deletingId === item.id}>
      <div className="created-app-card-heading"><span className="created-app-card-category">{t(researchAppCategories.find((category) => category.id === item.category)?.label ?? "Research Apps")}</span><CreatedAppActions name={item.name} disabled={busy || ["preparing", "checking", "repairing"].includes(item.delivery?.status || "")} onDelete={() => void deleteApp(item.id)} /></div>
      <button type="button" className="created-app-card-open" disabled={Boolean(deletingId)} onClick={() => onOpen(item.id)}>
      <strong>{item.name}</strong><span>{item.description || item.error}</span>
      <footer><span>{t(item.status === "running" ? "Running" : item.delivery?.status === "ready" ? "Verified" : item.delivery?.status === "needs-configuration" ? "Needs configuration" : ["preparing", "checking", "repairing"].includes(item.delivery?.status || "") ? "Validating…" : item.delivery?.status === "failed" ? "Validation failed" : "Draft")}</span>{item.pinned && <Pin size={13} />}<span>{t("Open preview")} →</span></footer>
      </button>
    </article>)}</div>}
  </section>;
  return <section className="research-app-host">
    <header className="research-app-toolbar">
      <button className="created-apps-action" onClick={onBack} aria-label={t("Back to created apps")}><ArrowLeft size={15} /></button>
      <div className="research-app-title"><h1>{app?.name || appId}</h1><span>{t(settingUp ? "Preparing environment…" : app?.needsSetup ? "Setup required" : app?.needsBuild ? "Build required" : state?.status === "running" ? "Running" : state?.status === "starting" ? "Starting…" : state?.status === "failed" ? "Failed" : "Stopped")}</span></div>
      <div className="research-app-controls">
        {app?.needsSetup && state?.status !== "running" && state?.status !== "starting" && <button className="created-apps-action primary" disabled={busy || deliveryBusy} onClick={() => void action("setup")}>{t(settingUp ? "Preparing environment…" : "Set up dependencies")}</button>}
        <button className="created-apps-action" onClick={() => setLogsOpen((value) => !value)} aria-pressed={logsOpen}><Terminal size={14} />{t("Logs")}</button>
        {state?.status === "running" && <button className="created-apps-action" onClick={() => setFrameVersion((value) => value + 1)}><RefreshCw size={14} />{t("Reload preview")}</button>}
        {state?.status === "running" || state?.status === "starting" ? <button className="created-apps-action" onClick={() => void action("stop")}><Square size={13} />{t("Stop app")}</button> : !app?.needsSetup && <button className="created-apps-action" disabled={busy || deliveryBusy || !app || (app.installed && !verified) || app.needsBuild || app.status === "invalid"} onClick={() => void action("start")}><Play size={13} />{t("Start preview")}</button>}
        {app?.installed ? <><button className="created-apps-action" disabled={busy} onClick={() => void action("pin")}>{app.pinned ? <PinOff size={14} /> : <Pin size={14} />}{t(app.pinned ? "Unpin app" : "Pin app")}</button><button className="created-apps-action" disabled={busy || deliveryBusy} onClick={() => void action("remove")} title={t("Uninstall app; keep its files")} aria-label={t("Uninstall app; keep its files")}><PackageMinus size={14} /></button></> : <button className="created-apps-action primary" disabled={busy || deliveryBusy || !verified || !app || app.needsSetup || app.needsBuild || app.status === "invalid"} onClick={() => void action("install")}><Pin size={14} />{t("Install and pin")}</button>}
        <button className="created-apps-action" disabled={busy || deliveryBusy || !app} onClick={() => app && void deleteApp(app.id)} title={t("Move app and its local data to Trash")} aria-label={t("Delete app…")}><Trash size={14} />{t(deletingId ? "Deleting…" : "Delete app…")}</button>
      </div>
    </header>
    <div className="research-app-validation" role="region" aria-label={t("App validation")}>
      <span><Check size={15} />{t(verified ? "Verified" : app?.delivery?.status === "preparing" ? "Preparing environment…" : app?.delivery?.status === "repairing" ? "Repairing app…" : app?.delivery?.status === "checking" ? "Validating…" : app?.delivery?.status === "needs-configuration" ? "Needs configuration" : app?.delivery?.status === "failed" ? "Validation failed" : "Draft · validation required")}</span>
      {deliveryBusy ? <button className="created-apps-action" onClick={() => void action("cancel-validation")}>{t("Cancel validation")}</button> : <>
        <button className="created-apps-action" disabled={busy || !app || app.status === "invalid"} onClick={() => void action("validate")}>{t("Validate app")}</button>
        <select aria-label={t("Repair backend")} value={repairBackend} disabled={busy} onChange={event => setRepairBackend(event.target.value)}><option value="codex">Codex</option><option value="claude">Claude Code</option><option value="opencode">OpenCode</option></select>
        <button className="created-apps-action" disabled={busy || !app || app.status === "invalid"} onClick={() => void action("repair")}>{t("Validate and repair")}</button>
        {app?.delivery?.canRestore && <button className="created-apps-action" disabled={busy} onClick={() => void action("restore")}><Undo2 size={14} />{t("Restore verified version")}</button>}
      </>}
    </div>
    {app?.delivery && <details className="research-app-validation-details"><summary>{t("Validation details")}</summary>
      <p>{t("Repair attempts")}: {app.delivery.attempts || 0}/2{app.delivery.verifiedAt && <> · {t("Verified")}: {new Date(app.delivery.verifiedAt).toLocaleString()}</>}</p>
      {app.delivery.checks?.map(check => <p key={check.path}>{check.passed ? "✓" : "×"} {check.path} · HTTP {check.status}</p>)}
    </details>}
    {app?.delivery?.error && <p className="research-app-error" role="alert">{app.delivery.error}</p>}
    {(error || (!app?.needsSetup && state?.error)) && <p className="research-app-error" role="alert">{error || state?.error}</p>}
    {logsOpen && <pre className="research-app-logs" aria-label={t("App runtime logs")}>{state?.logs || t("No runtime logs yet.")}</pre>}
    <div className="research-app-preview">
      {state?.status === "running" && state.url ? <iframe ref={frame} key={`${state.url}:${frameVersion}`} src={state.url} title={app?.name || appId} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'" referrerPolicy="no-referrer" /> : <StateView
        tone={settingUp || state?.status === "starting" ? "loading" : app?.needsSetup ? "empty" : state?.status === "failed" || state?.status === "invalid" ? "error" : "empty"}
        icon={settingUp || state?.status === "starting" ? <LoaderCircle size={23} className="spin" /> : <FileCode size={23} />}
        title={t(settingUp ? "Preparing environment…" : app?.needsSetup ? "Set up this app first" : app?.needsBuild ? "Build and validate this app" : state?.status === "starting" ? "Starting app…" : state?.status === "failed" ? "App could not start" : state?.status === "invalid" ? "App manifest is invalid" : "Ready to preview")}
        description={t(app?.needsSetup ? "Prepare this app's Python environment, then start the preview." : "Archimedes manages this app's process. Local code runs with your user permissions; Agent requests require approval.")}
      />}
    </div>
  </section>;
}
