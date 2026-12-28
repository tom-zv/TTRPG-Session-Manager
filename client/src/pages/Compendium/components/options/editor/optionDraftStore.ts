import { useSyncExternalStore } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { isWorthKeeping } from "../../sheetEditor/DraftSlot.js";
import { createEditorBuffer, type EditorBuffer } from "../../sheetEditor/SheetEditContext.js";
import { createSheetDraftState, type SheetDraftState } from "../../sheetEditor/sheetDraft.js";
import { blankOptionDraft, inputToDraft, optionModes, type OptionDraft, type OptionModes } from "./model/optionDraft.js";
import type { LinkedOption } from "./OptionEditContext.js";

export type OptionDraftState = SheetDraftState<OptionDraft, OptionModes>;
export type OptionEditTarget = number | "new";
export type OptionSaveProgress = {
  pending: boolean;
  error: string | null;
  /** Only an explicit save can replace the revision named by the warning. */
  warnedRevision?: number;
  /** A server refusal, shown while the draft is the one it refused. */
  rejected?: { issues: WriteIssue[]; state: OptionDraftState };
};

/**
 * The one option draft kept in this tab. Other browsers keep theirs in component state, but the
 * Options section unmounts on every tab switch, so this one lives beside it.
 */
export type OptionDraftSlot = {
  serial: number;
  /** The account that started it; another sign-in drops it. */
  owner: string;
  /** The campaign it was started in; elsewhere it waits until the GM returns. */
  campaignId: number | null;
  campaignName: string;
  target: OptionEditTarget;
  /** The stored option under the draft; null for a new one. */
  record: PcCatalogOptionDetail | null;
  state: OptionDraftState;
  save: OptionSaveProgress;
  buffer: EditorBuffer;
  /** A new option's campaigns and first visibility. */
  placement: CompendiumPlacement;
  links: Record<number, LinkedOption>;
};

let slot: OptionDraftSlot | null = null;
let serial = 0;
const listeners = new Set<() => void>();

export const optionSlotName = ({ state, target, record }: OptionDraftSlot): string =>
  state.draft.name || (target === "new" ? "a new option" : record?.name ?? "an option");

export const isWorthKeepingOption = (current: OptionDraftSlot): boolean => isWorthKeeping(current)
  || (current.target === "new" && JSON.stringify(current.placement) !== JSON.stringify(defaultPlacement(current.campaignId)));

const warn = (event: BeforeUnloadEvent) => {
  if (slot && isWorthKeepingOption(slot)) event.preventDefault();
};

function setSlot(next: OptionDraftSlot | null) {
  if (next === slot) return;
  slot = next;
  // Listens only while there is a draft: an unload listener can keep a page out of the back/forward cache.
  if (slot) window.addEventListener("beforeunload", warn);
  else window.removeEventListener("beforeunload", warn);
  listeners.forEach(listener => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const currentOptionSlot = (): OptionDraftSlot | null => slot;
export const useOptionSlot = (): OptionDraftSlot | null => useSyncExternalStore(subscribe, currentOptionSlot);
export const dropOptionSlot = (): void => setSlot(null);
/** Changes the draft with this serial; a late answer for an earlier draft changes nothing. */
export const updateOptionSlot = (of: number, change: (current: OptionDraftSlot) => Partial<OptionDraftSlot>): void => {
  if (slot?.serial === of) setSlot({ ...slot, ...change(slot) });
};

type SlotStart = Pick<OptionDraftSlot, "owner" | "campaignId" | "campaignName" | "target" | "record">;
/** Starts a draft: a blank option, or the stored one's authoring copy, which an edit replaces whole. */
export function startOptionSlot(start: SlotStart): void {
  const { record, campaignId } = start;
  const draft = record?.authoring ? inputToDraft(record.authoring) : blankOptionDraft();
  const linked = [
    ...record?.references.map(({ option }) => option) ?? [],
    ...record?.choices.flatMap(choice => "options" in choice ? choice.options : []) ?? [],
    ...record?.parent ? [record.parent] : [],
  ];
  serial += 1;
  setSlot({
    ...start,
    serial,
    state: createSheetDraftState({ draft, modes: optionModes(draft) }),
    save: { pending: false, error: null },
    buffer: createEditorBuffer(),
    placement: defaultPlacement(campaignId),
    links: Object.fromEntries(linked.map(({ id, name, kind }) => [id, { name, kind, campaignOnly: false }])),
  });
}
