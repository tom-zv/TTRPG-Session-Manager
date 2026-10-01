import React, { forwardRef, useCallback, useMemo, useState } from "react";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { validateItemInput, type Item, type ItemDetails, type ItemInput } from "shared/domain/dnd5e/item.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { WriteValidationError } from "src/api/writeFailure.js";
import { itemVocabulary } from "../../../api/query/libraryVocabulary.js";
import { useEditorLibrary } from "../../../api/query/useLibrary.js";
import type { ItemMutationScope } from "../../../api/query/itemCache.js";
import { useCreateItem, useUpdateItem } from "../../../api/query/useItemQueries.js";
import { SheetEditContext, type EditorBuffer } from "../../sheetEditor/SheetEditContext.js";
import { SheetEditorToolbar } from "../../sheetEditor/SheetEditorToolbar.js";
import {
  createSheetDraftReducer,
  createSheetDraftState,
  type SheetDraftState,
} from "../../sheetEditor/sheetDraft.js";
import { useRecordEditor, type IssueFocusTools, type RecordRejection } from "../../sheetEditor/useRecordEditor.js";
import { ItemCard } from "../ItemCard.js";
import type { ItemEditApi } from "./ItemEditContext.js";
import { draftToInput, goldToCopper, type ItemDraft } from "./model/itemDraft.js";
import { statByKey, type ItemModes } from "./model/fields.js";
import { itemFieldRegion, placeIssues } from "./model/issueTargets.js";

export type ItemDraftState = SheetDraftState<ItemDraft, ItemModes>;

const NO_MODES: ItemModes = {};
const itemDraftReducer = createSheetDraftReducer<ItemDraft, ItemModes>();

export const createItemDraftState = (draft: ItemDraft): ItemDraftState => createSheetDraftState({ draft, modes: NO_MODES });

export type ItemSaveProgress = {
  pending: boolean;
  error: string | null;
  rejected?: RecordRejection<ItemDraftState, WriteIssue>;
};

export type ItemEditorHandle = {
  /** Commits and closes the open editor; false keeps an invalid one open. */
  settle: () => boolean;
};

type ItemEditorProps = {
  /** The stored item under the draft, or a homebrew shell (id 0) for a new one. */
  record: Item;
  /** The draft, owned by the browser's draft slot so it outlives this editor. */
  state: ItemDraftState;
  onChange: (state: ItemDraftState) => void;
  saveProgress: ItemSaveProgress;
  onSaveProgress: (progress: ItemSaveProgress) => void;
  /** The open editor and live text, owned by the draft slot so a remount restores them. */
  buffer: EditorBuffer;
  /** The stored charges; unchanged text keeps them exactly (a formula stays text). */
  originalCharges: ItemDetails["charges"];
  mutationScope: ItemMutationScope;
  /** A new item's ownership and first visibility; by default the campaign's own and hidden. */
  placement?: CompendiumPlacement;
  /** A new item drafted from this one ("Duplicate as homebrew"): the save records it as the original. */
  derivedFromId?: number;
  /** The item's actions outside the draft (Give, Hide from players), beside the toolbar. */
  actions?: React.ReactNode;
  /** Shown under the header, e.g. a failed visibility change. */
  notice?: React.ReactNode;
  /** Follow a family, base or member link. */
  onSelect: (id: number) => void;
  /** Leave edit mode without saving (after a confirm when there are changes). */
  onCancel: () => void;
  onSaved: (item: Item, renamed?: RenameResult) => void;
};

const finite = (value: number | undefined) => (value === undefined || Number.isNaN(value) ? undefined : value);

/** What the sheet renders while editing: the stored item under the draft's values. */
const toSheetItem = (record: Item, draft: ItemDraft): Item => {
  const input = draftToInput(draft);
  const { details } = input;
  return {
    ...record,
    name: draft.name,
    source: draft.source,
    page: finite(input.page),
    category: input.category,
    rarity: draft.rarity,
    requiresAttunement: draft.requiresAttunement,
    attunementNote: input.attunementNote,
    valueCp: finite(goldToCopper(draft.valueGp)),
    weightLb: finite(input.weightLb),
    aliases: draft.aliases,
    base: draft.base ?? undefined,
    details: { ...details, armorClass: finite(details.armorClass), strength: finite(details.strength) },
  };
};

type CheckedDraft = { ok: true; value: ItemInput } | { ok: false; issues: WriteIssue[] };

/**
 * Edit mode for an item's Compendium sheet: the toolbar (changes, issues, Undo and Redo, Cancel,
 * Save) and the save rules, which are the old form's: the shared `validateItemInput` checks the
 * full snapshot first; an item is PUT whole, a new one is POSTed as homebrew (a duplicate draft to its
 * original's duplicate endpoint). A generated specific's base is never sent. The item caches update
 * through the item mutations.
 */
