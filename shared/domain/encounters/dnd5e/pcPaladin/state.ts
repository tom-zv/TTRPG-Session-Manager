import type { PaladinDuration, PaladinState } from "shared/DTO/pcSheets/paladin.js";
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
  if (!play?.paladin) return play;
  const { buried, styleUndo, turnRevision, slotRevision, attacks } = play.paladin;
  if (!buried && !styleUndo && !turnRevision && !slotRevision && !attacks?.revision) return play;
  const paladin = { ...play.paladin };
  if (attacks) {
    paladin.attacks = { ...attacks };
    delete paladin.attacks.revision;
  }
  delete paladin.buried;
  delete paladin.styleUndo;
  delete paladin.slotRevision;
  delete paladin.turnRevision;
  return { ...play, paladin };
}

const poolKeys: Partial<Record<PaladinTrait, string>> = {
  hands: "lay-on-hands", nimbus: "holy-nimbus", legend: "living-legend", gloriousDefense: "glorious-defense",
  coil: "death-coil", runicMastery: "runic-mastery", horsemen: "aspect-of-the-horsemen",
  sentinel: "undying-sentinel", elder: "elder-champion", angel: "avenging-angel", rebuke: "elemental-rebuke",
  scion: "noble-scion", deliverance: "holy-deliverance", exalted: "exalted-champion", invincible: "invincible-conqueror",
  bulwark: "mortal-bulwark", dread: "dread-lord",
};

/** A manual counter, another class's Channel Divinity, or a link the player removed cannot pay. */
export function paladinPool(sheet: Pick<PcSheet, "build" | "calculated">, paladin: Paladin, rule: PaladinTrait): PcPoolView | undefined {
  const ids = paladin.traits[rule]?.poolIds;
  const key = poolKeys[rule] ?? "channel-divinity";
  if (key === "channel-divinity" && !paladin.traits.channel) return;
  const own = sheet.build.pools.find(pool => ids?.includes(pool.id) && pool.scaling?.classId === paladin.entry.id && pool.resourceKey === key);
  return own && sheet.calculated.pools.find(pool => pool.id === own.id);
}

export const turnEffect = (key: string) => key === "djinni" || key === "protect" || key === "smiteProtection";

/** As in effectClock, a minute gets its full opening round. A new effect can start before its owner's main turn. */
export function advanceDuration<T extends Partial<PaladinDuration>>(row: T, elapsed: number, round?: number): T | undefined {
  if (!elapsed || row.rounds === undefined || (round !== undefined && round <= (row.countedRound ?? 1))) return row;
  if (row.rounds <= elapsed) return;
  return { ...row, rounds: row.rounds - elapsed, ...(round !== undefined && { countedRound: round }) };
}

export function advanceEffects(state: PaladinState, rounds: number, extraTurn = false, round?: number) {
  const effects: PaladinState["effects"] = {};
  for (const [key, effect] of Object.entries(state.effects ?? {})) {
    const next = turnEffect(key) ? advanceDuration(effect, rounds) : advanceDuration(effect, extraTurn ? 0 : rounds, round);
    if (next) effects[key as PaladinTrait] = next;
  }
  return effects;
}

export function advanceGroups(state: PaladinState, rounds: number, round?: number) {
  return state.groups?.flatMap(group => advanceDuration(group, rounds, round) ?? []);
}

export function advanceImmunity(state: PaladinState, rounds: number, round?: number) {
  return state.protectedFromBanishment?.flatMap(ward => advanceDuration(ward, rounds, round) ?? []);
}

export const steedMaximum = (rank: number) => 5 + 10 * rank;

