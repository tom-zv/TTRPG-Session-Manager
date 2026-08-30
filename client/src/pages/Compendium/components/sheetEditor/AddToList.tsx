import { useState } from "react";
import type { VocabularyKind } from "shared/DTO/dnd5eLibrary/types.js";
import { Button } from "src/components/Button/Button.js";
import { useCreateTerm, useVocabulary } from "../../api/query/useLibrary.js";
import { libraryErrorText } from "../library/errors.js";
import styles from "./SheetEditor.module.css";

/**
 * Offers to add a field's values to their shared list when the list does not know them yet, so the
 * next record can pick them. It changes the list at once and is not part of the draft.
 */
export function AddToList({ kind, listName, codes }: {
  kind: VocabularyKind;
  /** The list, as the button names it: "option families". */
  listName: string;
  codes: readonly string[];
}) {
  const { data } = useVocabulary();
  const create = useCreateTerm();
  const [error, setError] = useState<string>();
  // Before the list loads, a custom term would look unknown.
  const unknown = data ? codes.filter(code => !data.some(term => term.kind === kind && term.code.toLowerCase() === code.toLowerCase())) : [];
  if (unknown.length === 0) return null;
  return (
    <>
      {unknown.map(code => (
        <Button
          key={code}
          size="sm"
          variant="ghost"
          disabled={create.isPending}
          onClick={() => {
            setError(undefined);
            create.mutateAsync({ kind, code, input: { label: code } })
              .catch((problem: unknown) => setError(libraryErrorText(problem, `Add ${code}`)));
          }}
        >
          Add &ldquo;{code}&rdquo; to {listName}
        </Button>
      ))}
      {error && <span role="alert" className={styles.error}>{error}</span>}
    </>
  );
}
