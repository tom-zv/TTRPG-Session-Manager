import { forwardRef, useMemo, type ReactNode } from "react";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { HOMEBREW_SPELL_SOURCE, validateSpellInput, type Spell, type SpellInput } from "shared/domain/dnd5e/spell.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { WriteValidationError } from "src/api/writeFailure.js";
import { spellSchoolCodes } from "../../../api/query/libraryVocabulary.js";
import { useEditorLibrary } from "../../../api/query/useLibrary.js";
import type { SpellMutationScope } from "../../../api/query/spellCache.js";
import { useCreateSpell, useSpellUsage, useUpdateSpell } from "../../../api/query/useSpellQueries.js";
import type { SpellTokenRenderer } from "../../RichText/RichText.js";
import { SheetEditContext, type EditorBuffer } from "../../sheetEditor/SheetEditContext.js";
import { SheetEditorToolbar } from "../../sheetEditor/SheetEditorToolbar.js";
import {
  createSheetDraftReducer,
  createSheetDraftState,
  type SheetDraftState,
} from "../../sheetEditor/sheetDraft.js";
import { useRecordEditor, type IssueFocusTools, type RecordRejection } from "../../sheetEditor/useRecordEditor.js";
import { SpellCard } from "../SpellCard.js";
import type { SpellModes } from "./model/fields.js";
import { placeIssues } from "./model/issueTargets.js";
import { draftToInput, type SpellDraft } from "./model/spellDraft.js";
import styles from "../SpellCard.module.css";

export type SpellDraftState = SheetDraftState<SpellDraft, SpellModes>;

const NO_MODES: SpellModes = {};
const spellDraftReducer = createSheetDraftReducer<SpellDraft, SpellModes>();

export const createSpellDraftState = (draft: SpellDraft): SpellDraftState => createSheetDraftState({ draft, modes: NO_MODES });

export type SpellSaveProgress = {
  pending: boolean;
  error: string | null;
  rejected?: RecordRejection<SpellDraftState, WriteIssue>;
};

export type SpellEditorHandle = {
  /** Commits and closes the open editor; false keeps an invalid one open. */
  settle: () => boolean;
};

/** The page of a spell that is not saved yet; the sheet draws the draft over it. */
export const newSpellShell = (): Spell => ({
  id: 0,
  name: "",
  source: HOMEBREW_SPELL_SOURCE,
  level: 1,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "",
  castingUnit: "action",
  components: { v: false, s: false, m: false },
  classes: [],
  damageTypes: [],
  saves: [],
  aliases: [],
  range: "",
  materialConsumed: false,
  duration: "",
  description: "",
  conditions: [],
  cast: { steps: [] },
  revision: 1,
  locallyEdited: false,
});

type SpellEditorProps = {
  /** The stored spell under the draft, or a homebrew shell (id 0) for a new one. */
  record: Spell;
  /** The draft, owned by the browser's draft slot so it outlives this editor. */
  state: SpellDraftState;
  onChange: (state: SpellDraftState) => void;
  saveProgress: SpellSaveProgress;
  onSaveProgress: (progress: SpellSaveProgress) => void;
  /** The open editor and live text, owned by the draft slot so a remount restores them. */
  buffer: EditorBuffer;
  /** The viewer and campaign the save is made in; also the item search of the `{` reference menu. */
  mutationScope: SpellMutationScope;
  /** A new spell's campaigns and first visibility (default: this campaign only, hidden). */
  placement?: CompendiumPlacement;
  /** A new spell drafted from this one ("Duplicate as homebrew"): the save records it as the original. */
  derivedFromId?: number;
  /** Shown under the header: the new spell's campaign fields, or a visibility error. */
  notice?: ReactNode;
  /** The stored spell's actions (visibility, campaigns), which act at once and are not part of the draft. */
  actions?: ReactNode;
  renderSpell?: SpellTokenRenderer;
  /** Leave edit mode without saving (after a confirm when there are changes). */
  onCancel: () => void;
  /** `renamed`: what a rename or source change repaired in other records (an update only). */
  onSaved: (spell: Spell, renamed?: RenameResult) => void;
};

const finite = (value: number | undefined) => (value === undefined || Number.isNaN(value) ? undefined : value);

/** What the sheet renders while editing: the stored spell under the draft's values. */
const toSheetSpell = (record: Spell, draft: SpellDraft): Spell => {
  const input = draftToInput(draft);
  return {
    ...record,
    ...input,
    name: draft.name,
    source: draft.source,
    // Optional values the draft clears must not fall back to the stored ones.
    page: finite(input.page),
    castingTrigger: input.castingTrigger,
    rangeFeet: input.rangeFeet,
    material: input.material,
    higherLevels: input.higherLevels,
    attack: input.attack,
    level: finite(input.level) ?? record.level,
    castingTime: draft.castingTime,
    range: draft.range,
    duration: draft.duration,
    description: draft.description,
    materialCostCp: finite(input.materialCostCp),
  };
};