export function restPaladin(play: PcPlayState, long: boolean, build?: PcBuild, stayedAwake = false): PcPlayState {
  const pc = build && paladinOf(build);
  const before = pc ? currentPaladinState(play, pc) : play.paladin;
  if (!before) return play;
  const rounds = long ? 4800 : 600;
  const paladin: PaladinState = {
    owner: before.owner, effects: advanceEffects(before, rounds), groups: advanceGroups(before, rounds),
    protectedFromBanishment: advanceImmunity(before, rounds),
  };
  // SCAG, Champion Challenge. No timer, but sleep incapacitates the
  // Paladin. A trait such as Trance can let them rest without sleeping.
  if (long && !stayedAwake && paladin.groups) paladin.groups = paladin.groups.filter(row => row.rule !== "challenge");
  if (long && pc) paladin.rest = { level: pc.entry.level, prepare: !!pc.traits.casting, mastery: !!pc.traits.mastery };
  if (pc?.traits.runeforging && long) paladin.forging = { ...before.forging, transfer: true };
  else if (before.forging) paladin.forging = before.forging;
  if (!long && before.rest) paladin.rest = before.rest;
  if (!long && before.prayerUsed) paladin.prayerUsed = true;
  if (before.styleUndo) paladin.styleUndo = before.styleUndo;
  if (before.styleLevels) paladin.styleLevels = before.styleLevels;
  if (!long && before.excluded) paladin.excluded = before.excluded;
  if (before.steed) {
    const mount = { ...before.steed };
    delete mount.acted;
    if (long) {
      mount.hp = steedMaximum(mount.rank);
      mount.used = false;
      mount.diceSpent = 0;
    }
    paladin.steed = mount;
  }
  if (before.element) paladin.element = before.element;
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
    if (paladin.styleUndo.some(row => !keep.includes(row) && row.rule === paladin.last?.rule)) delete paladin.last;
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
      delete forging.bloodOffer;
    }
    paladin.forging = forging;
  }
  if (!current.traits.steed || (paladin.steed?.type === "Undead" && !deathKnight(current.entry))) delete paladin.steed;
  if (!current.traits.mastery) {
    delete paladin.attacks;
    delete paladin.marks;
    delete paladin.hit;
  }
  if (!current.traits.casting) delete paladin.spells;
  if (!current.traits.shielding) delete paladin.element;
  if (!current.traits.protection) delete paladin.protection;
  if (!current.traits.bulwark) delete paladin.protectedFromBanishment;
  if (!current.traits.emissary) delete paladin.excluded;
  if (paladin.thisTurn?.some(key => !current.traits[key])) paladin.thisTurn = paladin.thisTurn.filter(key => current.traits[key]);
  if (paladin.last && !current.traits[paladin.last.rule]) delete paladin.last;
  if (paladin.groups?.some(group => !current.traits[group.rule])) paladin.groups = paladin.groups.filter(group => current.traits[group.rule]);
  if (paladin.effects && Object.keys(paladin.effects).some(key => !current.traits[key as PaladinTrait])) {
    paladin.effects = { ...paladin.effects };
    for (const key of Object.keys(paladin.effects) as PaladinTrait[]) {
      if (!current.traits[key]) delete paladin.effects[key];
    }
  }
  const old = play.paladin;
  return (Object.keys(old) as (keyof PaladinState)[]).every(key => paladin[key] === old[key]) ? play : { ...play, paladin };
}

/** Some effects end immediately on incapacitation. Others (such as the protective aura) are only suspended. */
export function onPaladinConditions(play: PcPlayState, conditions: PaladinConditions): PcPlayState {
  if (!play.paladin || !incapacitated(conditions)) return play;
  const paladin = { ...play.paladin };
  const { effects, groups, spells } = paladin;
  if (effects?.sense || effects?.exalted) {
    paladin.effects = { ...effects };
    delete paladin.effects.sense;
    delete paladin.effects.exalted;
    if (!Object.keys(paladin.effects).length) delete paladin.effects;
  }
  if (groups?.some(group => group.rule === "challenge")) paladin.groups = groups.filter(group => group.rule !== "challenge");
  if (spells?.some(spell => spell.focus)) paladin.spells = spells.filter(spell => !spell.focus);
  return effects === paladin.effects && groups === paladin.groups && spells === paladin.spells ? play : { ...play, paladin };
}
