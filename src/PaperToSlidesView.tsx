import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, FileText, FolderOpen, LoaderCircle } from "lucide-react";
import { useUISettings } from "./i18n";
import { InlineNotice } from "./InlineNotice";
import example01 from "./assets/paper-to-slides/coworkos-01.webp";
import example02 from "./assets/paper-to-slides/coworkos-02.webp";
import example03 from "./assets/paper-to-slides/coworkos-03.webp";
import example04 from "./assets/paper-to-slides/coworkos-04.webp";
import example05 from "./assets/paper-to-slides/coworkos-05.webp";
import example06 from "./assets/paper-to-slides/coworkos-06.webp";
import example07 from "./assets/paper-to-slides/coworkos-07.webp";
import example08 from "./assets/paper-to-slides/coworkos-08.webp";
import example09 from "./assets/paper-to-slides/coworkos-09.webp";
import example10 from "./assets/paper-to-slides/coworkos-10.webp";
import example11 from "./assets/paper-to-slides/coworkos-11.webp";
import example12 from "./assets/paper-to-slides/coworkos-12.webp";
import example13 from "./assets/paper-to-slides/coworkos-13.webp";
import lightTemplate from "./assets/paper-to-slides/template-light.webp";
import darkTemplate from "./assets/paper-to-slides/template-dark.webp";
import "./paper-to-slides.css";

type Harness = "codex" | "claude";
type Props = { bridge: ResearchDeskBridge; workspace: string; busy: boolean; onStart: (input: { pdfPath: string; backend: Harness; language: string; length: string; instructions: string; mineruToken: string; template: "light" | "dark" }) => Promise<void> };
const examplesList = [example01, example02, example03, example04, example05, example06, example07, example08, example09, example10, example11, example12, example13];

