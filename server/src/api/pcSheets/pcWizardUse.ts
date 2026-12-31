import type { PoolConnection } from "mysql2/promise";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pcIncapacitated } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { linked, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { spellUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { ActiveUse } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { PcBuild, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { spellDbToDomain } from "src/api/compendium/spells/spellTransformer.js";
import { castMarks } from "./pcCastUse.js";
import { reactionPayment } from "./pcReactionUse.js";
import type { PcSheetRow } from "./pcSheetModel.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { commandOnLockedSheet } from "./pcSheetService.js";

const POLYMORPH = "Polymorph";

export function shapeEffect(id: number, active?: ActiveUse): Extract<EffectChange, { type: "apply" }> {
  return {
    type: "apply", source: id, targets: [{ instanceId: id }], ...(active && { active }),
    preset: { name: POLYMORPH, concentration: true, endsWhen: ["sourceDead", "sourceIncapacitated"],
      duration: { kind: "minutes", count: 60, anchor: "source", boundary: "start" } },
  };
}

/** The board says when this Polymorph is over, as for any cast of it. What is left of its temporary HP goes with the form. */
async function shapeCast(db: PoolConnection, viewer: PcSheetViewer, build: PcBuild, spellId: PcSpellId, castLevel: number): Promise<ActiveUse | undefined> {
  const listed = build.spellSources.flatMap(source => source.spells).find(row => row.id === spellId);
  const row = listed?.spellId && await fetchSpellById(db, listed.spellId, viewer);
  if (!row) return;
  const spell = spellDbToDomain(row.spell, row.tags, viewer);
  const { owner, rules } = spellUse(spell, castLevel);
  if (!rules.effect?.endsWithoutTempHp) return;
  return { owner, rules: { ...rules, effect: { ...rules.effect, losesTempHp: undefined } }, level: spell.level, castLevel, characterLevel: 0, modifier: 0 };
}

/** Another spell may hold the caster's Concentration by now. Leaving the form must not end it. */
const holdsShape = (effects: RosterState["effects"], id: number) => effects?.applications.some(app =>
  app.source === id && app.snapshot.name === POLYMORPH && app.recipients.some(row => row.instanceId === id && linked(app, row)));

/** Only the encounter transaction can request a change of Concentration or temporary HP. */
export async function payForWizard(
  db: PoolConnection, viewer: PcSheetViewer, member: DnD5eEntityState,
  { targetId, command }: Extract<DnD5eEncounterEvent, { type: "useWizard" }>["values"], before: PcSheetRow, effects: RosterState["effects"],
) {
  const { templateId } = member;
  const { locked, input, row, wizardBoard, castLevel, spends, turnSlot } = await commandOnLockedSheet(db, viewer, templateId, command, { row: before, wizardLive: true });
  const authority = input.context.authority;
  if (authority.kind !== "live" || authority.instanceId !== targetId || !row.play || !wizardBoard ||
      member.currentHp !== authority.vitals.currentHp || (member.tempHp ?? 0) !== authority.vitals.tempHp) {
    throw new Error("The Wizard or encounter changed. Review the action.");
  }
  const events: DnD5eEncounterEvent[] = [];
  if (command.kind === "cast") events.push(...castMarks(input, command, member, { spends, turnSlot }));
  const { shape, tempHp } = wizardBoard;
  if (shape === "start" && pcIncapacitated({ currentHp: member.currentHp, exhaustion: member.exhaustion ?? 0,
    conditions: member.conditions ?? [] })) throw new Error("A character who cannot concentrate cannot use Shape-Shifter.");
  if (shape === "start" && member.isConcentrating) throw new Error("End the current Concentration on the board before using Shape-Shifter.");
  const effect = shape === "start"
    ? shapeEffect(targetId, command.kind === "cast" ? await shapeCast(db, viewer, input.build, command.spellId, castLevel ?? 4) : undefined)
    : shape === "end" && holdsShape(effects, targetId) ? { type: "endConcentration", instanceId: targetId } as const : undefined;
  if (effect) events.push({ type: "effect", values: effect });
  if (tempHp !== undefined) events.push({ type: "setTempHp", values: { targetId, tempHp } });
  if (!effect && tempHp === undefined) throw new Error("The Wizard's choice is no longer available.");
  const { pools } = reactionPayment({ locked, input, row });
  return { events, effect, after: row, payment: { kind: "wizard" as const, pools } };
}
