import {
  createSheetDraftReducer,
  createSheetDraftState,
  type SheetDraftAction,
  type SheetDraftNormalize,
  type SheetDraftSnapshot,
  type SheetDraftState,
} from "../../../sheetEditor/sheetDraft.js";
import { loadEntityDraft, type EntityDraft } from "../model/defaults.js";
import { carryEntryKey } from "../model/entryKeys.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { printedAfterEdit } from "shared/domain/encounters/dnd5e/printedDetails.js";
import {
  getAutoPassivePerception,
  inferEntityModes,
  inferProficiencyModes,
  inferSpellcastingModes,
  passiveModes,
  refreshProficiencyValues,
  refreshSpellcastingValues,
  type EntityDraftModes,
  type ProficiencyField,
  type ProficiencyModes,
} from "../model/inference.js";

export type EntityDraftSnapshot = SheetDraftSnapshot<EntityDraft, EntityDraftModes>;

interface EntityDraftInitial {
  target: number | "new";
  entity: EntityDraft & Pick<Partial<DnD5eEntityDetails>, "imported" | "passivePerceptionState">;
}

export interface EntityDraftState extends SheetDraftState<EntityDraft, EntityDraftModes> {
  target: EntityDraftInitial["target"];
}

// A proficiency editor's commit carries its replacement record and the selected modes together.
export type EntityDraftAction = SheetDraftAction<EntityDraft, EntityDraftModes>;

/**
 * The snapshot the server accepted, with the passive Perception it answered: a player may have typed one while the draft
 * was open, and the sheet's bonuses may have changed.
 */
export const acceptedSnapshot = (
  { draft, modes }: EntityDraftSnapshot, { passivePerception, passivePerceptionState }: Pick<DnD5eEntityDetails, "passivePerception" | "passivePerceptionState">,
): EntityDraftSnapshot => passivePerceptionState
  ? { draft: { ...draft, passivePerception }, modes: { ...modes, ...passiveModes(draft, passivePerceptionState) } }
  : { draft, modes };

export const createEntityDraftState = ({ target, entity }: EntityDraftInitial): EntityDraftState => {
  const draft = loadEntityDraft(entity);
  return {
    target,
    ...createSheetDraftState({ draft, modes: inferEntityModes(draft, entity.passivePerceptionState) }),
  };
};

export const getEntityDraftWrite = ({ draft, modes }: EntityDraftSnapshot): EntityDraft =>
  modes.passivePerception === "auto" ? { ...draft, passivePerception: getAutoPassivePerception(draft, modes) } : draft;

const inferEditedRecord = (
  previous: EntityDraftSnapshot,
  draft: EntityDraft,
  field: ProficiencyField,
): ProficiencyModes => {
  const inferred = inferProficiencyModes(draft, field);
  for (const [key, value] of Object.entries(draft[field] ?? {})) {
    if (previous.draft[field]?.[key] === value && Object.hasOwn(previous.modes[field], key)) {
      inferred[key] = previous.modes[field][key];
    }
  }
  return inferred;
};

/**
 * An entity commit: an edited save or skill record infers its modes from the values unless the
 * editor sent them, and a score or CR change refreshes the values that follow from them. A changed
 * number drops the printed line that stood for it, as the server does; Undo brings both back.
 */
const normalizeEntityCommit: SheetDraftNormalize<EntityDraft, EntityDraftModes> = (previous, next, patch, patchModes) => {
  const { draft, modes } = next;
  // The draft holds clones of the entries a commit sends; each clone keeps its row's key, so the
  // sheet's field for that entry stays mounted (see `entryKeys.ts`).
  for (const list of ["traits", "actions", "spellcasting"] as const) {
    const stored = draft[list];
    patch[list]?.forEach((row, index) => {
      if (stored?.[index]) carryEntryKey(row, stored[index]);
    });
  }
  if (draft.printedDetails) draft.printedDetails = printedAfterEdit(previous.draft, draft);
  const fields: readonly ProficiencyField[] = ["saves", "skills"];
  for (const field of fields) {
    if (Object.hasOwn(patch, field)) {
      if (!patchModes?.[field]) modes[field] = inferEditedRecord(previous, draft, field);
    } else if (draft.abilityScores !== previous.draft.abilityScores || draft.cr !== previous.draft.cr) {
      draft[field] = refreshProficiencyValues(previous.draft, draft, field, modes[field]);
    }
  }

  if (Object.hasOwn(patch, "spellcasting")) {
    // A card or a layout change sends the blocks' modes with them; otherwise read them off the values.
    if (!patchModes?.spellcasting) modes.spellcasting = inferSpellcastingModes(draft);
  } else if (draft.abilityScores !== previous.draft.abilityScores || draft.cr !== previous.draft.cr) {
    draft.spellcasting = refreshSpellcastingValues(draft, modes.spellcasting);
  }
  return next;
};

const sheetDraftReducer = createSheetDraftReducer(normalizeEntityCommit);

export const entityDraftReducer = (state: EntityDraftState, action: EntityDraftAction): EntityDraftState => {
  switch (action.type) {
    case "acknowledge": {
      // The server accepted this snapshot's stat block (a PUT) while its settings are still unsaved.
      // Later changes compare stats with what is stored now, and settings with their own baseline,
      // so returning to the loaded values (Undo) is still a change to save.
      const { draft: { passivePerception }, modes } = action.snapshot;
      return sheetDraftReducer({
        // Nothing is edited while a save runs, so the draft goes on from the passive Perception that was stored.
        ...state, draft: { ...state.draft, passivePerception },
        modes: { ...state.modes, passivePerception: modes.passivePerception, passiveBonus: modes.passiveBonus },
      }, {
        type: "acknowledge",
        snapshot: { draft: { ...action.snapshot.draft, settings: state.base.draft.settings }, modes },
      });
    }
    default:
      return sheetDraftReducer(state, action);
  }
};
