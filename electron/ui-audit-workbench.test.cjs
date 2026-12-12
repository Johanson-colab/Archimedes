const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const app = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
const css = fs.readFileSync(path.join(root, "src", "styles.css"), "utf8");
const tokens = fs.readFileSync(path.join(root, "src", "tokens.css"), "utf8");
const terminal = fs.readFileSync(path.join(root, "src", "TerminalPanel.tsx"), "utf8");
const workbench = fs.readFileSync(path.join(root, "src", "RightWorkbench.tsx"), "utf8");
const libraryWorkspace = fs.readFileSync(path.join(root, "src", "LibraryWorkspace.tsx"), "utf8");
const paperWriting = fs.readFileSync(path.join(root, "src", "PaperWritingView.tsx"), "utf8");
const researchGraph = fs.readFileSync(path.join(root, "src", "research-graph", "ResearchGraphPanel.tsx"), "utf8");
const tabs = fs.readFileSync(path.join(root, "src", "workbench-tabs.tsx"), "utf8");
const trajectory = fs.readFileSync(path.join(root, "src", "TrajectoryView.tsx"), "utf8");
const jsonCode = fs.readFileSync(path.join(root, "src", "JsonCode.tsx"), "utf8");
const journey = fs.readFileSync(path.join(root, "src", "JourneyView.tsx"), "utf8");
const library = fs.readFileSync(path.join(root, "src", "LibraryView.tsx"), "utf8");
const terminalSettings = fs.readFileSync(path.join(root, "src", "TerminalSettingsModal.tsx"), "utf8");
const store = fs.readFileSync(path.join(root, "electron", "store.cjs"), "utf8");

test("terminal lives in the right workbench instead of the bottom panel", () => {
  assert.match(app, /<RightWorkbench[\s\S]*?onWidthChange/);
  assert.doesNotMatch(app, /PanelBottom/);
  assert.match(app, /terminal: <TerminalPanel[\s\S]*?orientation="right"/);
  assert.match(workbench, /\{panels\[id\]\}/);
});

test("sidebar workbench toggle uses a directional arrow for each state", () => {
  assert.match(app, /aria-label=\{workbenchOpen \? t\("Hide workbench"\) : t\("Show workbench"\)\}/);
  assert.match(app, /aria-pressed=\{workbenchOpen\}>\s*\{workbenchOpen \? <ArrowRight size=\{17\} \/> : <ArrowLeft size=\{17\} \/>\}/);
});

test("panel collapse controls use single directional arrows across pages", () => {
  assert.match(app, /sidebar-collapse-button[\s\S]*?title=\{t\("Hide sidebar"\)\}[\s\S]*?<ArrowLeft size=\{16\} \/>/);
  assert.match(app, /sidebar-restore-button[\s\S]*?title=\{t\("Show sidebar"\)\}[\s\S]*?<ArrowRight size=\{17\} \/>/);
  assert.match(app, /sidebarHidden \? <ArrowRight size=\{15\} \/> : <ArrowLeft size=\{15\} \/>/);
  assert.match(app, /filesListCollapsed \? <ArrowRight size=\{13\} \/> : <ArrowLeft size=\{13\} \/>/);
  assert.match(app, /filesEditorCollapsed \? <ArrowLeft size=\{13\} \/> : <ArrowRight size=\{13\} \/>/);
  assert.match(paperWriting, /browserCollapsed \? <ArrowRight size=\{13\} \/> : <ArrowLeft size=\{13\} \/>/);
  assert.match(libraryWorkspace, /Hide library folders[\s\S]*?<ArrowLeft size=\{15\} \/>/);
  assert.match(libraryWorkspace, /Show library folders[\s\S]*?<ArrowRight size=\{16\} \/>/);
  assert.match(library, /aria-expanded=\{chatOpen\}[\s\S]*?chatOpen \? <ArrowRight size=\{15\} \/> : <ArrowLeft size=\{15\} \/>/);
  assert.match(researchGraph, /aria-pressed=\{inspectorOpen\}>\{inspectorOpen \? <ArrowRight size=\{13\} \/> : <ArrowLeft size=\{13\} \/>/);
});

test("workbench shares the sidebar top edge and overlays only on narrow screens", () => {
  assert.match(css, /\.codex-main \{[^}]*grid-template-columns: minmax\(0, 1fr\) var\(--workbench-width, 0px\)/);
  assert.match(css, /\.right-workbench \{[^}]*grid-column: 2;[^}]*grid-row: 1 \/ -1;[^}]*grid-template-rows: minmax\(0, 1fr\)/);
  assert.match(css, /\.workbench-pane \{[^}]*grid-template-rows: 44px minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 1280px\) \{[\s\S]*?\.codex-main \{ grid-template-columns: minmax\(0, 1fr\); \}[\s\S]*?\.main-toolbar \{ padding-right: calc\(var\(--workbench-width, 0px\) \+ 18px\); \}[\s\S]*?\.right-workbench \{[^}]*position: absolute/);
});

