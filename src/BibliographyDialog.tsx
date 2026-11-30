import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "./Dialog";
import { InlineNotice } from "./InlineNotice";
import { useUISettings } from "./i18n";
import { bibliographyTitleKey, indexBibliographyBatch, citationKeyIdentity, exportBibliography, hasConflictingBibliographyIdentifiers, hasConflictingSavedBibliographyIdentifiers, matchBibliographyPaper, metadataDifferences, paperWithLearnedIdentifiers, parseBibliography, type BibliographyBridge, type BibliographyPaper, type MetadataPatch } from "./bibliography";
import "./bibliography.css";

export default function BibliographyDialog({ bridge, library, onClose, onChanged }: { bridge: ResearchDeskBridge; library: ResearchLibrary; onClose: () => void; onChanged: () => Promise<void> }) {
  const { t } = useUISettings();
  const [input, setInput] = useState("");
  const [known, setKnown] = useState<BibliographyPaper[]>([]);
  const [targetPapers, setTargetPapers] = useState<BibliographyPaper[]>([]);
  const [projectPapers, setProjectPapers] = useState<BibliographyPaper[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [repairs, setRepairs] = useState<Record<number, string[]>>({});
  const [done, setDone] = useState<Map<number, string>>(new Map());
  const [error, setError] = useState("");
  const [exportText, setExportText] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [identity, setIdentity] = useState<{ source: string; keys: string[] }>({ source: "", keys: [] });
  const latestSource = useRef("");
  const parsed = useMemo(() => parseBibliography(input, t), [input, t]);
  const batch = useMemo(() => indexBibliographyBatch(parsed.entries, known), [parsed.entries, known]);
  const preview = useMemo(() => {
    const pendingKeys = new Map<string, string | number>();
    // Earlier selected rows can give a title-only paper its first strong ID.
    const claimed = new Map<string, BibliographyPaper>();
    const originalKeys = identity.source === input ? identity.keys : [];
    return parsed.entries.map((entry, index) => {
      const candidate = batch.representatives.get(index) ?? entry.paper;
      const savedId = done.get(index);
      const [targetCandidates, projectCandidates, knownCandidates] = [targetPapers, projectPapers, known].map(papers =>
        claimed.size ? papers.map(paper => claimed.get(paper.id) ?? paper) : papers);
      const matchOptions = { originalKey: originalKeys[index] };
      const existing = (savedId ? targetPapers.find(paper => paper.id === savedId) : undefined)
        || matchBibliographyPaper(candidate, targetCandidates, { strongOnly: true })
        || matchBibliographyPaper(candidate, projectCandidates, { strongOnly: true })
        || matchBibliographyPaper(candidate, knownCandidates, { strongOnly: true })
        || matchBibliographyPaper(candidate, targetCandidates, matchOptions)
        || matchBibliographyPaper(candidate, projectCandidates, matchOptions)
        || matchBibliographyPaper(candidate, knownCandidates, matchOptions);
      const duplicate = batch.repeatedRows.has(index);
      const identifierConflict = batch.conflictingRows.has(index) || !duplicate && hasConflictingSavedBibliographyIdentifiers(candidate, knownCandidates, existing);
      const enriched = existing && paperWithLearnedIdentifiers(existing, candidate);
      const differences = enriched ? metadataDifferences(entry.paper, enriched) : {};
      const updateKey = (repairs[index] || []).includes("citekey");
      const key = citationKeyIdentity(!updateKey && existing?.citekey ? existing.citekey : entry.citekey);
      const target = existing?.id ?? index;
      const keyConflict = (pendingKeys.has(key) && pendingKeys.get(key) !== target) || targetPapers.some(
        paper => paper.id !== target && paper.citekey && citationKeyIdentity(paper.citekey) === key);
      const blocked = duplicate || identifierConflict || keyConflict;
      if (!blocked && selected.has(index) && !done.has(index)) {
        pendingKeys.set(key, target);
        if (enriched && enriched !== existing) claimed.set(enriched.id, enriched);
      }
      return { entry, candidate, existing, duplicate, identifierConflict, differences, keyConflict, blocked };
    });
  }, [batch, done, identity, input, known, parsed.entries, projectPapers, repairs, selected, targetPapers]);
  useEffect(() => {
    let active = true;
    void (async () => {
      const projects = bridge.listLibraryProjects ? await bridge.listLibraryProjects() : [];
      const projectIds = [...new Set([library.project_id, ...projects.map((project) => project.project_id)])];
      const libraries = (await Promise.all(projectIds.map((id) => bridge.listLibraries(id)))).flat();
      const all = await Promise.all(libraries.map(async (item) => ({ id: item.id, papers: await bridge.listLibraryPapers(item.id) })));
      if (!active) return;
      setKnown([...new Map(all.flatMap((item) => item.papers).map((paper) => [paper.id, paper])).values()]);
      setTargetPapers(all.find((item) => item.id === library.id)?.papers || []);
      const localLibraries = new Set(libraries.filter(item => item.project_id === library.project_id).map(item => item.id));
      setProjectPapers([...new Map(all.filter(item => localLibraries.has(item.id)).flatMap(item => item.papers).map(paper => [paper.id, paper])).values()]);
    })().catch((cause) => { if (active) setError(String(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [bridge, library.id]);
  function changeInput(value: string) {
    setInput(value); setDone(new Map()); setRepairs({}); setExportText("");
    const entries = parseBibliography(value).entries;
    setSelected(new Set(entries.map((_, index) => index)));
    latestSource.current = value;
    void Promise.all(entries.map(entry => bibliographyTitleKey(entry.paper))).then(keys => {
      if (alive.current && latestSource.current === value) setIdentity({ source: value, keys });
    }).catch(cause => {
      if (alive.current && latestSource.current === value) setError(String(cause));
    });
  }
  async function apply() {
    setBusy(true); setError(""); setExportText("");
    try {
      const savedInBatch = new Map<string, BibliographyPaper>();
      for (const [index, row] of preview.entries()) {
        if (!alive.current) break;
        if (!selected.has(index) || done.has(index) || row.blocked) continue;
        const latest = row.existing && (savedInBatch.get(row.existing.id) ?? row.existing);
        // Keep the resolved paper after an earlier title repair. Only a new
        // identifier contradiction can invalidate this match within the batch.
        const existing = latest && !hasConflictingBibliographyIdentifiers(row.candidate, latest) ? latest : undefined;
        const reference = existing ? paperWithLearnedIdentifiers(existing, row.candidate) : row.candidate;
        const fields = repairs[index] || [];
        let paper = await bridge.addLibraryPaper(library.id, {
          ...reference, id: fields.includes("citekey") ? existing?.id : undefined,
          source: "bibtex", citekey: row.entry.citekey, entry_type: row.entry.entryType,
        });
        if (!alive.current) return;
        if (existing?.id === paper.id && fields.length) {
          const patch = Object.fromEntries(fields.filter((field) => field in row.differences).map((field) => [field, row.differences[field as keyof MetadataPatch]]));
          if (Object.keys(patch).length) paper = await (bridge as BibliographyBridge).repairLibraryPaperMetadata(paper.id, patch);
        }
        savedInBatch.set(paper.id, paper);
        setDone((current) => new Map(current).set(index, paper.id));
      }
      if (!alive.current) return;
      await onChanged();
      if (!alive.current) return;
      const refreshed = await bridge.listLibraryPapers(library.id);
      if (!alive.current) return;
      setTargetPapers(refreshed);
      setProjectPapers(current => [...new Map([...current, ...refreshed].map(paper => [paper.id, paper])).values()]);
      setKnown((current) => [...new Map([...current, ...refreshed].map((paper) => [paper.id, paper])).values()]);
    } catch (cause) {
      const message = String(cause);
      const keyConflict = "Citation key conflict: edit the source before importing";
      setError(message.includes(keyConflict) ? t(keyConflict) : message);
    }
    finally { setBusy(false); }
  }
  function download() {
    const blob = new Blob([exportText], { type: "application/x-bibtex;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = "references.bib"; link.click(); URL.revokeObjectURL(url);
  }
  return <Dialog open onClose={() => { if (!busy) onClose(); }} size="lg" className="workspace-modal paper-import-modal bibliography-dialog" ariaLabel={t("BibTeX interchange")}>
    <header className="modal-header"><h2>{t("BibTeX interchange")} · {library.name}</h2><button className="secondary-button" disabled={busy} onClick={onClose}>{t("Close")}</button></header>
    <p>{t("Preview first. Existing metadata, PDF files and personal notes are kept unless you explicitly select metadata repairs.")}</p>
    <label>{t("Choose a BibTeX file")}<input type="file" accept=".bib,.bibtex,text/plain" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; if (file) void file.text().then(changeInput).catch((cause) => setError(String(cause))); }} /></label>
    <textarea aria-label={t("BibTeX source")} value={input} disabled={busy} onChange={(event) => changeInput(event.target.value)} />
    {error && <InlineNotice tone="danger">{error}</InlineNotice>}
    {parsed.warnings.map((warning, index) => <InlineNotice tone="warning" key={index}>{warning}</InlineNotice>)}
    {preview.map((row, index) => <article className="external-paper" key={index}>
      <div><label><input type="checkbox" checked={selected.has(index) && !row.blocked} disabled={busy || done.has(index) || row.blocked} onChange={(event) => setSelected((current) => { const next = new Set(current); if (event.target.checked) next.add(index); else next.delete(index); return next; })} />{row.entry.citekey}: {row.entry.paper.title}</label>
        <small>{t(row.identifierConflict ? "Conflicting DOI or arXiv IDs: edit the source before importing" : row.keyConflict ? "Citation key conflict: edit the source before importing" : row.duplicate ? "Duplicate in this import" : row.existing ? Object.keys(row.differences).length ? "Existing paper with metadata differences" : "Existing paper" : "New paper")}{done.has(index) ? ` · ${t("Imported")}` : ""}</small>
        {!row.blocked && row.entry.exportLoss?.locatorFields.length ? <InlineNotice tone="warning">{t("BibTeX export omits {fields} from this reference.", { fields: row.entry.exportLoss.locatorFields.join(", ") })}</InlineNotice> : null}
        {!row.blocked && row.entry.exportLoss?.literalAuthors.length ? <InlineNotice tone="warning">{t("BibTeX export drops the grouping around {authors}. Citation labels and sorting may change.", { authors: row.entry.exportLoss.literalAuthors.join(", ") })}</InlineNotice> : null}
        {row.existing?.citekey && row.existing.citekey !== row.entry.citekey && <label><input type="checkbox" disabled={busy || done.has(index) || row.duplicate || row.identifierConflict} checked={(repairs[index] || []).includes("citekey")} onChange={(event) => setRepairs((current) => ({ ...current, [index]: event.target.checked ? [...(current[index] || []), "citekey"] : (current[index] || []).filter((name) => name !== "citekey") }))} />{t("Replace citation key explicitly")}: {row.existing.citekey} → {row.entry.citekey}</label>}
        {row.existing && Object.entries(row.differences).map(([field, value]) => <label key={field}><input type="checkbox" disabled={busy || done.has(index) || row.blocked} checked={(repairs[index] || []).includes(field)} onChange={(event) => setRepairs((current) => ({ ...current, [index]: event.target.checked ? [...(current[index] || []), field] : (current[index] || []).filter((name) => name !== field) }))} />{t("Repair selected metadata")}: {field}: {JSON.stringify(row.existing![field as keyof MetadataPatch])} → {JSON.stringify(value)}</label>)}
      </div>
    </article>)}
    <footer><button className="primary-button" disabled={busy || loading || identity.source !== input || !preview.some((row, index) => selected.has(index) && !done.has(index) && !row.blocked)} onClick={() => void apply()}>{t("Import selected references")}</button><button className="secondary-button" disabled={busy || loading} onClick={() => setExportText(exportBibliography(targetPapers))}>{t("Preview BibTeX export")}</button></footer>
    {exportText && <><textarea readOnly aria-label={t("BibTeX export preview")} value={exportText} /><button className="secondary-button" onClick={download}>{t("Download BibTeX")}</button></>}
  </Dialog>;
}