type CheckedDraft = { ok: true; value: SpellInput } | { ok: false; issues: WriteIssue[] };

const validateDraft = (draft: SpellDraft): CheckedDraft => {
  const result = validateSpellInput(draftToInput(draft), spellSchoolCodes());
  return result.ok ? { ok: true, value: result.value } : { ok: false, issues: result.issues };
};

const validateState = (state: SpellDraftState) => validateDraft(state.draft);

/**
 * An issue's jump: a live control takes focus where one draws the field (always the description
 * and higher levels, and on a live sheet every field); otherwise the target's editor opens.
 */
const focusIssue = (
  targetId: string,
  exactId: string,
  { presentation, focusLive, requestLiveFocus, jumpToEditor }: IssueFocusTools<SpellDraft>,
) => {
  // The steps and the effect have no live fields: each line opens its editor.
  if (targetId.startsWith("cast.")) return jumpToEditor(targetId, exactId);
  if (focusLive(exactId)) return;
  if (presentation === "live") requestLiveFocus(exactId);
  else jumpToEditor(targetId, exactId);
};

/**
 * Edit mode for a spell's Compendium sheet: the toolbar (changes, issues, Undo and Redo, Cancel,
 * Save) and the save rules, which are the old form's: the shared `validateSpellInput` checks the
 * full snapshot first (casting unit, range in feet and concentration derived from the text); a
 * spell is PUT whole, a new one (or a duplicate) is POSTed. The spell caches update through the
 * spell mutations.
 */
export const SpellEditor = forwardRef<SpellEditorHandle, SpellEditorProps>(function SpellEditor(
  {
    record, state, onChange, saveProgress, onSaveProgress, buffer, mutationScope, placement, derivedFromId, notice, actions, renderSpell,
    onCancel, onSaved,
  },
  ref,
) {
  useEditorLibrary();
  const viewer = mutationScope.viewer;
  const createPlacement = placement ?? defaultPlacement(viewer.campaignId);
  const create = useCreateSpell();
  const update = useUpdateSpell();
  const isNew = record.id === 0;
  const {
    latestRef, saving, setSavingLocally, settle, applyLiveText, edit: api, showClientIssues, clearClientIssues, rejectSave, toolbar, onKeyDown,
  } = useRecordEditor<SpellDraft, SpellModes, SpellDraftState, WriteIssue>({
    state, onChange, saveProgress, buffer, ref, viewer, isNew,
    reduce: spellDraftReducer,
    validate: validateState,
    placeIssues,
    focusIssue,
    savingMessage: "The spell is being saved.",
    discardFallback: isNew ? "the new spell" : record.name,
    onCancel,
  });
  const sheetSpell = useMemo(() => toSheetSpell(record, state.draft), [record, state.draft]);

  // A rename also changes the records that name the spell; say so before it is saved.
  const { data: usage, isLoading: checkingCasters, error: casterError } =
    useSpellUsage(isNew ? null : record.id, { scope: "affected" });
  const changesName = (name: string) => !isNew && name.trim().toLowerCase() !== record.name.toLowerCase();
  const renamed = changesName(state.draft.name);
  const casterCount = usage?.entities.length ?? 0;
  const renameWarning = renamed && casterCount > 0 && (
    <p className={styles.warning} role="status">
      {casterCount} {casterCount === 1 ? "creature names" : "creatures name"} this spell as &ldquo;{record.name}&rdquo;. Saving
      changes {casterCount === 1 ? "it" : "them"} to the new name.
    </p>
  );

  const save = async () => {
    if (saving || !settle()) return;
    if (applyLiveText() > 0) return;
    const current = latestRef.current;
    if (!current.dirty && !isNew) return;
    if (checkingCasters && changesName(current.draft.name)) return;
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
        const { spell, renamed } = await update.mutateAsync({ id: record.id, input: checked.value, scope: mutationScope });
        onSaved(spell, renamed);
      }
    } catch (error) {
      if (error instanceof WriteValidationError) {
        const rejected = rejectSave(error.issues);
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
        <SpellCard
          summary={sheetSpell}
          spell={sheetSpell}
          renderSpell={renderSpell}
          headingId={`spell-heading-${isNew ? "new" : record.id}`}
          notice={
            <>
              {notice}
              {renameWarning}
              {renamed && checkingCasters && <p className={styles.warning} role="status">Checking affected creatures…</p>}
              {renamed && casterError && <p className={styles.warning} role="status">Could not check which creatures name this spell.</p>}
            </>
          }
          renderEditHeading={title => (
            <SheetEditorToolbar
              {...toolbar}
              title={title}
              heading={isNew ? "New spell" : "Editing"}
              // A rename waits for the check of which creatures name the spell.
              canSave={toolbar.canSave && !(renamed && checkingCasters)}
              onSave={() => void save()}
            >
              {actions}
            </SheetEditorToolbar>
          )}
        />
      </div>
    </SheetEditContext>
  );
});