test("terminal sessions stay mounted when the workbench is hidden", () => {
  assert.match(workbench, /aria-hidden=\{!open\} inert=\{!open\}/);
  assert.match(terminal, /className=\{\[open \? "smart-terminal open" : "smart-terminal"/);
  assert.match(terminal, /in-workbench/);
  assert.match(terminal, /window\.setTimeout\(fitWhenSettled, 260\)/);
});

test("workbench supports keyboard toggle and resizing", () => {
  assert.match(app, /event\.key === "`"/);
  assert.match(workbench, /role="separator"/);
  assert.match(workbench, /event\.key === "ArrowLeft"/);
  assert.match(workbench, /WORKBENCH_MAX_WIDTH = 1200/);
  assert.match(workbench, /WORKBENCH_DEFAULT_RATIO = 0\.5/);
  assert.match(workbench, /viewport \* WORKBENCH_DEFAULT_RATIO/);
  assert.match(css, /body\.workbench-resizing/);
});

test("files use a compact workbench pane with drill-down and split modes", () => {
  assert.match(tabs, /Files/);
  assert.match(fs.readFileSync(path.join(root, "src", "Tabs.tsx"), "utf8"), /ui-tab-badge/);
  assert.match(workbench, /hidden=\{pane\.active !== id\}/);
  assert.match(app, /openWorkbench\("files"\)/);
  assert.match(app, /<FilesView[\s\S]*?compact[\s\S]*?compactWidth=\{workbenchFilesPaneWidth\}/);
  assert.match(app, /const split = compactWidth >= 560/);
  assert.match(app, /artifact-workbench-back/);
  assert.match(app, /Open full editor/);
  assert.match(app, /FILES_EDITOR_MIN_WIDTH = 260/);
  assert.match(app, /artifact-workbench-pane-toggles/);
  assert.match(app, /artifact-workbench-divider/);
  assert.match(app, /filesListCollapsed/);
  assert.match(app, /filesEditorCollapsed/);
  assert.match(app, /setCompactPane\("editor"\);\s*setFilesEditorCollapsed\(false\)/);
  assert.match(app, /archimedes-files-pane-width/);
  assert.match(css, /\.artifact-workbench-body\.split \{[^}]*grid-template-columns: var\(--files-pane-width, 236px\) 7px minmax\(0, 1fr\)/);
  assert.match(css, /\.artifact-workbench-body\.editor-only, \.artifact-workbench-body\.browser-only/);
  assert.match(css, /body\.files-pane-resizing/);
});

test("files use a tab-first header without a path strip", () => {
  assert.match(app, /const tabs = openFiles\.length > 0 \? <div className="artifact-tabs-scroller" ref=\{tabsScrollerRef\}>/);
  assert.match(app, /<div ref=\{tabsRef\} className="artifact-tabs" role="tablist"[^>]*onScroll=\{syncTabsScrollbar\}/);
  assert.match(app, /artifact-editor-header compact/);
  assert.match(app, /className="artifact-tabs-row"/);
  assert.doesNotMatch(app, /artifact-workbench-location/);
  assert.doesNotMatch(app, /artifact-workbench-file/);
  assert.match(css, /\.artifact-tab-main \.artifact-tab-name/);
});

test("the full editor shares the workbench shell and hides duplicate titles", () => {
  assert.doesNotMatch(app, /!compact && <div className="artifact-browser-title">/);
  assert.match(app, /artifact-workbench artifact-workbench-full/);
  assert.match(app, /closingFullEditor \? " is-closing" : ""/);
  assert.match(app, /className="artifact-browser-heading"/);
  assert.doesNotMatch(app, /artifact-workbench-location/);
  assert.doesNotMatch(app, /<FolderOpen size=\{13\} \/><strong>Files<\/strong>/);
  assert.match(app, /\{\(saving \|\| dirty\) && <span className=\{`artifact-save-state/);
  assert.doesNotMatch(app, /"Saving" : dirty \? "Unsaved" : "Saved"/);
  assert.match(css, /\.workspace-tree-row \{ height: 30px; \}/);
});

test("terminal is a workbench tab with no dock or duplicate close controls", () => {
  assert.match(workbench, /workbench-terminal-panel/);
  assert.match(workbench, /id === "terminal"/);
  assert.doesNotMatch(workbench, /PanelBottom|terminalDock|workbench-dock-divider|workbench-close/);
  assert.doesNotMatch(app, /workbench-dock-divider/);
  assert.doesNotMatch(css, /\.workbench-body\.terminal-dock|\.workbench-dock-divider|\.workbench-close/);
  assert.doesNotMatch(terminal, /close-terminal-panel/);
  assert.doesNotMatch(workbench, /workbench-action/);
});

test("paper workbench toggle uses a warm active tone instead of green", () => {
  assert.match(css, /\.theme-paper \.quiet-icon-button\.active \{ color: #5a4a1c; background: #f1e8cf; box-shadow: inset 0 0 0 1px #d9c48a; \}/);
  assert.match(css, /\.theme-paper \.quiet-icon-button\.active:hover \{ color: #4d3f16; background: #eadfbe; \}/);
  assert.doesNotMatch(css, /\.theme-paper \.quiet-icon-button\.active \{ color: #245e4b/);
});

test("files and trajectory share one row token system", () => {
  assert.match(tokens, /--rail-row-ink: #a7a8b5/);
  assert.match(tokens, /--rail-row-hover-bg: #202020/);
  assert.match(tokens, /--rail-row-active-bg: #25253a/);
  assert.match(tokens, /:root\[data-theme="paper"\] \{[\s\S]*?--rail-row-hover-bg: #efede9/);
  assert.match(css, /\.workspace-tree-row,\s*\.trajectory-event-head \{ color: var\(--rail-row-ink\); \}/);
  assert.match(css, /\.workspace-tree-row:hover,\s*\.trajectory-event-head:hover \{ color: var\(--rail-row-ink-strong\); background: var\(--rail-row-hover-bg\); \}/);
  assert.match(css, /\.workspace-tree-row\.active,\s*\.trajectory-event\.open \.trajectory-event-head \{ color: var\(--rail-row-ink-strong\); background: var\(--rail-row-active-bg\); \}/);
});

test("terminal settings sit in the terminal tab row with a distinct icon", () => {
  assert.match(app, /terminal: <TerminalPanel[\s\S]*?onOpenSettings/);
  assert.match(terminal, /SlidersHorizontal/);
  assert.match(terminal, /className="terminal-settings-button"/);
  assert.match(terminal, /function terminalTabLabel/);
  assert.doesNotMatch(terminal, /terminal-workspace-label/);
  assert.match(terminal, /terminalTabLabel\(settings\?\.detectedShellName \|\| settings\?\.detectedShell \|\| tab\.title, index\)/);
});

test("dirty file changes are protected when the workbench closes", () => {
  assert.match(app, /Hide the workbench\?/);
  assert.match(app, /Unsaved file changes stay in the editor\./);
  assert.match(app, /confirm\(\{ title: "Hide the workbench\?"/);
  assert.match(app, /hasDirtyFileEditorScopes\(fileEditorScopesRef\.current\)/);
});

test("agent trajectory mirrors the OpenCode context structure", () => {
  assert.match(tabs, /id: "journey"[^\n]*labelKey: "Journey"/);
  assert.match(tabs, /id: "trajectory"[^\n]*labelKey: "Trajectory"/);
  assert.match(workbench, /<Tab/);
  assert.match(workbench, /\{t\(tab\.labelKey\)\}/);
  assert.match(trajectory, /trajectory-stats/);
  assert.match(trajectory, /Session ID/);
  assert.match(trajectory, /Raw events/);
  assert.match(trajectory, /JSON\.stringify\(event, null, 2\)/);
  assert.match(trajectory, /<JsonCode value=\{event\}/);
  assert.match(trajectory, /Expand all/);
  assert.match(trajectory, /Copy JSON/);
  assert.match(trajectory, /return event\.type === "tool_call";/);
  assert.match(trajectory, /PAGE_SIZE/);
  assert.match(trajectory, /IntersectionObserver/);
  assert.match(trajectory, /Showing \{visibleEvents\} of \{events\.length\} events/);
  assert.match(trajectory, /Jump to latest/);
  assert.doesNotMatch(trajectory, /Every field is preserved/);
  assert.match(css, /\.trajectory-section-head h3/);
  assert.match(store, /FROM research_events[\s\S]*?ORDER BY t\.created_at ASC/);
  assert.match(store, /events,/);
});

test("raw trajectory json is highlighted without changing copied json", () => {
  assert.match(jsonCode, /JSON\.stringify\(value, null, 2\)/);
  assert.match(jsonCode, /function tokenizeJson/);
  assert.match(jsonCode, /json-token-\$\{token\.kind\}/);
  assert.match(css, /\.trajectory-json \.json-token-key \{ color: #9fc7e8/);
  assert.match(css, /\.trajectory-json \.json-token-string \{ color: #c7d7a3/);
  assert.match(css, /\.trajectory-json \.json-token-number \{ color: #e0b66b/);
  assert.match(css, /\.trajectory-json \.json-token-literal \{ color: #d6a3e0/);
  assert.match(css, /\.theme-paper \.trajectory-json \.json-token-key \{ color: #2f607c/);
  assert.match(trajectory, /copy\(JSON\.stringify\(event, null, 2\), event\.id\)/);
});

test("terminal settings expose platform shell, font and external terminal controls", () => {
  assert.match(app, /<TerminalSettingsModal/);
  assert.match(app, /getTerminalSettings\(\)/);
  assert.match(app, /saveTerminalSettings/);
  assert.match(terminalSettings, /Shell profile/);
  assert.match(terminalSettings, /Font family/);
  assert.match(terminalSettings, /Scrollback/);
  assert.match(terminalSettings, /External terminal/);
  assert.match(terminalSettings, /Choose your terminal/);
  assert.match(terminalSettings, /Open external/);
  assert.match(terminal, /settings\?\.fontFamily/);
  assert.match(terminal, /settings\?\.fontSize/);
  assert.match(terminal, /settings\?\.scrollback/);
  assert.match(css, /\.terminal-settings-modal/);
});

test("paper chat code paths jump to the exact codebase lines", () => {
  assert.match(library, /function remarkCodePaths/);
  assert.match(library, /function parseCodePath/);
  assert.match(library, /paper-code-path/);
  assert.match(library, /openCodePath/);
  assert.match(library, /openFilePath/);
  assert.match(library, /navigationTarget/);
  assert.match(library, /code-target-line/);
  assert.match(css, /\.paper-ai-code-markdown \.paper-code-path/);
  assert.match(css, /\.codebase-source \.code-target-line/);
});

test("agent journey is derived from raw trajectory events", () => {
  assert.match(journey, /function buildChapters/);
  assert.match(journey, /function buildEpisodes/);
  assert.match(journey, /function buildBrief/);
  assert.match(journey, /journey-scrubber/);
  assert.match(journey, /journey-chapters/);
  assert.match(journey, /journey-dock/);
  assert.match(journey, /Open trajectory/);
  assert.doesNotMatch(journey, /const phases = \[/);
  assert.doesNotMatch(journey, /derived progress/i);
  assert.match(css, /\.trajectory-json \{[^}]*white-space: pre-wrap/);
  assert.match(css, /\.theme-paper \.right-workbench \{[^}]*background: var\(--workbench-ground\)/);
});

test("inactive workbench tabs defer the terminal runtime until its first visit", () => {
  assert.doesNotMatch(app, /import [^\n]+ from "\.\/TerminalPanel"/);
  assert.match(app, /lazy\(\(\) => import\("\.\/TerminalPanel"\)\)/);
  assert.match(app, /if \(props.open\) setVisited\(true\)/);
  assert.match(app, /if \(!visited && !props.open\) return null/);
  assert.match(app, /<Suspense[^>]*><TerminalRuntime \{\.\.\.props\} \/><\/Suspense>/);
});
