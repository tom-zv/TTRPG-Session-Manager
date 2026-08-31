import React, { useState } from "react";
import type { Dnd5eSource, SourceEdition } from "shared/DTO/dnd5eLibrary/types.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { useCreateSource, useDeleteSource, useSources, useUpdateSource } from "../../api/query/useLibrary.js";
import { libraryErrorText } from "./errors.js";
import styles from "./Library.module.css";

type OriginFilter = "all" | "homebrew" | "official";

const editionOf = (value: string): SourceEdition | null => (value === "2014" || value === "2024" ? value : null);

/** The registered sources: add and rename homebrew ones, see how many live records each holds. */
export const SourceList: React.FC = () => {
  const sources = useSources();
  const create = useCreateSource();
  const [filter, setFilter] = useState<OriginFilter>("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [edition, setEdition] = useState("");
  const [error, setError] = useState<string | null>(null);

  const needle = search.trim().toLowerCase();
  const shown = (sources.data ?? [])
    .filter(source => filter === "all" || source.kind === filter)
    .filter(source => !needle || source.code.toLowerCase().includes(needle) || source.name.toLowerCase().includes(needle))
    // Homebrew first: they are what the GM manages.
    .sort((left, right) => Number(right.kind === "homebrew") - Number(left.kind === "homebrew")
      || left.name.localeCompare(right.name) || left.code.localeCompare(right.code));

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const source = await create.mutateAsync({ code: code.trim(), name: name.trim() || code.trim(), edition: editionOf(edition) });
      setCode("");
      setName("");
      setEdition("");
      setSelected(source.code);
    } catch (failure) {
      setError(libraryErrorText(failure, "Could not add the source"));
    }
  };

  return (
    <section className={styles.pane} aria-labelledby="library-sources-heading">
      <h2 id="library-sources-heading" className={styles.heading}>Sources</h2>
      <form className={styles.addForm} onSubmit={add} aria-label="Add a source">
        <label className={styles.field}>
          <span>Code</span>
          <input name="source-code" value={code} onChange={event => setCode(event.target.value)} maxLength={32} required placeholder="e.g. MYBOOK" />
        </label>
        <label className={styles.field}>
          <span>Name</span>
          <input name="source-name" value={name} onChange={event => setName(event.target.value)} maxLength={128} placeholder="Defaults to the code" />
        </label>
        <label className={styles.field}>
          <span>Edition</span>
          <select name="source-edition" value={edition} onChange={event => setEdition(event.target.value)}>
            <option value="">Any</option>
            <option value="2014">2014</option>
            <option value="2024">2024</option>
          </select>
        </label>
        <Button type="submit" variant="primary" size="sm" loading={create.isPending} disabled={!code.trim()}>Add source</Button>
      </form>
      {error && <p className={styles.error} role="alert">{error}</p>}

      <div className={styles.toolbar}>
        <input
          type="search"
          name="source-search"
          aria-label="Search sources"
          placeholder="Search sources"
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
        <select name="source-kind" aria-label="Show sources" value={filter} onChange={event => setFilter(event.target.value as OriginFilter)}>
          <option value="all">All sources</option>
          <option value="homebrew">Homebrew</option>
          <option value="official">Official</option>
        </select>
      </div>

      {sources.isPending ? <p className={styles.status}>Loading sources…</p>
        : sources.isError ? <p className={styles.error} role="alert">Could not load the sources.</p>
          : shown.length === 0 ? <p className={styles.status}>No sources match.</p>
            : (
              <ul className={styles.list} aria-label="Sources">
                {shown.map(source => (
                  <li key={source.code} className={styles.row}>
                    <button
                      type="button"
                      className={styles.rowButton}
                      aria-expanded={selected === source.code}
                      onClick={() => setSelected(current => current === source.code ? null : source.code)}
                    >
                      <span className={styles.rowName}>{source.name}</span>
                      <span className={styles.rowCode}>{source.code}</span>
                      {source.edition && <Badge appearance="outline">{source.edition}</Badge>}
                      <Badge tone={source.kind === "homebrew" ? "accent" : "neutral"} appearance="outline">
                        {source.kind === "homebrew" ? "Homebrew" : "Official"}
                      </Badge>
                      <span className={styles.count} title="Live records on this source">
                        {source.recordCount ?? 0} record{source.recordCount === 1 ? "" : "s"}
                      </span>
                    </button>
                    {selected === source.code && <SourceEditor source={source} onDeleted={() => setSelected(null)} />}
                  </li>
                ))}
              </ul>
            )}
    </section>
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
    <form className={styles.editor} onSubmit={save} aria-label={`Edit ${source.name}`}>
      <label className={styles.field}>
        <span>Name</span>
        <input name="source-name" value={name} onChange={event => setName(event.target.value)} maxLength={128} required />
      </label>
      <label className={styles.field}>
        <span>Code</span>
        <input name="source-code" value={code} onChange={event => setCode(event.target.value)} maxLength={32} required disabled={official} />
      </label>
      <label className={styles.field}>
        <span>Edition</span>
        <select name="source-edition" value={edition} onChange={event => setEdition(event.target.value)}>
          <option value="">Any</option>
          <option value="2014">2014</option>
          <option value="2024">2024</option>
        </select>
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
