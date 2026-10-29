import React, { useEffect, useRef, useState } from "react";
import type { Dnd5eSource, SourceEdition } from "shared/DTO/dnd5eLibrary/types.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { useCreateSource, useDeleteSource, useSources, useUpdateSource } from "../../api/query/useLibrary.js";
import { libraryErrorText } from "./errors.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Library.module.css";

type OriginFilter = "all" | "homebrew" | "official";

const ORIGIN_FILTERS: ReadonlyArray<{ value: OriginFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "homebrew", label: "Homebrew" },
  { value: "official", label: "Official" },
];

const editionOf = (value: string): SourceEdition | null => (value === "2014" || value === "2024" ? value : null);

const EditionSelect: React.FC<{ value: string; onChange: (value: string) => void }> = ({ value, onChange }) => (
  <select name="source-edition" value={value} onChange={event => onChange(event.target.value)}>
    <option value="">Any</option>
    <option value="2014">2014</option>
    <option value="2024">2024</option>
  </select>
);

/** The registered sources: add and rename homebrew ones, see how many live records each holds. */
export const SourceList: React.FC = () => {
  const sources = useSources();
  const [filter, setFilter] = useState<OriginFilter>("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const needle = search.trim().toLowerCase();
  const shown = (sources.data ?? [])
    .filter(source => filter === "all" || source.kind === filter)
    .filter(source => !needle || source.code.toLowerCase().includes(needle) || source.name.toLowerCase().includes(needle))
    // Homebrew first: they are what the GM manages.
    .sort((left, right) => Number(right.kind === "homebrew") - Number(left.kind === "homebrew")
      || left.name.localeCompare(right.name) || left.code.localeCompare(right.code));

  return (
    <section className={styles.pane} aria-label="Sources">
      <div className={browserStyles.filterRow}>
        <input
          type="search"
          name="source-search"
          className={browserStyles.searchInput}
          aria-label="Search sources"
          placeholder="Search sources"
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
        <div className={browserStyles.segmented} role="group" aria-label="Show sources">
          {ORIGIN_FILTERS.map(entry => (
            <button
              key={entry.value}
              type="button"
              className={`${browserStyles.segment} ${entry.value === filter ? browserStyles.segmentActive : ""}`}
              aria-pressed={entry.value === filter}
              onClick={() => setFilter(entry.value)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {/* Stays mounted while the form is open, so focus moves from it to the form, never to the dialog. */}
        <Button size="sm" aria-expanded={adding} onClick={() => setAdding(open => !open)}>New source</Button>
      </div>
      {adding && <NewSourceForm onDone={code => { setAdding(false); if (code) setSelected(code); }} />}

      {sources.isPending ? <p className={browserStyles.status}>Loading sources…</p>
        : sources.isError ? <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">Could not load the sources.</p>
          : shown.length === 0 ? <p className={browserStyles.status}>No sources match.</p>
            : (
              <ul className={`${browserStyles.list} ${styles.list}`} aria-label="Sources">
                {shown.map(source => {
                  const open = selected === source.code;
                  return (
                    <li key={source.code} className={styles.item}>
                      <button
                        type="button"
                        className={`${browserStyles.row} ${browserStyles.rowButton} ${open ? browserStyles.rowSelected : ""}`}
                        aria-expanded={open}
                        onClick={() => setSelected(open ? null : source.code)}
                      >
                        <span className={browserStyles.rowName}>
                          {source.name}
                          {source.kind === "homebrew" && <Badge tone="accent" appearance="outline">Homebrew</Badge>}
                        </span>
                        <span className={browserStyles.rowMeta}>
                          <span className={styles.code}>{source.code}</span>
                          {source.edition && <span>{source.edition}</span>}
                          {source.kind === "official" && <span>Official</span>}
                          <span title="Live records on this source">
                            {source.recordCount ?? 0} record{source.recordCount === 1 ? "" : "s"}
                          </span>
                        </span>
                      </button>
                      {open && <SourceEditor source={source} onDeleted={() => setSelected(null)} />}
                    </li>
                  );
                })}
              </ul>
            )}
    </section>
  );
};

/** A new homebrew source; closes on add (naming the new code) or Cancel. */
const NewSourceForm: React.FC<{ onDone: (code: string | null) => void }> = ({ onDone }) => {
  const create = useCreateSource();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [edition, setEdition] = useState("");
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  // Opened by "New source": start typing the code.
  useEffect(() => codeRef.current?.focus(), []);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const source = await create.mutateAsync({ code: code.trim(), name: name.trim() || code.trim(), edition: editionOf(edition) });
      onDone(source.code);
    } catch (failure) {
      setError(libraryErrorText(failure, "Could not add the source"));
    }
  };

  return (
    <form className={`${styles.form} ${styles.formCard}`} onSubmit={add} aria-label="Add a source">
      <label className={styles.field}>
        <span>Code</span>
        <input name="source-code" value={code} onChange={event => setCode(event.target.value)} maxLength={32} required placeholder="e.g. MYBOOK" ref={codeRef} />
      </label>
      <label className={`${styles.field} ${styles.wide}`}>
        <span>Name</span>
        <input name="source-name" value={name} onChange={event => setName(event.target.value)} maxLength={128} placeholder="Defaults to the code" />
      </label>
      <label className={styles.field}>
        <span>Edition</span>
        <EditionSelect value={edition} onChange={setEdition} />
      </label>
      <div className={styles.actions}>
        <Button type="submit" variant="primary" size="sm" loading={create.isPending} disabled={!code.trim()}>Add source</Button>
        <Button size="sm" variant="ghost" onClick={() => onDone(null)}>Cancel</Button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </form>
  );
};

const SourceEditor: React.FC<{ source: Dnd5eSource; onDeleted: () => void }> = ({ source, onDeleted }) => {
  const update = useUpdateSource();
  const remove = useDeleteSource();
  const [name, setName] = useState(source.name);
  const [code, setCode] = useState(source.code);
  const [edition, setEdition] = useState(source.edition ?? "");
  const [error, setError] = useState<string | null>(null);
  const official = source.kind === "official";
  const changed = name.trim() !== source.name || code.trim() !== source.code || edition !== (source.edition ?? "");

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      await update.mutateAsync({
        code: source.code,
        input: { name: name.trim(), edition: editionOf(edition), ...(code.trim() !== source.code ? { code: code.trim() } : {}) },
      });
    } catch (failure) {
      setError(libraryErrorText(failure, "Could not save the source"));
    }
  };
  const destroy = async () => {
    setError(null);
    try {
      await remove.mutateAsync(source.code);
      onDeleted();
    } catch (failure) {
      setError(libraryErrorText(failure, "Could not delete the source"));
    }
  };

  return (
    <form className={`${styles.form} ${styles.editor}`} onSubmit={save} aria-label={`Edit ${source.name}`}>
      <label className={`${styles.field} ${styles.wide}`}>
        <span>Name</span>
        <input name="source-name" value={name} onChange={event => setName(event.target.value)} maxLength={128} required />
      </label>
      <label className={styles.field}>
        <span>Code</span>
        <input name="source-code" value={code} onChange={event => setCode(event.target.value)} maxLength={32} required disabled={official} />
      </label>
      <label className={styles.field}>
        <span>Edition</span>
        <EditionSelect value={edition} onChange={setEdition} />
      </label>
      <div className={styles.actions}>
        <Button type="submit" size="sm" variant="primary" loading={update.isPending} disabled={!changed || !name.trim() || !code.trim()}>Save</Button>
        {official
          ? <span className={styles.note}>Official sources can be renamed, not deleted.</span>
          : <Button size="sm" variant="danger-ghost" loading={remove.isPending} onClick={destroy}>Delete</Button>}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </form>
  );
};
