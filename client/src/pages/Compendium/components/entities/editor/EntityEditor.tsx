import React, { forwardRef, useMemo } from "react";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PrintedDetails, PrintedStat } from "shared/domain/encounters/dnd5e/printedDetails.js";
import {
  ENTITY_LIMITS,
  validateDnD5eEntityWrite,
  type CreateEntityRequest,
  type EntityWriteIssue,
  type UpdateEntityRequest,
} from "shared/domain/encounters/dnd5e/entityValidation.js";
import {
  useCreateDnD5eEntity,
  usePatchDnD5eEntitySettings,
  useUpdateDnD5eEntity,
} from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { WriteValidationError } from "src/api/writeFailure.js";
import { entityVocabulary } from "../../../api/query/libraryVocabulary.js";
import { useEditorLibrary } from "../../../api/query/useLibrary.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { SheetEditContext, type EditorBuffer } from "../../sheetEditor/SheetEditContext.js";
import { SheetEditorToolbar } from "../../sheetEditor/SheetEditorToolbar.js";
import { useRecordEditor, type IssueFocusTools, type RecordRejection } from "../../sheetEditor/useRecordEditor.js";
import { sameValue } from "../../sheetEditor/sheetDraft.js";
import { EntitySheet } from "../EntitySheet.js";
import { MAX_PASSIVE_PERCEPTION } from "./editors/fieldLimits.js";
import {
  acceptedSnapshot,
  entityDraftReducer,
  getEntityDraftWrite,
  type EntityDraftAction,
  type EntityDraftState,
} from "./hooks/useEntityDraft.js";
import type { EntityDraft } from "./model/defaults.js";
import { getAutoPassivePerception, type EntityDraftModes } from "./model/inference.js";
import { isSharedFieldId, isSpellListId, placeIssues } from "./model/issueTargets.js";
import { changedSettings } from "./model/settingsPatch.js";

type EntityEditorProps = {
  /** What the sheet renders under the draft: the loaded template, or a homebrew shell for a new one. */
  entity: DnD5eEntityDetails;
  /** The draft, owned by the browser's draft slot so it outlives this editor. */
  state: EntityDraftState;
  onChange: (state: EntityDraftState) => void;
  /** Save work owned by the browser's draft slot, so remounting cannot start another save. */
  saveProgress: EntitySaveProgress;
  onSaveProgress: (progress: EntitySaveProgress) => void;
  /** The open editor and its input, owned by the draft slot so a remount reopens them. */
  buffer: EditorBuffer;
  children?: React.ReactNode;
  /** The signed-in GM and the campaign the save is made in; also the item picker in entry cards. */
  viewer: ItemViewer;
  /** Where a created entity lives (a new one, a duplicate or a copy of an imported one). */
  placement?: CompendiumPlacement;
  /** A new template drafted from this non-PC one ("Duplicate"): the save records it as the original. */
  derivedFromId?: number;
  /** Under the sheet's header: a created entity's campaign fields, or a visibility error. */
  notice?: React.ReactNode;
  /** The stored entity's actions beside the toolbar (visibility, campaigns); they act at once. */
  actions?: React.ReactNode;
  /** Leave edit mode without saving; the draft is discarded (after a confirm when it has changes). */
  onCancel: () => void;
  /** The template as saved: the edited one, a new copy, or a created entity. */
  onSaved: (entity: DnD5eEntityDetails, renamed?: RenameResult) => void;
};

export type EntityEditorHandle = {
  /** Commits and closes the open field, card or popover; false keeps an invalid editor open. */
  settle: () => boolean;
};

type AcknowledgedStatWrite = {
  id: number;
  entity: DnD5eEntityDetails;
  renamed?: RenameResult;
};

/**
 * A server 400 with field issues, kept with the slot so the editor mounted when it arrives (not
 * necessarily the one that sent the save) lists them. They apply while the draft is still `state`.
 */
type ServerRejection = RecordRejection<EntityDraftState, EntityWriteIssue>;

