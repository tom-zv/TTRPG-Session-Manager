import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcBuild, PcPlayState, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcTotalLevel } from "../pcLevels.js";
import { CANTRIP_STYLES, cantripLevel, deathKnight, paladinOf, type Paladin, type PaladinTrait } from "./traits.js";
import { isIncapacitatingCondition } from "../pcConditions.js";

/** Persistent and round-limited conditions are separate on a live sheet. Neither must be copied into the other. */
export type PaladinConditions = readonly { name: string }[];
export function paladinConditions({ vitals, context }: Pick<PcSheet, "vitals" | "context">): PaladinConditions {
  const authority = context.authority;
  const all = authority.kind === "live" && authority.combat.conditions?.length
    ? [...vitals.conditions, ...authority.combat.conditions] : vitals.conditions;
  return vitals.currentHp === 0 && !all.some(row => row.name.trim().toLowerCase() === "unconscious")
    ? [...all, { name: "Unconscious" }] : all;
}

export const incapacitated = (conditions: PaladinConditions) => conditions.some(isIncapacitatingCondition);

export function currentPaladinState(play: PcPlayState, paladin: Paladin): PaladinState {
  return play.paladin?.owner === paladin.entry.id ? play.paladin : { owner: paladin.entry.id };
}

/** A past spell can now be private. Only the server consumes the history to unwind a level. */
export function paladinView(play: PcPlayState | null): PcPlayState | null {
  if (!play?.paladin?.styleUndo) return play;
  const paladin = { ...play.paladin };
  delete paladin.styleUndo;
  return { ...play, paladin };
}

const poolKeys: Partial<Record<PaladinTrait, string>> = {
  gloriousDefense: "glorious-defense", runicMastery: "runic-mastery", rebuke: "elemental-rebuke", sentinel: "undying-sentinel",
};

/** A manual counter, another class's Channel Divinity, or a link the player removed cannot pay. */
export function paladinPool(sheet: Pick<PcSheet, "build" | "calculated">, paladin: Paladin, rule: PaladinTrait): PcPoolView | undefined {
  const ids = paladin.traits[rule]?.poolIds;
  const key = poolKeys[rule] ?? "channel-divinity";
  if (key === "channel-divinity" && !paladin.traits.channel) return;
  const own = sheet.build.pools.find(pool => ids?.includes(pool.id) && pool.scaling?.classId === paladin.entry.id && pool.resourceKey === key);
  return own && sheet.calculated.pools.find(pool => pool.id === own.id);
}

export const steedMaximum = (rank: number) => 5 + 10 * rank;

/** A Long Rest offers the day's choices again, lets a rune move and restores the steed. */
export function restPaladin(play: PcPlayState, long: boolean, build: PcBuild): PcPlayState {
  const pc = paladinOf(build);
  if (!long || !pc) return play;
  const before = currentPaladinState(play, pc);
  const paladin: PaladinState = { ...before, rest: { level: pc.entry.level, prepare: !!pc.traits.casting, mastery: !!pc.traits.mastery } };
  if (pc.traits.runeforging) paladin.forging = { ...before.forging, transfer: true };
  if (before.steed) paladin.steed = { ...before.steed, hp: steedMaximum(before.steed.rank), used: false, diceSpent: 0 };
  return { ...play, paladin };
}

/** Refresh, a changed oath and undo must retire benefits without returning the uses they cost. */
export function reconcilePaladin(build: PcBuild, play: PcPlayState): PcPlayState {
  if (!play.paladin) return play;
  const current = paladinOf(build);
  if (!current || current.entry.id !== play.paladin.owner) {
    const next = { ...play };
    delete next.paladin;
    return next;
  }
  const paladin = { ...play.paladin };
  for (const key of CANTRIP_STYLES) {
    if (paladin.styleLevels?.[key] && (!current.traits[key] || paladin.styleLevels[key] !== cantripLevel(build, current.entry, key))) {
      paladin.styleLevels = { ...paladin.styleLevels };
      delete paladin.styleLevels[key];
      if (!Object.keys(paladin.styleLevels).length) delete paladin.styleLevels;
    }
  }
  if (paladin.styleUndo) {
    const keep = paladin.styleUndo.filter(row => row.featureId === current.traits[row.rule]?.id && row.level <= cantripLevel(build, current.entry, row.rule));
    if (!keep.length) delete paladin.styleUndo;
    else if (keep.length !== paladin.styleUndo.length) paladin.styleUndo = keep;
  }
  if (paladin.rest && paladin.rest.level !== current.entry.level) paladin.rest = { ...paladin.rest, level: current.entry.level };
  if (!current.traits.runeforging) delete paladin.forging;
  else if (paladin.forging) {
    const forging = { ...paladin.forging };
    const total = pcTotalLevel(build);
    if (forging.replaceAt !== total) delete forging.replaceAt;
    if (forging.history?.some(entry => entry.level > total)) {
      // Level Undo also restores the prior oath column. Never refund a cost by replaying the inscription.
      forging.inscribed = forging.history.find(entry => entry.level > total)!.was;
      forging.history = forging.history.filter(entry => entry.level <= total);
    }
    paladin.forging = forging;
  }
  if (!current.traits.steed || (paladin.steed?.type === "Undead" && !deathKnight(current.entry))) delete paladin.steed;
  if (!current.traits.shielding) delete paladin.element;
  const old = play.paladin;
  return (Object.keys(old) as (keyof PaladinState)[]).every(key => paladin[key] === old[key]) ? play : { ...play, paladin };
}