export const ItemEditor = forwardRef<ItemEditorHandle, ItemEditorProps>(function ItemEditor(
  {
    record, state, onChange, saveProgress, onSaveProgress, buffer, originalCharges, mutationScope, placement, derivedFromId, actions, notice,
    onSelect, onCancel, onSaved,
  },
  ref,
) {
  // Rendering follows the shared vocabulary, which the field specs and validation read.
  useEditorLibrary();
  const create = useCreateItem();
  const update = useUpdateItem();
  const isNew = record.id === 0;
  const createPlacement = placement ?? defaultPlacement(mutationScope.viewer.campaignId);

  const [addedStats, setAddedStats] = useState<readonly string[]>([]);
  const showStat = useCallback((key: string) => setAddedStats(current => (current.includes(key) ? current : [...current, key])), []);
  const hideStat = useCallback((key: string) => setAddedStats(current => current.filter(entry => entry !== key)), []);

  const validateDraft = useCallback((draft: ItemDraft): CheckedDraft => {
    const result = validateItemInput(draftToInput(draft, originalCharges), itemVocabulary());
    return result.ok ? { ok: true, value: result.value } : { ok: false, issues: result.issues };
  }, [originalCharges]);
  const validate = useCallback((current: ItemDraftState) => validateDraft(current.draft), [validateDraft]);
  /**
   * An issue's jump: a live control takes focus where one draws the field (always the description,
   * and on a live sheet every field, or its line's add control when it is absent); otherwise the
   * target's editor opens. A stat whose line is gone comes back first.
   */
  const focusIssue = useCallback((
    targetId: string,
    exactId: string,
    { draft, presentation, focusLive, requestLiveFocus, jumpToEditor }: IssueFocusTools<ItemDraft>,
  ) => {
    const stat = statByKey(itemFieldRegion(targetId));
    if (stat && !stat.present(draft)) showStat(stat.key);
    if (focusLive(exactId)) return;
    if (presentation === "live" && stat) {
      requestLiveFocus(exactId);
      return;
    }
    jumpToEditor(targetId, exactId);
  }, [showStat]);

  const {
    latestRef, saving, setSavingLocally, settle, applyLiveText, edit, showClientIssues, clearClientIssues, rejectSave, toolbar, onKeyDown,
  } = useRecordEditor<ItemDraft, ItemModes, ItemDraftState, WriteIssue>({
    state, onChange, saveProgress, buffer, ref, viewer: mutationScope.viewer, isNew,
    reduce: itemDraftReducer,
    validate,
    placeIssues,
    focusIssue,
    // A control drawn the same in both presentations (a spell chip, the description) takes focus.
    rejectionFocusId: first => first.targetId,
    savingMessage: "The item is being saved.",
    discardName: draft => draft.name.trim() || (isNew ? "the new item" : record.name),
    onCancel,
  });
  const api = useMemo<ItemEditApi>(
    () => ({ ...edit, record, addedStats, showStat, hideStat }),
    [edit, record, addedStats, showStat, hideStat],
  );
  const sheetItem = useMemo(() => toSheetItem(record, state.draft), [record, state.draft]);

  const save = async () => {
    if (saving || !settle()) return;
    if (applyLiveText() > 0) return;
    const current = latestRef.current;
    if (!current.dirty && !isNew) return;
    const checked = validateDraft(current.draft);
    if (!checked.ok) {
      showClientIssues(checked.issues, current.draft);
      return;
    }
    clearClientIssues();
    onSaveProgress({ pending: true, error: null });
    setSavingLocally(true);
    try {
      if (isNew) {
        onSaved(await create.mutateAsync({ input: checked.value, placement: createPlacement, scope: mutationScope, derivedFromId }));
      } else {
        const { item, renamed } = await update.mutateAsync({ id: record.id, input: checked.value, scope: mutationScope });
        onSaved(item, renamed);
      }
    } catch (error) {
      if (error instanceof WriteValidationError) {
        const { state: rejected } = rejectSave(error.issues);
        onSaveProgress({ pending: false, error: error.message, rejected: { issues: error.issues, state: rejected } });
      } else {
        onSaveProgress({ pending: false, error: (error as Error).message });
      }
    } finally {
      setSavingLocally(false);
    }
  };

  return (
    <SheetEditContext value={api}>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div onKeyDown={onKeyDown}>
        <ItemCard
          item={sheetItem}
          viewer={mutationScope.viewer}
          onSelect={onSelect}
          notice={notice}
          renderEditHeading={title => (
            <SheetEditorToolbar {...toolbar} title={title} heading={isNew ? "New item" : "Editing"} onSave={() => void save()}>
              {actions}
            </SheetEditorToolbar>
          )}
        />
      </div>
    </SheetEditContext>
  );
});