export type EntitySaveProgress = {
  pending: boolean;
  error: string | null;
  /** A PUT whose stat-block response succeeded while its settings PATCH still needs work. */
  acknowledged?: AcknowledgedStatWrite;
  rejected?: ServerRejection;
};

/**
 * What the sheet renders while editing: the loaded entity under the draft's fields. A cleared
 * field (null in the draft, and in the PUT) reads as absent, not as the loaded value.
 */
const toSheetEntity = (entity: DnD5eEntityDetails, draft: EntityDraft): DnD5eEntityDetails => ({
  ...entity,
  ...Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value ?? undefined])),
});

/**
 * An automatic save DC or spell attack that a commit moved outside the stored range (a score or
 * CR change), or undefined.
 */
const autoSpellcastingProblem = (current: EntityDraftState, next: EntityDraftState): string | undefined => {
  const [minByte, maxByte] = ENTITY_LIMITS.tinyInt;
  const blocks = next.draft.spellcasting ?? [];
  for (const [index, block] of blocks.entries()) {
    const modes = next.modes.spellcasting[index];
    if (!modes || block === current.draft.spellcasting?.[index]) continue;
    const name = block.name.trim() || "spellcasting";
    if (modes.saveDc === "auto" && block.saveDc !== undefined && (block.saveDc < 0 || block.saveDc > maxByte)) {
      return `The automatic save DC of ${name} would be ${block.saveDc}; it must be from 0 to ${maxByte}. Type a save DC instead.`;
    }
    if (modes.spellAttackBonus === "auto" && block.spellAttackBonus !== undefined && (block.spellAttackBonus < minByte || block.spellAttackBonus > maxByte)) {
      return `The automatic spell attack of ${name} would be ${block.spellAttackBonus}; it must be from ${minByte} to +${maxByte}. Type a spell attack instead.`;
    }
  }
  return undefined;
};

/** A create carries no SQL NULLs. A legacy NULL speed is an intentionally empty speed map. */
const createInput = (draft: EntityDraft): Record<string, unknown> => ({
  ...Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== null)),
  ...(draft.speeds == null ? { speeds: {} } : {}),
});

/**
 * The draft's next state, or why a commit is refused: an automatic value it would move outside
 * what can be stored.
 */
const reduceEntityDraft = (current: EntityDraftState, action: EntityDraftAction): EntityDraftState | string => {
  const next = entityDraftReducer(current, action);
  if (action.type === "commit") {
    const problem = autoSpellcastingProblem(current, next);
    if (problem) return problem;
  }
  if (action.type === "commit" && next.modes.passivePerception === "auto") {
    const passive = getAutoPassivePerception(next.draft, next.modes);
    const changed = current.modes.passivePerception !== "auto" || passive !== getAutoPassivePerception(current.draft, current.modes);
    if (changed && (passive < 0 || passive > MAX_PASSIVE_PERCEPTION)) {
      return `Automatic Passive Perception must be from 0 to ${MAX_PASSIVE_PERCEPTION}. Change the modifier or use a manual value in Senses.`;
    }
  }
  return next;
};

/**
 * An issue's jump in the current presentation: on a live sheet the field itself takes focus (its
 * line's add control or first field when it is absent); otherwise, and for spell list labels and
 * pickers, the editor opens. An entry's text, a spellcasting paragraph and a spell are the same
 * control in both presentations.
 */
const focusIssue = (targetId: string, exactId: string, { presentation, focusLive, jumpToEditor }: IssueFocusTools<EntityDraft>) => {
  const focused = isSpellListId(targetId)
    ? false
    : presentation === "live" ? focusLive(exactId) : isSharedFieldId(targetId) && focusLive(targetId, true);
  if (focused) return;
  jumpToEditor(targetId, exactId);
};

type CheckedDraft =
  | { ok: false; issues: EntityWriteIssue[] }
  | { ok: true; create: true; value: CreateEntityRequest }
  /** `value` is null when the draft changed nothing a PUT carries. */
  | { ok: true; create: false; id: number; value: UpdateEntityRequest | null };

