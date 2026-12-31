import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from "react";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import type { EffectWrite } from "../../api/effectApi.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useEffectWrite } from "../../api/query/useEffectQueries.js";
import type { LeaveGuard } from "../../hooks/useCompendiumUrl.js";
import { NARROW_BROWSER_QUERY } from "../browser/BrowserLayout.js";
import type { SelectVia } from "../browser/BrowserList.js";
import { changedFields, type EffectDraft } from "./effectDraft.js";
import { EffectBrowser } from "./EffectBrowser.js";

/** What waits for the answer about unsaved changes. `outside`: asked by a leave from outside the browser. */
type Leaving = { onLeave: () => void; onStay?: () => void; outside?: boolean };

/** The effect being edited and its save. */
export type EffectSession = {
  draft?: EffectDraft;
  dirty: boolean;
  saving: boolean;
  /** Why the last save failed. */
  error: Error | null;
  /** Starts an edit, or ends it when called with nothing. */
  edit: (draft?: EffectDraft) => void;
  update: (draft: EffectDraft) => void;
  save: (command: Extract<EffectWrite, { action: "create" | "edit" }>, onCreated?: () => void) => void;
  /** Asks about the unsaved changes. A newer leave declines the one that waits, and so does the start of a save (nothing). */
  ask: (next?: Leaving) => void;
  /** The control last used in the editor. */
  focusRef: RefObject<HTMLElement | null>;
  /** The rules the editor shows: a variant's key, or "" for the base. */
  shown: [key: string, show: (key: string) => void];
};

type Props = {
  viewer: ItemViewer;
  /** Effects is the Compendium's section, also while another page is shown. */
  isSection: boolean;
  /** The Compendium is the page shown. */
  isActive: boolean;
  selectedId: number | null;
  onSelect: (id: number | null, via?: SelectVia) => void;
  /** Asks before a section tab, a link, Back or a campaign switch drops the effect being edited. */
  leaveGuard: RefObject<LeaveGuard | null>;
  /** Whether that needs `leaveGuard` (unsaved changes or a save in flight). False once unmounted. Stable. */
  onGuardedChange: (guarded: boolean) => void;
};

/**
 * Holds the effect being edited while another page is shown, when the browser is unmounted. Another
 * section or effect ends the edit. Key it by account, role and campaign, so none of them gets another's.
 */
export function EffectsSection({ viewer, isSection, isActive, selectedId, onSelect, leaveGuard, onGuardedChange }: Props) {
  const isShown = isSection && isActive;
  const isNarrow = useMediaQuery(NARROW_BROWSER_QUERY);
  // With the selection it was opened on.
  const [opened, setOpened] = useState<{ draft: EffectDraft; selectedId: number | null }>();
  const [leaving, setLeaving] = useState<Leaving>();
  const shown = useState("");
  const [, setShownKey] = shown;
  const focusRef = useRef<HTMLElement>(null);
  const write = useEffectWrite(viewer);
  const saving = write.isPending;

  const draft = opened?.draft;
  const dirty = !!draft && Object.keys(changedFields(draft.original?.preset ?? { name: "" }, draft.preset)).length > 0;
  const guarded = !!draft && (dirty || saving);
  const update = (next?: EffectDraft) => {
    setOpened(next && { draft: next, selectedId });
    if (!next) setShownKey("");
  };
  // Left for another section or effect: unchanged, since a changed one asks first and is discarded.
  if (opened && (!isSection || opened.selectedId !== selectedId)) update();
  // Leaving the page takes a question asked on it along.
  const [wasActive, setWasActive] = useState(isActive);
  if (wasActive !== isActive) setWasActive(isActive);
  if (leaving && wasActive && !isActive) setLeaving(undefined);

  const edit = (next?: EffectDraft) => {
    write.reset();
    update(next);
  };
  const ask = (next?: Leaving) => {
    setLeaving(next);
    leaving?.onStay?.();
  };
  useImperativeHandle(leaveGuard, (): LeaveGuard => (onLeave, onStay) => {
    if (!guarded) return onLeave();
    // Beside the editor the save is seen to run. From another page it could only seem that nothing happens.
    if (saving && isShown) return onStay?.();
    const next: Leaving = { onLeave, onStay, outside: true };
    ask(next);
    return () => {
      // The next leave can ask before this one is off the screen, and must not decline it then.
      next.onStay = undefined;
      setLeaving(current => current === next ? undefined : current);
    };
  });
  // Saved under the question, which then asks about nothing. An address still waits for its answer (only
  // those have `onStay`), and is withdrawn when another is followed. A control is there to be used again.
  useEffect(() => {
    if (!leaving?.outside || guarded) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- answers the leave that waited
    setLeaving(undefined);
    if (leaving.onStay) leaving.onLeave();
  }, [leaving, guarded]);
  useEffect(() => {
    onGuardedChange(guarded);
    return () => onGuardedChange(false);
  }, [guarded, onGuardedChange]);

  // Held here with the draft, so a save answered after its page was left still ends the edit.
  const save: EffectSession["save"] = (command, onCreated) => write.mutate(command, {
    onSuccess: result => {
      update();
      if (command.action === "create") {
        onCreated?.();
        onSelect(result?.id ?? null);
      } else if (!result) onSelect(null);
    },
  });

  return <>
    {isShown && <EffectBrowser viewer={viewer} selectedId={selectedId} onSelect={onSelect}
      session={{ draft, dirty, saving, error: write.error, edit, update, save, ask, focusRef, shown }} />}
    {/* On a narrow screen the editor is in a dialog. Mounted again after it, the question stays on top. */}
    <ConfirmDialog key={`${isNarrow}:${isShown}`} isOpen={!!leaving} title="Discard changes?" message="Your unsaved effect changes will be lost."
      confirmLabel="Discard changes" danger
      historyButtons={leaving?.outside ? "hold" : undefined} returnFocusRef={leaving?.outside ? focusRef : undefined}
      onConfirm={() => {
        setLeaving(undefined);
        edit();
        leaving?.onLeave();
      }}
      onCancel={() => ask()} />
  </>;
}
