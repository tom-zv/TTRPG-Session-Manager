import React, { useState } from "react";
import { BUILT_IN_VOCABULARY, type VocabularyKind, type VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { builtInTerms, termsOfKind } from "../../api/query/libraryVocabulary.js";
import { useCreateTerm, useDeleteTerm, useUpdateTerm, useVocabulary } from "../../api/query/useLibrary.js";
import { libraryErrorText } from "./errors.js";
import styles from "./Library.module.css";

/** The open vocabulary kinds, in the order the manager lists them. */
export const VOCABULARY_KIND_LABELS: Record<VocabularyKind, string> = {
  damageType: "Damage types",
  condition: "Conditions",
  spellSchool: "Spell schools",
  itemCategory: "Item categories",
  itemRarity: "Item rarities",
  itemProperty: "Item properties",
  creatureSize: "Creature sizes",
  featureFamily: "Feature families",
};

const KINDS = Object.keys(BUILT_IN_VOCABULARY) as VocabularyKind[];

/** The custom lists by kind: built-in terms are marked and kept, custom ones can be added, relabelled and deleted. */
export const VocabularyList: React.FC = () => {
  const vocabulary = useVocabulary();
  const create = useCreateTerm();
  const [kind, setKind] = useState<VocabularyKind>("damageType");
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loaded = vocabulary.data !== undefined;
  const terms = loaded ? termsOfKind(vocabulary.data, kind) : builtInTerms(kind);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      await create.mutateAsync({ kind, code: code.trim(), input: { label: label.trim() || code.trim() } });
      setCode("");
      setLabel("");
    } catch (failure) {
      setError(libraryErrorText(failure, "Could not add the term"));
    }
  };

  return (
    <section className={styles.pane} aria-labelledby="library-lists-heading">
      <h2 id="library-lists-heading" className={styles.heading}>Custom lists</h2>
      <div className={styles.kinds} role="group" aria-label="List">
        {KINDS.map(entry => (
          <button
            key={entry}
            type="button"
            className={`${styles.kind} ${entry === kind ? styles.kindActive : ""}`}
            aria-pressed={entry === kind}
            onClick={() => { setKind(entry); setError(null); }}
          >
            {VOCABULARY_KIND_LABELS[entry]}
          </button>
        ))}
      </div>

      <form className={styles.addForm} onSubmit={add} aria-label={`Add to ${VOCABULARY_KIND_LABELS[kind]}`}>
        <label className={styles.field}>
          <span>Code</span>
          <input name="term-code" value={code} onChange={event => setCode(event.target.value)} maxLength={64} required placeholder="Stored value" />
        </label>
        <label className={styles.field}>
          <span>Label</span>
          <input name="term-label" value={label} onChange={event => setLabel(event.target.value)} maxLength={128} placeholder="Defaults to the code" />
        </label>
        <Button type="submit" variant="primary" size="sm" loading={create.isPending} disabled={!code.trim() || !loaded}>Add term</Button>
      </form>
      {error && <p className={styles.error} role="alert">{error}</p>}

      {vocabulary.isError ? <p className={styles.error} role="alert">Could not load the lists.</p> : (
        <ul className={styles.list} aria-label={VOCABULARY_KIND_LABELS[kind]}>
          {terms.map(term => <TermRow key={`${term.kind}:${term.code}`} term={term} />)}
        </ul>
      )}
    </section>
  );
};

const TermRow: React.FC<{ term: VocabularyTerm }> = ({ term }) => {
  const update = useUpdateTerm();
  const remove = useDeleteTerm();
  const [label, setLabel] = useState(term.label);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      await update.mutateAsync({ kind: term.kind, code: term.code, input: { label: label.trim() } });
    } catch (failure) {
      setError(libraryErrorText(failure, "Could not save the term"));
    }
  };
  const destroy = async () => {
    setError(null);
    try {
      await remove.mutateAsync({ kind: term.kind, code: term.code });
    } catch (failure) {
      setError(libraryErrorText(failure, `Could not delete ${term.label}`));
    }
  };

  return (
    <li className={styles.row}>
      <form className={styles.termRow} onSubmit={save}>
        <code className={styles.rowCode}>{term.code}</code>
        <input
          name="term-label"
          aria-label={`Label for ${term.code}`}
          value={label}
          onChange={event => setLabel(event.target.value)}
          maxLength={128}
        />
        {term.builtIn && <Badge appearance="outline">Built-in</Badge>}
        <Button type="submit" size="sm" loading={update.isPending} disabled={!label.trim() || label.trim() === term.label}>Save</Button>
        {!term.builtIn && (
          <Button size="sm" variant="danger-ghost" loading={remove.isPending} aria-label={`Delete ${term.label}`} onClick={destroy}>Delete</Button>
        )}
      </form>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </li>
  );
};
