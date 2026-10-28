import React, { useState } from "react";
import { BUILT_IN_VOCABULARY, type VocabularyKind, type VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { builtInTerms, termsOfKind } from "../../api/query/libraryVocabulary.js";
import { useCreateTerm, useDeleteTerm, useUpdateTerm, useVocabulary } from "../../api/query/useLibrary.js";
import { libraryErrorText } from "./errors.js";
import browserStyles from "../browser/Browser.module.css";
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
  const custom = terms.filter(term => !term.builtIn).length;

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
    <section className={styles.pane} aria-label="Custom lists">
      <div className={browserStyles.chips} role="group" aria-label="List">
        {KINDS.map(entry => (
          <button
            key={entry}
            type="button"
            className={`${browserStyles.chip} ${entry === kind ? browserStyles.chipActive : ""}`}
            aria-pressed={entry === kind}
            onClick={() => { setKind(entry); setError(null); }}
          >
            {VOCABULARY_KIND_LABELS[entry]}
          </button>
        ))}
      </div>

      <form className={`${styles.form} ${styles.formCard}`} onSubmit={add} aria-label={`Add to ${VOCABULARY_KIND_LABELS[kind]}`}>
        <label className={styles.field}>
          <span>Code</span>
          <input name="term-code" value={code} onChange={event => setCode(event.target.value)} maxLength={64} required placeholder="Stored value" />
        </label>
        <label className={`${styles.field} ${styles.wide}`}>
          <span>Label</span>
          <input name="term-label" value={label} onChange={event => setLabel(event.target.value)} maxLength={128} placeholder="Defaults to the code" />
        </label>
        <Button type="submit" variant="primary" size="sm" loading={create.isPending} disabled={!code.trim() || !loaded}>Add term</Button>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </form>

      <p className={styles.count} aria-live="polite">
        {terms.length} term{terms.length === 1 ? "" : "s"}{custom > 0 ? `, ${custom} custom` : ""}
      </p>
      {vocabulary.isError ? <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">Could not load the lists.</p> : (
        <ul className={`${browserStyles.list} ${styles.list}`} aria-label={VOCABULARY_KIND_LABELS[kind]}>
          {terms.map(term => <TermRow key={`${term.kind}:${term.code}`} term={term} />)}
        </ul>
      )}
    </section>
  );
};

/** One term: its code, an editable label (Save appears once it changes), Delete for a custom term. */
const TermRow: React.FC<{ term: VocabularyTerm }> = ({ term }) => {
  const update = useUpdateTerm();
  const remove = useDeleteTerm();
  const [label, setLabel] = useState(term.label);
  const [error, setError] = useState<string | null>(null);
  const changed = label.trim() !== term.label;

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
    <li className={`${styles.item} ${styles.termItem}`}>
      <form className={styles.termRow} onSubmit={save}>
        <code className={styles.code}>{term.code}</code>
        <input
          name="term-label"
          className={styles.termLabel}
          aria-label={`Label for ${term.code}`}
          value={label}
          onChange={event => setLabel(event.target.value)}
          maxLength={128}
        />
        {term.builtIn && <Badge appearance="outline">Built-in</Badge>}
        {changed && (
          <Button type="submit" size="sm" variant="primary" loading={update.isPending} disabled={!label.trim()}>Save</Button>
        )}
        {!term.builtIn && (
          <Button size="sm" variant="danger-ghost" loading={remove.isPending} aria-label={`Delete ${term.label}`} onClick={destroy}>Delete</Button>
        )}
      </form>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </li>
  );
};
