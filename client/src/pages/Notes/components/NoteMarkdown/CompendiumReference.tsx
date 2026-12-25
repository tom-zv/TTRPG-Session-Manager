import type { DragEvent, FC, ReactNode } from "react";
import { FiEdit2, FiMove, FiSearch, FiTrash2 } from "react-icons/fi";
import type { FoundCompendiumReference } from "shared/domain/notes/actionScanner.js";
import type { CompendiumReference as Reference } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { ItemPreview } from "src/pages/Compendium/components/items/ItemLink.js";
import { CreaturePreview } from "src/pages/Compendium/components/RichText/CreatureLink.js";
import { ReferencePreview, RetryButton, useClosePreview } from "src/pages/Compendium/components/RichText/ReferencePreview.js";
import { SpellPreview } from "src/pages/Compendium/components/spells/SpellLink.js";
import { useReferenceLookup, type ReferenceLookup } from "../../hooks/useReferenceLookup.js";
import type { ReferenceEdit } from "../../services/noteSurface.js";
import styles from "./NoteMarkdown.module.css";

/** For example "Bandit Captain, MM". */
export const nameReference = ({ name, source }: Reference) => (source ? `${name}, ${source}` : name);

interface CompendiumReferenceProps {
  found: FoundCompendiumReference;
  /** Every reference of the note, which are looked up together. */
  all: readonly Reference[];
  /** The words in the note. */
  words: string;
  children: ReactNode;
  previewsOff: boolean;
  editable?: boolean;
  /** A change is being saved. */
  editsDisabled?: boolean;
  onEdit?: (edit: ReferenceEdit) => void;
  /** It starts to move: dragged, or without an event picked up to be placed with a click. */
  onPickUp?: (event?: DragEvent<HTMLElement>) => void;
  onPutDown?: () => void;
}

const FoundPreview: FC<{ lookup: Extract<ReferenceLookup, { status: "found" }> }> = ({ lookup }) => {
  switch (lookup.kind) {
    case "creature": return <CreaturePreview viewer={lookup.viewer} creature={lookup.record} />;
    case "item": return <ItemPreview viewer={lookup.viewer} visit={0} summary={lookup.record} />;
    case "spell": return <SpellPreview summary={lookup.record} />;
  }
};

const UnresolvedPreview: FC<{ name: string; lookup: ReferenceLookup; onChoose?: () => void }> = ({ name, lookup, onChoose }) => {
  const close = useClosePreview();
  return (
    <div className={styles.referenceState}>
      <p className={styles.referenceName}>{name}</p>
      {lookup.status === "missing" && <p>Not found, or several fit.</p>}
      {lookup.status === "no-campaign" && <p>No campaign is selected, so this cannot be looked up.</p>}
      {lookup.status === "failed" && <p role="alert">Could not be looked up{lookup.message && `: ${lookup.message}`}</p>}
      {lookup.status === "missing" && onChoose && (
        <Button size="sm" aria-haspopup="dialog" onClick={() => { close(); onChoose(); }}>Choose again</Button>
      )}
    </div>
  );
};

/**
 * Words of the note that refer to a creature, item or spell. They only ever show its preview. The
 * words are there whatever the Compendium answers.
 */
export const CompendiumReference: FC<CompendiumReferenceProps> = ({
  found, all, words, children, previewsOff, editable = false, editsDisabled = false, onEdit, onPickUp, onPutDown,
}) => {
  const lookup = useReferenceLookup(found.reference, all);
  const name = nameReference(found.reference);
  const canChange = editable && !editsDisabled;
  return (
    <span
      className={styles.actionWrap}
      data-form="link"
      data-reference={lookup.status}
      // Where the pair is in the note, for placing cues beside it.
      data-cue-range={`${found.range.start}-${found.range.end}`}
    >
      {lookup.status === "loading" ? <span>{children}</span> : (
        // One preview for every answer, so it stays open while a failed read is tried again.
        <ReferencePreview
          label={lookup.status === "found" ? lookup.record.name : name}
          closeLabel="Close preview"
          phrase={{
            className: lookup.status === "found" ? undefined : styles.unresolvedReference,
            previewsOff,
            onDragStart: canChange ? onPickUp : undefined,
            onDragEnd: onPutDown,
          }}
          preview={(
            <>
              {lookup.status === "found"
                ? <FoundPreview lookup={lookup} />
                : <UnresolvedPreview name={name} lookup={lookup} onChoose={canChange && onEdit ? () => onEdit("record") : undefined} />}
              <RetryButton
                shown={lookup.status === "failed"}
                busy={lookup.status === "failed" && lookup.isRetrying}
                onRetry={() => { if (lookup.status === "failed") lookup.retry(); }}
              >
                Try again
              </RetryButton>
            </>
          )}
        >
          {children}
          {lookup.status === "missing" && <span className="visually-hidden"> (not found, or several fit)</span>}
        </ReferencePreview>
      )}
      {editable && (
        <span className={styles.actionEditCluster}>
          {onPickUp && (
            <Button
              variant="ghost" size="sm" iconOnly icon={<FiMove aria-hidden="true" />}
              aria-label={`Move reference ${words}`}
              title="Move to other words (or drag it)"
              disabled={editsDisabled}
              onClick={() => onPickUp()}
            />
          )}
          <Button
            variant="ghost" size="sm" iconOnly icon={<FiSearch aria-hidden="true" />}
            aria-label={`Choose again for ${words}`}
            title={`Choose again (now ${name})`}
            disabled={editsDisabled}
            aria-haspopup="dialog"
            onClick={() => onEdit?.("record")}
          />
          <Button
            variant="ghost" size="sm" iconOnly icon={<FiEdit2 aria-hidden="true" />}
            aria-label={`Edit words ${words}`}
            title="Edit words"
            disabled={editsDisabled}
            aria-haspopup="dialog"
            onClick={() => onEdit?.("words")}
          />
          <Button
            variant="ghost" size="sm" iconOnly icon={<FiTrash2 aria-hidden="true" />}
            aria-label={`Remove reference ${words}`}
            title="Remove the reference and keep the words"
            disabled={editsDisabled}
            onClick={() => onEdit?.("remove")}
          />
        </span>
      )}
    </span>
  );
};
