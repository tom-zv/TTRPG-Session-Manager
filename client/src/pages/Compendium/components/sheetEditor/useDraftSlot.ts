import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { EditLocation } from "../../hooks/useCompendiumUrl.js";
import { isWorthKeeping, useUnloadWarning } from "./DraftSlot.js";
import { createEditorBuffer, type EditorBuffer } from "./SheetEditContext.js";

/** The fields every slot has; the hook fills them in when it creates one. */
export type DraftSlotBase = {
  /** Remounts the editor per draft, and names the slot a save or an edit belongs to. */
  serial: number;
  /** The campaign it was started in; elsewhere it stays parked until the GM returns. */
  campaignId: number | null;
  campaignName: string;
  edit: EditLocation;
  /** The account that started it, when the browser outlives a sign-in; another account drops it. */
  owner: string;
  save: { pending: boolean; error: string | null };
  /** The editor left open when the reader unmounted, with its input; mutated by the editor. */
  buffer: EditorBuffer;
  /** Where a created record lives; this campaign only and hidden unless the GM changes it. */
  placement: CompendiumPlacement;
};

/** A browser's slot: the base fields, its draft state and save progress, and its own record fields. */
export type DraftSlot<State extends { dirty: boolean }, Save extends DraftSlotBase["save"]> =
  Omit<DraftSlotBase, "save"> & { state: State; save: Save };

type AnySlot = DraftSlot<{ dirty: boolean }, DraftSlotBase["save"]>;

const sameEdit = (left: EditLocation, right: EditLocation) =>
  left.target === right.target && (left.target !== "new" || left.from === right.from);

/** Kept aside when edit mode ends: see `isWorthKeeping`, and a new record whose placement changed. */
const isWorthKeepingSlot = (slot: AnySlot) => isWorthKeeping(slot)
  || (slot.edit.target === "new" && JSON.stringify(slot.placement) !== JSON.stringify(defaultPlacement(slot.campaignId)));

type DraftSlotOptions<Slot extends AnySlot> = {
  /** The edit location the URL shows, or null outside edit mode. */
  editing: EditLocation | null;
  campaignId: number | null;
  /** How a parked draft names its campaign. */
  campaignName: string;
  /** The signed-in account, for a browser that is not remounted per account. */
  owner?: string;
  /** Leave edit mode, selecting the saved record, keeping the selection (undefined) or clearing it (null). */
  onEditEnd: (selected?: number | null) => void;
  /**
   * The slot for `editing`, built on `base`, once its record has loaded; null while it loads. Called
   * during render, only while there is no slot.
   */
  create: (editing: EditLocation, base: DraftSlotBase) => Slot | null;
};

export type DraftSlotApi<Slot extends AnySlot> = {
  /** The slot, shown or not. */
  slot: Slot | null;
  /** The slot of the edit location the URL shows, in its own campaign and account, or null. */
  shown: Slot | null;
  /** A slot kept aside while another record or campaign is shown: the unsaved bar offers it. */
  kept: Slot | null;
  /** `kept`, when it belongs to another campaign. */
  parked: Slot | null;
  updateDraft: (serial: number, state: Slot["state"]) => void;
  updateSave: (serial: number, save: Slot["save"]) => void;
  updatePlacement: (serial: number, placement: CompendiumPlacement) => void;
  /**
   * Ends the save of slot `serial`, saved as `savedId`. A save that lands after the slot was
   * replaced or the browser unmounted changes nothing. Otherwise the slot is dropped, `onEnd` runs
   * with it and whether the save selects the record, and edit mode ends if its edit is still open:
   * on the saved record in the campaign it was started in, keeping the selection elsewhere.
   */
  finishSave: (serial: number, savedId: number, onEnd: (origin: Slot, selects: boolean) => void) => void;
  /** The unsaved bar's Discard: drops the slot, and leaves the edit a parked slot kept from opening. */
  discard: () => void;
  /** Drops the slot and leaves edit mode. */
  endEdit: (selected?: number | null) => void;
  /** Drops the slot, without leaving edit mode. */
  drop: () => void;
};