export default function PaperToSlidesView({ bridge, workspace, busy, onStart }: Props) {
  const { t } = useUISettings();
  const [file, setFile] = useState("");
  const [backend, setBackend] = useState<Harness>("codex");
  const [language, setLanguage] = useState("English");
  const [length, setLength] = useState("auto");
  const [instructions, setInstructions] = useState("");
  const [mineruToken, setMineruToken] = useState("");
  const [template, setTemplate] = useState<"light" | "dark">("light");
  const [selected, setSelected] = useState(0);
  const filmstripRef = useRef<HTMLDivElement>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [environment, setEnvironment] = useState<PaperSlidesEnvironment | null>(null);
  const [checking, setChecking] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    void bridge.paperSlidesEnvironment().then(value => { if (active.current) setEnvironment(value); }).catch(e => { if (active.current) setError(String(e)); });
    const unsubscribe = bridge.onPaperSlidesEnvironmentChanged?.(value => setEnvironment(value));
    return () => { active.current = false; unsubscribe?.(); };
  }, [bridge]);
  async function checkEnvironment(prepare = false) {
    setChecking(true); setError("");
    try { const value = await (prepare ? bridge.preparePaperSlidesEnvironment() : bridge.paperSlidesEnvironment()); if (active.current) setEnvironment(value); }
    catch (e) { if (active.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (active.current) setChecking(false); }
  }
  const filename = file.split(/[\\/]/).pop() || "";
  useEffect(() => {
    const strip = filmstripRef.current;
    const active = strip?.querySelector<HTMLButtonElement>(".is-active");
    if (!strip || !active) return;
    const bounds = strip.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < bounds.left) strip.scrollLeft -= bounds.left - item.left;
    else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
  }, [selected]);
  async function choose() {
    try { setError(""); const selectedFile = await bridge.choosePaperReviewPdf(); if (selectedFile) setFile(selectedFile); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function start() {
    if (!file || starting || busy || environment?.status !== "ready" || !(mineruToken.trim() || environment.mineruConfigured) || environment.harnesses?.[backend] === false) return;
    setStarting(true); setError("");
    try { await onStart({ pdfPath: file, backend, language, length, instructions: instructions.trim(), mineruToken, template }); setMineruToken(""); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(false); }
  }
  return <main className="slides-app" aria-label={t("Paper to Slides")}>
    <div className="slides-app-inner">
      <header className="slides-heading"><h1>{t("Paper to Slides")}</h1></header>
      <section className="slides-environment" aria-label={t("Presentation environment")} aria-live="polite">
        <div><strong>{t(environment?.status === "ready" ? "Environment ready" : environment?.status === "preparing" ? "Preparing environment…" : "Prepare the presentation environment")}</strong><p>{environment?.status === "ready" ? t("PPTX → PDF → image conversion verified.") : environment?.stage ? t(environment.stage) : t("Dependencies are checked before a generation task starts.")}{environment?.status === "preparing" && Boolean(environment.bytes) && <> · {Math.round((environment.bytes || 0) / 1048576)} MB</>}</p></div>
        <div className="slides-environment-actions">{environment?.status === "preparing" ? <button type="button" className="secondary-button" onClick={() => void bridge.cancelPaperSlidesEnvironment()}>{t("Cancel setup")}</button> : <><button type="button" className="secondary-button" disabled={checking} onClick={() => void checkEnvironment()}>{t("Check environment")}</button><button type="button" className="secondary-button" disabled={checking} onClick={() => void checkEnvironment(true)}>{t(environment?.status === "ready" ? "Verify environment" : "Prepare environment")}</button></>}</div>
        {environment?.components.length ? <ul>{environment.components.map(component => <li key={component.name}><span>{component.ready ? "✓" : "○"} {t(component.name)}</span><small>{t(component.source === "existing" ? "Existing installation" : component.source === "managed" ? "Managed by Archimedes" : "Not prepared")}</small></li>)}</ul> : null}
        <p className="slides-environment-note">{t("First use downloads missing tools into an Archimedes cache. Existing compatible tools are reused; global Python and Conda settings are unchanged.")}</p>
        {environment?.error && <InlineNotice tone="danger">{environment.error}</InlineNotice>}
      </section>
      <section className="slides-create" aria-label={t("Make your own")}>
        <p className="slides-create-intro">{t("Select a paper and an agent. The task continues in Work, where you can follow its progress and respond to approvals.")}</p>
        <div className="slides-form"><div className="slides-file-row"><div className="slides-file-icon"><FileText size={19} /></div><div className="slides-file-name"><strong>{filename || t("Choose a paper PDF")}</strong><span>{file ? file : t("A copy is placed in your current workspace.")}</span></div><button type="button" className="secondary-button slides-secondary" onClick={() => void choose()}><FolderOpen size={15} /> {file ? t("Change") : t("Choose PDF")}</button></div>
          <div className="slides-fields"><label>{t("Agent backend")}<select value={backend} onChange={e => setBackend(e.target.value as Harness)}><option value="codex">Codex</option><option value="claude">Claude Code</option></select></label><label>{t("Language")}<select value={language} onChange={e => setLanguage(e.target.value)}><option value="English">{t("English")}</option><option value="Chinese">{t("Chinese")}</option></select></label><label>{t("Length")}<select value={length} onChange={e => setLength(e.target.value)}><option value="auto">{t("Automatic")}</option><option value="concise">{t("Concise")}</option><option value="standard">{t("Standard")}</option><option value="detailed">{t("Detailed")}</option></select></label></div>
          <fieldset className="slides-template-picker"><legend>{t("PowerPoint template")}</legend><div role="radiogroup" aria-label={t("PowerPoint template")}>{(["light", "dark"] as const).map(value => <button key={value} type="button" role="radio" aria-checked={template === value} className={template === value ? "is-active" : ""} onClick={() => setTemplate(value)}><img src={value === "light" ? lightTemplate : darkTemplate} alt="" /><strong>{t(value === "light" ? "Archimedes Light" : "Archimedes Dark")}</strong></button>)}</div><p>{t("Original Archimedes layouts, backgrounds and typography are preserved.")}</p></fieldset>
          <label className="slides-notes-label">{t("Additional instructions")} <span>{t("Optional")}</span><textarea value={instructions} maxLength={4000} onChange={e => setInstructions(e.target.value)} placeholder={t("For example: focus on the method and ablation experiments.")} rows={2} /></label>
          <label className="slides-notes-label slides-token-label">{t("MinerU API token")} <span>{t("Optional if configured in the app environment; used for this task only")}</span><input type="password" value={mineruToken} autoComplete="off" onChange={e => setMineruToken(e.target.value)} /></label>
          <p className="slides-service-note">{t("Paper2slides uses MinerU cloud to parse the PDF. The paper is uploaded to MinerU and requires a configured MINERU_API_TOKEN and local dependencies.")}</p>
          {environment?.status === "ready" && !(mineruToken.trim() || environment.mineruConfigured) && <InlineNotice tone="warning">{t("Add a MinerU token here or in Settings → Environment before starting.")}</InlineNotice>}
          {environment?.harnesses?.[backend] === false && <InlineNotice tone="warning">{t("Install the selected agent in Settings → Harnesses and sign in before starting.")}</InlineNotice>}
          {!workspace && <InlineNotice tone="warning">{t("Select a workspace before starting.")}</InlineNotice>}
          {error && <InlineNotice tone="danger" onDismiss={() => setError("")} dismissLabel={t("Dismiss")}>{error}</InlineNotice>}
          <div className="slides-form-footer"><span>{t("Codex and Claude Code use their own native approvals.")}</span><button className="primary-button slides-primary" type="button" aria-busy={starting} disabled={!file || !workspace || busy || starting || environment?.status !== "ready" || !(mineruToken.trim() || environment.mineruConfigured) || environment.harnesses?.[backend] === false} onClick={() => void start()}>{starting ? t("Preparing paper…") : t("Create presentation")} {starting ? <LoaderCircle className="spin" size={16} /> : <ArrowRight size={16} />}</button></div>
        </div>
      </section>
      <section className="slides-showcase" aria-label={t("Presentation example")}>
        <h2>{t("Example deck")} <span>· CoworkOS</span></h2>
        <div className="slides-gallery">
          <button type="button" className="quiet-icon-button slides-gallery-arrow" onClick={() => setSelected((selected + examplesList.length - 1) % examplesList.length)} aria-label={t("Previous slide")}><ChevronLeft size={18} /></button>
          <div className="slides-gallery-frame"><img src={examplesList[selected]} alt={`${t("CoworkOS presentation example")} ${selected + 1}`} /></div>
          <button type="button" className="quiet-icon-button slides-gallery-arrow" onClick={() => setSelected((selected + 1) % examplesList.length)} aria-label={t("Next slide")}><ChevronRight size={18} /></button>
        </div>
        <div className="slides-filmstrip" ref={filmstripRef}>{examplesList.map((image, index) => <button type="button" key={image} onClick={() => setSelected(index)} className={selected === index ? "is-active" : ""} aria-label={`${t("Show example slide")} ${index + 1}`} aria-pressed={selected === index}><img src={image} alt="" /></button>)}</div>
        <p className="slides-example-caption">{t("Based on the CoworkOS research paper.")}</p>
      </section>
    </div>
  </main>;
}
