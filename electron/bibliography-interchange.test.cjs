const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { before, after, test } = require("node:test");
const { JSDOM } = require("jsdom");
const store = require("./store.cjs");
const fixture = require("./test-support/bibliography-fixture.cjs");
let dom, React, createRoot, scope;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
let language = "en";
const pendingTitleKeys = new Set();
const t = (key, values) => {
  const template = language === "zh" ? scope.library[key] ?? key : key;
  return values ? template.replace(/\{(\w+)\}/g, (placeholder, name) => values[name] ?? placeholder) : template;
};
before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: "http://localhost", pretendToBeVisual: true });
  for (const key of ["window", "document", "HTMLElement", "Node"]) global[key] = dom.window[key];
  global.IS_REACT_ACT_ENVIRONMENT = true;
  React = require("react"); ({ createRoot } = require("react-dom/client"));
  const element = React.createElement;
  scope = {
    React, ...React, useUISettings: () => ({ t }),
    Dialog: ({ open, children }) => open ? element("section", { role: "dialog" }, children) : null,
    InlineNotice: ({ children }) => element("p", { role: "alert" }, children),
    StateView: ({ title, action }) => element("section", null, title, action),
    DailyThumbnail: () => null, DailyPaperPreview: ({ paper, onClose }) => element("section", null, paper.title, element("button", { onClick: onClose }, "Close preview")),
    DAILY_RANGES: [{ id: "7d", label: "7 days" }], DAILY_TOPICS: [{ id: "all", label: "All" }],
    ConferenceDiscovery: () => null,
  };
  const icons = require("lucide-react");
  for (const name of ["Clock3", "Flame", "GraduationCap", "LoaderCircle", "RefreshCw", "Search", "Sparkle", "ArrowUp", "Plus", "Check", "Calendar", "ExternalLink", "Code2", "FileText"]) scope[name] = icons[name];
  const { transformWithOxc } = await import("vite");
  async function load(file, names, part) {
    let source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
    if (part) source = part(source);
    source = source.replace(/^import[\s\S]*?from\s+"[^"]+";\r?\n/gm, "").replace(/^import "[^"]+";\r?\n/gm, "").replace(/export default function/g, "function").replace(/export (function|const)/g, "$1");
    const { code } = await transformWithOxc(source, file, { jsx: { runtime: "classic" } });
    const result = new Function(...Object.keys(scope), `${code.replace(/^export \{\};?$/gm, "")}\nreturn {${names.join(",")}};`)(...Object.values(scope));
    Object.assign(scope, result);
  }
  await load("bibliography.ts", ["parseBibliography", "bibliographyTitleKey", "indexBibliographyBatch", "exportBibliography", "matchBibliographyPaper", "hasConflictingBibliographyIdentifiers", "hasConflictingSavedBibliographyIdentifiers", "metadataDifferences", "paperWithLearnedIdentifiers", "citationKeyIdentity"]);
  await load("i18n/translations/library.ts", ["library"]);
  await load("Tabs.tsx", ["Tabs", "Tab", "FilterGroup", "FilterButton"]);
  scope.conferenceCatalog = require("../shared/conferences.json");
  scope.ReactMarkdown = ({ children }) => React.createElement("span", null, children); scope.remarkMath = () => {}; scope.rehypeKatex = () => {};
  // A title-only record may need a Web Crypto digest. Track the real work
  // started by the dialog. A timer tick can finish before the digest.
  const titleKey = scope.bibliographyTitleKey;
  scope.bibliographyTitleKey = paper => {
    const key = titleKey(paper);
    if (key instanceof Promise) {
      pendingTitleKeys.add(key);
      const settled = () => pendingTitleKeys.delete(key);
      key.then(settled, settled);
    }
    return key;
  };
  await load("BibliographyDialog.tsx", ["BibliographyDialog"]);
  scope.bibliographyTitleKey = titleKey;
  scope.seedData = require("../shared/library-seeds.json");
  await load("library-preview.ts", ["previewLibraryBridge"]);
});
after(() => { dom.window.close(); for (const key of ["window", "document", "HTMLElement", "Node", "IS_REACT_ACT_ENVIRONMENT"]) delete global[key]; });

async function mount(Component, props) {
  const root = createRoot(document.getElementById("root"));
  await React.act(async () => { root.render(React.createElement(Component, props)); await tick(); await tick(); });
  return () => React.act(async () => { root.unmount(); });
}
async function click(label) {
  const button = [...document.querySelectorAll("button")].find((node) => node.textContent.trim() === label || node.getAttribute("aria-label") === label);
  assert.ok(button, `Missing ${label}`); assert.equal(button.disabled, false, `${label} is disabled`);
  await React.act(async () => { button.click(); await tick(); await tick(); });
}
async function input(node, value) {
  assert.ok(node);
  const prototype = node.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(node, value);
    node.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    await Promise.all(pendingTitleKeys);
    await tick();
  });
}
function database(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-bibliography-")), idle = fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-bibliography-idle-"));
  store.openWorkspace(root); const db = store, project = db.createResearchProject({ name });
  const bridge = { listLibraries: async id => db.listLibraries(id), listLibraryProjects: async () => db.listLibraryProjects(), listLibraryPapers: async id => db.listPapers(id), addLibraryPaper: async (...args) => db.addPaper(...args), setPaperBibliography: async (...args) => db.setPaperBibliography(...args), repairLibraryPaperMetadata: async (...args) => db.repairLibraryPaperMetadata(...args) };
  return { root, db, project, bridge, close() { store.openWorkspace(idle); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(idle, { recursive: true, force: true }); } };
}
test("a redundant title-only row cannot hide a later paper with a distinct DOI", () => {
  const batch = scope.parseBibliography([
    '@article{first,title={Evaluation},doi={10.5555/one}}',
    '@article{alias,title={Evaluation}}',
    '@article{second,title={Evaluation},doi={10.5555/two}}',
    '@article{importAgain,title={Renamed second},doi={10.5555/two}}',
    '@article{first,title={A different work},doi={10.5555/three}}',
  ].join("\n"));
  assert.deepEqual([...scope.indexBibliographyBatch(batch.entries).repeatedRows], [1, 3]);
});

test("the preview points to the same source locations in English and Chinese, and imports valid entries", async () => {
  const source = fixture.warningBibtex;
  const first = source.indexOf("@string");
  const second = source.lastIndexOf("@string");
  const invalid = source.indexOf("@article invalid");
  const english = [`Skipped @string directive at ${first}`, `Skipped @string directive at ${second}`, `Invalid entry at ${invalid}`, "needsTitle: Missing title"];
  const chinese = [`已跳过位置 ${first} 的 @string 指令`, `已跳过位置 ${second} 的 @string 指令`, `位置 ${invalid} 的 BibTeX 条目格式无效`, "needsTitle：缺少标题"];
  assert.deepEqual(scope.parseBibliography(source).warnings, english);
  const data = database("Localized BibTeX warnings");
  let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    for (const [locale, label, warnings] of [["en", "BibTeX source", english], ["zh", "BibTeX 原文", chinese]]) {
      language = locale;
      unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
      await input(document.querySelector(`[aria-label="${label}"]`), source);
      assert.deepEqual([...document.querySelectorAll('[role="alert"]')].map((notice) => notice.textContent), warnings);
      if (locale === "zh") await click("导入所选文献");
      await unmount();
      unmount = undefined;
    }
    assert.deepEqual(data.db.listPapers(library.id).map((paper) => paper.citekey), ["handoff2026"]);
  } finally {
    if (unmount) await unmount();
    language = "en";
    data.close();
  }
});

