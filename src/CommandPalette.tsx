import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { useUISettings } from "./i18n";
import { Dialog } from "./Dialog";
import { StateView } from "./StateView";

export type PaletteCommand = {
  id: string;
  label: string;
  detail?: string;
  group: string;
  shortcut?: string;
  icon?: React.ReactNode;
  run: () => void;
  disabled?: boolean;
};

// Build the visual groups first. Keyboard navigation must follow this same order
// even when a plugin contributes commands to an earlier group.
export function paletteResults(commands: PaletteCommand[], query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const phrase = terms.join(" ");
  const ranked = [];
  for (const command of commands) {
    if (command.disabled) continue;
    const label = command.label.toLowerCase();
    const text = `${label} ${command.detail ?? ""} ${command.group}`.toLowerCase();
    if (!terms.every(term => text.includes(term))) continue;
    const score = !terms.length || label === phrase ? 0
      : label.startsWith(phrase) ? 1
      : terms.every(term => label.includes(term)) ? 2
      : 3;
    ranked.push({ command, score });
  }
  const groups = new Map<string, PaletteCommand[]>();
  for (const { command } of ranked.sort((a, b) => a.score - b.score)) {
    const group = groups.get(command.group);
    if (group) group.push(command);
    else groups.set(command.group, [command]);
  }
  return Array.from(groups.values()).flat();
}

export default function CommandPalette({ open, commands, onClose }: {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}) {
  const { t } = useUISettings();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLDivElement>(null);
  const results = useMemo(() => open ? paletteResults(commands, query) : [], [commands, open, query]);
  const index = Math.min(selected, Math.max(0, results.length - 1));

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSelected(0);
    }
  }, [open]);

  useEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [index, query, results[index]?.id]);

  if (!open) return null;

  function search(value: string) {
    setQuery(value);
    setSelected(0);
  }

  function run(command?: PaletteCommand) {
    if (!command) return;
    onClose();
    command.run();
  }

  return <Dialog open={open} onClose={onClose} size="palette" className="command-palette" overlayClassName="command-palette-backdrop app-dialog-overlay" ariaLabel={t("Command palette")}>
    <div className="command-palette-search">
      <Search size={17} aria-hidden="true" />
      <input
        ref={input}
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={listId}
        aria-activedescendant={results.length ? `${listId}-${index}` : undefined}
        aria-label={t("Search commands")}
        placeholder={t("Search commands, pages, and panels")}
        value={query}
        onChange={event => search(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || !results.length) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setSelected(Math.max(0, Math.min(index + (event.key === "ArrowDown" ? 1 : -1), results.length - 1)));
          } else if (event.key === "Enter") {
            event.preventDefault();
            run(results[index]);
          }
        }}
      />
      {query && <button type="button" aria-label={t("Clear search")} onClick={() => { search(""); input.current?.focus(); }}><X size={15} /></button>}
    </div>
    <div className="command-palette-results">
      <div className="command-palette-list" id={listId} role="listbox" aria-label={t("Commands")}>
        {results.map((command, i) => <div role="presentation" key={command.id}>
          {command.group !== results[i - 1]?.group && <div className="command-palette-group-label" aria-hidden="true">{command.group}</div>}
          <div
            ref={i === index ? activeOption : undefined}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === index}
            aria-label={`${command.group} · ${command.label}`}
            className={i === index ? "command-palette-item active" : "command-palette-item"}
            onMouseMove={() => setSelected(i)}
            onMouseDown={event => event.preventDefault()}
            onClick={() => run(command)}
          >
            {command.icon && <span className="command-palette-icon">{command.icon}</span>}
            <span className="command-palette-copy"><strong>{command.label}</strong>{command.detail && <small>{command.detail}</small>}</span>
            {command.shortcut && <kbd>{command.shortcut}</kbd>}
          </div>
        </div>)}
      </div>
      {!results.length && <div role="status"><StateView compact className="command-palette-empty" description={t("No matching commands.")} /></div>}
    </div>
    <footer className="command-palette-footer">
      <span><kbd>↑</kbd><kbd>↓</kbd>{t("Navigate")}</span>
      <span><kbd>Enter</kbd>{t("Run")}</span>
      <span><kbd>Esc</kbd>{t("Close")}</span>
    </footer>
  </Dialog>;
}
