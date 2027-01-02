import { extended } from "shared/domain/encounters/dnd5e/useAction/spellOptions.js";
import type { PoolConnection } from "mysql2/promise";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pcIncapacitated } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { castForm } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { winterCast } from "shared/domain/encounters/dnd5e/pcWinterWalker.js";
import { markCopy, markEffect } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { FOE_SLAYER_LEVEL, hasFoeSlayer } from "shared/domain/encounters/dnd5e/pcRangerFocus.js";
import { LEVELLED_CAST, slotMark, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { briefSpell, earlierBrief } from "src/services/encounters/dnd5e/oneAtATime.js";
import { itemPayment } from "./itemPayments.js";
import { publicRecall, reactionCast } from "./pcReactionCast.js";
import { reactionPayment, type PaidReaction } from "./pcReactionUse.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { readPcCatalogLinks, readRangerPrintings, type PcSheetRow } from "./pcSheetModel.js";
import { commandOnLockedSheet } from "./pcSheetService.js";

type CastRequest = Extract<DnD5eEncounterEvent, { type: "useCast" }>["values"];

const castName = (sheet: PcSheet, command: CastRequest["command"]) => command.kind === "castItem" ? command.name
  : sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId)!.name;

/** What the cast takes of the turn, under its name. Nobody is told what a hidden combatant does. */
export const castMarks = (sheet: PcSheet, command: CastRequest["command"], member: DnD5eEntityState, { spends, turnSlot, limit }: { spends?: TurnKind; turnSlot?: true; limit?: string }): DnD5eEncounterEvent[] => [
  ...(spends ? [{ type: "setSpend", values: { targetId: member.instanceId, kind: spends, used: true,
    ...(!turnSlot && (command.kind === "castItem" ? command.level : sheet.calculated.spells.find(row => row.id === command.spellId && row.sourceId === command.sourceId)?.level) && { levelled: true as const }), ...(!member.hidden && { on: castName(sheet, command) }) } } as const] : []),
  ...(limit ? [{ type: "setSpend", values: { targetId: member.instanceId, kind: limit, used: true, thisTurn: true } } as const] : []),
  ...(turnSlot ? [slotMark(member, castName(sheet, command))] : []),
];

