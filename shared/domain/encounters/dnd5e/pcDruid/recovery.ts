import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState, PcPoolId, PcRest, PcSheet, PcVitals } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityState } from "../entity.js";
import { druidIncapacitated, druidState, expireDruidBenefits, INNERVATE_SLOT, pcFormUser } from "./rules.js";
import { guardianPool } from "./guardian.js";
import { retainDruidClocks } from "./timing.js";
import { druidDamage } from "./concentration.js";
import { setBeastUses } from "./beastUses.js";

type Rest = Extract<PcRest, { completed: true }>;

/** Work on the rest's private copy, after automatic recharge and any other user's recovery of shared slots. */
export function restDruid(sheet: PcSheet, rest: Rest, rested: PcPlayState, spent: PcPlayState["spent"]) {
  const guardian = sheet.play.druid?.shape?.form === "guardian";
  const druid = pcFormUser(sheet.build, guardian);
  if (rest.kind === "long") {
    delete rested.innervate;
    delete spent[INNERVATE_SLOT];
  }
  // The item still recharges at dawn if it is stowed or no longer attuned.
  if (rest.kind === "long" && rest.dawn) for (const row of sheet.inventory.items) if (row.rules?.feralGuardian) {
    const pool = guardianPool(row, sheet.play);
    delete spent[pool.id];
    if (pool.legacyId) delete spent[pool.legacyId];
  }
  const requested = rest.kind === "long" ? rest.druidOmen || rest.druidLand : rest.naturalRecovery || rest.walkerInDreams;
  if (!druid || (druid.level < 2 && (requested || (!druid.fluid && !guardian && !sheet.play.druid?.strikes)))) {
    return requested ? "The Druid feature is unavailable." : undefined;
  }
  const state = druidState(druid, sheet.play);
  if (state.shape?.guardianTemp) rested.tempHp = 0;
  const next: PcDruidPlay = { classId: state.classId, known: state.known };
  if (state.starMap) next.starMap = state.starMap;
  if (state.dropped) next.dropped = state.dropped;
  if (rest.kind === "long") {
    if (rest.druidLand && (druid.circle !== "land" || !druid.entry.subclass?.catalogId)) return "Choose a land for a linked Circle of the Land.";
    if (druid.level >= 2) next.replace = true;
    if (rest.druidOmen) {
      if (druid.circle !== "stars" || druid.level < 6 || state.starMap?.held === false) return "Consult your Star Map to gain a Cosmic Omen.";
      next.omen = rest.druidOmen;
    }
    rested.druid = next;
    return;
  }
  // A completed Short Rest takes at least an hour. Shorter durations expire, including Starry Form and spirits.
  for (const key of ["replace", "resurgenceSlot", "magicianSlot", "familiar", "omen"] as const) {
    if (state[key]) Object.assign(next, { [key]: state[key] });
  }
  setBeastUses(next, state.beastUses?.filter(use => use.daily &&
    (use.actor === "familiar" && state.familiar || typeof use.form === "number")));
  const shape = guardian ? state.covered : state.shape;
  if (shape && shape.hours > 1) {
    next.shape = { form: shape.form, worn: shape.worn, hours: shape.hours - 1 };
    const clock = state.clocks?.find(row => row.effect === "shape");
    if (clock && clock.rounds > 600) next.clocks = [{ effect: "shape", rounds: clock.rounds - 600 }];
  }
  const { calculated } = sheet;
  const pay = (id: PcPoolId | undefined) => {
    const pool = calculated.pools.find(counter => counter.id === id);
    if (!pool || !pool.current) return false;
    spent[pool.id] = pool.spent + 1;
    if (pool.legacyId) delete spent[pool.legacyId];
    return true;
  };
  if (rest.naturalRecovery) {
    const { slots } = rest.naturalRecovery;
    if (druid.circle !== "land" || druid.level < 6 || !slots.length || !pay(druid.pool("natural-recovery"))) {
      return "Natural Recovery is unavailable.";
    }
    const seen = new Set<PcPoolId>();
    let budget = Math.ceil(druid.level / 2);
    for (const { poolId, amount } of slots) {
      const slot = calculated.pools.find(pool => pool.id === poolId && pool.kind === "slot");
      const used = spent[poolId] ?? 0;
      if (!slot?.slotLevel || slot.slotLevel > 5 || seen.has(poolId) || !Number.isInteger(amount) || amount < 1 || amount > used) {
        return "Select expended Spellcasting slots of levels 1–5 once each.";
      }
      budget -= amount * slot.slotLevel;
      if (budget < 0) return "Choose fewer slot levels for Natural Recovery.";
      if (used === amount) delete spent[poolId];
      else spent[poolId] = used - amount;
      seen.add(poolId);
    }
  }
  let castsSpell = false;
  if (rest.walkerInDreams) {
    const { spellId, hasDestination } = rest.walkerInDreams;
    const spell = calculated.spells.find(row => row.id === spellId);
    const portal = spell?.name.toLowerCase() === "teleportation circle";
    const counter = calculated.pools.find(pool => pool.id === spell?.rights?.poolId);
    if (druid.circle !== "dreams" || druid.level < 14 || (next.shape && druid.level < 18)
      || spell?.druidGrant !== "dreams" || !spell.eligible || !counter?.current || (!portal && hasDestination !== undefined)) {
      return "Walker in Dreams cannot cast that spell at the end of this rest.";
    }
    // A failed portal without a Long Rest destination on this plane does not waste the feature.
    if (!portal || hasDestination) castsSpell = pay(counter.id);
  }
  if (sheet.play.druid) rested.druid = next;
  if (castsSpell) return { castsSpell: true as const };
}
/** Live and persistent changes both pass here. Replacing the temporary HP also loses the spores they sustained. */
export function afterDruidVitals(play: PcPlayState, incapacitated: boolean, lostTemp: boolean, endFluid = lostTemp, died = false) {
  const old = play.druid;
  if (!old || !(incapacitated && (old.shape || old.sea || old.constellation || old.sanctuary || old.totem || old.call)
    || died && old.spiritHp || lostTemp && (old.symbiosis || old.shape?.guardianTemp)
    || endFluid && (old.shape?.form === "fluid" || old.shape?.form === "guardian"))) return play;
  const state = { ...old };
  expireDruidBenefits(state, incapacitated, lostTemp, endFluid);
  if (died) delete state.spiritHp;
  retainDruidClocks(state);
  if (lostTemp && state.shape?.guardianTemp) {
    state.shape = { ...state.shape };
    delete state.shape.guardianTemp;
  }
  return { ...play, druid: state };
}

