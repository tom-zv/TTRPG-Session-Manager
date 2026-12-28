import type { PaladinDuration, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { advanceDuration, advanceEffects, advanceGroups, advanceImmunity, turnEffect } from "./state.js";

/** The caller supplies a draft. Closing the sheet's controls cannot end an encounter turn. */
export function endPaladinTurn(state: PaladinState) {
  if (state.turn) state.offTurn = true;
  delete state.attacks;
  delete state.hit;
  if (state.marks) state.marks = state.marks.filter(mark => mark.kind !== "Vex" || mark.rounds > 1);
  if (state.spells) state.spells = state.spells.filter(spell => spell.rounds > 1 || !throughNextTurn(spell.name));
  if (state.effects?.djinni?.rounds === 1) {
    state.effects = { ...state.effects };
    delete state.effects.djinni;
  }
}

const throughNextTurn = (name: string) => name === "Death and Decay" || name.startsWith("Unholy · ") || name === "Guided Prayer" || name.startsWith("Staggering Smite · ");
const turnSpell = (name: string) => name === "Divine Shield" || throughNextTurn(name);

/** Joining a board, activating an effect there, or releasing the character to the sheet. Existing timers
 * retain their own anchors when a new one starts. A different encounter never inherits this round number. */
export function enterPaladinRound(play: PcPlayState, round?: number, onlyNew = false): PcPlayState {
  const { paladin } = play;
  if (!paladin) return play;
  const counted = round === undefined ? undefined : Math.max(1, round);
  let changed = false;
  const anchor = <T extends Partial<PaladinDuration>>(row: T): T => {
    if (row.rounds === undefined || row.countedRound === counted || (onlyNew && row.countedRound !== undefined)) return row;
    changed = true;
    const next = { ...row };
    if (counted === undefined) delete next.countedRound;
    else next.countedRound = counted;
    return next;
  };
  const next = { ...paladin };
  if (counted === undefined) {
    if (next.bloodMaximum !== undefined && !onlyNew) {
      changed = true;
      delete next.bloodMaximum;
      delete next.bloodReleasedAt;
    }
    if (next.buried) {
      changed = true;
      delete next.buried;
    }
    if (next.spells?.some(row => row.boardLink !== undefined)) {
      changed = true;
      next.spells = next.spells.map(row => {
        if (row.boardLink === undefined) return row;
        const unlinked = { ...row };
        delete unlinked.boardLink;
        return unlinked;
      });
    }
  }
  if (paladin.effects) next.effects = Object.fromEntries(Object.entries(paladin.effects)
    .map(([key, effect]) => [key, turnEffect(key) ? effect : anchor(effect)]));
  if (next.spells) next.spells = next.spells.map(spell => turnSpell(spell.name) ? spell : anchor(spell));
  if (paladin.groups) next.groups = paladin.groups.map(anchor);
  if (paladin.protectedFromBanishment) next.protectedFromBanishment = paladin.protectedFromBanishment.map(anchor);
  return changed ? { ...play, paladin: next } : play;
}

/** Advance active effects even when action tracking is off. Extra turns refresh actions and trigger
 * "your next turn", including Shield expiry and a new Vitality pulse. Only main turns count down minutes. */
export function startPaladinTurn(state: PaladinState, revision: number, extraTurn = false, round?: number, buried = false) {
  delete state.slotCast;
  delete state.slotRevision;
  delete state.offTurn;
  delete state.attacks;
  delete state.hit;
  delete state.thisTurn;
  if (state.turn && !buried) {
    state.turnRevision = revision;
    state.turn = {};
  }
  if (!buried && state.steed?.acted) {
    state.steed = { ...state.steed };
    delete state.steed.acted;
  }
  if (state.marks) state.marks = state.marks.filter(mark => mark.rounds > 1).map(mark => ({ ...mark, rounds: mark.rounds - 1 }));
  if (state.effects) state.effects = advanceEffects(state, 1, extraTurn, round);
  if (!extraTurn && state.groups) state.groups = advanceGroups(state, 1, round);
  if (!extraTurn && state.protectedFromBanishment) state.protectedFromBanishment = advanceImmunity(state, 1, round);
  if (state.spells) state.spells = state.spells.flatMap(spell => {
    const next = turnSpell(spell.name) ? advanceDuration(spell, 1) : advanceDuration(spell, extraTurn ? 0 : 1, round);
    if (next?.spirit && !buried) return [{ ...next, spirit: { ...next.spirit, attacks: 0, hit: false } }];
    return next ? [{ ...next, ...(spell.name === "Aura of Vitality" && { pulse: !buried }) }] : [];
  });
}