/** Pays for the cast and says what it does to the board. The caller has checked the caster, the quarry and `replaces`. */
export async function payForCast(
  db: PoolConnection, viewer: PcSheetViewer, member: DnD5eEntityState,
  { targetId, command, quarryId, replaces }: CastRequest, before: PcSheetRow, effects: EffectsState,
) {
  const result = await commandOnLockedSheet(db, viewer, member.templateId, command, { row: before, markLive: true });
  const { locked, input, row, inventory, currentHp, castLevel, takesConcentration, concentrates, wizardBoard, winterTempHp, spends, turnSlot } = result;
  const { authority } = input.context;
  // Only an item that pays with its own charges changes anything carried.
  const charge = inventory && command.kind === "castItem" && command.payment.kind === "charges"
    ? itemPayment(command, locked.inventory.items, inventory.items) : undefined;
  if (authority.kind !== "live" || authority.instanceId !== targetId
    || (inventory && !charge) || wizardBoard || currentHp !== locked.currentHp
    || (member.tempHp ?? 0) !== authority.vitals.tempHp) throw new Error("The character changed. Review the cast and try again.");
  const { currentHp: hp, exhaustion, conditions } = member;
  if (takesConcentration && pcIncapacitated({ currentHp: hp, exhaustion: exhaustion ?? 0, conditions: conditions ?? [] })) {
    throw new Error("A character who cannot concentrate cannot cast this.");
  }
  // The locked cast decides whether anything ends, not the request.
  if (!takesConcentration && (replaces || quarryId !== undefined)) throw new Error(quarryId === undefined ? "This cast ends no concentration." : "Only Hunter's Mark takes a quarry.");
  // A quarry off the board leaves a concentration that is no mark to the table, as an ordinary cast does.
  let effect: EffectChange | undefined = replaces && { type: "endConcentration", instanceId: targetId };
  const options = result.castOptions ?? [];
  const copy = command.kind === "cast" ? markCopy(input.huntersMarks, command) : undefined;
  if (quarryId === undefined) {
    if (copy && command.kind === "cast" && !command.noQuarry) throw new Error("Choose a quarry, or say that it is not on the board.");
  } else {
    if (!copy || command.kind !== "cast" || castLevel === undefined) throw new Error("Only Hunter's Mark takes a quarry.");
    const slayer = !!before.build?.classes.some(entry => entry.level >= FOE_SLAYER_LEVEL) && hasFoeSlayer(before.build, await readRangerPrintings(db));
    const preset = markEffect(castLevel, copy.printing, slayer ? "1d10" : "1d6", !!winterCast(input, command));
    if (preset.duration && options.some(row => row.rule.change === "extend")) preset.duration = extended(preset.duration);
    effect = { type: "apply", source: targetId, preset, targets: [{ instanceId: quarryId }],
      cast: { name: "huntersMark", printing: copy.printing }, ...(replaces && { concentration: "replace", replaces }) };
  }
  const events = castMarks(input, command, member, { spends, turnSlot, limit: options.find(row => row.limit)?.limit });
  // A longer spell can have a price but no action to carry its turn reminder.
  if (!spends && !turnSlot && options.length) {
    events.push({ type: "setSpend", values: { targetId, kind: castLevel ? LEVELLED_CAST : "met:cantrip", used: true, thisTurn: true } });
  }
  if (effect) events.push({ type: "effect", values: effect });
  if (winterTempHp !== undefined) events.push({ type: "setTempHp", values: { targetId, tempHp: winterTempHp } });
  const brief = briefSpell(input, command);
  const follows: EffectChange[] = brief === undefined ? [] : earlierBrief(effects, targetId, brief).map(({ id, revision }) => ({ type: "remove", applicationId: id, revision }));
  // An operation has to change the board. The sheet's own cast pays for one that does not.
  if (!events.length && !follows.length) throw new Error("This cast changes nothing on the board. Review it and try again.");
  // The board shows the form beside the spell it lasts for, so without a mark there it stays at the table.
  if (quarryId !== undefined && command.kind === "cast" && command.winter?.haunt !== undefined) {
    // The award owns the free counter even if a slot paid this time. A second copy cannot supply the form.
    const pool = input.build.pools.find(row => row.id === input.winterWalker?.haunt);
    const id = pool?.source.catalogId;
    const feature = pool && input.build.features.find(row => row.source.catalogId === id && row.poolIds?.includes(pool.id));
    // Only the locked award supplies this ID. Its rules still apply when hidden, without exposing the catalog link.
    const option = feature && id && (await readPcCatalogLinks(db, [id], { ...viewer, isGm: true })).rows[0];
    const rules = feature && option && option.uses && castForm(input, feature, { id: option.id, revision: option.revision, uses: option.uses }, "huntersMark");
    if (!rules) throw new Error("Frozen Haunt is unavailable. Check its catalog entry or cast without the form.");
    follows.push({ type: "apply", source: targetId, ...rules, targets: [{ instanceId: targetId }] });
  }
  const { pools, costs } = command.kind === "cast" ? reactionPayment(result, command.payment, command.winter?.haunt) : reactionPayment(result);
  if (charge && command.payment.kind === "charges") costs.push({ kind: "pool", label: "Charge", amount: command.payment.amount });
  const cast = row.play ? reactionCast(input.play, row.play, input.revisions.build) : undefined;
  const name = castName(input, command);
  const reaction: PaidReaction = {
    use: { name: [name, ...options.map(row => row.name)].join(" · "), spell: true, costs, ...(spends !== "reaction" && { took: spends ?? null }), ...publicRecall(cast) },
    pools, ...(concentrates && { concentration: true }), ...(brief !== undefined && { brief }), ...(cast && { cast }), ...(charge && { artificer: { build: input.revisions.build, charge } }),
  };
  if (options.length) reaction.publicUse = { ...reaction.use, name, costs: [] };
  return { events, effect, follows, after: row, takesConcentration, spends, payment: { kind: "reaction" as const, reaction } };
}
