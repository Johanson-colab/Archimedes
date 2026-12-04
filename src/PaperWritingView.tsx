import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, CircleDot, Cloud, FileCode2, FileImage, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, FolderUp, Link2, LoaderCircle, MessageCircle, Play, RefreshCw, Search, X } from "lucide-react";
import { displayPreferenceStorage, useUISettings } from "./i18n";
import SharedNoteEditor from "./SharedNoteEditor";
import PaperTemplateLibrary from "./PaperTemplateLibrary";
import PaperWritingCitations from "./PaperWritingCitations";
import { findManuscriptCitation, insertCitationAt, manuscriptBibliographyPaths, readManuscriptBibliography } from "./paper-writing-citations";
import type { BibliographyPaper } from "./bibliography";
import { Dialog } from "./Dialog";
import { StateView } from "./StateView";
import { Tab, Tabs } from "./Tabs";
import { fingerprintFor } from "./proactive-engine";
import { emitProactiveSignal } from "./proactive-signals";
import { findSourceMatches, sourceMarksByLine, type SourceMark } from "./paper-source-search";
import { manuscriptSourcePaths } from "./paper-writing-sources";
import { acknowledgeWritingConflict, createWritingScope, editWritingDocument, isWritingSourceConflict, readWritingDocument, saveWritingDocument, readWritingLocation, rememberWritingLocation, type WritingDocument, type WritingScope } from "./paper-writing-state";
import "./paper-source-search.css";
import "./paper-writing-workspace.css";


const EDITABLE = new Set(["tex", "bib", "bst", "cls", "sty", "cfg"]);
const ASSETS = new Set([...EDITABLE, "pdf", "png", "jpg", "jpeg", "webp"]);
const ext = (value: string) => value.split(".").at(-1)?.toLowerCase() || "";
const editable = (value: string) => EDITABLE.has(ext(value));
const projectRoot = (value: string) => value.split("/").slice(0, -1).join("/");

const BROWSER_MIN_WIDTH = 160;
const BROWSER_MAX_WIDTH = 360;
const BROWSER_DEFAULT_WIDTH = 220;
const EDITOR_MIN_WIDTH = 280;
const PREVIEW_MIN_WIDTH = 320;
const PREVIEW_SPLIT_MIN = 0.3;
const PREVIEW_SPLIT_MAX = 0.8;
const PREVIEW_SPLIT_DEFAULT = 0.62;

function clampSetting(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function browserTrackFor(width: number) {
  return Math.max(BROWSER_MIN_WIDTH, Math.min(BROWSER_MAX_WIDTH, width * 0.3, width - EDITOR_MIN_WIDTH - PREVIEW_MIN_WIDTH));
}

function readStoredNumber(key: string, fallback: number, min: number, max: number) {
  const stored = Number(displayPreferenceStorage.getItem(key));
  return Number.isFinite(stored) && stored > 0 ? clampSetting(stored, min, max) : fallback;
}

function useStoredPaneSize(key: string, value: number) {
  const latest = useRef(value);
  const pending = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (latest.current === value) return;
    latest.current = value;
    window.clearTimeout(pending.current);
    pending.current = window.setTimeout(() => {
      pending.current = undefined;
      displayPreferenceStorage.setItem(key, String(value));
    }, 200);
  }, [key, value]);

  useEffect(() => () => {
    if (pending.current === undefined) return;
    window.clearTimeout(pending.current);
    pending.current = undefined;
    displayPreferenceStorage.setItem(key, String(latest.current));
  }, [key]);
}

function lineStart(content: string, line: number) {
  let offset = 0;
  for (let index = 1; index < line; index += 1) {
    const next = content.indexOf("\n", offset);
    if (next < 0) return content.length;
    offset = next + 1;
  }
  return offset;
}

function replaceChildren(entries: WorkspaceFileEntry[], directory: string, children: WorkspaceFileEntry[]): WorkspaceFileEntry[] {
  return entries.map((entry) => {
    if (entry.type !== "directory") return entry;
    if (entry.path === directory) return { ...entry, children };
    return directory.startsWith(`${entry.path}/`) && entry.children ? { ...entry, children: replaceChildren(entry.children, directory, children) } : entry;
  });
}

function FileIcon({ entry }: { entry: WorkspaceFileEntry }) {
  if (entry.type === "directory") return <Folder size={14} />;
  if (["png", "jpg", "jpeg", "webp"].includes(ext(entry.path))) return <FileImage size={14} />;
  return ext(entry.path) === "pdf" ? <FileText size={14} /> : <FileCode2 size={14} />;
}

function TreeNode({ entry, depth, selected, activeDirectory, expanded, loading, onToggle, onLoad, onOpen }: {
  entry: WorkspaceFileEntry; depth: number; selected: string; activeDirectory: string; expanded: Set<string>; loading: Set<string>;
  onToggle: (path: string) => void; onLoad: (path: string) => void; onOpen: (path: string) => void;
}) {
  const directory = entry.type === "directory";
  const open = directory && expanded.has(entry.path);
  const pending = loading.has(entry.path);
  useEffect(() => { if (open && entry.children === undefined && !pending) onLoad(entry.path); }, [entry.children, entry.path, onLoad, open, pending]);
  if (!directory && !ASSETS.has(ext(entry.path))) return null;
  return <div className="paper-tree-node">
    <button className={entry.path === selected || (directory && entry.path === activeDirectory) ? "paper-tree-row active" : "paper-tree-row"} style={{ paddingLeft: `${8 + depth * 14}px` }} onClick={() => directory ? onToggle(entry.path) : onOpen(entry.path)} title={entry.path}>
      <span>{pending ? <RefreshCw className="spin" size={11} /> : directory ? open ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}</span><FileIcon entry={entry} /><strong>{entry.name}</strong>
    </button>
    {open && entry.children?.map((child) => <TreeNode key={child.path} entry={child} depth={depth + 1} selected={selected} activeDirectory={activeDirectory} expanded={expanded} loading={loading} onToggle={onToggle} onLoad={onLoad} onOpen={onOpen} />)}
  </div>;
}

function HighlightLine({ text, problem, marks, activeMatch }: { text: string; problem: boolean; marks?: SourceMark[]; activeMatch: number }) {
  let commentIndex = -1;
  for (let index = 0; index < text.length; index += 1) if (text[index] === "%" && text[index - 1] !== "\\") { commentIndex = index; break; }
  const code = commentIndex < 0 ? text : text.slice(0, commentIndex);
  const comment = commentIndex < 0 ? "" : text.slice(commentIndex);
  const tokens: Array<{ value: string; className?: string }> = [];
  const pattern = /(\\[a-zA-Z@]+|\\[^a-zA-Z@]|\$\$?|[{}\[\]]|\b\d+(?:\.\d+)?\b)/g;
  let cursor = 0;
  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) tokens.push({ value: code.slice(cursor, index) });
    const value = match[0];
    tokens.push({ value, className: value.startsWith("\\") ? "latex-token-command" : value.startsWith("$") ? "latex-token-math" : /^[{}\[\]]$/.test(value) ? "latex-token-punctuation" : "latex-token-number" });
    cursor = index + value.length;
  }
  if (cursor < code.length) tokens.push({ value: code.slice(cursor) });
  if (comment) tokens.push({ value: comment, className: "latex-token-comment" });
  let tokenStart = 0;
  let markIndex = 0;
  return <span className={problem ? "latex-highlight-line diagnostic" : "latex-highlight-line"}>{tokens.length ? tokens.map((token, index) => {
    const start = tokenStart;
    const end = start + token.value.length;
    tokenStart = end;
    const parts: React.ReactNode[] = [];
    let position = start;
    while (marks && position < end && markIndex < marks.length && marks[markIndex].start < end) {
      const mark = marks[markIndex];
      if (mark.end <= position) { markIndex += 1; continue; }
      const from = Math.max(position, mark.start);
      const to = Math.min(end, mark.end);
      if (from > position) parts.push(token.value.slice(position - start, from - start));
      parts.push(<mark key={mark.index} className={mark.index === activeMatch ? "latex-search-match active" : "latex-search-match"}>{token.value.slice(from - start, to - start)}</mark>);
      position = to;
      if (mark.end <= end) markIndex += 1;
    }
    if (position < end) parts.push(token.value.slice(position - start));
    return <span className={token.className} key={index}>{parts}</span>;
  }) : " "}</span>;
}

type EvidenceSelection = ManuscriptEvidenceAnchor & { sourcePath: string; text: string };

function evidenceError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "");
}

function resultValue(value: number, unit: string) {
  const magnitude = Math.abs(value);
  const number = magnitude > 0 && magnitude < 1e-4
    ? value.toExponential(4).replace(/\.?0+e/, "e")
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 }).format(value);
  return unit === "%" ? `${number}%` : [number, unit].filter(Boolean).join(" ");
}

