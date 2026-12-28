import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcBuild, PcPlayState, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { deathKnight, paladinOf } from "./traits.js";

export const BLOOD_BONUS = 10;
export const bloodReserve = (play: PcPlayState) => play.paladin?.spells?.find(row => row.focus && row.blood)?.blood?.above;

/** Entering current HP first can also increase the board maximum partway.
 * Only the original interval belongs to the spell. Once it ends, match just
 * the value still awaiting correction so a later GM edit can stand. */
export function bloodBase(state: PaladinState | undefined, maxHp: number) {
  if (state?.bloodMaximum === undefined) return;
  const base = state.bloodMaximum - BLOOD_BONUS;
  if (state.spells?.some(row => row.focus && row.blood)) {
    if (maxHp >= base && maxHp <= state.bloodMaximum) return base;
  } else if (maxHp === (state.bloodReleasedAt ?? state.bloodMaximum)) return base;
}

export function releaseBloodMaximum(before: PcPlayState, after: PcPlayState, maxHp: number) {
  const state = after.paladin;
  if (state?.bloodMaximum === undefined || bloodReserve(before) === undefined || bloodReserve(after) !== undefined) return after;
  const base = bloodBase(before.paladin, maxHp);
  if (base !== undefined && maxHp === state.bloodMaximum) return after;
  const paladin = { ...state };
  if (base !== undefined && maxHp > base) paladin.bloodReleasedAt = maxHp;
  else delete paladin.bloodMaximum;
  return { ...after, paladin };
}

/** The board sets both HP values on a maximum edit. Supply the two values
 * together, including the loss of excess HP when concentration ends. */
export function boardBloodHp({ context, vitals }: PcSheet, state: PaladinState) {
  const ceiling = state.bloodMaximum;
  if (context.authority.kind !== "live" || ceiling === undefined) return;
  const active = !!state.spells?.some(row => row.focus && row.blood);
  const base = bloodBase(state, vitals.maxHp);
  if (base === undefined) return;
  const maxHp = active ? ceiling : base;
  return { currentHp: Math.min(vitals.currentHp, maxHp), maxHp, active };
}

function active(build: PcBuild, play: PcPlayState) {
  const spell = play.paladin?.spells?.find(row => row.focus && row.blood);
  if (!spell) return;
  const paladin = paladinOf(build);
  if (paladin?.traits.casting && deathKnight(paladin.entry) && play.paladin?.owner === paladin.entry.id) return spell;
}

/** WoW p. 15. The entity and its carried HP remain bounded by the permanent maximum.
 * Store the top ten HP with the spell, so ending concentration cannot leave them behind. */
export function privatePaladinHp(build: PcBuild, play: PcPlayState, base: number, hp?: number | null) {
  const blood = active(build, play)?.blood;
  const maxHp = base + (blood ? BLOOD_BONUS : 0);
  const stored = hp ?? base;
  const currentHp = Math.min(maxHp, Math.max(0, stored + (stored === base ? blood?.above ?? 0 : 0)));
  return { maxHp, currentHp };
}

/** Split the bound creature's single HP track back into permanent HP and the
 * remaining increase. Losing Concentration or taking damage during combat
 * must never turn the original ten into a permanent gain. Reset skips carry. */
export function carryPaladinHp(play: PcPlayState, live: { currentHp: number; maxHp: number }) {
  const { paladin } = play;
  const maxHp = bloodBase(paladin, live.maxHp) ?? live.maxHp;
  const currentHp = Math.min(maxHp, live.currentHp);
  const above = live.currentHp - currentHp;
  const reserve = bloodReserve(play);
  if (paladin && reserve !== undefined && reserve !== above) {
    const spells = paladin.spells?.map(row => row.focus && row.blood ? { ...row, blood: { ...row.blood, above } } : row);
    play = { ...play, paladin: { ...paladin, spells } };
  }
  return { currentHp, maxHp, play };
}

export function settleVampiricBlood(sheet: PcSheet, command: PcSheetCommand,
  change: { play?: PcPlayState; currentHp?: number; maxHp?: number }, roll?: (sides: number) => number) {
  if (sheet.context.authority.kind !== "persistent") return;
  const play = change.play ?? sheet.play;
  const spell = active(sheet.build, play);
  const blood = spell?.blood;
  if (!spell || !blood || !play.paladin) return;
  const supplied = command.kind === "paladin" && command.action.kind === "vampiricHeal" ? command.action.extra : undefined;
  const base = change.maxHp ?? sheet.entity.hp;
  let hp = change.currentHp ?? sheet.vitals.currentHp;
  const healed = hp > sheet.vitals.currentHp && command.kind !== "setHp" && command.kind !== "settleMaxHp";
  let extra = supplied;
  if (roll && healed && extra === undefined) {
    extra = 0;
    for (let die = 0; die < blood.rank; die++) extra += roll(6);
    hp = Math.min(base + BLOOD_BONUS, hp + extra);
    change.currentHp = hp;
  }
  const above = Math.max(0, hp - base);
  if (above === blood.above && extra === undefined) return;
  const paladin = { ...play.paladin };
  paladin.spells = paladin.spells?.map(row => row === spell ? {
    ...row, blood: { ...blood, above, ...(extra !== undefined && { extra }) },
  } : row);
  if (extra !== undefined && supplied === undefined && paladin.last && paladin.last !== sheet.play.paladin?.last) {
    const line = `Vampiric Blood · +${extra} rolled · ${hp - sheet.vitals.currentHp} total HP regained`;
    paladin.last = { ...paladin.last, lines: [...paladin.last.lines, line] };
  }
  change.play = { ...play, paladin };
}