test("article and proceedings previews identify fields and author groups that the actual export omits", async () => {
  const proceedings = fixture.lossyBibtex.replace("@article", "@inproceedings");
  const loss = { locatorFields: ["volume", "number", "pages"], literalAuthors: ["Institute for Calibration"] };
  for (const source of [fixture.lossyBibtex, proceedings, fixture.lossyBibtex.replace("@article", "@book")]) {
    const [reference] = scope.parseBibliography(source).entries;
    assert.deepEqual(reference.exportLoss, loss);
    const exported = scope.exportBibliography([{ ...reference.paper, id: "reference", citekey: reference.citekey, entry_type: reference.entryType }]);
    assert.doesNotMatch(exported, /\b(volume|number|pages)\s*=/);
    assert.match(exported, /author = \{Institute for Calibration\}/);
  }
  const [ordinary] = scope.parseBibliography('@article{ordinary, title={A separate reference}, author={{Jane} Doe and {Institute for Light and Optics}}}').entries;
  assert.equal(ordinary.exportLoss, undefined, "partial name braces and preserved groups do not warn");
  const data = database("BibTeX export loss");
  let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    for (const [locale, label, warnings] of [
      ["en", "BibTeX source", ["BibTeX export omits volume, number, pages from this reference.", "BibTeX export drops the grouping around Institute for Calibration. Citation labels and sorting may change."]],
      ["zh", "BibTeX 原文", ["导出 BibTeX 时，此条目的 volume, number, pages 字段会被省略。", "导出 BibTeX 会省略作者名称 Institute for Calibration 外层的分组括号，可能改变引用标签和排序。"]],
    ]) {
      language = locale;
      unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
      await input(document.querySelector(`[aria-label="${label}"]`), proceedings);
      assert.deepEqual([...document.querySelectorAll(".external-paper [role=alert]")].map((notice) => notice.textContent), warnings);
      if (locale === "zh") await click("导入所选文献");
      await unmount();
      unmount = undefined;
    }
    const [saved] = data.db.listPapers(library.id);
    assert.equal(saved.citekey, "opticalCalibration");
    const exported = scope.exportBibliography([saved]);
    assert.match(exported, /^@inproceedings/);
    assert.doesNotMatch(exported, /\b(volume|number|pages)\s*=/);
    assert.match(exported, /author = \{Institute for Calibration\}/);
  } finally {
    if (unmount) await unmount();
    language = "en";
    data.close();
  }
});

test("a local title-only candidate cannot override a conflict-free global strong identifier", () => {
  const data = database("Strong before title");
  try {
    const other = data.db.createResearchProject({ name: "Global strong identity" }), source = data.db.listLibraries(other.id)[0], target = data.db.listLibraries(data.project.id)[0];
    const strong = data.db.addPaper(source.id, { title: "Global named paper", doi: "10.5555/strong-target", authors: [] });
    const weak = data.db.addPaper(target.id, { title: "Different local title", doi: "10.5555/temporary-local", authors: [] });
    data.db.repairLibraryPaperMetadata(weak.id, { title: strong.title, doi: "" });
    const incoming = { title: strong.title, doi: strong.doi, authors: [] };
    const known = [data.db.getPaper(weak.id), data.db.getPaper(strong.id)];
    assert.equal(scope.matchBibliographyPaper(incoming, known).id, strong.id);
    assert.equal(data.db.addPaper(target.id, incoming).id, strong.id);
  } finally { data.close(); }
});


test("BibTeX supports nested values, grouped authors, stable keys and explicit unsupported syntax", () => {
  const source = '@article{stable2026, title={{Nested} evidence & units}, author={{Research and Development} and Chen, Fei}, year=2026, doi={https://doi.org/10.5555/ROUNDTRIP}}';
  const parsed = scope.parseBibliography(source); assert.deepEqual(parsed.warnings, []); assert.equal(parsed.entries.length, 1);
  assert.deepEqual(parsed.entries[0].paper.authors, ["Research and Development", "Chen, Fei"]); assert.equal(parsed.entries[0].paper.doi, "10.5555/roundtrip");
  const paper = { ...parsed.entries[0].paper, id: "one", citekey: "stable2026", entry_type: "article" };
  const roundtrip = scope.parseBibliography(scope.exportBibliography([paper]));
  assert.deepEqual(roundtrip.entries[0], parsed.entries[0]);
  assert.equal(scope.parseBibliography('@article{bad,title=macro # {suffix}}').entries.length, 0);
  assert.ok(scope.parseBibliography('@article{bad,title={Unclosed}').warnings.length);
  assert.equal(scope.parseBibliography('% @article{ignored,title={Do not import}}\n' + source).entries.length, 1);
  assert.equal(scope.parseBibliography('@article{bad#key,title={Invalid key}}').entries.length, 0);
});


test("BibTeX decodes TeX accents and exports caret and tilde as literal characters", () => {
  const source = String.raw`@article{latin2026, title={Garc{\'i}a: Art~of A^2 at \textasciitilde{}/data}, author={Jos{\'e} Garc{\'{\i}}a and Bj{\o}rn M{\"u}ller and Donald~Knuth}, journal={L{\oe}we \& S{\v{c}}uka}, year=2026}`;
  const parsed = scope.parseBibliography(source);
  assert.deepEqual(parsed.warnings, []);
  const [{ paper, citekey, entryType }] = parsed.entries;
  assert.equal(paper.title, "García: Art\u00a0of A^2 at ~/data");
  assert.deepEqual(paper.authors, ["José García", "Bjørn Müller", "Donald\u00a0Knuth"]);
  assert.equal(paper.venue, "Lœwe & Sčuka");

  const exported = scope.exportBibliography([{ ...paper, id: "characters", citekey, entry_type: entryType }]);
  assert.match(exported, /García: Art~of A\\textasciicircum\{\}2 at \\textasciitilde\{\}\/data/);
  assert.match(exported, /author = \{José García and Bjørn Müller and Donald~Knuth\}/);
  assert.deepEqual(scope.parseBibliography(exported), parsed);
  assert.equal(scope.parseBibliography(String.raw`@article{spaces,title={Note \textasciicircum{} and \textasciitilde{} marks}}`).entries[0].paper.title, "Note ^ and ~ marks");
});


test("BibTeX export retains explicit keys and disambiguates every generated key after normalization", () => {
  const exported = scope.exportBibliography([
    { ...fixture.paper, id: "paper-1", title: "Generated first", citekey: "", entry_type: "article" },
    { ...fixture.paper, id: "paper1", title: "Generated second", citekey: "", entry_type: "article" },
    { ...fixture.paper, id: "explicit", title: "Explicit target", citekey: "PAPER_PAPER1", entry_type: "article" },
  ]);
  const entries = scope.parseBibliography(exported).entries, keys = entries.map((entry) => entry.citekey);
  assert.equal(new Set(keys.map((key) => key.toLowerCase())).size, keys.length);
  assert.equal(entries.find((entry) => entry.paper.title === "Explicit target").citekey, "PAPER_PAPER1", "an existing citation key keeps its paper");
  assert.equal(entries.find((entry) => entry.paper.title === "Generated first").citekey, "paper_paper1_2");
  assert.equal(entries.find((entry) => entry.paper.title === "Generated second").citekey, "paper_paper1_3");
});