/**
 * The one draft a record browser keeps. It is created during render from the URL's edit location
 * once its record has loaded, survives moving to another record (the unsaved bar offers it back) and
 * the reader remounting, and is dropped when edit mode ends unless it is worth keeping. A draft from
 * another campaign stays parked under its campaign's name.
 */
export function useDraftSlot<Slot extends AnySlot>(
  { editing, campaignId, campaignName, owner = "", onEditEnd, create }: DraftSlotOptions<Slot>
): DraftSlotApi<Slot> {
  const [slot, setSlot] = useState<Slot | null>(null);
  const [serial, setSerial] = useState(0);
  const parked = slot !== null && slot.campaignId !== campaignId;
  const shown = slot !== null && slot.owner === owner && !parked && editing !== null && sameEdit(slot.edit, editing);
  if (slot && slot.owner !== owner) {
    // A draft belongs to the account that started it.
    setSlot(null);
  } else if (!shown) {
    if (slot && !parked && !isWorthKeepingSlot(slot)) {
      setSlot(null);
    } else if (!slot && editing) {
      const created = create(editing, {
        serial,
        campaignId,
        campaignName,
        edit: editing,
        owner,
        save: { pending: false, error: null },
        buffer: createEditorBuffer(),
        placement: defaultPlacement(campaignId),
      });
      if (created) {
        setSerial(serial + 1);
        setSlot(created);
      }
    }
  }

  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const campaignRef = useRef(campaignId);
  useLayoutEffect(() => { campaignRef.current = campaignId; }, [campaignId]);
  const slotRef = useRef(slot);
  useEffect(() => {
    slotRef.current = slot;
  }, [slot]);
  const editingRef = useRef(editing);
  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);
  useUnloadWarning(slot !== null, () => slotRef.current !== null && isWorthKeepingSlot(slotRef.current));

  const updateDraft = useCallback((serial: number, state: Slot["state"]) =>
    setSlot(current => current?.serial === serial ? { ...current, state } : current), []);
  const updateSave = useCallback((serial: number, save: Slot["save"]) =>
    setSlot(current => current?.serial === serial ? { ...current, save } : current), []);
  const updatePlacement = useCallback((serial: number, placement: CompendiumPlacement) =>
    setSlot(current => current?.serial === serial ? { ...current, placement } : current), []);
  const finishSave = useCallback((serial: number, savedId: number, onEnd: (origin: Slot, selects: boolean) => void) => {
    const origin = slotRef.current;
    // A save that lands after the draft is gone (unmounted, or another account signed in) changes nothing here.
    if (!mounted.current || !origin || origin.serial !== serial) return;
    setSlot(current => current?.serial === serial ? null : current);
    const stillOpen = editingRef.current !== null && sameEdit(origin.edit, editingRef.current);
    const inOrigin = campaignRef.current === origin.campaignId;
    onEnd(origin, stillOpen && inOrigin);
    // After a create the URL names the new record, in place of ?…=new; not after a campaign switch.
    if (stillOpen) onEditEnd(inOrigin ? savedId : undefined);
  }, [onEditEnd]);

  const kept = slot && !shown && slot.owner === owner && (parked || isWorthKeepingSlot(slot)) ? slot : null;
  return {
    slot,
    shown: shown ? slot : null,
    kept,
    parked: kept && parked ? kept : null,
    updateDraft,
    updateSave,
    updatePlacement,
    finishSave,
    discard: () => {
      setSlot(null);
      if (kept && parked && editing && sameEdit(kept.edit, editing)) onEditEnd();
    },
    endEdit: selected => {
      setSlot(null);
      onEditEnd(selected);
    },
    drop: () => setSlot(null),
  };
}