function ManuscriptResultsDialog({ bridge, scope, selection, manifestPath, initialRun, dirty, onClose, onOpenSource }: {
  bridge: ResearchDeskBridge;
  scope: ManuscriptEvidenceScope;
  selection: EvidenceSelection | null;
  manifestPath: string | undefined;
  initialRun?: string;
  dirty: boolean;
  onClose: () => void;
  onOpenSource: (source: ManuscriptEvidenceSource) => void;
}) {
  const { t } = useUISettings();
  const { workspace, projectId, mainPath } = scope;
  const [entries, setEntries] = useState<ManuscriptEvidenceSummary[] | null>(null);
  const [options, setOptions] = useState<Awaited<ReturnType<NonNullable<ResearchDeskBridge["listManuscriptEvidenceOptions"]>>> | null>(null);
  const [columns, setColumns] = useState<Awaited<ReturnType<NonNullable<ResearchDeskBridge["getManuscriptEvidenceColumns"]>>> | null>(null);
  const [runId, setRunId] = useState(initialRun || "");
  const [analysisId, setAnalysisId] = useState("");
  const [baseline, setBaseline] = useState("");
  const [kind, setKind] = useState<ManuscriptEvidenceKind>("target");
  const [recordId, setRecordId] = useState("");
  const [details, setDetails] = useState<ManuscriptEvidenceDetails | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const titleId = useId();

  useEffect(() => {
    let live = true;
    void bridge.listManuscriptEvidence?.({ workspace, projectId, mainPath }).then((next) => {
      if (!live) return;
      setEntries(next);
      const entry = selection && next.find(({ manuscript }) => manuscript.sourcePath === selection.sourcePath &&
        manuscript.line === selection.line && manuscript.column === selection.column && manuscript.text === selection.text);
      if (entry) setRecordId(entry.id);
    }).catch((reason: unknown) => { if (live) setError(evidenceError(reason)); });
    return () => { live = false; };
  }, [bridge, workspace, projectId, mainPath, selection]);

  useEffect(() => {
    if (!selection || !manifestPath || dirty) return;
    let live = true;
    void bridge.listManuscriptEvidenceOptions?.(projectId).then((next) => {
      if (live) setOptions(next);
    }).catch((reason: unknown) => { if (live) setError(evidenceError(reason)); });
    return () => { live = false; };
  }, [bridge, projectId, manifestPath, selection, dirty]);

  useEffect(() => {
    if (!analysisId) return;
    let live = true;
    void bridge.getManuscriptEvidenceColumns?.(projectId, analysisId).then((next) => {
      if (live) setColumns(next);
    }).catch((reason: unknown) => { if (live) setError(evidenceError(reason)); });
    return () => { live = false; };
  }, [bridge, projectId, analysisId]);

  useEffect(() => {
    if (!recordId) return;
    let live = true;
    void bridge.getManuscriptEvidence?.({ workspace, projectId, mainPath, id: recordId }).then((next) => {
      if (live) setDetails(next);
    }).catch((reason: unknown) => { if (live) setError(evidenceError(reason)); });
    return () => { live = false; };
  }, [bridge, workspace, projectId, mainPath, recordId]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !selection || !manifestPath || !bridge.saveManuscriptEvidence) return;
    setSaving(true);
    setError("");
    try {
      const { sourcePath, line, column, length } = selection;
      const saved = await bridge.saveManuscriptEvidence({
        ...scope, sourcePath, manifestPath, anchor: { line, column, length }, runId, analysisId,
        baselineColumn: baseline ? Number(baseline) : null, kind,
      });
      setEntries(current => [{ id: saved.id, manuscript: saved.manuscript, value: saved.result.value, unit: saved.result.resultUnit, createdAt: new Date().toISOString() }, ...(current || [])]);
      setDetails(null);
      setRecordId(saved.id);
    } catch (reason) {
      setError(evidenceError(reason));
    } finally {
      setSaving(false);
    }
  }

  const display = (value: number | null, unit = "") => value === null ? "—" : resultValue(value, t(unit));
  const detail = details?.id === recordId ? details : null;
  return <Dialog open onClose={onClose} size="lg" className="paper-project-dialog" ariaLabelledBy={titleId}>
    <header className="app-dialog-header">
      <h2 id={titleId}>{t("Manuscript results")}</h2>
      <button type="button" className="app-dialog-close" onClick={onClose} aria-label={t("Close manuscript results")}><X size={16} /></button>
    </header>
    <div className="app-dialog-body paper-project-body">
      {error && <p role="alert">{t(error)}</p>}
      {entries === null && !error && <p role="status">{t("Loading manuscript results…")}</p>}
      {entries?.length ? <div className="paper-existing-projects" aria-label={t("Linked results")}>{entries.map(entry =>
        <button key={entry.id} type="button" className="secondary-button" aria-pressed={recordId === entry.id} onClick={() => { setError(""); setRecordId(entry.id); }}>
          {entry.manuscript.sourcePath}:{entry.manuscript.line}:{entry.manuscript.column} · {display(entry.value, entry.unit)}
        </button>
      )}</div> : entries && <p>{t("No values are linked in this manuscript.")}</p>}
      {detail && <section aria-label={t("Result evidence")}>
        <h3>{t("Result evidence")} · {display(detail.result.value, detail.result.resultUnit)}</h3>
        <p><b>{t("Manuscript value")}</b> <code>{detail.manuscript.text}</code> · <code>{detail.manuscript.sourcePath}:{detail.manuscript.line}:{detail.manuscript.column}</code></p>
        {(dirty || detail.status.build === "stale") && <p role="status">{t("Manuscript sources changed since this result was linked.")}</p>}
        {detail.status.build === "missing" && <p role="status">{t("The saved manuscript build is missing.")}</p>}
        {detail.status.run === "missing" && <p role="status">{t("The original experiment run is missing.")}</p>}
        {detail.status.log === "missing" && <p role="status">{t("The experiment run log is missing.")}</p>}
        {detail.status.data === "missing" && <p role="status">{t("The saved analysis input is unavailable.")}</p>}
        {detail.status.data === "changed" && <p role="status">{t("The saved analysis input has changed.")}</p>}
        <p><b>{t("Target mean")}</b> · {detail.result.target.name} · {display(detail.result.target.mean, detail.result.unit)} (n = {detail.result.target.count})</p>
        {detail.result.baseline && <>
          <p><b>{t("Baseline mean")}</b> · {detail.result.baseline.name} · {display(detail.result.baseline.mean, detail.result.unit)} (n = {detail.result.baseline.count})</p>
          <p><b>{t("Difference of means")}</b> · {display(detail.result.difference, /^(?:%|percent|percentage)$/i.test(detail.result.unit) ? "percentage points" : detail.result.unit)}</p>
        </>}
        {detail.rows.length > 0 && <details><summary>{t("Raw values by seed or row")}</summary>
          <pre>{[[
            detail.result.seedColumn || t("Row"), detail.result.target.name, ...(detail.result.baseline ? [detail.result.baseline.name] : []),
          ], ...detail.rows.map(row => [row.seed, row.target ?? "", ...(detail.result.baseline ? [row.baseline ?? ""] : [])])].map(row => row.join("\t")).join("\n")}</pre>
        </details>}
        <details><summary>{t("Run and build provenance")}</summary>
          <p><b>{t("Experiment run")}</b> <code>{detail.run.id}</code> · <code>{detail.run.command}</code></p>
          {detail.run.commit && <p><b>{t("Git commit")}</b> <code>{detail.run.commit}</code></p>}
          <p><b>{t("Saved analysis")}</b> {detail.result.sourceName} · <code>{detail.analysis.id}</code></p>
          <p><b>{t("Input SHA-256")}</b> <code>{detail.result.inputSha256}</code></p>
          <p><b>{t("Manuscript build")}</b> <code>{detail.manuscript.buildId}</code></p>
          <p><b>{t("Manuscript source version")}</b> <code>{detail.manuscript.sourceVersion}</code></p>
        </details>
        {detail.log !== null && <details><summary>{t("Run log")}</summary><pre>{detail.log}</pre></details>}
        {!dirty && detail.status.build === "ready" && <div className="paper-existing-projects"><button type="button" className="secondary-button" onClick={() => onOpenSource(detail.manuscript)}>{t("Show source number")}</button></div>}
      </section>}
      <details open={Boolean(selection && !detail)} key={recordId}>
        <summary>{t("Link selected number")}</summary>
        {!selection ? <p>{t("Select one number in the manuscript source.")}</p> :
          dirty || !manifestPath ? <p>{t("Compile the current manuscript before linking a result.")}</p> :
          options && (!options.analyses.length || !options.runs.length) ? <p>{t("Save an analysis and complete an experiment run in this project first.")}</p> :
          options && <form onSubmit={(event) => void save(event)}>
            <p><code>{selection.text}</code> · <code>{selection.sourcePath}:{selection.line}:{selection.column}</code></p>
            <label className="paper-main-document">{t("Experiment run")}
              <select value={runId} onChange={event => setRunId(event.target.value)} required><option value="">{t("Choose an experiment run")}</option>
                {options.runs.map(run => <option key={run.id} value={run.id}>{run.command} · {new Date(run.startedAt).toLocaleString()}</option>)}
              </select>
            </label>
            <label className="paper-main-document">{t("Saved analysis")}
              <select value={analysisId} onChange={event => { setAnalysisId(event.target.value); setColumns(null); setBaseline(""); setKind("target"); setError(""); }} required><option value="">{t("Choose a saved analysis")}</option>
                {options.analyses.map(analysis => <option key={analysis.id} value={analysis.id}>{analysis.name} · {new Date(analysis.createdAt).toLocaleString()}</option>)}
              </select>
            </label>
            {columns && <label className="paper-main-document">{t("Baseline column")}
              <select value={baseline} onChange={event => { setBaseline(event.target.value); setKind(event.target.value ? "difference" : "target"); }}>
                <option value="">{t("No baseline")}</option>
                {columns.columns.map(column => <option key={column.index} value={column.index}>{column.name}</option>)}
              </select>
            </label>}
            {columns && <label className="paper-main-document">{t("Result to link")}
              <select value={kind} onChange={event => setKind(event.target.value as ManuscriptEvidenceKind)}>
                <option value="target">{t("Target mean")} · {columns.column}</option>
                {baseline && <><option value="baseline">{t("Baseline mean")}</option><option value="difference">{t("Difference of means")}</option></>}
              </select>
            </label>}
            <button className="primary-button" type="submit" disabled={!runId || !analysisId || !columns || saving}>{t("Link selected number")}</button>
          </form>}
      </details>
    </div>
  </Dialog>;
}