test("BibTeX export uses booktitle for proceedings and round-trips TeX character escapes", () => {
  const paper = { ...fixture.paper, id: "proceedings", citekey: "proceedings", entry_type: "inproceedings", title: "Costs $5 & 100% of #refs_name {x}", authors: ["A & B"], venue: "Proceedings #1" };
  const exported = scope.exportBibliography([paper]);
  assert.match(exported, /booktitle = \{Proceedings \\#1\}/);
  assert.doesNotMatch(exported, /journal =/);
  const parsed = scope.parseBibliography(exported);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.entries[0].entryType, "inproceedings");
  assert.equal(parsed.entries[0].paper.title, paper.title);
  assert.deepEqual(parsed.entries[0].paper.authors, paper.authors);
  assert.equal(parsed.entries[0].paper.venue, paper.venue);
});


test("BibTeX ignores commented-out entries with nested braces and tolerates whitespace after the opener", () => {
  const parsed = scope.parseBibliography('@comment{outer {nested} @article{ignored, title={Commented}}}\n@comment(@article{paren, title={A ) B}})\n@article { realKey,\n title = {Kept}\n}');
  assert.deepEqual(parsed.entries.map((entry) => entry.citekey), ["realKey"]);
  assert.equal(parsed.entries[0].paper.title, "Kept");
});


test("quoted parentheses in skipped directives preserve the following references", () => {
  const source = [
    '@string(label = "opening (")',
    '@preamble("closing ) @article{hidden,title={Inside quoted text}}")',
    '@comment(a comment with a " character)',
    '@article{visible,title={Retained reference}}',
  ].join("\n");
  const parsed = scope.parseBibliography(source);
  assert.deepEqual(parsed.entries.map(entry => entry.citekey), ["visible"]);
  assert.equal(parsed.warnings.length, 3);
});

test("BibTeX preview rejects citation keys that collide only by case", async () => {
  const data = database("Key case"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const existing = data.db.addPaper(library.id, { ...fixture.paper, title: "Existing target", doi: "10.5555/existing-key" });
    data.db.setPaperBibliography(existing.id, { citekey: "Smith2020", entryType: "article" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), '@article{smith2020,title={Different target},doi={10.5555/different}}');
    assert.ok(document.body.textContent.includes("Citation key conflict"), "target collection keys collide case-insensitively");
    await input(document.querySelector('[aria-label="BibTeX source"]'), '@article{Batch2020,title={First batch},doi={10.5555/batch-one}}\n@article{batch2020,title={Second batch},doi={10.5555/batch-two}}');
    assert.ok(document.body.textContent.includes("Citation key conflict"), "batch entries collide case-insensitively");
  } finally { if (unmount) await unmount(); data.close(); }
});


test("BibTeX preserves literal braces and backslashes across its own export while retaining grouped capitalization", () => {
  const paper = { ...fixture.paper, url: `https://doi.org/${fixture.paper.doi}`, id: "literal", citekey: "literal", entry_type: "article", title: "Sets {x, y} & C:\\data_2026", authors: ["Research {A} and Development"], venue: "100% evidence" };
  const exported = scope.exportBibliography([paper]);
  const parsed = scope.parseBibliography(exported);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.entries[0].paper.title, paper.title);
  assert.deepEqual(parsed.entries[0].paper.authors, paper.authors);
  assert.equal(parsed.entries[0].paper.venue, paper.venue);
  assert.deepEqual(scope.metadataDifferences(parsed.entries[0].paper, paper), {});
  assert.equal(scope.parseBibliography('@article{caps,title={{API} evidence}}').entries[0].paper.title, "API evidence");
});


test("BibTeX only identifies arXiv eprints and normalizes the same identifiers as the actual store", () => {
  const data = database("Identifier normalization");
  try {
    const hal = scope.parseBibliography('@article{hal,title={HAL evidence},archivePrefix={HAL},eprint={hal-04123456}}').entries[0].paper;
    assert.equal(hal.arxiv_id, ""); assert.equal(hal.url, ""); assert.equal(hal.external_id, "bibtex:hal");
    for (const value of ["arXiv: 2401.01234v2", "https://www.arxiv.org/pdf/2401.01234v2.pdf", "2401.01234v2", "hep-th/9901001v3"]) {
      const entry = scope.parseBibliography(`@article{arxiv,title={Same work},archivePrefix={arXiv},eprint={${value}}}`).entries[0];
      const library = data.db.listLibraries(data.project.id)[0];
      const existing = data.db.addPaper(library.id, { ...entry.paper, arxiv_id: value });
      assert.equal(entry.paper.arxiv_id, require("./bibliography-records.cjs").identifier.arxiv_id(value));
      assert.equal(scope.matchBibliographyPaper(entry.paper, [existing]).id, existing.id);
      assert.equal(data.db.addPaper(library.id, entry.paper).id, existing.id, "the real store and preview must select the same paper");
    }
    assert.equal(scope.parseBibliography('@article{unspecified,title={Unknown archive},eprint={repository-123}}').entries[0].paper.arxiv_id, "");
  } finally { data.close(); }
});


test("citation keys are scoped to the target export, while paper identity still deduplicates across projects", async () => {
  const data = database("Citation A"); let unmount;
  try {
    const otherProject = data.db.createResearchProject({ name: "Citation B" });
    const libraryA = data.db.listLibraries(data.project.id)[0], libraryB = data.db.listLibraries(otherProject.id)[0];
    const first = data.db.addPaper(libraryA.id, { ...fixture.paper, doi: "10.5555/first", external_id: "doi:10.5555/first", title: "First unrelated paper" });
    data.db.setPaperBibliography(first.id, { citekey: "Smith2020", entryType: "article" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library: libraryB, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), '@article{Smith2020,title={Second unrelated paper},doi={10.5555/second}}');
    assert.ok(!document.body.textContent.includes("Citation key conflict"), "another project's key cannot prevent this library's independent bibliography");
    await click("Import selected references");
    assert.equal(data.db.listPapers(libraryB.id).length, 1); assert.equal(data.db.listPapers(libraryB.id)[0].citekey, "Smith2020");
    await input(document.querySelector('[aria-label="BibTeX source"]'), '@article{Smith2020,title={Third unrelated paper},doi={10.5555/third}}');
    assert.ok(document.body.textContent.includes("Citation key conflict"), "an actual collision inside the target export stays blocked");
    await input(document.querySelector('[aria-label="BibTeX source"]'), '@article{OtherKey,title={First unrelated paper},doi={10.5555/first}}');
    assert.ok(document.body.textContent.includes("Citation key conflict"), "the import detects a collision with the retained key");
    const replace = [...document.querySelectorAll("label")].find((label) => label.textContent.startsWith("Replace citation key explicitly"));
    await React.act(async () => { replace.querySelector("input").click(); await tick(); });
    assert.ok(!document.body.textContent.includes("Citation key conflict"), "an explicit nonconflicting replacement permits the import");
    await click("Import selected references");
    const papers = data.db.listPapers(libraryB.id);
    assert.equal(papers.find((paper) => paper.doi === "10.5555/first").id, first.id);
    assert.deepEqual(new Set(papers.map(paper => paper.citekey)), new Set(["OtherKey", "Smith2020"]));
  } finally { if (unmount) await unmount(); data.close(); }
});