/**
 * The fields this draft changed from the copy it started from: the PUT body. A field left out stays as
 * stored, so what was saved elsewhere while the draft was open is not undone. Settings go by their own
 * PATCH. Printed lines are not among them, see `restoredLines`.
 */
const changedFields = (state: EntityDraftState): Partial<EntityDraft> => {
  const base: Record<string, unknown> = getEntityDraftWrite(state.base);
  const draft = getEntityDraftWrite(state);
  const changed: Partial<EntityDraft> = Object.fromEntries(Object.entries(draft).filter(([key, value]) =>
    key !== "settings" && key !== "printedDetails" && value !== undefined && !sameValue(value, base[key])));
  if (draft.role === "pc" && state.base.draft.role === "pc") {
    // A character's typed passive Perception goes out when it or the mode changed, null when a typed one became automatic. An
    // automatic one stays out: the sheet follows the scores and skills itself, and a player may have typed one meanwhile.
    const automatic = state.modes.passivePerception === "auto";
    if (state.modes.passivePerception !== state.base.modes.passivePerception) changed.passivePerception = automatic ? null : draft.passivePerception;
    else if (automatic) delete changed.passivePerception;
  }
  return changed;
};

/**
 * Printed lines have no editor, and the server drops those an edit makes stale, so a save leaves them out. After an
 * accepted PUT, Undo can bring back a line that PUT dropped: it goes out again, over the lines the server answered
 * (`accepted`). Leaving the player character role restores them all, as that role dropped them. Undefined: nothing to send.
 */
const restoredLines = (state: EntityDraftState, accepted: PrintedDetails | null | undefined): PrintedDetails | undefined => {
  const { role, printedDetails } = getEntityDraftWrite(state);
  const leftPc = state.base.draft.role === "pc" && role !== "pc";
  const restored = Object.entries(printedDetails ?? {})
    .filter(([stat, line]) => leftPc || line !== state.base.draft.printedDetails?.[stat as PrintedStat]);
  return restored.length > 0 ? { ...accepted, ...Object.fromEntries(restored) } : undefined;
};

const withoutSettings = (draft: EntityDraft): Partial<EntityDraft> => {
  const data: Partial<EntityDraft> = { ...draft };
  delete data.settings;
  return data;
};

/** The request Save would send. The whole draft is checked by the shared validator, and the changed fields go out. */
const validateDraft = (state: EntityDraftState, accepted?: PrintedDetails | null): CheckedDraft => {
  if (state.target === "new") {
    const result = validateDnD5eEntityWrite(createInput(getEntityDraftWrite(state)), "create", entityVocabulary());
    return result.ok ? { ok: true, create: true, value: result.value } : result;
  }
  const result = validateDnD5eEntityWrite(withoutSettings(getEntityDraftWrite(state)), "update", entityVocabulary());
  if (!result.ok) return result;
  const checked: Record<string, unknown> = result.value;
  const changed = Object.entries(changedFields(state)).map(([key, value]) => [key, value === null ? null : checked[key]]);
  const printedDetails = restoredLines(state, accepted);
  if (printedDetails) changed.push(["printedDetails", printedDetails]);
  const value: UpdateEntityRequest | null = changed.length > 0 ? Object.fromEntries(changed) : null;
  return { ok: true, create: false, id: state.target, value };
};

/**
 * Edit mode for the Compendium sheet: the toolbar (changes, issues, Undo and Redo, Cancel, Save),
 * and the save rules. An imported entity is edited in place (it becomes "Edited"; Reset restores it). Save validates the whole
 * draft first; an existing template is PUT with the fields the draft changed, followed by a PATCH of only the
 * settings that changed. A new entity is POSTed with its settings.
 */