export type PaperOpenRequest = { path: string; token: number } | null;

export default function PaperWritingView({ bridge, workspace, projectId = null, threadId = null, openRequest, evidenceRunId, onRefresh, onAskAI, onReviewManuscript, active = true }: {
  bridge: ResearchDeskBridge; workspace: string; projectId?: string | null; threadId?: string | null; openRequest: PaperOpenRequest; evidenceRunId?: string; onRefresh: () => Promise<void> | void; onAskAI: (path: string) => void; active?: boolean;
  onReviewManuscript?: (manifestPath: string) => Promise<void>;
}) {
  const { t } = useUISettings();
  const scopesRef = useRef(new Map<string, WritingScope>());
  const mountedRef = useRef(true);
  const [, renderScope] = useState(0);
  const refreshScope = useCallback(() => { if (mountedRef.current) renderScope((value) => value + 1); }, []);
  const scopeKey = JSON.stringify([workspace, projectId ?? null]);
  let scope = scopesRef.current.get(scopeKey);
  if (!scope) {
    scope = createWritingScope(workspace);
    const sameRoot = [...scopesRef.current.values()].find(item => item.workspace === workspace);
    if (sameRoot) {
      scope.documents = sameRoot.documents;
      scope.documentReads = sameRoot.documentReads;
    }
    scopesRef.current.set(scopeKey, scope);
  }
  const owner = scope;
  const activeCompileContext = useRef({ owner, threadId, active });
  activeCompileContext.current = { owner, threadId, active };
  function scoped<K extends keyof WritingScope>(key: K): [WritingScope[K], React.Dispatch<React.SetStateAction<WritingScope[K]>>] {
    return [owner[key], (action) => { owner[key] = typeof action === "function" ? (action as (current: WritingScope[K]) => WritingScope[K])(owner[key]) : action; refreshScope(); }];
  }
  const [activeProject, setActiveProject] = scoped("activeProject");
  const projects = owner.projects;
  const [chooserTab, setChooserTab] = scoped("chooserTab");
  const [tree] = scoped("tree");
  const [loading] = scoped("loading");
  const [mainPath, setMainPath] = scoped("mainPath");
  const currentDocument = owner.documents.get(owner.selectedPath);
  const file = currentDocument?.file || null;
  const draft = currentDocument?.draft || "";
  const savedDraft = currentDocument?.savedDraft || "";
  const saveState = currentDocument?.saveState || "saved";
  const openingSource = Boolean(owner.pendingOpen);
  const setDraft = (content: string) => { if (currentDocument) { editWritingDocument(currentDocument, content); refreshScope(); } };
  const [expanded, setExpanded] = scoped("expanded");
  const [activeDirectory, setActiveDirectory] = scoped("activeDirectory");
  const [searchOpen, setSearchOpen] = scoped("searchOpen");
  const [searchQuery, setSearchQuery] = scoped("searchQuery");
  const [searchOffset, setSearchOffset] = scoped("searchOffset");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchId = useId();
  const searchMatches = useMemo(() => searchOpen ? findSourceMatches(draft, searchQuery) : [], [draft, searchOpen, searchQuery]);
  const searchMarks = useMemo(() => sourceMarksByLine(draft, searchMatches), [draft, searchMatches]);
  const nextMatchIndex = searchMatches.findIndex((match) => match.start >= searchOffset);
  const activeMatchIndex = searchMatches.length ? Math.max(0, nextMatchIndex) : -1;
  const [buildLogOpen, setBuildLogOpen] = scoped("buildLogOpen");
  const buildLogId = useId();
  const [compileLog, setCompileLog] = scoped("compileLog");
  const [compileElapsed, setCompileElapsed] = scoped("compileElapsed");
  const [compilePhase, setCompilePhase] = scoped("compilePhase");
  const [compileState, setCompileState] = scoped("compileState");
  const [compileResult, setCompileResult] = scoped("compileResult");
  const [activeProblem, setActiveProblem] = scoped("activeProblem");
  const [workspaceError, setError] = scoped("error");
  const error = workspaceError || currentDocument?.error || "";
  const sourceConflict = Boolean(currentDocument && isWritingSourceConflict(currentDocument.error));
  const [autoCompile, setAutoCompile] = useState(true);
  const [coedit, setCoedit] = scoped("coedit");
  const [citation, setCitation] = useState<{ scope: WritingScope; mainPath: string; document: WritingDocument; initialDraft: string; position: number; paths: string[]; written: Map<string, string> } | null>(null);

  const [chooserOpen, setChooserOpen] = scoped("chooserOpen");
  const [projectName, setProjectName] = useState("paper");
  const [creating, setCreating] = scoped("creating");
  const [templateId, setTemplateId] = useState("minimal-article");
  const [browserWidth, setBrowserWidth] = useState(() => readStoredNumber("archimedes-paper-browser-width", BROWSER_DEFAULT_WIDTH, BROWSER_MIN_WIDTH, BROWSER_MAX_WIDTH));
  const [previewSplit, setPreviewSplit] = useState(() => readStoredNumber("archimedes-paper-split", PREVIEW_SPLIT_DEFAULT, PREVIEW_SPLIT_MIN, PREVIEW_SPLIT_MAX));
  const [browserCollapsed, setBrowserCollapsed] = useState(() => displayPreferenceStorage.getItem("archimedes-paper-browser-collapsed") === "true");
  const [widePanes, setWidePanes] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 861px)").matches);
  const [paneWidth, setPaneWidth] = useState(0);
  const [importing, setImporting] = scoped("importing");
  const [createKind, setCreateKind] = scoped("createKind");
  const dialogOpen = chooserOpen && active;
  const createOpen = Boolean(createKind) && active;
  const [createName, setCreateName] = scoped("createName");
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const [evidenceDialog, setEvidenceDialog] = useState<{ key: string; selection: EvidenceSelection | null } | null>(null);
  const manuscriptDirty = [...owner.documents.values()].some(document => document.draft !== document.savedDraft);
  const resultManifest = compileResult?.source_snapshot?.status === "current" ? compileResult.source_snapshot.manifest_path : undefined;
  const evidenceScopeKey = JSON.stringify([scopeKey, mainPath]);
  function openManuscriptResults() {
    const editor = editorRef.current;
    const start = editor?.selectionStart ?? 0;
    // The textarea exposes offsets in its LF-normalized value even when the
    // saved source still contains CRLF.
    const normalized = draft.replace(/\r\n?/g, "\n");
    const text = normalized.slice(start, editor?.selectionEnd ?? 0);
    const before = normalized.slice(0, start);
    setEvidenceDialog({ key: evidenceScopeKey, selection: file && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim())
      ? { sourcePath: file.path, line: before.split("\n").length, column: start - before.lastIndexOf("\n"), length: text.length, text }
      : null });
  }
  const lineNumbersRef = useRef<HTMLDivElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const paneDragRef = useRef<{ kind: "browser" | "preview"; startX: number; startBrowser: number; startSplit: number } | null>(null);
  const consumedOpenRequest = useRef<string | null>(null);
  const compileRequestPrefix = useId();
  const compileRequestSequence = useRef(0);

  const loadDirectory = useCallback(async (directory: string, root = false) => {
    const request = (owner.directoryRequests.get(directory) || 0) + 1;
    owner.directoryRequests.set(directory, request);
    owner.loading.add(directory);
    const project = owner.activeProject;
    refreshScope();
    try {
      const listing = await bridge.listWorkspaceFiles(owner.workspace, directory);
      if (owner.directoryRequests.get(directory) !== request || owner.activeProject !== project) return;
      owner.tree = root ? listing : { ...owner.tree, entries: replaceChildren(owner.tree.entries, directory, listing.entries) };
    } catch (nextError) {
      if (owner.directoryRequests.get(directory) === request && owner.activeProject === project) owner.error = nextError instanceof Error ? nextError.message : String(nextError);
    } finally {
      if (owner.directoryRequests.get(directory) === request) owner.loading.delete(directory);
      refreshScope();
    }
  }, [bridge, owner, refreshScope]);

  const cancelOwnedCompile = useCallback(() => {
    if (owner.compileState !== "compiling" || !bridge.cancelLatexCompile) return;
    void bridge.cancelLatexCompile(owner.compileRequestId).catch(() => undefined);
    ++owner.compileSequence;
    owner.compileState = "idle";
    owner.compilePhase = "LaTeX compilation cancelled.";
    refreshScope();
  }, [bridge, owner, refreshScope]);

  useEffect(() => {
    if (active) return cancelOwnedCompile;
  }, [active, cancelOwnedCompile]);

  const openFile = useCallback(async (path: string, refreshClean = false) => {
    if (!editable(path)) return;
    const cached = owner.documents.get(path);
    const keepDraft = cached && (cached.draft !== cached.savedDraft || cached.saveState !== "saved");
    if (refreshClean && (!cached || keepDraft)) return;
    const request = ++owner.openSequence;
    owner.pendingOpen = keepDraft ? 0 : request;
    if (!refreshClean) {
      cancelOwnedCompile();
      owner.compileTarget = "";
      ++owner.compileSequence;
      owner.compileResult = null; owner.compileLog = ""; owner.compileState = "idle";
    }
    const previous = owner.documents.get(owner.selectedPath);
    if (previous && previous.draft !== previous.savedDraft) void saveWritingDocument(previous, bridge.writeWorkspaceFile, refreshScope).catch(() => {});
    const savedAtStart = cached?.savedDraft;
    refreshScope();
    try {
      const opened = keepDraft ? cached : await readWritingDocument(owner, path, bridge.readWorkspaceFile);
      if (request !== owner.openSequence) return;
      if (refreshClean && savedAtStart !== opened.savedDraft) {
        ++owner.compileSequence; owner.compileTarget = "";
        owner.compileResult = null; owner.compileLog = ""; owner.compileState = "idle";
      }
      owner.selectedPath = path;
      owner.activeProblem = null; owner.error = ""; owner.activeDirectory = projectRoot(path);
      if (ext(path) === "tex" && /\\documentclass(?:\[[^\]]*\])?\s*\{/s.test(opened.draft)) owner.mainPath = path;
      setSearchOffset(0);
      refreshScope();
    } catch (nextError) {
      if (request === owner.openSequence) { owner.error = nextError instanceof Error ? nextError.message : String(nextError); refreshScope(); }
    } finally {
      if (owner.pendingOpen === request) {
        owner.pendingOpen = 0;
        refreshScope();
      }
    }
  }, [bridge, cancelOwnedCompile, owner, refreshScope]);

  const activateProject = useCallback(async (path: string) => {
    cancelOwnedCompile();
    const request = ++owner.activationSequence;
    owner.pendingActivation = request;
    const openSequence = owner.openSequence;
    const isCurrent = () => request === owner.activationSequence && owner.openSequence === openSequence;
    try {
      const projects = await bridge.listLatexProjects(owner.workspace);
      if (!isCurrent()) return;
      owner.projects = projects;
      const contains = (main: string) => {
        const directory = projectRoot(main);
        return !directory || path.startsWith(`${directory}/`);
      };
      const main = projects.find(item => item.path === path && item.main)?.path
        || (owner.mainPath && contains(owner.mainPath) ? owner.mainPath : "")
        || projects.filter(item => item.main && contains(item.path)).sort((a, b) => projectRoot(b.path).length - projectRoot(a.path).length)[0]?.path
        || (ext(path) === "tex" ? path : "");
      const root = projectRoot(main || path) || ".";
      owner.compileTarget = "";
      ++owner.compileSequence;
      setCompileResult(null); setCompileLog(""); setCompileState("idle");
      owner.mainPath = main;
      setActiveProject(root); setActiveDirectory(root); setExpanded(new Set([root])); setChooserOpen(false); setError("");
      await loadDirectory(root, true);
      if (isCurrent()) await openFile(path);
    } catch (error) {
      if (isCurrent()) { owner.error = error instanceof Error ? error.message : String(error); refreshScope(); }
    } finally {
      if (owner.pendingActivation === request) owner.pendingActivation = 0;
    }
  }, [bridge, cancelOwnedCompile, loadDirectory, openFile, owner, refreshScope]);

  const refreshProjects = useCallback(async () => {
    const request = ++owner.projectListSequence;
    owner.projectsLoading = true;
    refreshScope();
    try {
      const found = await bridge.listLatexProjects(owner.workspace);
      if (request !== owner.projectListSequence) return;
      owner.projects = found;
      if (!owner.restorationAttempted && !owner.selectedPath && !owner.activationSequence) {
        owner.restorationAttempted = true;
        const saved = readWritingLocation(displayPreferenceStorage, owner.workspace, projectId);
        if (saved && found.some((item) => item.path === saved.mainPath)) {
          const activation = owner.activationSequence + 1;
          const mainOpen = owner.openSequence + 1;
          await activateProject(saved.mainPath);
          if (owner.activationSequence !== activation || owner.openSequence !== mainOpen
            || owner.mainPath !== saved.mainPath || owner.selectedPath !== saved.mainPath) return;
          if (saved.selectedPath !== saved.mainPath && (saved.projectPath === "." || saved.selectedPath.startsWith(`${saved.projectPath}/`))) {
            const nextOpen = owner.openSequence + 1;
            await openFile(saved.selectedPath);
            if (owner.activationSequence !== activation || owner.openSequence !== nextOpen) return;
          }
          owner.mainPath = saved.mainPath;
        }
      }
    } catch (error) {
      if (request === owner.projectListSequence) owner.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (request === owner.projectListSequence) owner.projectsLoading = false;
      refreshScope();
    }
  }, [activateProject, bridge, openFile, owner, projectId, refreshScope]);

  useEffect(() => {
    if (!active) return;
    void refreshProjects();
    // A fresh root listing lets the existing expanded nodes reload their children.
    if (owner.activeProject) void loadDirectory(owner.activeProject, true);
    if (owner.selectedPath && !owner.pendingActivation && !owner.pendingOpen) void openFile(owner.selectedPath, true);
    const snapshot = owner.compileResult?.source_snapshot;
    if (snapshot?.manifest_path && bridge.readManuscriptSnapshot) {
      const invalidate = () => {
        if (!mountedRef.current || owner.compileResult?.source_snapshot?.manifest_path !== snapshot.manifest_path) return;
        ++owner.compileSequence; owner.compileTarget = "";
        owner.compileResult = null; owner.compileLog = ""; owner.compileState = "idle";
        refreshScope();
      };
      void bridge.readManuscriptSnapshot(owner.workspace, snapshot.manifest_path)
        .then(verification => { if (!verification.current) invalidate(); })
        .catch(invalidate);
    }
  }, [active, bridge, loadDirectory, openFile, owner, refreshProjects]);
  useEffect(() => {
    if (!activeProject || !mainPath || !file?.path) return;
    rememberWritingLocation(displayPreferenceStorage, owner.workspace, projectId, { projectPath: activeProject, mainPath, selectedPath: file.path });
  }, [activeProject, file?.path, mainPath, owner.workspace, projectId]);

  const compile = useCallback(async (target = mainPath, engine?: "local") => {
    if (!target) return;
    cancelOwnedCompile();
    owner.compileTarget = target;
    const requestId = `${compileRequestPrefix}:${++compileRequestSequence.current}`;
    owner.compileRequestId = requestId;
    setCompilePhase("Preparing compiler"); setCompileLog(""); setCompileElapsed(0);
    const sequence = ++owner.compileSequence;
    setCompileState("compiling"); setCompileResult(null); setError("");
    try {
      const contents = new Map<string, string>();
      for (const [path, document] of owner.documents) {
        contents.set(path, document.draft);
        contents.set(document.file.path, document.draft);
      }
      if (!contents.has(target)) {
        try { contents.set(target, (await bridge.readWorkspaceFile(owner.workspace, target)).content ?? ""); }
        catch { /* The compiler will report a missing or unreadable main document. */ }
      }
      const sourcePaths = manuscriptSourcePaths(target, contents);
      const root = projectRoot(target);
      const documents = [...owner.documents.entries()].filter(([path, document]) => {
        const candidates = [path, document.file.path];
        // Folder builds snapshot the whole manuscript directory. Root-level
        // builds have no folder boundary, so only reachable sources are safe.
        return candidates.some(candidate => sourcePaths.has(candidate) || (root && candidate.startsWith(`${root}/`)));
      }).map(([, document]) => document);
      await Promise.all(documents.map((document) => saveWritingDocument(document, bridge.writeWorkspaceFile, refreshScope)));
      if (sequence !== owner.compileSequence) return;
      if (documents.some((document) => document.draft !== document.savedDraft)) throw new Error(t("The sources changed while saving. Compile again to use the latest edits."));
      const result = await bridge.compileLatexDocument(owner.workspace, target, requestId, engine);
      if (sequence !== owner.compileSequence) return;
      if (result.cancelled) {
        setCompileState("idle"); setCompilePhase("LaTeX compilation cancelled.");
        return;
      }
      setCompileResult({ ...result, preview_url: result.ok ? result.preview_url : undefined }); setCompileState(result.ok ? "success" : "error"); setActiveProblem(result.ok ? null : result.diagnostics.find((item) => item.line)?.line ?? null);
      if (!result.ok && result.diagnostics.length && mountedRef.current &&
          activeCompileContext.current.owner === owner && activeCompileContext.current.threadId === threadId) {
        const diagnostic = result.diagnostics.find((item) => item.line) ?? result.diagnostics[0];
        const output = result.diagnostics.slice(0, 3).map((item) => `${item.line ? `line ${item.line}: ` : ""}${item.message}`).join("\n");
        emitProactiveSignal({
          source: "latex",
          workspace: owner.workspace,
          projectId,
          threadId,
          title: `Build failed: ${diagnostic.message.slice(0, 90)}`,
          whyNow: `The last LaTeX build of ${target}${diagnostic.line ? ` failed on line ${diagnostic.line}` : " failed"}.`,
          evidence: [{
            kind: "terminal",
            command: "latexmk",
            exitCode: 1,
            output: output || (result.log ?? "").slice(0, 1200),
            filePath: target,
            line: diagnostic.line ?? undefined,
          }],
          action: {
            kind: "insert",
            label: "Ask AI to fix",
            text: `The LaTeX build failed. Help me fix it without changing the argument.\n\nFile: ${target}${diagnostic.line ? `\nLine: ${diagnostic.line}` : ""}\nProblem: ${diagnostic.message}\n\nBuild log:\n${(result.log ?? output).slice(0, 1600)}`,
          },
          confidence: 0.9,
          fingerprint: fingerprintFor("latex", JSON.stringify([owner.workspace, projectId, threadId, target, diagnostic.line, diagnostic.message, result.diagnostics.length])),
        });
      }
    } catch (nextError) {
      if (sequence !== owner.compileSequence) return;
      setCompileState("error");
      const message = nextError instanceof Error ? nextError.message : String(nextError);
      setError(t(message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")));
    }
  }, [bridge, cancelOwnedCompile, compileRequestPrefix, mainPath, owner, projectId, refreshScope, t, threadId]);

  const resolveConflict = useCallback(async () => {
    if (!currentDocument) return;
    try {
      await acknowledgeWritingConflict(currentDocument, bridge.readWorkspaceFile, refreshScope);
      if (currentDocument.draft !== currentDocument.savedDraft) await saveWritingDocument(currentDocument, bridge.writeWorkspaceFile, refreshScope);
    } catch (nextError) {
      if (!mountedRef.current) return;
      const message = nextError instanceof Error ? nextError.message : String(nextError);
      setError(t(message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")));
    }
  }, [bridge, currentDocument, refreshScope, t]);

  useEffect(() => bridge.onLatexCompileProgress?.((input) => {
    const target = [...scopesRef.current.values()].find(item => item.workspace === input.workspace && item.compileRequestId === input.requestId);
    if (!target || target.compileState !== "compiling" || target.compileTarget !== input.path || !input.requestId || target.compileRequestId !== input.requestId) return;
    target.compilePhase = input.stage;
    if (input.log) target.compileLog = (target.compileLog + input.log).slice(-16000);
    refreshScope();
  }), [bridge, refreshScope]);

  useEffect(() => {
    if (compileState !== "compiling") return;
    const started = Date.now();
    const timer = window.setInterval(() => setCompileElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [compileState, owner]);

  useEffect(() => {
    if (!openRequest?.path) return;
    const request = JSON.stringify([openRequest.token, openRequest.path]);
    if (consumedOpenRequest.current === request) return;
    consumedOpenRequest.current = request;
    void activateProject(openRequest.path);
  }, [activateProject, openRequest?.path, openRequest?.token]);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => () => {
    // Writing autosaves on departure as well as on its debounce. Do not park an
    // unsaved buffer indefinitely just because another root becomes visible.
    for (const item of owner.documents.values()) if (item.draft !== item.savedDraft) void saveWritingDocument(item, bridge.writeWorkspaceFile, refreshScope).catch(() => {});
  }, [bridge, owner, refreshScope]);
  useStoredPaneSize("archimedes-paper-browser-width", browserWidth);
  useStoredPaneSize("archimedes-paper-split", previewSplit);
  useEffect(() => {
    displayPreferenceStorage.setItem("archimedes-paper-browser-collapsed", String(browserCollapsed));
  }, [browserCollapsed]);
  useEffect(() => () => document.body.classList.remove("paper-pane-resizing"), []);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 861px)");
    const update = () => setWidePanes(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const element = workspaceRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => setPaneWidth(Math.round(entries[0]?.contentRect.width || 0)));
    observer.observe(element);
    setPaneWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!currentDocument || draft === savedDraft) return;
    const timer = window.setTimeout(async () => {
      try {
        await saveWritingDocument(currentDocument, bridge.writeWorkspaceFile, refreshScope);
        const context = activeCompileContext.current;
        if (autoCompile && mainPath && context.active && context.owner === owner && context.threadId === threadId && owner.selectedPath === currentDocument.file.path && owner.mainPath === mainPath) void compile(mainPath);
      } catch { /* The owner's buffer retains its unsaved text and save error. */ }
    }, 750);
    return () => {
      window.clearTimeout(timer);
      if (owner.selectedPath !== currentDocument.file.path && currentDocument.draft !== currentDocument.savedDraft) void saveWritingDocument(currentDocument, bridge.writeWorkspaceFile, refreshScope).catch(() => {});
    };
  }, [autoCompile, bridge, compile, currentDocument, draft, mainPath, owner, refreshScope, savedDraft]);

  async function keepDraftAfterConflict() {
    const document = currentDocument;
    if (!document || !isWritingSourceConflict(document.error)) return;
    try {
      let disk;
      try { disk = await bridge.readWorkspaceFile(document.workspace, document.file.path); }
      catch (cause) {
        if (!isWritingSourceConflict(String(cause))) throw cause;
        disk = { ...document.file, content: "", size: 0 };
      }
      document.file = disk;
      document.savedDraft = disk.content || "";
      document.version += 1;
      document.saveState = document.draft === document.savedDraft ? "saved" : "unsaved";
      document.error = "";
      refreshScope();
      await saveWritingDocument(document, bridge.writeWorkspaceFile, refreshScope);
      if (autoCompile && mainPath && owner.selectedPath === document.file.path && owner.mainPath === mainPath) void compile(mainPath);
    } catch (nextError) {
      document.saveState = "unsaved";
      document.error = (nextError instanceof Error ? nextError.message : String(nextError)).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "");
      refreshScope();
    }
  }

  async function createProject() {
    if (creating) return;
    setCreating(true); setError("");
    try {
      const created = await bridge.createLatexProject(workspace, projectName.trim() || "paper", templateId);
      await onRefresh(); await activateProject(created.path); void compile(created.path);
    } catch (nextError) { setError(nextError instanceof Error ? nextError.message : String(nextError)); } finally { setCreating(false); }
  }
  async function importFolder() {
    setImporting(true); setError("");
    try {
      const imported = await bridge.importLatexFolder(workspace);
      if (imported.canceled) return;
      await onRefresh();
      if (imported.main_path) await activateProject(imported.main_path);
      else setError("The imported folder has no .tex document. Add one, then open the project again.");
    } catch (nextError) { setError(nextError instanceof Error ? nextError.message : String(nextError)); } finally { setImporting(false); }
  }
  async function createEntry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = createName.trim().replaceAll("\\", "/").replace(/^\/+/, "");
    if (!name || !createKind || !activeProject) return;
    const parent = activeDirectory || activeProject;
    const entryPath = parent === "." ? name : `${parent}/${name}`;
    try {
      if (createKind === "file") {
        const created = await bridge.createLatexFile(workspace, entryPath);
        setCreateKind(null); await loadDirectory(parent, parent === activeProject); await openFile(created.path);
      } else {
        const created = await bridge.createLatexDirectory(workspace, entryPath);
        setCreateKind(null); setActiveDirectory(created.path); setExpanded((current) => new Set(current).add(created.path)); await loadDirectory(parent, parent === activeProject);
      }
      await onRefresh();
    } catch (nextError) { setError(nextError instanceof Error ? nextError.message : String(nextError)); }
  }
  function toggleDirectory(path: string) {
    setActiveDirectory(path);
    setExpanded((current) => { const next = new Set(current); next.has(path) ? next.delete(path) : next.add(path); return next; });
  }
  function paneLimits() {
    const element = workspaceRef.current;
    const width = element?.clientWidth || paneWidth || 0;
    const browser = browserCollapsed ? 0 : Math.min(browserWidth, browserTrackFor(width));
    const available = Math.max(1, width - browser);
    const minSplit = Math.min(PREVIEW_SPLIT_MAX, PREVIEW_MIN_WIDTH / available);
    const maxSplit = Math.max(PREVIEW_SPLIT_MIN, (available - EDITOR_MIN_WIDTH) / available);
    return { rect: element?.getBoundingClientRect(), width, available, browserMax: browserTrackFor(width), minSplit, maxSplit };
  }
  function beginPaneResize(kind: "browser" | "preview", event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    paneDragRef.current = { kind, startX: event.clientX, startBrowser: browserWidth, startSplit: previewSplit };
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.classList.add("paper-pane-resizing");
  }
  function movePaneResize(event: React.PointerEvent<HTMLDivElement>) {
    const drag = paneDragRef.current;
    if (!drag) return;
    const { rect, available, minSplit, maxSplit, browserMax } = paneLimits();
    if (!rect) return;
    if (drag.kind === "browser") {
      setBrowserWidth(clampSetting(drag.startBrowser + event.clientX - drag.startX, BROWSER_MIN_WIDTH, browserMax));
      return;
    }
    setPreviewSplit(clampSetting((rect.right - event.clientX) / available, Math.min(minSplit, maxSplit), maxSplit));
  }
  function endPaneResize(event: React.PointerEvent<HTMLDivElement>) {
    if (!paneDragRef.current) return;
    paneDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    document.body.classList.remove("paper-pane-resizing");
  }
  function handlePaneResizeKey(kind: "browser" | "preview", event: React.KeyboardEvent<HTMLDivElement>) {
    const { minSplit, maxSplit, browserMax } = paneLimits();
    const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (kind === "browser") {
      if (direction) { event.preventDefault(); setBrowserWidth((width) => clampSetting(width + direction * 8, BROWSER_MIN_WIDTH, browserMax)); return; }
      if (event.key === "Home") { event.preventDefault(); setBrowserWidth(BROWSER_MIN_WIDTH); }
      else if (event.key === "End") { event.preventDefault(); setBrowserWidth(browserMax); }
      return;
    }
    if (direction) { event.preventDefault(); setPreviewSplit((split) => clampSetting(split - direction * 0.02, Math.min(minSplit, maxSplit), maxSplit)); return; }
    if (event.key === "Home") { event.preventDefault(); setPreviewSplit(maxSplit); }
    else if (event.key === "End") { event.preventDefault(); setPreviewSplit(minSplit); }
  }
  function syncScroll(element: HTMLTextAreaElement) {
    if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = element.scrollTop;
    if (highlightRef.current) { highlightRef.current.scrollTop = element.scrollTop; highlightRef.current.scrollLeft = element.scrollLeft; }
  }
  function revealSearchMatch(start: number, end: number, content = draft) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.setSelectionRange(start, end);
    const before = content.slice(0, start);
    const line = before.split("\n").length - 1;
    const column = start - before.lastIndexOf("\n") - 1;
    const style = getComputedStyle(editor);
    const height = Number.parseFloat(style.lineHeight) || 20;
    editor.scrollTop = Math.max(0, (line - 3) * height);
    // Measure the prefix so tabs and wide Unicode characters scroll correctly.
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (context) {
      context.font = `${style.fontSize} ${style.fontFamily}`;
      const prefix = content.slice(start - column, start).replace(/\t/g, "  ");
      const width = context.measureText(prefix).width;
      editor.scrollLeft = Math.max(0, width - editor.clientWidth / 2);
    }
    syncScroll(editor);
  }
  function openSearch() {
    const editor = editorRef.current;
    if (!editor) return;
    const selected = draft.slice(editor.selectionStart, editor.selectionEnd);
    const query = selected && !selected.includes("\n") ? selected : searchQuery;
    setCoedit(false);
    setSearchQuery(query);
    setSearchOpen(true);
    const matches = findSourceMatches(draft, query);
    const match = matches.find((item) => item.start >= editor.selectionStart) ?? matches[0];
    setSearchOffset(match?.start ?? 0);
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      if (match) revealSearchMatch(match.start, match.end);
    });
  }
  function closeSearch() {
    setSearchOpen(false);
    editorRef.current?.focus();
  }
  function changeSearch(query: string) {
    setSearchQuery(query);
    setSearchOffset(0);
    const first = findSourceMatches(draft, query)[0];
    if (first) revealSearchMatch(first.start, first.end);
  }
  function navigateSearch(direction: number) {
    if (!searchMatches.length) return;
    const index = (activeMatchIndex + direction + searchMatches.length) % searchMatches.length;
    const match = searchMatches[index];
    setSearchOffset(match.start);
    revealSearchMatch(match.start, match.end);
  }
  function handleSourceKey(event: React.KeyboardEvent<HTMLElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && file) {
      event.preventDefault();
      event.stopPropagation();
      openSearch();
    } else if (searchOpen && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    }
  }
  function jumpToProblem(diagnostic: LatexCompileDiagnostic) {
    if (!diagnostic.line || !editorRef.current) return;
    const offset = lineStart(draft, diagnostic.line);
    setActiveProblem(diagnostic.line); editorRef.current.focus(); editorRef.current.setSelectionRange(offset, offset);
    const height = Number.parseFloat(getComputedStyle(editorRef.current).lineHeight) || 20;
    editorRef.current.scrollTop = Math.max(0, (diagnostic.line - 3) * height); syncScroll(editorRef.current);
  }

  const lines = useMemo(() => draft.split("\n"), [draft]);
  async function openCitation() {
    const editor = editorRef.current;
    if (!currentDocument || !projectId || !editor || !mainPath || coedit) return;
    const position = editor.selectionEnd;
    const initialDraft = currentDocument.draft;
    try {
      const cachedMain = owner.documents.get(mainPath);
      const main = cachedMain && cachedMain.draft !== cachedMain.savedDraft
        ? cachedMain.draft
        : (await bridge.readWorkspaceFile(owner.workspace, mainPath)).content ?? cachedMain?.draft ?? "";
      const paths = manuscriptBibliographyPaths(main, mainPath);
      if (!paths.length) throw new Error(t("Declare a bibliography in the main document before inserting a citation."));
      setCitation({ scope: owner, mainPath, document: currentDocument, initialDraft, position, paths, written: new Map() });
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }

  async function insertProjectCitation(paper: BibliographyPaper, selected: WorkspaceFilePreview) {
    if (!citation || citation.scope !== owner || citation.mainPath !== mainPath || citation.document !== currentDocument) return;
    const { document, initialDraft, position, paths, written } = citation;
    const contents = new Map<string, string>();
    for (const path of paths) {
      const current = await readManuscriptBibliography(document.workspace, path, bridge.readWorkspaceFile);
      const resolvedPath = current.path || path;
      const cached = owner.documents.get(path) ?? owner.documents.get(resolvedPath);
      if (cached && cached.draft !== cached.savedDraft) throw new Error("Save the open bibliography draft before inserting a citation.");
      if (resolvedPath === selected.path) {
        const expected = written.get(resolvedPath) ?? written.get(path) ?? selected.content ?? "";
        if ((current.content ?? "") !== expected) throw new Error("The bibliography changed on disk. Reopen the citation picker.");
      }
      contents.set(resolvedPath, current.content ?? "");
    }
    const found = findManuscriptCitation(contents, paper, selected.path);
    if (found.changed) {
      const current = contents.get(found.path) ?? "";
      await bridge.writeWorkspaceFile(document.workspace, found.path, found.content, current);
      written.set(found.path, found.content);
      const cached = owner.documents.get(found.path);
      if (cached) owner.documents.delete(found.path);
    }
    const draft = insertCitationAt(initialDraft, position, found.key);
    if (document.draft !== initialDraft && document.draft !== draft) throw new Error("The source changed in the editor. Reopen the citation picker.");
    if (document.draft !== draft) editWritingDocument(document, draft);
    refreshScope();
    await saveWritingDocument(document, bridge.writeWorkspaceFile, refreshScope);
    if (autoCompile) void compile();
  }

  async function reviewManuscript() {
    const receipt = compileResult?.source_snapshot;
    if (!receipt || !onReviewManuscript) return;
    try {
      setError("");
      await onReviewManuscript(receipt.manifest_path);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(t(message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")));
    }
  }

  const problemLines = useMemo(() => new Set(compileResult?.diagnostics.flatMap((item) => item.line ? [item.line] : []) ?? []), [compileResult]);
  const projectLabel = activeProject === "." ? t("Project folder") : activeProject.split("/").at(-1) || t("New project");
  const availableProjects = projects.some((project) => project.main) ? projects.filter((project) => project.main) : projects;
  const projectDocuments = projects.filter((project) => activeProject === "." || project.path.startsWith(`${activeProject}/`));
  const mainDocuments = projectDocuments.some((project) => project.main) ? projectDocuments.filter((project) => project.main) : projectDocuments;
  const mainChoices = mainPath && !mainDocuments.some((project) => project.path === mainPath) ? [{ path: mainPath, title: mainPath, main: true }, ...mainDocuments] : mainDocuments;
  const browserTrack = browserCollapsed ? 0 : Math.min(browserWidth, browserTrackFor(paneWidth));
  const availableTrack = Math.max(1, paneWidth - browserTrack);
  const minPreviewSplit = paneWidth ? Math.min(PREVIEW_SPLIT_MAX, PREVIEW_MIN_WIDTH / availableTrack) : PREVIEW_SPLIT_MIN;
  const maxPreviewSplit = paneWidth ? Math.max(PREVIEW_SPLIT_MIN, (availableTrack - EDITOR_MIN_WIDTH) / availableTrack) : PREVIEW_SPLIT_MAX;
  const effectivePreviewSplit = clampSetting(previewSplit, Math.min(minPreviewSplit, maxPreviewSplit), maxPreviewSplit);
  const paneStyle = widePanes ? {
    gridTemplateColumns: paneWidth
      ? `${Math.round(browserTrack)}px ${Math.round(Math.max(EDITOR_MIN_WIDTH, availableTrack * (1 - effectivePreviewSplit)))}px ${Math.round(Math.max(PREVIEW_MIN_WIDTH, availableTrack * effectivePreviewSplit))}px`
      : `${browserWidth}px calc((100% - ${browserWidth}px) * ${1 - previewSplit}) calc((100% - ${browserWidth}px) * ${previewSplit})`,
  } as React.CSSProperties : undefined;

  return <div className="paper-writing-page" data-surface="writing">
    <div className={browserCollapsed && widePanes ? "paper-writing-workspace browser-collapsed" : "paper-writing-workspace"} ref={workspaceRef} style={paneStyle}>
      <aside className="paper-source-browser"><div className="paper-browser-title"><FolderOpen size={14} /><strong>{projectLabel}</strong>{activeProject && <div className="paper-browser-actions"><button onClick={() => { setCreateKind("file"); setCreateName("section.tex"); }} aria-label="New LaTeX file"><FilePlus2 size={14} /></button><button onClick={() => { setCreateKind("folder"); setCreateName("figures"); }} aria-label="New folder"><FolderPlus size={14} /></button></div>}</div><label className="paper-main-document">Main document<select value={mainPath} disabled={!activeProject} onChange={(event) => { setMainPath(event.target.value); void openFile(event.target.value); }}>{!activeProject && <option value="">Choose a project first</option>}{mainChoices.map((project) => <option key={project.path} value={project.path}>{project.path}</option>)}</select></label><div className="paper-tree-scroll">{activeProject ? tree.entries.map((entry) => <TreeNode key={entry.path} entry={entry} depth={0} selected={file?.path || ""} activeDirectory={activeDirectory} expanded={expanded} loading={loading} onToggle={toggleDirectory} onLoad={(path) => void loadDirectory(path)} onOpen={(path) => void openFile(path)} />) : <StateView compact className="paper-project-placeholder" icon={<FolderOpen size={20} />} title={t("No project selected")} description={t("Choose an existing manuscript or start a new one.")} />}</div><div className="paper-pane-resizer" role="separator" aria-orientation="vertical" aria-label="Resize file browser" title="Drag to resize · double-click to reset" aria-valuemin={BROWSER_MIN_WIDTH} aria-valuemax={BROWSER_MAX_WIDTH} aria-valuenow={Math.round(browserWidth)} tabIndex={0} onPointerDown={(event) => beginPaneResize("browser", event)} onPointerMove={movePaneResize} onPointerUp={endPaneResize} onPointerCancel={endPaneResize} onDoubleClick={() => setBrowserWidth(BROWSER_DEFAULT_WIDTH)} onKeyDown={(event) => handlePaneResizeKey("browser", event)} /></aside>
      <section className="latex-editor-pane" onKeyDown={handleSourceKey}><div className="paper-pane-toolbar"><button className="paper-browser-toggle" onClick={() => setBrowserCollapsed((collapsed) => !collapsed)} title={browserCollapsed ? "Show file browser" : "Hide file browser"} aria-label={browserCollapsed ? "Show file browser" : "Hide file browser"} aria-pressed={!browserCollapsed}>{browserCollapsed ? <ArrowRight size={13} /> : <ArrowLeft size={13} />}</button><FileCode2 size={14} /><strong>{file?.name || "No source selected"}</strong><button className={searchOpen ? "paper-pane-action icon active" : "paper-pane-action icon"} disabled={!file} onClick={() => searchOpen ? closeSearch() : openSearch()} title={`${t("Search source")} (Ctrl/Cmd+F)`} aria-label={t("Search source")} aria-expanded={searchOpen} aria-controls={searchId}><Search size={14} /></button><button type="button" className="paper-pane-action" disabled={!file || !file.path.endsWith(".tex") || !projectId || !mainPath || coedit || openingSource} onClick={() => void openCitation()}>{t("Insert citation")}</button>{file && projectId && mainPath && bridge.listManuscriptEvidence && <button type="button" className="paper-pane-action icon" onClick={openManuscriptResults} title={t("Manuscript results")} aria-label={t("Manuscript results")}><Link2 size={14} /></button>}<span className={`paper-save-state ${openingSource ? "saving" : saveState}`} aria-live="polite">{openingSource || saveState === "saving" ? <LoaderCircle className="spin" size={11} /> : saveState === "saved" ? <Check size={11} /> : <CircleDot size={11} />}{openingSource ? t("Opening source…") : saveState === "saving" ? "Saving" : saveState === "saved" ? "Saved" : "Unsaved"}</span><button className={coedit ? "paper-pane-action active" : "paper-pane-action"} disabled={!file || !projectId} onClick={() => { setCoedit((value) => !value); setSearchOpen(false); }} title="Co-edit this source with project members"><Cloud size={13} /><span>{coedit ? "Co-editing" : "Co-edit"}</span></button></div>
        {searchOpen && file && <div className="latex-source-search" id={searchId} role="search" aria-label={t("Search source")}>
          <Search size={14} aria-hidden="true" />
          <input ref={searchInputRef} type="text" value={searchQuery} onChange={(event) => changeSearch(event.target.value)} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); navigateSearch(event.shiftKey ? -1 : 1); }
          }} placeholder={t("Find in source…")} aria-label={t("Find in source")} aria-describedby={`${searchId}-count`} spellCheck={false} />
          <span id={`${searchId}-count`} className="latex-search-count" role="status" aria-live="polite">{searchQuery ? searchMatches.length ? `${activeMatchIndex + 1} / ${searchMatches.length}` : t("No matches") : ""}</span>
          <button type="button" disabled={!searchMatches.length} onClick={() => navigateSearch(-1)} title={`${t("Previous match")} (Shift+Enter)`} aria-label={t("Previous match")}><ArrowUp size={14} /></button>
          <button type="button" disabled={!searchMatches.length} onClick={() => navigateSearch(1)} title={`${t("Next match")} (Enter)`} aria-label={t("Next match")}><ArrowDown size={14} /></button>
          <button type="button" onClick={closeSearch} title={`${t("Close search")} (Esc)`} aria-label={t("Close search")}><X size={14} /></button>
        </div>}
        {file ? <>{coedit && projectId && <div className="latex-coedit-pane"><SharedNoteEditor bridge={bridge} projectId={projectId} docKey={`latex:${file.path}`} initialText={draft} title={`Co-editing ${file.name}`} onTextChange={(text) => { setDraft(text); }} /></div>}<div className={coedit ? "latex-editor-body coediting" : "latex-editor-body"}><div className="latex-line-numbers" ref={lineNumbersRef}>{lines.map((_, index) => <span key={index} className={problemLines.has(index + 1) ? "diagnostic" : ""}>{problemLines.has(index + 1) ? <AlertTriangle size={10} /> : index + 1}</span>)}</div><div className="latex-editor-layer"><pre className="latex-highlight" ref={highlightRef} aria-hidden="true">{lines.map((line, index) => <HighlightLine key={index} text={line} marks={searchMarks.get(index)} activeMatch={activeMatchIndex} problem={problemLines.has(index + 1) || activeProblem === index + 1} />)}</pre><textarea className="latex-editor-textarea" ref={editorRef} value={draft} readOnly={openingSource} onChange={(event) => { if (!owner.pendingOpen) setDraft(event.target.value); }} onKeyDown={(event) => { if (!owner.pendingOpen && event.key === "Tab") { event.preventDefault(); const target = event.currentTarget; const next = `${draft.slice(0, target.selectionStart)}  ${draft.slice(target.selectionEnd)}`; const start = target.selectionStart; setDraft(next); window.requestAnimationFrame(() => target.setSelectionRange(start + 2, start + 2)); } if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); if (!owner.pendingOpen) void compile(); } }} onScroll={(event) => syncScroll(event.currentTarget)} spellCheck={false} aria-label={`Edit ${file.path}`} /></div></div></> : <StateView className="paper-writing-empty" icon={<FileText size={25} />} title="No LaTeX project open" description={t("Open an existing manuscript, or create a new paper from a template.")} action={<button className="primary-button" onClick={() => { setChooserTab("existing"); setChooserOpen(true); void refreshProjects(); }}><FolderOpen size={14} />Open project</button>} />}{buildLogOpen && <section id={buildLogId} className="latex-live-log" aria-label={t("Build log")}><strong>{t("Build log")}</strong><pre tabIndex={0}>{compileState === "compiling" ? compileLog || t("Waiting for compiler output…") : compileResult?.log || compileLog || t("No build log yet.")}</pre></section>}{(error || compileResult?.diagnostics.length || (compileResult && !compileResult.ok)) && <div className="latex-diagnostics"><header><AlertTriangle size={13} /><strong>{error ? "Workspace error" : `Problems · ${compileResult?.diagnostics.length || 1}`}</strong><span>{error ? "Resolve this before compiling again." : "Select a problem to jump to the source line."}</span></header>{workspaceError && <p>{t(workspaceError)}</p>}{currentDocument?.error && <p>{t(currentDocument.error)}</p>}{sourceConflict && <div className="latex-conflict-actions"><button type="button" className="secondary-button" disabled={saveState === "saving"} onClick={() => void keepDraftAfterConflict()} title={t("Use the current disk contents as the save baseline, then save your draft over them.")}>{t("Keep my draft")}</button></div>}{compileResult?.diagnostics.map((diagnostic, index) => <button key={`${diagnostic.line}-${index}`} className={diagnostic.line === activeProblem ? "active" : ""} onClick={() => jumpToProblem(diagnostic)}><b>{diagnostic.line ? `Line ${diagnostic.line}` : "LaTeX"}</b><span>{t(diagnostic.message)}{diagnostic.help && <small className="latex-diagnostic-help">{t(diagnostic.help)}</small>}</span></button>)}{compileResult && !compileResult.ok && compileResult.log && <details><summary>Show full build log</summary><pre>{compileResult.log}</pre></details>}</div>}<div className="paper-pane-resizer" role="separator" aria-orientation="vertical" aria-label="Resize PDF preview" title="Drag to resize · double-click to reset" aria-valuemin={Math.round(PREVIEW_SPLIT_MIN * 100)} aria-valuemax={Math.round(PREVIEW_SPLIT_MAX * 100)} aria-valuenow={Math.round(effectivePreviewSplit * 100)} tabIndex={0} onPointerDown={(event) => beginPaneResize("preview", event)} onPointerMove={movePaneResize} onPointerUp={endPaneResize} onPointerCancel={endPaneResize} onDoubleClick={() => setPreviewSplit(PREVIEW_SPLIT_DEFAULT)} onKeyDown={(event) => handlePaneResizeKey("preview", event)} /></section>
      <section className="paper-pdf-pane"><div className="paper-pane-toolbar"><FileText size={14} /><strong>PDF preview</strong><label className="paper-auto-compile"><input type="checkbox" checked={autoCompile} onChange={(event) => setAutoCompile(event.target.checked)} />Auto compile</label><span className={`paper-compile-state ${compileState}`}>{compileState === "compiling" ? <LoaderCircle className="spin" size={11} /> : compileState === "success" ? <Check size={11} /> : compileState === "error" ? <AlertTriangle size={11} /> : null}{compileState === "success" ? `${compileResult?.duration_ms ?? 0} ms` : compileState === "error" ? "Build failed" : compileState === "compiling" ? `${t(compilePhase)} · ${compileElapsed}s` : compilePhase === "LaTeX compilation cancelled." ? t(compilePhase) : "Not built"}</span><div className="paper-pane-actions">{onReviewManuscript && compileResult?.ok && compileResult.source_snapshot?.status === "current" && <button type="button" className="paper-pane-action" onClick={() => void reviewManuscript()}>{t("Review compiled manuscript")}</button>}<button className={buildLogOpen ? "paper-pane-action active" : "paper-pane-action"} onClick={() => setBuildLogOpen((open) => !open)} title={t("Build log")} aria-label={t("Build log")} aria-expanded={buildLogOpen} aria-controls={buildLogId}><FileText size={13} /><span>{t("Build log")}</span></button>{file && <button className="paper-pane-action" onClick={() => void Promise.resolve(onAskAI(file.path)).catch((reason) => setError(String(reason)))} title="Ask AI about this file"><MessageCircle size={13} /><span>Ask AI</span></button>}<button className="paper-pane-action icon" onClick={() => { setChooserTab("existing"); setChooserOpen(true); void refreshProjects(); }} title="Projects" aria-label="Projects"><FolderOpen size={13} /></button>{activeProject && <><button className="paper-pane-action icon" disabled={importing} onClick={() => void importFolder()} title="Import folder" aria-label="Import folder">{importing ? <LoaderCircle className="spin" size={13} /> : <FolderUp size={13} />}</button>{compileState === "compiling" && bridge.cancelLatexCompile ? <button type="button" className="paper-pane-action" onClick={cancelOwnedCompile}>{t("Cancel build")}</button> : <button className="paper-pane-action primary" disabled={!mainPath || compileState === "compiling"} onClick={() => void compile()} title="Recompile">{compileState === "compiling" ? <LoaderCircle className="spin" size={13} /> : <Play size={13} />}<span>{compileState === "compiling" ? "Compiling…" : "Recompile"}</span></button>}</>}</div></div>{compileResult?.ok && compileResult.preview_url ? <iframe key={compileResult.preview_url} src={compileResult.preview_url} title="Compiled paper PDF" /> : <StateView className="paper-writing-empty" icon={<FileText size={27} />} title="Compile to preview" description="The generated PDF appears here. Any build problem is listed beside the source with its line number." action={mainPath ? <button className="primary-button" disabled={compileState === "compiling"} onClick={() => void compile(mainPath, compileResult?.local_compiler ? "local" : undefined)}><Play size={14} />{compileResult?.local_compiler ? t("Compile with local {compiler}", { compiler: compileResult.local_compiler }) : "Compile paper"}</button> : undefined} />}</section>
    </div>
    {citation && citation.scope === owner && citation.mainPath === mainPath && citation.document === currentDocument && projectId && active && <PaperWritingCitations bridge={bridge} projectId={projectId} paths={citation.paths} workspace={workspace}
      onClose={() => setCitation(null)} onInsert={insertProjectCitation} />}