test("a shared paper cannot take a citation key already used in another collection", () => {
  const data = database("Shared citation");
  try {
    const first = data.db.listLibraries(data.project.id)[0];
    const second = data.db.createLibrary({ projectId: data.project.id, name: "Another collection" });
    const shared = data.db.addPaper(first.id, { ...fixture.paper, title: "Shared citation", doi: "10.5555/shared" });
    const other = data.db.addPaper(second.id, { ...fixture.paper, title: "Other citation", doi: "10.5555/other" });
    data.db.addPaper(second.id, shared);
    data.db.setPaperBibliography(shared.id, { citekey: "CurrentKey" });
    data.db.setPaperBibliography(other.id, { citekey: "NewKey" });

    assert.throws(() => data.db.setPaperBibliography(shared.id, { citekey: "newkey" }), /Citation key conflict/);
    assert.equal(data.db.getPaper(shared.id).citekey, "CurrentKey");
    assert.equal(data.db.getPaper(other.id).citekey, "NewKey");
    assert.equal(data.db.setPaperBibliography(shared.id, { citekey: "UnusedKey" }).citekey, "UnusedKey");
  } finally { data.close(); }
});

test("a conflicting replacement rolls back attaching the imported paper", async () => {
  const data = database("Atomic citation"); let unmount;
  try {
    const source = data.db.listLibraries(data.project.id)[0];
    const target = data.db.createLibrary({ projectId: data.project.id, name: "Target collection" });
    const shared = data.db.addPaper(source.id, { ...fixture.paper, title: "Shared reference", doi: "10.5555/shared-rollback" });
    const sourcePeer = data.db.addPaper(source.id, { ...fixture.paper, title: "Source key holder", doi: "10.5555/source-peer" });
    const targetPeer = data.db.addPaper(target.id, { ...fixture.paper, title: "Target key holder", doi: "10.5555/target-peer" });
    data.db.setPaperBibliography(shared.id, { citekey: "CurrentKey" });
    data.db.setPaperBibliography(sourcePeer.id, { citekey: "NewKey" });
    data.db.setPaperBibliography(targetPeer.id, { citekey: "CurrentKey" });

    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library: target, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), '@article{NewKey,title={Shared reference},doi={10.5555/shared-rollback}}');
    const replace = [...document.querySelectorAll("label")].find((label) => label.textContent.startsWith("Replace citation key explicitly"));
    await React.act(async () => { replace.querySelector("input").click(); await tick(); });
    await click("Import selected references");
    assert.match(document.querySelector('[role="alert"]').textContent, /Citation key conflict/);
    assert.deepEqual(data.db.listPapers(target.id).map(paper => paper.id), [targetPeer.id]);
    assert.equal(data.db.getPaper(shared.id).citekey, "CurrentKey");
  } finally { if (unmount) await unmount(); data.close(); }
});


test("real Library BibTeX preview preserves existing edits and notes; only selected metadata repair is applied", async () => {
  const data = database("Bibliography"); let unmount;
  try {
    const library = data.db.createLibrary({ projectId: data.project.id, name: "References" });
    const paper = data.db.addPaper(library.id, { ...fixture.paper, title: "User corrected title", pdf_url: "https://example.invalid/kept.pdf" });
    data.db.updatePaper(paper.id, { notes: "Keep personal notes", reading_status: "read" });
    data.db.setPaperBibliography(paper.id, { citekey: "userKey", entryType: "article" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), fixture.bibtex);
    assert.ok(document.body.textContent.includes("Existing paper with metadata differences"), document.body.textContent);
    await click("Import selected references");
    let current = data.db.listPapers(library.id); assert.equal(current.length, 1); assert.equal(current[0].title, "User corrected title");
    assert.equal(current[0].notes, "Keep personal notes"); assert.equal(current[0].pdf_url, "https://example.invalid/kept.pdf"); assert.equal(current[0].citekey, "userKey");
    await input(document.querySelector('[aria-label="BibTeX source"]'), fixture.bibtex + "\n");
    const titleRepair = [...document.querySelectorAll("label")].find((node) => node.textContent.startsWith("Repair selected metadata: title:"));
    assert.ok(titleRepair);
    await React.act(async () => { titleRepair.querySelector("input").click(); await tick(); });
    await click("Import selected references");
    current = data.db.listPapers(library.id); assert.equal(current.length, 1); assert.equal(current[0].title, fixture.paper.title);
    assert.equal(current[0].notes, "Keep personal notes"); assert.equal(current[0].citekey, "userKey"); assert.equal(current[0].reading_status, "read");
    await click("Preview BibTeX export"); assert.match(document.querySelector('[aria-label="BibTeX export preview"]').value, /@article\{userKey,/);
  } finally { if (unmount) await unmount(); data.close(); }
});


test("applying a BibTeX import invalidates the previous export preview", async () => {
  const data = database("Export refresh"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    data.db.addPaper(library.id, { ...fixture.paper, title: "Existing citation", doi: "10.5555/previous" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), '@article{NewReference,title={New citation},doi={10.5555/new}}');
    await click("Preview BibTeX export");
    assert.doesNotMatch(document.querySelector('[aria-label="BibTeX export preview"]').value, /NewReference/);

    await click("Import selected references");
    assert.equal(document.querySelector('[aria-label="BibTeX export preview"]'), null);
    await click("Preview BibTeX export");
    assert.match(document.querySelector('[aria-label="BibTeX export preview"]').value, /@article\{NewReference,/);
  } finally { if (unmount) await unmount(); data.close(); }
});

test("leaving a BibTeX import stops subsequent operations after an in-flight add returns", async () => {
  const data = database("Import scope"); let unmount;
  const library = data.db.listLibraries(data.project.id)[0];
  let release, additions = 0;
  data.bridge.addLibraryPaper = async (...args) => { additions++; await new Promise((resolve) => { release = resolve; }); return data.db.addPaper(...args); };
  try {
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), fixture.bibtex + '\n@article{second,title={Different candidate},year=2026}');
    const button = [...document.querySelectorAll("button")].find((node) => node.textContent === "Import selected references");
    await React.act(async () => { button.click(); await tick(); }); assert.equal(additions, 1);
    await unmount(); unmount = null;
    await React.act(async () => { release(); await tick(); });
    assert.equal(additions, 1, "an unmounted owner must not start another IPC in the newly selected data root");
    const imported = data.db.listPapers(library.id);
    assert.equal(imported.length, 1, "the already-issued add still completes in its original store");
    assert.equal(imported[0].citekey, scope.parseBibliography(fixture.bibtex).entries[0].citekey, "the original request writes its reference and key together");
  } finally { if (unmount) await unmount(); data.close(); }
});

