import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { referenceProblem } from "shared/domain/notes/actionMarker.js";
import type { CompendiumReference } from "shared/domain/notes/types.js";
import { useCampaignLoadFailure, useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { emptyView, PickerBrowser, type PickerView } from "src/components/Picker/PickerBrowser.js";
import { ENTRY_ICONS, EntryRow } from "src/components/QuickOpen/EntryRow.js";
import { rankEntries, repeatedRows, type QuickEntry } from "src/components/QuickOpen/rankEntries.js";
import { useCompendiumEntries } from "src/components/QuickOpen/useCompendiumEntries.js";
import { nameReference } from "./NoteMarkdown/CompendiumReference.js";
import styles from "./ReferencePicker.module.css";

const HINTS = [
  { keys: ["↑", "↓"], label: "Move" },
  { keys: ["Enter"], label: "Choose" },
  { keys: ["Esc"], label: "Close" },
];

interface ReferencePickerProps {
  title: string;
  /** The words of the note that will refer to the record, when there are some. */
  words?: string;
  /** What the words refer to now. */
  current?: CompendiumReference;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** Writes the reference and closes this, or gives the reason why not. */
  onPick: (reference: CompendiumReference) => string | null;
  onClose: () => void;
}

/** What a note writes for an entry; null for what no reference can name. */
function referenceTo({ kind, name, source }: QuickEntry): CompendiumReference | null {
  if (kind !== "creature" && kind !== "npc" && kind !== "item" && kind !== "spell") return null;
  return { kind: kind === "npc" ? "creature" : kind, name: name.trim(), ...(source?.trim() && { source: source.trim() }) };
}

const same = (a: string | undefined, b: string | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/** A creature, item or spell of the selected campaign, to be named in a note. */
export function ReferencePicker({ title, words, current, returnFocusRef, onPick, onClose }: ReferencePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<PickerView>(() => ({ ...emptyView, query: current?.name ?? words?.replace(/\s+/g, " ") ?? "" }));
  const [error, setError] = useState<string | null>(null);
  // Typing replaces what the search starts with.
  useLayoutEffect(() => inputRef.current?.select(), []);
  const { ready, campaignId } = useCampaignScope();
  const campaignFailure = useCampaignLoadFailure();
  const hasCampaign = campaignId !== null;
  const found = useCompendiumEntries(view.query);
  const entries = useMemo(() => hasCampaign ? found.entries.filter(entry => referenceTo(entry) !== null) : [], [found.entries, hasCampaign]);
  const matches = useMemo(() => rankEntries(entries, view.query), [entries, view.query]);
  const repeated = useMemo(() => repeatedRows(entries), [entries]);

  const choose = (entry: QuickEntry) => {
    const reference = referenceTo(entry)!;
    // The note holds only the name and source, so they have to lead to this one record.
    const isShared = entries.some(other => {
      const named = referenceTo(other)!;
      return other.key !== entry.key && named.kind === reference.kind && same(named.name, reference.name)
        && (!reference.source || same(named.source, reference.source));
    });
    setError(referenceProblem(reference)
      ?? (isShared ? `Several records are called ${nameReference(reference)}, so a note cannot name this one` : onPick(reference)));
  };

  const searching = view.query.trim() !== "";
  const pending = searching && hasCampaign ? found.sources.filter(source => source.loading) : [];
  const failed = hasCampaign ? found.sources.filter(source => source.failed) : [];
  const emptyText = searching ? `Nothing named “${view.query.trim()}”.` : "Type part of a name.";
  const notices = campaignFailure ? ["Could not load your campaigns, so their Compendium cannot be searched."] : ready && !hasCampaign ? ["Select a campaign first. Its Compendium is what a note can refer to."] : [
    // The list shows its empty text only without notices.
    ...(matches.length === 0 && pending.length === 0 && failed.length > 0 ? [emptyText] : []),
    ...pending.map(source => `Loading ${source.name}…`),
    ...failed.map(source => `Could not load ${source.name}. Close and open this box to try again.`),
  ];

  return (
    <Dialog isOpen onClose={onClose} title={title} className={styles.dialog} initialFocusRef={inputRef} returnFocusRef={returnFocusRef} keepScrollOnReturn>
      {words && <p className={styles.words}>For the words “{words}”</p>}
      <PickerBrowser
        inputRef={inputRef}
        label="Search the Compendium"
        placeholder="Find a creature, item or spell…"
        view={view}
        onViewChange={change => {
          setError(null);
          setView(shown => ({ ...shown, ...change }));
        }}
        rows={matches.map(entry => ({
          id: entry.key,
          name: entry.name,
          content: (
            <EntryRow
              Icon={ENTRY_ICONS[entry.kind]}
              title={entry.name}
              query={view.query}
              detail={entry.detail}
              hidden={entry.hidden}
              id={repeated.has(entry.key) ? entry.id : undefined}
            />
          ),
          choose: () => choose(entry),
        }))}
        listLabel="Matches"
        scopeLabel="Compendium"
        notices={notices}
        emptyText={emptyText}
        hints={HINTS}
      />
      {campaignFailure && (
        <Button
          size="sm"
          className={styles.retry}
          loading={campaignFailure.isRetrying}
          // The button goes with an answer, the search stays.
          onClick={() => { inputRef.current?.focus(); campaignFailure.retry(); }}
        >
          Try again
        </Button>
      )}
      {error && <p className={styles.error} role="alert">{error}. Nothing was changed.</p>}
    </Dialog>
  );
}