{active && evidenceDialog?.key === evidenceScopeKey && projectId && <ManuscriptResultsDialog key={evidenceScopeKey}
      bridge={bridge} scope={{ workspace, projectId, mainPath }} selection={evidenceDialog.selection} manifestPath={resultManifest}
      initialRun={evidenceRunId} dirty={manuscriptDirty} onClose={() => setEvidenceDialog(null)} onOpenSource={(source) => {
        setEvidenceDialog(null);
        void (source.sourcePath === file?.path ? Promise.resolve() : openFile(source.sourcePath)).then(() => requestAnimationFrame(() => {
          const stored = owner.documents.get(source.sourcePath)?.draft ?? "";
          const normalized = stored.replace(/\r\n?/g, "\n");
          const start = lineStart(normalized, source.line) + source.column - 1;
          if (normalized.slice(start, start + source.text.length) !== source.text) return;
          editorRef.current?.focus();
          revealSearchMatch(start, start + source.text.length, normalized);
        }));
      }}
    />}
    <Dialog open={dialogOpen} onClose={() => setChooserOpen(false)} size="gallery" className="paper-project-dialog" overlayClassName="paper-create-backdrop app-dialog-overlay" ariaLabelledBy="paper-project-title">
        <header className="app-dialog-header"><div><h2 id="paper-project-title">{t("Continue writing")}</h2><p>{t("Open a manuscript in this project folder. Source files stay in place.")}</p></div><button className="app-dialog-close" onClick={() => setChooserOpen(false)} aria-label={t("Close project chooser")}><X size={16} /></button></header>
        <div className="app-dialog-body paper-project-body">
          <Tabs label={t("Writing project options")} value={chooserTab} onChange={(value) => setChooserTab(value as "existing" | "new")}><Tab value="existing">{t("Existing manuscripts")}</Tab><Tab value="new">{t("New manuscript")}</Tab></Tabs>
          {chooserTab === "existing" ? <div className="paper-existing-projects">
            <div className="paper-existing-project-heading"><h3>{t("Existing manuscripts")}</h3><button className="secondary-button" onClick={() => void refreshProjects()} disabled={owner.projectsLoading}><RefreshCw size={14} className={owner.projectsLoading ? "spin" : ""} />{t("Refresh")}</button></div>
            <p>{t("Choose the main document to continue editing. No compiler is needed to open a source file.")}</p>
            {owner.projectsLoading && <p role="status">{t("Looking for manuscripts…")}</p>}
            {!owner.projectsLoading && !availableProjects.length && <StateView compact icon={<FileText size={22} />} title={t("No manuscripts found")} description={t("Create a new manuscript or import an existing folder.")} action={<button className="primary-button" onClick={() => setChooserTab("new")}>{t("New manuscript")}</button>} />}
            {availableProjects.map((project) => <button key={project.path} onClick={() => void activateProject(project.path)}><FileCode2 size={14} /><span><strong>{project.title}</strong><small>{project.path}</small></span><ChevronRight size={15} /></button>)}
            {error && <p role="alert">{error}</p>}
          </div> : <PaperTemplateLibrary selected={templateId} onSelect={setTemplateId} projectName={projectName} onNameChange={setProjectName} creating={creating} importing={importing} error={error}
            onCreate={() => void createProject()} onImport={() => void importFolder()} onSource={(url) => void bridge.openExternalUrl(url)} />}
        </div>
    </Dialog>
    <Dialog open={createOpen} onClose={() => setCreateKind(null)} size="compact" className="paper-create-dialog" overlayClassName="paper-create-backdrop app-dialog-overlay" as="form" onSubmit={(event) => void createEntry(event)}><span className="page-kicker">{projectLabel}</span><h2>{createKind === "file" ? "New LaTeX file" : "New folder"}</h2><p>Creating in <strong>{activeDirectory || activeProject}</strong></p><label>{createKind === "file" ? "File name" : "Folder name"}<input autoFocus value={createName} onChange={(event) => setCreateName(event.target.value)} placeholder={createKind === "file" ? "section.tex" : "figures"} /></label><div><button type="button" className="secondary-button" onClick={() => setCreateKind(null)}>Cancel</button><button type="submit" className="primary-button" disabled={!createName.trim()}>Create</button></div></Dialog>
  </div>;
}
