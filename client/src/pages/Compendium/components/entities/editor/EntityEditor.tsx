import React, { forwardRef, useMemo } from "react";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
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
  signature: string;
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

const withoutSettings = (draft: EntityDraft): Partial<EntityDraft> => {
  const data: Partial<EntityDraft> = { ...draft };
  delete data.settings;
  return data;
};

type CheckedDraft =
  | { ok: false; issues: EntityWriteIssue[] }
  | { ok: true; create: true; value: CreateEntityRequest }
  | { ok: true; create: false; id: number; value: UpdateEntityRequest };

/** A player character's values that its sheet, or an item it carries, can change behind an open draft. */
const PC_CALCULATED_FIELDS = ["hp", "ac", "saves", "skills", "passivePerception"] as const;

/**
 * 10-R8: a character's calculated values go out only when this draft changed them. A draft opened
 * before an item change elsewhere still holds the old AC and saves; sending them back unchanged would
 * store them as overrides of the new ones. An old maximum HP would no longer match the credit stored for the items.
 */
const withoutUnchangedPcValues = (data: Partial<EntityDraft>, state: EntityDraftState): Partial<EntityDraft> => {
  if (data.role !== "pc" && state.base.draft.role !== "pc") return data;
  const base = getEntityDraftWrite(state.base);
  const kept = { ...data };
  for (const key of PC_CALCULATED_FIELDS) {
    if (JSON.stringify(kept[key]) === JSON.stringify(base[key])) delete kept[key];
  }
  if (data.role === "pc" && state.base.draft.role === "pc") {
    // A typed number goes out when it or the mode changed, null when a typed one became automatic. An automatic one stays
    // out: the sheet follows the scores and skills itself, and a player may have typed one since the draft was opened.
    const automatic = state.modes.passivePerception === "auto";
    if (state.modes.passivePerception !== state.base.modes.passivePerception) kept.passivePerception = automatic ? null : data.passivePerception;
    else if (automatic) delete kept.passivePerception;
  }
  return kept;
};

/** The request Save would send, checked by the shared validator. */
const validateDraft = (state: EntityDraftState): CheckedDraft => {
  const write = getEntityDraftWrite(state);
  if (state.target === "new") {
    const result = validateDnD5eEntityWrite(createInput(write), "create", entityVocabulary());
    return result.ok ? { ok: true, create: true, value: result.value } : result;
  }
  const result = validateDnD5eEntityWrite(withoutUnchangedPcValues(withoutSettings(write), state), "update", entityVocabulary());
  return result.ok ? { ok: true, create: false, id: state.target, value: result.value } : result;
};

/**
 * Edit mode for the Compendium sheet: the toolbar (changes, issues, Undo and Redo, Cancel, Save),
 * and the save rules. An imported entity is edited in place (it becomes "Edited"; Reset restores it). Save validates the whole
 * draft first; an existing template is PUT without its settings, followed by a PATCH of only the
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
    const checked = validateDraft(current);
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
      const signature = JSON.stringify({ data: checked.value });
      let acknowledged = saveProgress.acknowledged;
      let saved: DnD5eEntityDetails;
      let renamed: RenameResult | undefined;
      if (acknowledged?.id === id && acknowledged.signature === signature) {
        ({ entity: saved, renamed } = acknowledged);
      } else {
        ({ entity: saved, renamed } = await update.mutateAsync({
          id,
          data: checked.value,
          campaignId: viewer.campaignId,
        }));
        acknowledged = { id, signature, entity: saved, renamed };
        dispatch({ type: "acknowledge", snapshot: acceptedSnapshot(current, saved) });
      }
      const settings = changedSettings(current.base.draft.settings ?? undefined, draft.settings ?? undefined);
      if (settings) {
        try {
          const stored = await patchSettings.mutateAsync({ id, patch: settings });
          saved = { ...saved, settings: stored };
        } catch (error) {
          onSaveProgress({
            pending: false,
            error: `The stat block was saved, but the behaviour settings were not: ${(error as Error).message}`,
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
