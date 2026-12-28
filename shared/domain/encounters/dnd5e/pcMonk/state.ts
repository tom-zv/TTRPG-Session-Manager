import type { PcMonkEffect, PcMonkPlay, PcMonkSource } from "shared/DTO/pcSheets/monk.js";
import type { PcBuild, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcMonk, type PcMonk, type PcMonkGrant } from "./grants.js";

const held = (monk: PcMonk, source: PcMonkSource) => monk.features.get(source.grant)?.id === source.featureId;

/** Class, subclass and level undo retire the affected use. A newly taken copy never inherits an old effect. */
export function monkState(monk: PcMonk, play: PcPlayState, vitals: MonkVitals = play): PcMonkPlay {
  const state = retireMonkEffects(play, vitals).monk;
  if (!state || state.classId !== monk.entry.id) return { classId: monk.entry.id, effects: [] };
  const next = { ...state, effects: state.effects.filter(effect => held(monk, effect)) };
  if (!next.effects.some(row => row.key === "arms") || !next.effects.some(row => row.key === "visage")) {
    next.effects = next.effects.filter(row => row.key !== "body");
  }
  if (state.last && !held(monk, state.last)) delete next.last;
  if (state.bottle && !held(monk, state.bottle)) delete next.bottle;
  return next;
}

export function reconcileMonk(build: PcBuild, play: PcPlayState): PcPlayState {
  if (!play.monk) return play;
  const monk = pcMonk(build);
  const next = monk && monkState(monk, play);
  if (next && next.classId === play.monk.classId && next.effects.length === play.monk.effects.length
    && next.last === play.monk.last && next.bottle === play.monk.bottle) return play;
  const changed = { ...play };
  if (next) changed.monk = next;
  else delete changed.monk;
  return changed;
}

export function advanceMonkTurn(state: PcMonkPlay, own: boolean, countRound = true, round?: number) {
  state.effects = state.effects.flatMap((effect): PcMonkEffect[] => {
    if (effect.duration === "turn") return [];
    if (!own) return [effect];
    if (effect.duration === "start") return [];
    if (effect.duration === "next") return [{ ...effect, duration: "turn" }];
    if (!countRound || !effect.rounds || (round !== undefined && effect.countedRound === round)) return [effect];
    return effect.rounds > 1 ? [{ ...effect, rounds: effect.rounds - 1, ...(round !== undefined && { countedRound: round }) }] : [];
  });
}

/** A board link and its round counter belong to one binding. A new binding can begin mid-encounter. */
export function enterMonkRound(play: PcPlayState, round?: number, onlyNew = false): PcPlayState {
  const update = (row: PcMonkEffect) => (!onlyNew && (row.buried || row.boardLink !== undefined))
    || (row.rounds && row.countedRound !== round && (!onlyNew || row.countedRound === undefined));
  if (!play.monk?.effects.some(update)) return play;
  const effects = play.monk.effects.map(row => {
    if (!update(row)) return row;
    const next = { ...row };
    if (!onlyNew) {
      delete next.buried;
      delete next.boardLink;
    }
    if (round === undefined || !row.rounds) delete next.countedRound;
    else next.countedRound = round;
    return next;
  });
  return { ...play, monk: { ...play.monk, effects } };
}

export function restMonk(build: PcBuild, rested: PcPlayState, long: boolean, dawn: boolean) {
  const monk = pcMonk(build);
  if (!monk || (!rested.monk && !(long && monk.has("tranquility")))) return;
  const next = monkState(monk, rested);
  next.effects = next.effects.flatMap((effect): PcMonkEffect[] => {
    if (effect.duration === "special" && effect.key !== "body") return [effect];
    if (long || effect.duration !== "untilLong") return [];
    // Darkvision lasts eight hours. A Short Rest uses one of them.
    if (!effect.rounds) return [effect];
    return effect.rounds > 600 ? [{ ...effect, rounds: effect.rounds - 600 }] : [];
  });
  if (dawn) monkDawn(next);
  const sanctuary = monk.features.get("tranquility");
  if (long && sanctuary) next.effects.push({ key: "tranquility", label: "Tranquility · Sanctuary", duration: "untilLong",
    grant: "tranquility", featureId: sanctuary.id });
  delete next.last;
  rested.monk = next;
}

export interface MonkVitals {
  currentHp?: number;
  exhaustion: number;
  conditions: readonly { name: string }[];
}

/** Temporary board conditions are deliberately not in the vitals that carry home after the fight. */
export function monkVitals({ context: { authority }, vitals }: Pick<PcSheet, "context" | "vitals">) {
  if (authority.kind !== "live") return vitals;
  // The encounter projects only non-carried conditions here. They have no persistent ID.
  const combat = (authority.combat.conditions ?? []).map(({ name }, index) => ({
    id: `combat-${index}-${name.trim().toLowerCase()}`, name: name.trim(),
  }));
  return {
    exhaustion: vitals.exhaustion,
    currentHp: authority.combat.deathSaveFailures >= 3 ? 0 : vitals.currentHp,
    conditions: [...vitals.conditions, ...combat],
  };
}

export const monkIncapacitated = ({ currentHp, exhaustion, conditions }: MonkVitals) =>
  (currentHp ?? 1) <= 0 || exhaustion >= 6
  || conditions.some(({ name }) => /^(incapacitated|paralyzed|petrified|stunned|unconscious|dead)$/i.test(name.trim()));

export const disciplineRounds = new Map<PcMonkGrant, number>([
  ["clench", 10], ["gale", 10], ["hungry", 10], ["wave", 100], ["ride", 100], ["mistStance", 600], ["mountain", 600],
]);
const shadowConcentration = new Set(["darkness", "shadowDark", "shadowTrace", "shadowSilence"]);
export const monkConcentration = (row: PcMonkEffect) => shadowConcentration.has(row.key) || disciplineRounds.has(row.grant);
const endsOnIncapacity = new Set(["superior", "attune", "stride", "cloak", "arms", "visage", "body", "awakened", "dodge"]);

/** XPHB pp. 15, 28, 103–106. Ending these is permanent. A conditional bonus such as
 * Agile Parry instead checks incapacity while the bonus would apply. */
export function retireMonkEffects(play: PcPlayState, vitals: MonkVitals): PcPlayState {
  if (!play.monk?.effects.length) return play;
  const unable = monkIncapacitated(vitals);
  const immobile = vitals.conditions.some(({ name }) => /^(grappled|restrained)$/i.test(name.trim()));
  if (!unable && !immobile) return play;
  const effects = play.monk.effects.filter(row =>
    !(unable && (endsOnIncapacity.has(row.key) || monkConcentration(row))) && !(immobile && row.key === "dodge"));
  return effects.length === play.monk.effects.length ? play : { ...play, monk: { ...play.monk, effects } };
}

export function monkDawn(state: PcMonkPlay) {
  delete state.untilDawn;
  state.effects = state.effects.flatMap((effect): PcMonkEffect[] => {
    if (effect.key !== "palm" || !effect.amount) return [effect];
    const days = effect.amount - 1;
    return days > 0 ? [{ ...effect, amount: days, label: palmLabel(effect.target, days) }] : [];
  });
}
export const palmLabel = (target: string | undefined, days: number) =>
  `Quivering Palm · ${target} · ${days} day${days === 1 ? "" : "s"} left`;
