import type { RowDataPacket } from "mysql2";
import type { PcPoolId, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { UseActionRequest, UseIntent, UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool, dnd5ePool } from "src/db.js";

/** An imported spell as a build holds it. */
export const printedSpell = (id: string, name: string, level: number, spellId: number): PcSpell =>
  ({ id: id as PcSpell["id"], name, source: "XPHB", level, spellId, availability: "alwaysPrepared" });

type Filled = Partial<Omit<UseIntent, "runId" | "actor">> & Pick<UseIntent, "source" | "payment">;

/** One use in the current run. The caller fills in what the table answered. */
export async function useEvent(encounterId: number, actor: UseMember, intent: Filled, rest: Partial<UseActionRequest> = {}):
  Promise<Extract<DnD5eEncounterEvent, { type: "useAction" }>> {
  const run = await actionModel.currentRun(encounterId, corePool);
  const [{ controllerRevision }] = await getCombatProfiles([actor.templateId]);
  return { type: "useAction", values: { useId: crypto.randomUUID(), controllerRevision,
    intent: { runId: run!.runId, actor, rows: [], totals: [], effect: null, added: [], ...intent }, ...rest } };
}

/** The spell with this ID on the sheet, cast with a slot or, without one, as a cantrip. */
export async function castOf(sheet: PcSheet, id: string, poolId?: PcPoolId): Promise<Pick<UseIntent, "source" | "payment">> {
  const spell = sheet.calculated.spells.find(row => row.id === id)!;
  const [[{ revision }]] = await dnd5ePool.query<RowDataPacket[]>("SELECT revision FROM dnd5e.spells WHERE id = ?", [spell.spellId]);
  return {
    source: { kind: "spell", sourceId: spell.sourceId, entryId: spell.id, spell: { id: spell.spellId!, revision: revision as number } },
    payment: { kind: "cast", casting: poolId ? { kind: "slot", poolId } : { kind: "atWill" } },
  };
}
