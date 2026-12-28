import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcPoolId, PcSheet, PcSheetCommand, PcSpellView, PcTiming } from "shared/DTO/pcSheets/types.js";
import type { PcCastTiming } from "../pcCastingTime.js";
import { pcPlantGrowth, pcPlantGrowthTime } from "../pcPlantGrowth.js";
import { spellTiming } from "../pcPlayEntries.js";
import { pcPoolUsed } from "../pcSheet.js";
import type { PcCastOutcome, PcCommandOptions, PcCommandResult } from "../pcResources.js";
import { paladinOf } from "./traits.js";
import { refuse, spendTime } from "./use.js";
import { concentrationDc } from "../spellcasting.js";

type SpellResult = {
  cast?: PcCastOutcome & { slotExpended?: boolean };
  /** A dedicated class action may name a casting slot without a local spell row. */
  change: Extract<PcCommandResult, { ok: true }>["change"] & { castSlot?: PcPoolId };
};
type TurnOptions = Pick<PcCommandOptions, "paladinCastingTime" | "paladinBoardTurn" | "paladinConcentration" | "monkCasting">;

const longer = (time: string | undefined) => /^\s*\d+\s*(?:minutes?|hours?)\b/i.test(time ?? "");

function costOf(castingTime: string | undefined, ritual: boolean): PcTiming {
  // For a longer spell the player submits the completed cast. This is its final Magic action.
  return ritual || longer(castingTime) ? "action" : spellTiming(castingTime);
}

/** Damage queues a save even when temporary HP absorbed all of it. Corrections never do. */
export function paladinDamageSave(state: PaladinState, damage: number) {
  if (damage <= 0 || !state.spells?.some(spell => spell.focus)) return;
  const dc = concentrationDc(damage);
  state.spells = state.spells.map(spell => spell.focus ? { ...spell, saves: [...spell.saves ?? [], dc] } : spell);
}

const slotLimit = "A spell slot was already spent on a spell this turn. End your turn before reacting on another creature’s turn.";

/** Before any chance to keep a slot. The class panels already paid their own timing, including Swift Spells. */
export function checkPaladinCast(sheet: PcSheet, command: PcSheetCommand, result: SpellResult, options: TurnOptions, preview: boolean, timing?: PcCastTiming) {
  const { cast } = result;
  const state = sheet.play.paladin;
  if (!state?.turn || paladinOf(sheet.build)?.entry.id !== state.owner) return;
  const board = options.paladinBoardTurn;
  if (!cast) {
    if (result.change.castSlot && state.slotCast && board !== "other") return refuse(slotLimit);
    if (command.kind !== "druid" || !(result.change.castSlot || result.change.castsSpell)) return;
    const { kind } = command.action;
    const when = kind === "shape" || kind === "tree" ? "bonus action" : "action";
    const next = { ...result.change.play?.paladin ?? state };
    const denied = spendTime(sheet, next, when, "Druid spell");
    if (denied) return denied;
    delete next.hit;
    result.change.play = { ...result.change.play ?? sheet.play, paladin: next };
    return;
  }
  const spell = sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  const castingTime = spell && (pcPlantGrowth(spell) && command.kind === "cast" ? pcPlantGrowthTime(command.plantGrowth)
    : options.paladinCastingTime ? options.paladinCastingTime(spell)
      : spell.details?.castingTime ?? options.monkCasting?.catalog?.(spell)?.castingTime);
  const chain = cast.payment.kind === "atWill" && spell?.binding?.kind === "chain";
  const when = board ? "reaction" : chain || timing?.longCast ? "action"
    : costOf(castingTime, !timing && cast.payment.kind === "ritual");
  // A live sheet preview cannot know whose turn will be current on the locked board.
  const livePreview = preview && command.kind === "cast" && sheet.context.authority.kind === "live" && (when === "reaction" || !castingTime);
  if (cast.payment.kind === "slot" && state.slotCast && board !== "other" && !livePreview) return refuse(slotLimit);
  if (command.kind !== "cast" || !spell) return;
  if (when === "other") {
    if (preview) return;
    return refuse("The casting time is unavailable. Check this spell or stop turn tracking to handle it at the table.");
  }
  const next = { ...result.change.play?.paladin ?? state };
  const denied = spendTime(sheet, next, when, spell.name, !!board || livePreview);
  if (denied) return denied;
  if (board || livePreview) return;
  delete next.hit;
  result.change.play = { ...result.change.play ?? sheet.play, paladin: next };
}

/** After resolving the cast, including any effect that prevented expenditure. A free casting still costs its action. */
export function recordPaladinSlot(sheet: PcSheet, result: SpellResult, options: TurnOptions) {
  const { cast } = result;
  const play = result.change.play;
  const state = play?.paladin;
  const poolId = cast?.payment.kind === "slot" ? cast.payment.poolId : result.change.castSlot;
  if (!play || !state?.turn || !poolId || cast?.slotExpended === false || options.paladinBoardTurn === "other") return;
  const slot = sheet.calculated.pools.find(row => row.id === poolId && row.slotLevel && !row.unlimited);
  if (!slot || pcPoolUsed(play.spent, slot) !== slot.spent + 1) return;
  const paladin = { ...state, slotCast: true, slotRevision: sheet.revisions.play + 1 };
  result.change.play = { ...play, paladin };
}

/** Explain a missing payment in the picker. The server rechecks timing and the current turn at commit. */
export function paladinCastingHint(sheet: PcSheet, spell: PcSpellView) {
  const state = sheet.play.paladin;
  if (!state?.turn) return;
  const when = costOf(spell.details?.castingTime, false);
  if (when !== "other") {
    const blocked = spendTime(sheet, { ...state }, when, spell.name, true);
    if (blocked?.issue.kind === "conflict") return blocked.issue.message;
  }
  if (state.slotCast && spell.level > 0) return slotLimit;
}
