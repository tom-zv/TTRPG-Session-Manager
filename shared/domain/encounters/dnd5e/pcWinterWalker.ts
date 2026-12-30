import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { PcBuild, PcConflictReason, PcPlayState, PcPoolId, PcPoolView, PcRevisions, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { WinterWalker } from "shared/DTO/pcSheets/winterWalker.js";
import { beastFeature, winterBranch, type BeastPrintings } from "./pcBeastAwards.js";
import { setPoolSpent } from "./pcPoolCounts.js";
import { pcPoolUsed } from "./pcSheet.js";

type Cast = Extract<PcSheetCommand, { kind: "cast" }>;

/** The class that holds the subclass and its own award of Hunter's Rime: a Ranger, or a class of Azeroth on its loan. Never a
 * namesake, another class with the same links, or a copy added by hand or left behind. */
export function winterClass(build: PcBuild, printed: BeastPrintings) {
  const { rime } = printed;
  // A character with two such classes casts one spell, and temporary HP never adds up.
  return rime === undefined ? undefined : build.classes.filter(entry => winterBranch(entry, printed) && beastFeature(build, entry.id, rime, printed))
    .sort((a, b) => b.level - a.level)[0];
}

export function winterWalker(build: PcBuild, printed: BeastPrintings, marks: WinterWalker["marks"]): WinterWalker | undefined {
  const entry = winterClass(build, printed);
  if (!entry || !marks.length) return undefined;
  const form = entry.level >= 15 && printed.haunt ? beastFeature(build, entry.id, printed.haunt, printed) : undefined;
  const pools = form ? build.pools.filter(pool => pool.source.catalogId === printed.haunt && form.poolIds?.includes(pool.id)) : [];
  return { level: entry.level, marks: marks.map(({ sourceId, spellId }) => ({ sourceId, spellId })),
    ...(pools.length === 1 && { haunt: pools[0].id }) };
}

/** The benefits of this very copy, if it is an official Hunter's Mark of a Winter Walker. */
export const winterCast = (sheet: Pick<PcSheet, "winterWalker">, { sourceId, spellId }: Pick<Cast, "sourceId" | "spellId">) =>
  sheet.winterWalker?.marks.some(row => row.sourceId === sourceId && row.spellId === spellId) ? sheet.winterWalker : undefined;

export const rimeHp = ({ level }: WinterWalker, roll: number) => roll + level;

/** What can pay for the form: its own use, and only once that is spent a slot of level 4 or higher. */
export function hauntPayments(pools: readonly PcPoolView[], { haunt }: WinterWalker): PcPoolView[] {
  const own = pools.find(pool => pool.id === haunt);
  if (!own) return [];
  if (own.current > 0 || own.unlimited) return [own];
  return pools.filter(pool => (pool.kind === "slot" || pool.kind === "pact") && !pool.slotFor && (pool.slotLevel ?? 0) >= 4 && pool.current > 0);
}

type Refusal = { field: string; message: string } | { reason: PcConflictReason; domain: keyof PcRevisions; message: string };
interface WinterPlan {
  play?: PcPlayState;
  replacedTempHp?: true;
  /** For the board, which holds a bound character's temporary HP. */
  winterTempHp?: number;
  /** Paid once the cast's own payment is settled, so that neither is taken for the other. */
  winterHaunt?: PcPoolId;
}

/**
 * Hunter's Rime and the optional Frozen Haunt of one cast. `paid`: the play state and pool the cast itself already paid from.
 * `board`: the encounter writes the temporary HP in the same operation. `preview`: a payment is being offered before the roll.
 */
export function planWinterCast(
  sheet: PcSheet, command: Cast, paid: PcPlayState | undefined, { board = false, preview = false }: { board?: boolean; preview?: boolean },
): Refusal | WinterPlan {
  const { winter } = command;
  const held = winterCast(sheet, command);
  if (!held) return winter ? { reason: "eligibility", domain: "build", message: "Only a Winter Walker's Hunter's Mark gives this benefit." } : {};
  const { authority } = sheet.context;
  const persistent = authority.kind === "persistent";
  if (!winter) {
    // Away from its board a bound sheet pays for the spell alone, and the table settles the rest there.
    return preview || (!persistent && !board) ? {} : { field: "winter", message: "Roll 1d10 for Hunter's Rime first." };
  }
  const { roll, tempHp, haunt } = winter;
  if (!Number.isInteger(roll) || roll < 1 || roll > 10) return { field: "winter.roll", message: "Enter a d10 roll." };
  if (!preview) {
    // A hit on the board changes the amount and no revision, so the answer says itself what it was about.
    if ((tempHp?.over ?? 0) !== sheet.vitals.tempHp) {
      return { reason: "stale", domain: "play", message: "Your temporary HP changed. Choose again whether to keep or replace it." };
    }
    if (!persistent && !board && (authority.kind !== "live" || tempHp?.choice !== "keep")) {
      return { reason: "liveAuthority", domain: "play", message: "The encounter controls the character's temporary HP." };
    }
  }
  const plan: WinterPlan = {};
  if (haunt !== undefined) {
    const { payment } = command;
    const pool = hauntPayments(sheet.calculated.pools, held).find(row => row.id === haunt);
    if (!pool) return { reason: "resource", domain: "play", message: "Frozen Haunt takes its own use, or a level 4+ slot once that is spent." };
    if (!pool.unlimited) {
      if ("poolId" in payment && payment.poolId === haunt && pool.current < 2) {
        return { reason: "resource", domain: "play", message: "The cast takes the last slot of this level. Pay for Frozen Haunt with another one." };
      }
      plan.play = { ...(paid ?? sheet.play) };
      plan.winterHaunt = haunt;
    }
  }
  if (tempHp?.choice === "keep") return plan;
  const amount = rimeHp(held, roll);
  if (sheet.vitals.tempHp) plan.replacedTempHp = true;
  if (persistent) plan.play = { ...(plan.play ?? paid ?? sheet.play), tempHp: amount };
  else plan.winterTempHp = amount;
  return plan;
}

/** Takes the form's own payment on top of the cast's. */
export function payHaunt(play: PcPlayState, pools: readonly PcPoolView[], haunt: PcPoolId): PcPlayState {
  const pool = pools.find(row => row.id === haunt)!;
  const spent = { ...play.spent };
  setPoolSpent(spent, pool, pcPoolUsed(spent, pool) + 1);
  return { ...play, spent };
}

/** Applied after the mark, so that it is bound to that very casting: a move keeps it, and every end of the spell ends it. */
export const hauntEffect: EffectPreset = {
  name: "Frozen Haunt", concentration: false, duration: { kind: "manual" }, endsWhen: ["sourceConcentrationEnds"],
  reminders: [
    { context: "apply", text: "Each creature of your choice within 15 feet takes 2d4 Cold damage now." },
    { context: "start", text: "Each creature of your choice within 15 feet takes 2d4 Cold damage." },
    { context: "active", text: "Immune to Cold damage and to the Grappled, Prone and Restrained conditions. Creatures and objects are Difficult Terrain to you." },
    { context: "end", text: "Ending your turn inside a creature or an object deals 1d10 Force damage to you." },
  ],
};