export const EntityEditor = forwardRef<EntityEditorHandle, EntityEditorProps>(function EntityEditor(
  { entity, state, onChange, saveProgress, onSaveProgress, buffer, children, viewer, placement, derivedFromId, notice, actions, onCancel, onSaved },
  ref,
) {
  useEditorLibrary();
  const create = useCreateDnD5eEntity();
  const update = useUpdateDnD5eEntity();
  const patchSettings = usePatchDnD5eEntitySettings();
  const {
    latestRef, dispatch, draft: write, saving, setSavingLocally, settle, applyLiveText, edit: api, showClientIssues, clearClientIssues, rejectSave,
    toolbar, onKeyDown,
  } = useRecordEditor<EntityDraft, EntityDraftModes, EntityDraftState, EntityWriteIssue>({
    state, onChange, saveProgress, buffer, ref, viewer, isNew: state.target === "new",
    reduce: reduceEntityDraft,
    // The sheet, its live fields and its issues read the draft with automatic values worked out.
    draftOf: getEntityDraftWrite,
    validate: validateDraft,
    placeIssues,
    focusIssue,
    savingMessage: "The entity is being saved.",
    discardFallback: state.target === "new" ? "the new entity" : entity.name,
    onCancel,
  });
  const sheetEntity = useMemo(() => toSheetEntity(entity, write), [entity, write]);

  const save = async () => {
    if (saving || !settle()) return;
    // A live field that is not focused (after a remount or a switch) holds text no blur applied.
    if (applyLiveText() > 0) return;
    const current = latestRef.current;
    // A pending edit that was valid is in the draft now; an unchanged template has nothing to send.
    if (!current.dirty && current.target !== "new") return;
    const draft = getEntityDraftWrite(current);
    const checked = validateDraft(current, saveProgress.acknowledged?.entity.printedDetails);
    if (!checked.ok) {
      showClientIssues(checked.issues, draft);
      return;
    }
    clearClientIssues();
    const { acknowledged: earlier } = saveProgress;
    onSaveProgress({ pending: true, error: null, acknowledged: earlier });
    setSavingLocally(true);
    try {
      if (checked.create) {
        const { entity: created } = await create.mutateAsync({
          entity: checked.value,
          placement: placement ?? defaultPlacement(viewer.campaignId),
          viewer,
          derivedFromId,
        });
        onSaved(created);
        return;
      }
      const id = checked.id;
      // An earlier PUT of this draft is its base now, so a retry of the settings alone sends no second one.
      let acknowledged = saveProgress.acknowledged?.id === id ? saveProgress.acknowledged : undefined;
      if (checked.value) {
        const stored = await update.mutateAsync({ id, data: checked.value, campaignId: viewer.campaignId });
        acknowledged = { id, entity: stored.entity, renamed: stored.renamed };
        dispatch({ type: "acknowledge", snapshot: acceptedSnapshot(current, stored.entity) });
      }
      let saved = acknowledged?.entity ?? entity;
      const renamed = acknowledged?.renamed;
      const settings = changedSettings(current.base.draft.settings ?? undefined, draft.settings ?? undefined);
      if (settings) {
        try {
          const stored = await patchSettings.mutateAsync({ id, patch: settings });
          saved = { ...saved, settings: stored };
        } catch (error) {
          onSaveProgress({
            pending: false,
            error: `${acknowledged ? "The stat block was saved, but the behaviour settings were not" : "The behaviour settings were not saved"}: ${(error as Error).message}`,
            acknowledged,
          });
          return;
        }
      }
      onSaved(saved, renamed);
    } catch (error) {
      if (error instanceof WriteValidationError) {
        const rejected = rejectSave(error.issues);
        onSaveProgress({ pending: false, error: error.message, acknowledged: earlier, rejected: { issues: error.issues, state: rejected } });
      } else {
        onSaveProgress({ pending: false, error: (error as Error).message, acknowledged: earlier });
      }
    } finally {
      setSavingLocally(false);
    }
  };

  return (
    <SheetEditContext value={api}>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div onKeyDown={onKeyDown}>
        <EntitySheet
          entity={sheetEntity}
          notice={notice}
          renderEditHeading={title => (
            <>
              <SheetEditorToolbar
                {...toolbar}
                title={title}
                heading={state.target === "new" ? "New entity" : "Editing"}
                onSave={() => void save()}
              >
                {actions}
              </SheetEditorToolbar>
            </>
          )}
        >
          {children}
        </EntitySheet>
      </div>
    </SheetEditContext>
  );
});