/** Projecting a live copy and committing the board must end the same effects. */
export function afterLiveDruidVitals(
  play: PcPlayState, vitals: PcVitals, combat: Pick<DnD5eEntityState, "conditions" | "deathSaveFailures">, replaced = false,
) {
  const conditions = combat.conditions ?? [];
  const died = combat.deathSaveFailures >= 3 || vitals.exhaustion >= 6
    || [...vitals.conditions, ...conditions].some(({ name }) => /^dead$/i.test(name.trim()));
  return afterDruidVitals(play, died || druidIncapacitated(vitals, conditions), !vitals.tempHp || replaced, !vitals.tempHp || died, died);
}

export function afterDruidCommand(
  sheet: PcSheet, command: import("shared/DTO/pcSheets/types.js").PcSheetCommand,
  change: Extract<import("../pcResources.js").PcCommandResult, { ok: true }>["change"],
) {
  if (!sheet.play.druid) return;
  // The new temporary HP can have exactly the same total and may have been granted by another class.
  // Losing the spores' own grant differs from dropping to zero for Polymorph.
  // grantTemp already retired the old source for Druid actions, including when this casting created a new one.
  if (command.kind === "druid") return;
  if (change.replacedTempHp && (sheet.play.druid.symbiosis || sheet.play.druid.shape?.guardianTemp)) {
    change.play = afterDruidVitals(change.play ?? sheet.play, false, true, false);
  }
  const play = change.play ?? sheet.play;
  const old = play.druid;
  if ((command.kind === "cast" || ("castsSpell" in change && change.castsSpell)) && old?.shape?.spell === "prowl") {
    const druid = { ...old, shape: { ...old.shape, spell: undefined } };
    retainDruidClocks(druid);
    change.play = { ...play, druid };
  }
  if (sheet.context.authority.kind !== "persistent" || (!change.play && change.currentHp === undefined)) return;
  const vitals = { ...sheet.vitals, currentHp: change.currentHp ?? sheet.vitals.currentHp, tempHp: play.tempHp,
    conditions: command.kind === "setConditions" ? play.conditions : sheet.vitals.conditions, exhaustion: play.exhaustion };
  const incapacitated = druidIncapacitated(vitals);
  const died = vitals.exhaustion >= 6 || vitals.conditions.some(condition => /^dead$/i.test(condition.name.trim()));
  const updated = afterDruidVitals(change.play ?? play, incapacitated,
    play.tempHp === 0 || command.kind === "setTempHp",
    play.tempHp === 0 || died, died);
  if (incapacitated && play.druid?.shape?.guardianTemp) {
    change.play = { ...updated, tempHp: 0 };
  } else if ((change.damageTaken || command.kind === "damage" && command.amount > 0) && !incapacitated) {
    // A ward can absorb part or all of the original hit before any of it reaches the caster.
    const taken = change.damageTaken ?? ((sheet.vitals.currentHp - vitals.currentHp) + (sheet.vitals.tempHp - vitals.tempHp));
    const checked = druidDamage(updated, taken);
    if (checked !== play) change.play = checked;
  } else if (updated !== play) change.play = updated;
}