for (const backend of ["desktop", "browser"]) {
  test(`BibTeX stores the first key and explicit replacement through the ${backend} bridge`, async () => {
    const data = backend === "desktop" ? database("Key import") : null;
    const bridge = data?.bridge || scope.previewLibraryBridge;
    const library = data ? data.db.listLibraries(data.project.id)[0] : await bridge.createLibrary({ name: "Browser citation import" });
    let unmount;
    try {
      const original = await bridge.addLibraryPaper(library.id, { ...fixture.paper, title: "Already saved reference", doi: "10.5555/first-and-replacement-key" });
      unmount = await mount(scope.BibliographyDialog, { bridge, library, onClose() {}, onChanged: async () => {} });
      const source = document.querySelector('[aria-label="BibTeX source"]');
      const stored = async () => (await bridge.listLibraryPapers(library.id)).find(paper => paper.id === original.id);
      await input(source, '@inproceedings{FirstKey,title={Already saved reference},doi={10.5555/first-and-replacement-key}}');
      await click("Import selected references");
      assert.equal((await stored()).citekey, "FirstKey");
      assert.equal((await stored()).entry_type, "inproceedings");

      const replacement = '@article{ReplacementKey,title={Already saved reference},doi={10.5555/first-and-replacement-key}}';
      await input(source, replacement);
      await click("Import selected references");
      assert.equal((await stored()).citekey, "FirstKey");
      assert.equal((await stored()).entry_type, "inproceedings");

      await input(source, replacement + "\n");
      const explicit = [...document.querySelectorAll("label")].find(label => label.textContent.startsWith("Replace citation key explicitly"));
      assert.ok(explicit);
      await React.act(async () => { explicit.querySelector("input").click(); await tick(); });
      await click("Import selected references");
      assert.equal((await stored()).citekey, "ReplacementKey");
      assert.equal((await stored()).entry_type, "article");
      await click("Preview BibTeX export");
      assert.match(document.querySelector('[aria-label="BibTeX export preview"]').value, /@article\{ReplacementKey,/);
    } finally {
      if (unmount) await unmount();
      if (data) data.close();
      else await bridge.deleteLibrary(library.id);
    }
  });
}

test("browser BibTeX import leaves collection links and the old key intact on a rejected replacement", async () => {
  const bridge = scope.previewLibraryBridge;
  const source = await bridge.createLibrary({ name: "Linked browser source" });
  const target = await bridge.createLibrary({ name: "Linked browser target" });
  try {
    const shared = await bridge.addLibraryPaper(source.id, { ...fixture.paper, title: "Browser shared paper", doi: "10.5555/browser-linked-paper" });
    await bridge.setPaperBibliography(shared.id, { citekey: "CurrentKey", entryType: "article" });
    const other = await bridge.addLibraryPaper(source.id, { ...fixture.paper, title: "Browser replacement key holder", doi: "10.5555/browser-linked-peer" });
    await bridge.setPaperBibliography(other.id, { citekey: "NewKey", entryType: "article" });

    await assert.rejects(bridge.addLibraryPaper(target.id, { ...shared, source: "bibtex", citekey: "newkey", entry_type: "inproceedings" }), /Citation key conflict/);
    assert.deepEqual(await bridge.listLibraryPapers(target.id), []);
    assert.equal((await bridge.getPaperBibliography(shared.id)).citekey, "CurrentKey");
  } finally {
    await bridge.deleteLibrary(source.id);
    await bridge.deleteLibrary(target.id);
  }
});

test("BibTeX preview and import keep distinct same-title works and match author name order", async () => {
  const data = database("Same-title citations"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const original = scope.parseBibliography("@article{chen2022,title={A Shared Title},author={Fei Chen},year=2022}").entries[0];
    const known = data.db.addPaper(library.id, original.paper);
    data.db.setPaperBibliography(known.id, { citekey: original.citekey, entryType: original.entryType });

    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    const source = [
      "@article{martin2022,title={A Shared Title},author={Maya Martin},year=2022,doi={10.5555/martin-editorial}}",
      "@article{chen2024,title={A Shared Title},author={Fei Chen},year=2024}",
      "@article{chen2022,title={A Shared Title},author={Chen, Fei},year=2022}",
    ].join("\n");
    await input(document.querySelector('[aria-label="BibTeX source"]'), source);
    const rows = [...document.querySelectorAll("article.external-paper small")].map(node => node.textContent);
    assert.equal(rows.filter(text => text === "New paper").length, 2);
    assert.match(rows[2], /Existing paper/);
    await click("Import selected references");

    const saved = data.db.listPapers(library.id).filter(paper => paper.title === original.paper.title);
    assert.equal(saved.length, 3);
    assert.equal(new Set(saved.map(paper => paper.canonical_key)).size, 3);
    assert.equal(saved.find(paper => paper.citekey === "chen2022").id, known.id);
    assert.equal(data.db.getPaper(known.id).doi, "");
    assert.equal(saved.find(paper => paper.citekey === "martin2022").doi, "10.5555/martin-editorial");
    for (const entry of scope.parseBibliography(source).entries) {
      assert.equal(data.db.addPaper(library.id, entry.paper).id, saved.find(paper => paper.citekey === entry.citekey).id, "repeat imports retain the correct paper");
    }
  } finally { if (unmount) await unmount(); data.close(); }
});

test("a title-skipped duplicate still teaches its strong identifier to later rows", () => {
  const batch = scope.parseBibliography([
    "@article{a,title={Shared result},doi={10.5555/shared}}",
    "@article{b,title={Shared result},eprint={2410.77777}}",
    "@article{c,title={Different title},eprint={2410.77777}}",
  ].join("\n"));
  assert.deepEqual([...scope.indexBibliographyBatch(batch.entries).repeatedRows], [1, 2]);
});

test("a DOI-matched row can connect a subsequent arXiv alias without hiding a conflicting DOI", () => {
  const batch = scope.parseBibliography([
    "@article{a,title={First title},doi={10.1000/first}}",
    "@article{b,title={Second title},doi={10.1000/first},eprint={2410.12345}}",
    "@article{c,title={Second title},eprint={2410.12345}}",
    "@article{d,title={Third title},doi={10.1000/other},eprint={2410.12345}}",
  ].join("\n"));
  assert.deepEqual([...scope.indexBibliographyBatch(batch.entries).repeatedRows], [1, 2]);
  assert.equal(batch.entries[0].paper.arxiv_id, "");
});

for (const alreadySaved of [false, true]) {
  test(`BibTeX imports learned identifier conflicts into SQLite with ${alreadySaved ? "a saved representative" : "an empty library"}`, async () => {
    const data = database("Learned identifiers"); let unmount;
    try {
      const library = data.db.listLibraries(data.project.id)[0];
      const title = "Transition measurements";
      const saved = alreadySaved ? data.db.addPaper(library.id, { title, doi: "10.5555/transition", authors: [] }) : null;
      if (saved) data.db.updatePaper(saved.id, { notes: "Keep this note" });
      unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
      const source = [
        '@article{first,title={Transition measurements},doi={10.5555/transition}}',
        '@article{bridge,title={Transition measurements},doi={10.5555/transition},eprint={2401.01234}}',
        '@article{distinct,title={Transition measurements},eprint={2401.05678}}',
      ].join("\n");
      await input(document.querySelector('[aria-label="BibTeX source"]'), source);
      const status = [...document.querySelectorAll("article.external-paper small")].map(row => row.textContent);
      assert.equal(status[1], "Duplicate in this import");
      assert.notEqual(status[2], "Duplicate in this import");
      await click("Import selected references");

      const papers = data.db.listPapers(library.id).filter(paper => paper.title === title);
      assert.equal(papers.length, 2);
      const first = papers.find(paper => paper.doi === "10.5555/transition");
      const distinct = papers.find(paper => paper.arxiv_id === "2401.05678");
      assert.equal(first.arxiv_id, "2401.01234");
      assert.equal(distinct.doi, "");
      if (saved) {
        assert.equal(first.id, saved.id);
        assert.equal(first.notes, "Keep this note");
      }
    } finally { if (unmount) await unmount(); data.close(); }
  });
}

test("a title alias from a strong match deduplicates a later compatible row, while the conflicting work imports", async () => {
  const data = database("Strong title alias"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    const source = [
      '@article{retained,title={Canonical experiment title},doi={10.5555/experiment}}',
      '@article{bridge,title={Alternate experiment title},doi={10.5555/experiment},eprint={2401.01234}}',
      '@article{alias,title={Alternate experiment title}}',
      '@article{distinct,title={Alternate experiment title},eprint={2401.05678}}',
    ].join("\n");
    await input(document.querySelector('[aria-label="BibTeX source"]'), source);
    const status = [...document.querySelectorAll("article.external-paper small")].map(row => row.textContent);
    assert.deepEqual(status, ["New paper", "Duplicate in this import", "Duplicate in this import", "New paper"]);
    await click("Import selected references");

    const papers = data.db.listPapers(library.id).filter(paper => paper.title.includes("experiment title"));
    assert.equal(papers.length, 2);
    assert.equal(papers.find(paper => paper.title === "Canonical experiment title").arxiv_id, "2401.01234");
    assert.equal(papers.find(paper => paper.title === "Alternate experiment title").arxiv_id, "2401.05678");
  } finally { if (unmount) await unmount(); data.close(); }
});

test("a selected title repair preserves the paper ID resolved for a later row", async () => {
  const data = database("BibTeX title repair"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const saved = data.db.addPaper(library.id, { title: "Original field experiment", authors: [], doi: "10.5555/field" });
    data.db.updatePaper(saved.id, { notes: "Keep the field notes" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    const field = document.querySelector('[aria-label="BibTeX source"]');
    await input(field, [
      '@inproceedings{field,title={Corrected field experiment},doi={10.5555/field}}',
      '@article{oldTitle,title={Original field experiment}}',
    ].join("\n"));
    const rows = [...document.querySelectorAll("article.external-paper")];
    assert.match(rows[1].textContent, /Existing paper/);
    const titleRepair = [...rows[0].querySelectorAll("label")].find(node => node.textContent.startsWith("Repair selected metadata: title:"));
    await React.act(async () => { titleRepair.querySelector("input").click(); await tick(); });
    await click("Import selected references");

    const papers = data.db.listPapers(library.id);
    assert.deepEqual(papers.map(paper => [paper.id, paper.title, paper.notes, paper.citekey, paper.entry_type]), [
      [saved.id, "Corrected field experiment", "Keep the field notes", "field", "inproceedings"],
    ]);
    const importedRows = [...document.querySelectorAll("article small")];
    assert.equal(importedRows.filter(row => row.textContent.includes("Imported")).length, 2);
    assert.match(importedRows[1].textContent, /Existing paper.*Imported/);
  } finally { if (unmount) await unmount(); data.close(); }
});

test("two retained DOI claims resolve against the saved identity of a title-only paper", async () => {
  const data = database("Legacy title with distinct DOI claims"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const existing = data.db.addPaper(library.id, { title: "Field anomaly", authors: ["Ana Bell"], year: 2025 });
    data.db.setPaperBibliography(existing.id, { citekey: "legacy" });
    data.db.updatePaper(existing.id, { notes: "Keep the field notes" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), [
      '@article{first,title={Field Anomaly},author={Ana Bell},year={2025},doi={10.5555/one}}',
      '@article{weak,title={Field anomaly},author={Ana Bell},year={2025}}',
      '@article{second,title={Field anomaly},author={Ana Bell},year={2025},doi={10.5555/two}}',
    ].join("\n"));
    const rows = [...document.querySelectorAll("article.external-paper")];
    const status = () => rows.map(row => row.querySelector("small").textContent);
    assert.deepEqual(status(), ["Existing paper with metadata differences", "Duplicate in this import", "New paper"]);
    const selection = rows[0].querySelector("input");
    await React.act(async () => { selection.click(); await tick(); });
    assert.match(status()[2], /^Existing paper/);
    await React.act(async () => { selection.click(); await tick(); });
    const repair = [...rows[0].querySelectorAll("label")].find(label => label.textContent.startsWith("Repair selected metadata: title:"));
    await React.act(async () => { repair.querySelector("input").click(); await tick(); });
    await click("Import selected references");

    const saved = data.db.listPapers(library.id);
    assert.deepEqual(saved.map(paper => [paper.doi, paper.citekey]).sort(), [["10.5555/one", "legacy"], ["10.5555/two", "second"]]);
    assert.deepEqual(saved.filter(paper => paper.id === existing.id).map(paper => [paper.title, paper.notes]), [["Field Anomaly", "Keep the field notes"]]);
    assert.equal(status().filter(text => /^Existing paper.*· Imported$/.test(text)).length, 2);
    await click("Preview BibTeX export");
    const exported = scope.parseBibliography(document.querySelector('[aria-label="BibTeX export preview"]').value);
    assert.deepEqual(exported.entries.map(({ paper, citekey }) => [paper.doi, citekey]).sort(), [["10.5555/one", "legacy"], ["10.5555/two", "second"]]);
  } finally { if (unmount) await unmount(); data.close(); }
});

test("contradictory identifier claims are blocked before writing and unrelated rows can be imported", async () => {
  const data = database("BibTeX identifier claims"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    const field = document.querySelector('[aria-label="BibTeX source"]');
    const source = [
      '@article{first,title={Phase transition},doi={10.5555/phase-first}}',
      '@article{alias,title={Phase transition measurements},doi={10.5555/phase-first},eprint={2401.01234}}',
      '@article{conflict,title={Thermal measurements},doi={10.5555/thermal},eprint={2401.01234}}',
      '@article{independent,title={Independent result},doi={10.5555/independent}}',
    ];
    await input(field, source.join("\n"));
    const status = [...document.querySelectorAll("article.external-paper")].map(row => [row.querySelector("small").textContent, row.querySelector("input").disabled]);
    assert.equal(data.db.listPapers(library.id).length, 0);
    await click("Import selected references");
    const firstImport = data.db.listPapers(library.id);
    assert.deepEqual(firstImport.map(paper => paper.doi), ["10.5555/independent"]);
    const reason = "Conflicting DOI or arXiv IDs: edit the source before importing";
    assert.deepEqual(status, [[reason, true], ["Duplicate in this import", true], [reason, true], ["New paper", false]]);

    source[2] = source[2].replace("2401.01234", "2401.05678");
    await input(field, source.join("\n"));
    await click("Import selected references");
    const papers = data.db.listPapers(library.id);
    assert.deepEqual(papers.map(paper => [paper.doi, paper.arxiv_id]).sort(), [
      ["10.5555/independent", ""], ["10.5555/phase-first", "2401.01234"], ["10.5555/thermal", "2401.05678"],
    ]);
    assert.equal(papers.find(paper => paper.doi === "10.5555/independent").id, firstImport[0].id);
    await input(field, source.join("\n") + "\n");
    await click("Import selected references");
    assert.deepEqual(data.db.listPapers(library.id).map(paper => paper.id).sort(), papers.map(paper => paper.id).sort());
  } finally { if (unmount) await unmount(); data.close(); }
});

test("a retained bibliography key cannot be assigned to a conflicting enriched reference", async () => {
  const data = database("BibTeX key with a learned alias"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const saved = data.db.addPaper(library.id, { ...fixture.paper, title: "Shared title", doi: "10.5555/shared", arxiv_id: "" });
    data.db.setPaperBibliography(saved.id, { citekey: "keep" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), [
      '@article{keep,title={Shared title},doi={10.5555/shared}}',
      '@article{alias,title={Shared title},doi={10.5555/shared},eprint={2401.01234}}',
      '@article{keep,title={Shared title},eprint={2401.05678}}',
    ].join("\n"));
    const collision = document.querySelectorAll("article.external-paper")[2];
    assert.match(collision.querySelector("small").textContent, /Citation key conflict/);
    assert.equal(collision.querySelector("input").disabled, true);
    await click("Import selected references");
    data.db.closeAllWorkspaces();
    data.db.openWorkspace(data.root);
    assert.deepEqual(data.db.listPapers(library.id).map(paper => [paper.id, paper.citekey, paper.arxiv_id]), [[saved.id, "keep", "2401.01234"]]);
    await click("Preview BibTeX export");
    const exported = scope.parseBibliography(document.querySelector('[aria-label="BibTeX export preview"]').value);
    assert.deepEqual(exported.entries.map(({ citekey, paper }) => [citekey, paper.arxiv_id]), [["keep", "2401.01234"]]);
  } finally { if (unmount) await unmount(); data.close(); }
});

test("a weak title match cannot learn an arXiv ID that contradicts a saved paper", async () => {
  const data = database("BibTeX title alias against a saved identity"); let unmount;
  try {
    const destination = data.db.listLibraries(data.project.id)[0];
    const other = data.db.createLibrary({ projectId: data.project.id, name: "Other references" });
    const saved = data.db.addPaper(other.id, { ...fixture.paper, title: "Shared title", doi: "10.5555/saved", arxiv_id: "2401.01234" });
    data.db.updatePaper(saved.id, { notes: "Saved elsewhere" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library: destination, onClose() {}, onChanged: async () => {} });
    const field = document.querySelector('[aria-label="BibTeX source"]');
    const source = [
      '@article{saved,title={Shared title},doi={10.5555/saved}}',
      '@article{distinct,title={Shared title},eprint={2401.05678}}',
    ].join("\n");
    await input(field, source);
    const rows = [...document.querySelectorAll("article.external-paper small")];
    assert.doesNotMatch(rows[0].textContent, /Conflicting DOI or arXiv IDs/);
    assert.match(rows[0].textContent, /Existing paper/);
    assert.doesNotMatch(rows[1].textContent, /Duplicate/);

    await click("Import selected references");
    data.db.closeAllWorkspaces();
    data.db.openWorkspace(data.root);
    assert.equal(data.db.getPaper(saved.id).arxiv_id, "2401.01234");
    assert.equal(data.db.getPaper(saved.id).notes, "Saved elsewhere");
    const papers = data.db.listPapers(destination.id);
    assert.equal(papers.length, 2);
    assert.ok(papers.some(paper => paper.id === saved.id));
    assert.equal(papers.find(paper => paper.id !== saved.id).arxiv_id, "2401.05678");
  } finally { if (unmount) await unmount(); data.close(); }
});

test("a learned identifier cannot join a saved paper with a conflicting DOI", async () => {
  const data = database("BibTeX alias claimed by a saved paper"); let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const owner = data.db.addPaper(library.id, { ...fixture.paper, title: "First result", doi: "10.5555/first", arxiv_id: "2401.01234" });
    const other = data.db.addPaper(library.id, { ...fixture.paper, title: "Second result", doi: "10.5555/second", arxiv_id: "" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    const field = document.querySelector('[aria-label="BibTeX source"]');
    const source = [
      '@article{second,title={Second result},doi={10.5555/second}}',
      '@article{alias,title={Second result expanded},doi={10.5555/second},eprint={2401.01234}}',
      '@article{independent,title={Independent},doi={10.5555/independent}}',
    ].join("\n");
    await input(field, source);
    const representative = document.querySelector("article.external-paper");
    assert.match(representative.querySelector("small").textContent, /Conflicting DOI or arXiv IDs/);
    assert.equal(representative.querySelector("input").disabled, true);
    await click("Import selected references");
    assert.equal(data.db.getPaper(owner.id).arxiv_id, "2401.01234");
    assert.equal(data.db.getPaper(other.id).arxiv_id, "");
    assert.equal(data.db.listPapers(library.id).length, 3);

    await input(field, source.replace("2401.01234", "2401.05678"));
    await click("Import selected references");
    data.db.closeAllWorkspaces();
    data.db.openWorkspace(data.root);
    assert.equal(data.db.getPaper(other.id).arxiv_id, "2401.05678");
    assert.equal(data.db.getPaper(owner.id).arxiv_id, "2401.01234");
    assert.equal(data.db.listPapers(library.id).length, 3);
  } finally { if (unmount) await unmount(); data.close(); }
});

test("retained title keys and truncated authors agree in the preview and the saved library", async () => {
  const data = database("Title identity");
  let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const originals = "@article{old,title={Original title},author={Ada Cole},year={2024}}\n" +
      "@article{group,title={Group work},author={Alex Morgan and Kai Li},year={2025}}";
    const [old, group] = scope.parseBibliography(originals).entries.map(({ paper, citekey }) => {
      const saved = data.db.addPaper(library.id, paper);
      data.db.setPaperBibliography(saved.id, { citekey });
      return saved;
    });
    data.db.updatePaper(old.id, { notes: "Keep the experiment note." });
    data.db.repairLibraryPaperMetadata(old.id, { title: "Edited title", year: 2026 });
    const competitor = data.db.addPaper(library.id, { ...scope.parseBibliography(originals).entries[0].paper, doi: "10.5555/other-original" });
    data.db.setPaperBibliography(competitor.id, { citekey: "otherOriginal" });
    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), originals.replace("and Kai Li", "and others") +
      "\n@article{other,title={Group work},author={Different Author and others},year={2025}}");
    const rows = [...document.querySelectorAll("article.external-paper small")];
    assert.deepEqual(rows.map(row => row.textContent.startsWith("Existing paper")), [true, true, false]);
    assert.doesNotMatch(rows[0].parentElement.textContent, /Replace citation key explicitly/);
    await click("Import selected references");
    assert.equal(data.db.addPaper(library.id, scope.parseBibliography(originals.replace("and Kai Li", "and others")).entries[1].paper).id, group.id);
    data.db.closeAllWorkspaces();
    data.db.openWorkspace(data.root);
    const saved = data.db.listPapers(library.id);
    assert.equal(data.db.getPaper(old.id).notes, "Keep the experiment note.");
    assert.deepEqual([old, group].map(paper => saved.find(row => row.id === paper.id)?.citekey), ["old", "group"]);
    assert.ok(saved.some(row => row.citekey === "other" && row.id !== group.id));
  } finally { if (unmount) await unmount(); data.close(); }
});

test("URL fields retain literal URI characters instead of text-mode TeX commands", () => {
  const url = "https://example.org/~alice/a_b?x=%2F&y=2#item";
  const paper = { ...fixture.paper, url, id: "uri-1", citekey: "url", entry_type: "article" };
  const exported = scope.exportBibliography([paper]);
  assert.ok(exported.includes(`url = {${url}}`), exported);
  assert.equal(scope.parseBibliography(exported).entries[0].paper.url, url);
});

test("a repeat import can repair exact legacy TeX spellings while guarding the author and year", async () => {
  // These old spellings are the values emitted by the upstream parser before TeX decoding.
  const legacyAuthor = String.raw`Jos\'e Garc\'ia`;
  const accented = [String.raw`Garc{\'i}a~on scaling`, String.raw`Garc\'ia~on scaling`, "García\u00a0on scaling"];
  const simple = ["Experiments on scaling", "Experiments on scaling", "Experiments on scaling"];
  for (const [titleFixture, oldAuthor, oldYear] of [[accented, legacyAuthor, 2024], [simple, legacyAuthor, 2024], [accented, "Another Researcher", 2024], [accented, legacyAuthor, 2026]]) {
    const [sourceTitle, oldTitle, repairedTitle] = titleFixture;
    const data = database("Legacy accents"); let unmount;
    try {
      const library = data.db.createLibrary({ projectId: data.project.id, name: "References" });
      const source = String.raw`@article{legacy,title={${sourceTitle}},author={Jos{\'e} Garc{\'i}a},year=2024}`;
      const { paper } = scope.parseBibliography(source).entries[0];
      const legacyKey = oldTitle.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      const old = data.db.addPaper(library.id, { ...paper, title: oldTitle, authors: [oldAuthor], year: oldYear, canonical_key: `title:${legacyKey}` });
      data.db.setPaperBibliography(old.id, { citekey: "legacy", entryType: "article" });
      data.db.updatePaper(old.id, { notes: "Keep the research note" });
      const otherKey = scope.parseBibliography(source.replace("{legacy,", "{different,")).entries[0].paper;
      assert.equal(scope.matchBibliographyPaper(otherKey, data.db.listPapers(library.id)), undefined);
      unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
      await input(document.querySelector('[aria-label="BibTeX source"]'), source);
      const row = document.querySelector("article.external-paper");
      if (oldAuthor !== legacyAuthor || oldYear !== 2024) {
        assert.match(row.querySelector("small").textContent, /Citation key conflict/);
        assert.equal(row.querySelector("input").disabled, true);
        continue;
      }
      assert.match(row.querySelector("small").textContent, /Existing paper with metadata differences/);
      for (const field of oldTitle === repairedTitle ? ["authors"] : ["title", "authors"]) {
        const repair = [...row.querySelectorAll("label")].find(label => label.textContent.startsWith(`Repair selected metadata: ${field}:`));
        assert.ok(repair, row.textContent);
        await React.act(async () => { repair.querySelector("input").click(); await tick(); });
      }
      await click("Import selected references");
      data.db.closeAllWorkspaces();
      data.db.openWorkspace(data.root);
      const saved = data.db.listPapers(library.id).map(({ id, title, authors, citekey, notes }) => [id, title, authors, citekey, notes]);
      assert.deepEqual(saved, [[old.id, repairedTitle, ["José García"], "legacy", "Keep the research note"]]);
    } finally {
      if (unmount) await unmount();
      data.close();
    }
  }
});

test("a title-only repair of a legacy record keeps the next identical import on the same paper", async () => {
  const legacyAuthor = String.raw`Jos\'e Garc\'ia`;
  const source = String.raw`@article{legacy,title={Garc{\'i}a~on scaling},author={Jos{\'e} Garc{\'i}a},year=2024}`;
  const data = database("Partial legacy repair");
  let unmount;
  try {
    const library = data.db.listLibraries(data.project.id)[0];
    const [entry] = scope.parseBibliography(source).entries;
    const oldTitle = String.raw`Garc\'ia~on scaling`;
    const legacyKey = oldTitle.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const old = data.db.addPaper(library.id, { ...entry.paper, title: oldTitle, authors: [legacyAuthor], canonical_key: `title:${legacyKey}` });
    data.db.setPaperBibliography(old.id, { citekey: "legacy", entryType: "article" });
    data.db.updatePaper(old.id, { notes: "Keep the research note" });
    data.db.repairLibraryPaperMetadata(old.id, { title: entry.paper.title });

    const next = scope.parseBibliography(source).entries[0].paper;
    assert.equal(scope.matchBibliographyPaper(next, data.db.listPapers(library.id))?.id, old.id);

    unmount = await mount(scope.BibliographyDialog, { bridge: data.bridge, library, onClose() {}, onChanged: async () => {} });
    await input(document.querySelector('[aria-label="BibTeX source"]'), source);
    const row = document.querySelector("article.external-paper");
    assert.match(row.querySelector("small").textContent, /Existing paper with metadata differences/);
    assert.doesNotMatch(row.querySelector("small").textContent, /Citation key conflict/);
    await click("Import selected references");
    data.db.closeAllWorkspaces();
    data.db.openWorkspace(data.root);
    const saved = data.db.listPapers(library.id);
    assert.equal(saved.length, 1);
    assert.deepEqual([saved[0].id, saved[0].title, saved[0].authors, saved[0].citekey, saved[0].notes],
      [old.id, entry.paper.title, [legacyAuthor], "legacy", "Keep the research note"]);
  } finally {
    if (unmount) await unmount();
    data.close();
  }
});

test("a literal TeX command remains distinct from its Unicode character in both directions", () => {
  const [literal, unicode] = scope.parseBibliography(String.raw`@article{code,title={Result \textbackslash{}AA}}
@article{ring,title={Result Å}}`).entries.map(({ paper }) => paper);
  assert.equal(literal.title, String.raw`Result \AA`);
  assert.equal(unicode.title, "Result Å");
  assert.equal(scope.matchBibliographyPaper(literal, [{ ...unicode, id: "unicode", citekey: "ring" }]), undefined);
  assert.equal(scope.matchBibliographyPaper(unicode, [{ ...literal, id: "literal", citekey: "code" }]), undefined);
});

test("DOIs with literal BibTeX delimiters keep their strong identity across export", () => {
  for (const suffix of ["a{b}", String.raw`a\b`, "a%7bb%7d", "a~b"]) {
    const doi = "10.5555/" + suffix;
    const paper = { ...fixture.paper, doi, arxiv_id: "", s2_id: "", id: "doi-literal", citekey: "exact", entry_type: "article" };
    const exported = scope.exportBibliography([paper]);
    if (suffix.includes("%")) assert.ok(exported.includes(String.raw`doi = {10.5555/a\%7bb\%7d}`));
    const imported = scope.parseBibliography(exported).entries[0].paper;
    assert.equal(imported.doi, doi);
    assert.equal(scope.matchBibliographyPaper(imported, [paper], { strongOnly: true }), paper);
  }
});

test("legacy author fallback accepts a title already repaired to decoded text", () => {
  const source = String.raw`@article{legacy,title={Garc{\'i}a~on scaling},author={Jos{\'e} Garc{\'i}a},year=2024}`;
  const incoming = scope.parseBibliography(source).entries[0].paper;
  const saved = { ...incoming, title: "García on scaling", authors: [String.raw`Jos\'e Garc\'ia`], year: 2024, citekey: "legacy" };
  assert.equal(scope.matchBibliographyPaper(incoming, [saved]), saved);
});

test("title-only duplicate rows enrich the retained representative", () => {
  const entries = scope.parseBibliography([
    "@article{title-only,title={Shared result}}",
    "@article{identified,title={Shared result},doi={10.5555/shared-result},eprint={2401.01234}}",
  ].join("\n")).entries;
  const indexed = scope.indexBibliographyBatch(entries);
  assert.deepEqual([...indexed.repeatedRows], [1]);
  assert.deepEqual([...indexed.conflictingRows], []);
  assert.equal(indexed.representatives.get(0).doi, "10.5555/shared-result");
  assert.equal(indexed.representatives.get(0).arxiv_id, "2401.01234");
});
