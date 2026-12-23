import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { IconType } from "react-icons";
import { FiCornerUpLeft } from "react-icons/fi";
import {
  GiBackpack, GiCrossedSwords, GiMonsterGrasp, GiPerson, GiScrollUnfurled, GiSpellBook, GiVisoredHelm,
} from "react-icons/gi";
import { Badge } from "src/components/Badge/Badge.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { emptyView, enterHint, PickerBrowser, type PickerRow, type PickerView } from "../Picker/PickerBrowser.js";
import { highlightMatch, PickerRowContent } from "../Picker/pickerParts.js";
import pickerStyles from "../Picker/Picker.module.css";
import { rankEntries, repeatedRows, type QuickEntry, type QuickKind } from "./rankEntries.js";
import { entryKeyFor, opened, sectionName, wayBack, type ReturnMemory, type ReturnPlace } from "./returnPlace.js";
import { useQuickOpenEntries } from "./useQuickOpenEntries.js";
import styles from "./QuickOpen.module.css";

const ICONS: Record<QuickKind, IconType> = {
  encounter: GiCrossedSwords,
  pc: GiVisoredHelm,
  npc: GiPerson,
  creature: GiMonsterGrasp,
  spell: GiSpellBook,
  item: GiBackpack,
  note: GiScrollUnfurled,
};

const HINTS = [
  { keys: ["↑", "↓"], label: "Move" },
  { keys: ["Enter"], label: "Open" },
  { keys: ["Esc"], label: "Close" },
];

interface EntryRowProps {
  Icon: IconType;
  title: string;
  query: string;
  detail: string;
  hidden?: boolean;
  id?: number;
}

/** Its own component, so only the listed rows do the highlighting. */
const EntryRow = memo(function EntryRow({ Icon, title, query, detail, hidden, id }: EntryRowProps) {
  return (
    <PickerRowContent
      lead={<span className={`${pickerStyles.kind} ${pickerStyles.rowIcon}`}><Icon aria-hidden="true" /></span>}
      title={highlightMatch(title, query)}
      secondary={detail}
    >
      {id !== undefined && <span className={pickerStyles.rowMeta}>#{id}</span>}
      {hidden && <Badge appearance="outline">Hidden</Badge>}
      {enterHint}
    </PickerRowContent>
  );
});

export interface QuickOpenProps {
  /** The one remembered way back, kept by the caller while the box is closed. */
  memory: MutableRefObject<ReturnMemory>;
  /** Where focus was when the box was asked for. */
  returnFocusTo: HTMLElement | null;
  onClose: () => void;
}

/** The GM's Ctrl+K box: type part of a name, Enter opens its page. */
export function QuickOpen({ memory, returnFocusTo, onClose }: QuickOpenProps) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  // One spelling of a search, so an address compares equal to one the box built.
  const address = pathname + (search && `?${new URLSearchParams(search)}`);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef(returnFocusTo);
  const [view, setView] = useState<PickerView>(emptyView);
  const { entries, loading, failures } = useQuickOpenEntries(view.query);

  // Before the next key, which belongs to the field.
  useLayoutEffect(() => inputRef.current?.focus(), []);

  // The keys that opened the box close it. Cancelled, or Chrome moves to its address bar.
  useEffect(() => {
    const closeOnShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (!event.repeat && !event.isComposing) onClose();
    };
    document.addEventListener("keydown", closeOnShortcut);
    return () => document.removeEventListener("keydown", closeOnShortcut);
  }, [onClose]);

  const searching = view.query.trim() !== "";
  const matches = useMemo(() => rankEntries(entries, view.query), [entries, view.query]);
  const repeated = useMemo(() => repeatedRows(entries), [entries]);
  const nameAt = (place: string) => entries.find(entry => entry.key === entryKeyFor(place))?.name;

  const go = (to: QuickEntry["to"] | string, next: ReturnMemory) => {
    memory.current = next;
    onClose();
    const target = typeof to === "string" ? to : to.pathname + to.search;
    if (target !== address) navigate(to);
  };

  const backRow = (place: ReturnPlace): PickerRow => {
    const label = place.label ?? nameAt(place.address) ?? sectionName(place.address);
    return {
      id: "back",
      name: `Back to ${label}`,
      content: (
        <EntryRow
          Icon={FiCornerUpLeft}
          title={`Back to ${label}`}
          query=""
          detail={entries.find(entry => entry.key === entryKeyFor(place.address))?.detail ?? "Where you were"}
        />
      ),
      choose: () => go(place.address, { place: null, chain: null }),
    };
  };

  const entryRow = (entry: QuickEntry): PickerRow => ({
    id: entry.key,
    name: entry.name,
    content: (
      <EntryRow
        Icon={ICONS[entry.kind]}
        title={entry.name}
        query={view.query}
        detail={entry.detail}
        hidden={entry.hidden}
        id={repeated.has(entry.key) ? entry.id : undefined}
      />
    ),
    choose: () => {
      const here: ReturnPlace = { address, label: nameAt(address) };
      go(entry.to, opened(memory.current, here, entry.to.pathname + entry.to.search));
    },
  });

  const place = searching ? null : wayBack(memory.current, address);
  const rows = place ? [backRow(place)] : matches.map(entryRow);
  const emptyText = searching ? `Nothing named “${view.query.trim()}”.` : "Type part of a name.";
  // What is still loading matters once there is something to find.
  const pending = searching ? loading : [];
  const notices = [
    // The list shows its empty text only without notices.
    ...(rows.length === 0 && pending.length === 0 && failures.length > 0 ? [emptyText] : []),
    ...pending,
    ...failures,
  ];

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title="Quick open"
      hideHeader
      className={styles.dialog}
      initialFocusRef={inputRef}
      returnFocusRef={returnFocusRef}
      keepScrollOnReturn
    >
      <PickerBrowser
        inputRef={inputRef}
        label="Quick open"
        placeholder="Open a creature, spell, item, encounter or note…"
        view={view}
        onViewChange={change => setView(current => ({ ...current, ...change }))}
        rows={rows}
        listLabel="Matches"
        scopeLabel="Quick open"
        notices={notices}
        emptyText={emptyText}
        hints={HINTS}
      />
    </Dialog>
  );
}
