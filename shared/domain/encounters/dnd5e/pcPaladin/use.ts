import type { PaladinEffect, PaladinPrayerRest, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcConflictReason, PcInventoryRowId, PcPlayState, PcPoolId, PcSheet, PcSheetCommand, PcSpellView, PcTiming } from "shared/DTO/pcSheets/types.js";
import type { PcCastOutcome, PcCommandResult } from "../pcResources.js";
import type { PaladinCatalog } from "./choices.js";
import { companionCosts, companionTurn } from "../pcOwnerTurn.js";
import { devoutOptions } from "./devout.js";
import { incapacitated, paladinConditions, paladinPool } from "./state.js";
import { PALADIN_TRAITS, type Paladin, type PaladinTrait } from "./traits.js";

export type Refusal = Extract<PcCommandResult, { ok: false }>;
export type PaladinPlan = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions"> | Refusal;
export interface PaladinPayments {
  catalog?: PaladinCatalog;
  castingTime?: (spell: PcSpellView) => string | undefined;
  planDamage: (sheet: PcSheet, amount: number) => PaladinPlan;
  planPool: (sheet: PcSheet, command: Extract<PcSheetCommand, { poolId: PcPoolId; amount: number }>) => PaladinPlan;
  planSpell: (sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "cast" }>) => PaladinPlan;
  planPrayerRest: (sheet: PcSheet, rest: PaladinPrayerRest) => PaladinPlan;
  consumeDust: (rowId: PcInventoryRowId, amount: number) => PaladinPlan;
  breakAttunement: (sheet: PcSheet, rowId: PcInventoryRowId) => PaladinPlan;
}
export interface PaladinUse extends PaladinPayments {
  devout?: PcPoolId;
  sheet: PcSheet;
  paladin: Paladin;
  state: PaladinState;
}

export const refuse = (message: string, reason: PcConflictReason = "eligibility"): Refusal =>
  ({ ok: false, issue: { kind: "conflict", reason, message, domain: "play" } });

interface Use {
  rule: PaladinTrait;
  title?: string;
  lines: string[];
  /** Only the held feature decides which counter pays. */
  cost?: { pool: PaladinTrait; amount?: number; restore?: boolean };
  timing?: PcTiming;
  oncePerTurn?: boolean;
  effect?: PaladinEffect;
  play?: PcPlayState;
  state?: PaladinState;
  currentHp?: number;
  damageTaken?: number;
  cast?: PcCastOutcome;
}

/** Only mutate a draft, so a refused action never claims a use. The live board owns its own reaction mark. */
export function spendTime(sheet: PcSheet, state: PaladinState, when: PcTiming, title: string, boardReaction = false) {
  if (when === "other") return;
  if (incapacitated(paladinConditions(sheet))) return refuse("You cannot take that action while Incapacitated.");
  if (when === "reaction" && sheet.context.authority.kind === "live") {
    if (!boardReaction) return refuse("Use your reaction on the encounter board.", "liveAuthority");
    return;
  }
  if (!state.turn) return;
  if (state.offTurn && when !== "reaction") return refuse("Start your next turn to take an action or bonus action.");
  if (state.turn[when]) return refuse(`Your ${when} was used for ${state.turn[when]}. It returns at the start of your next turn.`);
  const companion = companionCosts(companionTurn(sheet.play));
  // An attack made here and one traded to the companion belong to the same Attack action.
  const attack = (state.attacks?.count ?? 0) > (sheet.play.paladin?.attacks?.count ?? 0);
  if (when === "bonus action" && companion.bonus || when === "action" && (companion.action || companion.attacking && !attack)) {
    return refuse(`Your ${when} was used with your companion. It returns at the start of your next turn.`);
  }
  state.turn = { ...state.turn, [when]: title };
}

/** One accepted action produces one play revision, including the spell, any rider and any persistent vitals it changes. */
export function use(context: PaladinUse, input: Use): PaladinPlan {
  const { sheet, paladin } = context;
  const { rule, lines, cost, effect, currentHp, cast } = input;
  const { name, timing = "other" } = PALADIN_TRAITS[rule];
  if (!paladin.traits[rule]) return refuse(`${name} is unavailable at this Paladin level or with this oath.`);
  const title = input.title ?? name;
  const when = input.timing ?? timing;
  const state = { ...input.state ?? context.state };
  if (rule !== "mastery") delete state.hit;
  if (state.turn && input.oncePerTurn) {
    if (state.offTurn && rule !== "spirit") return refuse("Use this on your own turn.");
    if (state.thisTurn?.includes(rule)) return refuse(`You have already used ${title} this turn.`);
    state.thisTurn = [...state.thisTurn ?? [], rule];
  }
  const denied = spendTime(sheet, state, when, title);
  if (denied) return denied;
  let play = input.play ?? sheet.play;
  if (cost) {
    const pool = paladinPool(sheet, paladin, cost.pool);
    if (!pool) return refuse(`Link the Paladin's ${PALADIN_TRAITS[cost.pool].name} counter first.`, "resource");
    const amulet = context.devout && devoutOptions(sheet).find(option => option.id === context.devout);
    if (context.devout && (!amulet || pool.id !== paladinPool(sheet, paladin, "channel")?.id || cost.restore || (cost.amount ?? 1) !== 1)) {
      return refuse("Wear and attune the selected Amulet of the Devout to use it for Channel Divinity.", "resource");
    }
    const paid = context.planPool({ ...sheet, play }, {
      kind: cost.restore ? "restorePool" : "spendPool", poolId: amulet ? amulet.id : pool.id, amount: cost.amount ?? 1, expected: sheet.revisions,
    });
    if ("ok" in paid) return paid;
    play = paid.change.play ?? play;
    if (amulet) lines.push(`${amulet.source.name} used until dawn · Channel Divinity preserved`);
  }
  if (effect) state.effects = { ...state.effects, [rule]: effect };
  if (cast && state.spells) state.spells = state.spells.map(spell =>
    spell.revision !== undefined || sheet.play.paladin?.spells?.includes(spell) ? spell : { ...spell, revision: sheet.revisions.play + 1 });
  state.last = { rule, title, lines };
  if (sheet.context.authority.kind !== "persistent" && (currentHp !== undefined || play.conditions !== sheet.play.conditions
    || play.tempHp !== sheet.play.tempHp || play.exhaustion !== sheet.play.exhaustion)) {
    return refuse("The encounter controls this character's HP and conditions.", "liveAuthority");
  }
  return { change: { play: { ...play, paladin: state }, ...(currentHp === undefined ? {} : { currentHp }),
    ...(input.damageTaken && { damageTaken: input.damageTaken }) }, ...(cast && { cast }) };
}
