import type { PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { WizardForm } from "shared/DTO/pcSheets/wizard.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { wizardState, withWizard } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { reactionCast, type ReactionCast } from "src/api/pcSheets/pcReactionCast.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";

/** Which casting's form is worn, and the Overchannel uses so far. The body stays on the sheet, never in the history. */
interface Status { form?: Pick<WizardForm, "at">; overchannel?: number }
export type WizardForms = Map<PcClassId, number | undefined>;
/** What to put back for one class. A missing field stays as it is. */
export interface WizardRestore { form?: { at: number | undefined }; overchannel?: { uses: number | undefined } }

export interface WizardChange {
  entityId: number;
  instanceId: number;
  build: number;
  decisions: { classId: PcClassId; before: Status; after: Status }[];
  pools: PoolFact[];
  cast?: ReactionCast;
  /** `mark`: the payment of a cast that marks a quarry, by a caster of any class. */
  use?: "wizard" | "mark" | "druid" | "reaction";
}

const worn = (play: PcPlayState | null): WizardForms =>
  new Map(play?.wizards?.flatMap(({ classId, form }) => form && !form.ended ? [[classId, form.at]] : []));

const overchannels = (play: PcPlayState | null) => new Map(play?.wizards?.map(({ classId, overchannel }) => [classId, overchannel]));

export function wizardChange(
  entityId: number, instanceId: number, row: Pick<PcSheetRow, "play" | "buildRevision">, next: PcPlayState, pools: PoolFact[] = [], use?: WizardChange["use"],
): WizardChange | undefined {
  const before = worn(row.play);
  const after = worn(next);
  const [used, uses] = [overchannels(row.play), overchannels(next)];
  const status = (at: number | undefined, overchannel: number | undefined): Status =>
    ({ ...(at !== undefined && { form: { at } }), ...(overchannel !== undefined && { overchannel }) });
  const decisions = [...new Set([...used.keys(), ...uses.keys()])].flatMap(classId =>
    before.get(classId) === after.get(classId) && used.get(classId) === uses.get(classId) ? []
      : [{ classId, before: status(before.get(classId), used.get(classId)), after: status(after.get(classId), uses.get(classId)) }]);
  const cast = use !== "reaction" && reactionCast(row.play ?? initialPcPlayState(), next, row.buildRevision);
  if (decisions.length || pools.length || cast || use === "wizard" || use === "mark") {
    return { entityId, instanceId, build: row.buildRevision, decisions, pools, ...(use && { use }), ...(cast && { cast }) };
  }
}

/** A form that somebody else's hit ended isn't a deliberate payment. */
export function wizardPayments(action: Pick<ActionRecord, "wizard">) {
  return action.wizard?.filter(row => row.use === "wizard" || row.use === "mark" || row.pools.length) ?? [];
}

export function wizardStand({ play, buildRevision: build }: Pick<PcSheetRow, "play" | "buildRevision">) {
  return {
    build, recall: play?.spellRecall, worn: worn(play), overchannels: overchannels(play),
    /** The one body still kept for each class. */
    kept: new Map(play?.wizards?.flatMap(({ classId, form }) => form ? [[classId, form.at]] : [])),
  };
}

export type WizardStand = ReturnType<typeof wizardStand>;

/** Private consequences are needed for the reversal, including on a different player's hit.
 * Permissions for the original uses are checked by paymentOwners and playerAllowed. */
export async function wizardStands(db: SqlExecutor, actions: readonly ActionRecord[], locked = false) {
  const owners = new Set<number>();
  for (const action of actions) {
    if (action.sheetUse?.cast) owners.add(action.sheetUse.entityId);
    for (const row of action.wizard ?? []) owners.add(row.entityId);
  }
  const stands = new Map<number, WizardStand>();
  for (const id of owners) stands.set(id, wizardStand(await readPcSheetRow(db, id, locked)));
  return stands;
}

export function restoreWizards(play: PcPlayState, rows?: ReadonlyMap<PcClassId, WizardRestore>) {
  for (const [classId, { form, overchannel }] of rows ?? []) {
    if (overchannel) {
      const state = { ...wizardState(play, { id: classId }), overchannel: overchannel.uses };
      if (!state.overchannel) delete state.overchannel;
      play = withWizard(play, state);
    }
    if (!form) continue;
    const { at } = form;
    const state = play.wizards?.find(row => row.classId === classId);
    if (!state?.form || at !== undefined && state.form.at !== at) throw new Error("The Wizard's Beast changed.");
    play = withWizard(play, { ...state, form: { beast: state.form.beast, at: state.form.at, ...(at === undefined && { ended: true }) } });
  }
  return play;
}
