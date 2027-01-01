import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState, PcPoolId, PcRest, PcSheet, PcVitals } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityState } from "../entity.js";
import { druidFormHours, druidState, INNERVATE_SLOT, pcFormUser } from "./rules.js";
import { guardianPool } from "./guardian.js";
import { setBeastUses } from "./beastUses.js";
import { afterWizardVitals } from "../pcWizard/shape.js";
import { pcIncapacitated } from "../pcConditions.js";
import { setPoolSpent, setSpentCount } from "../pcPoolCounts.js";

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
    setPoolSpent(spent, guardianPool(row, sheet.play), 0);
  }
  const requested = rest.kind === "long" ? rest.druidOmen || rest.druidLand : rest.naturalRecovery || rest.walkerInDreams;
  if (!druid || (druid.level < 2 && (requested || (!druid.fluid && !guardian)))) {
    return requested ? "The Druid feature is unavailable." : undefined;
  }
  const state = druidState(druid, sheet.play);
  if (guardian) rested.tempHp = 0;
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
  // A completed Short Rest takes at least an hour. Shorter durations expire, including spirits.
  for (const key of ["replace", "resurgenceSlot", "magicianSlot", "familiar", "omen"] as const) {
    if (state[key]) Object.assign(next, { [key]: state[key] });
  }
  setBeastUses(next, state.beastUses?.filter(use => use.daily &&
    (use.actor === "familiar" && state.familiar || typeof use.form === "number")));
  // Polymorph and Shapechanger last an hour, as does Wild Shape before Druid level 4.
  if (state.shape && !guardian && state.shape.form !== "fluid" && druidFormHours(druid.level) > 1) next.shape = state.shape;
  const { calculated } = sheet;
  const pay = (id: PcPoolId | undefined) => {
    const pool = calculated.pools.find(counter => counter.id === id);
    if (!pool || !pool.current) return false;
    setPoolSpent(spent, pool, pool.spent + 1);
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
      setSpentCount(spent, poolId, used - amount);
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
/** Polymorph lends a body with temporary HP of its own. They go when it ends, however it ends. */
export const borrowsBody = ({ druid, wizards }: PcPlayState) =>
  druid?.shape?.form === "guardian" || !!wizards?.some(({ form }) => form && !form.ended);

/** Live and persistent changes both pass here. */
export function afterDruidVitals(play: PcPlayState, incapacitated: boolean, noTemp: boolean, died = false) {
  const old = play.druid;
  const form = old?.shape?.form;
  const borrowed = form === "fluid" || form === "guardian";
  const ends = form !== undefined && (borrowed && noTemp || incapacitated && form !== "fluid");
  if (!old || !ends && !(died && old.spiritHp)) return play;
  const state = { ...old };
  if (ends) delete state.shape;
  if (died) delete state.spiritHp;
  return { ...play, druid: state };
}

/** Projecting a live copy and committing the board must end the same forms. */
export function afterLiveVitals(
  play: PcPlayState, vitals: Omit<PcVitals, "maxHp">, combat: Pick<DnD5eEntityState, "conditions" | "deathSaveFailures">,
) {
  const conditions = combat.conditions ?? [];
  const died = combat.deathSaveFailures >= 3 || vitals.exhaustion >= 6
    || [...vitals.conditions, ...conditions].some(({ name }) => /^dead$/i.test(name.trim()));
  const incapacitated = died || pcIncapacitated(vitals, conditions);
  const noTemp = !vitals.tempHp || died;
  return afterDruidVitals(afterWizardVitals(play, incapacitated, noTemp), incapacitated, noTemp, died);
}

/** Out of a fight the sheet ends its own forms. */
export function afterFormCommand(
  sheet: PcSheet, command: import("shared/DTO/pcSheets/types.js").PcSheetCommand,
  change: Extract<import("../pcResources.js").PcCommandResult, { ok: true }>["change"],
) {
  if (command.kind === "druid" || !sheet.play.druid && !change.play?.wizards && !sheet.play.wizards) return;
  if (sheet.context.authority.kind !== "persistent" || (!change.play && change.currentHp === undefined)) return;
  const play = change.play ?? sheet.play;
  const next = afterLiveVitals(play, { ...sheet.vitals, currentHp: change.currentHp ?? sheet.vitals.currentHp,
    tempHp: play.tempHp, conditions: play.conditions, exhaustion: play.exhaustion }, { conditions: [], deathSaveFailures: 0 });
  if (next !== play) change.play = borrowsBody(play) && !borrowsBody(next) ? { ...next, tempHp: 0 } : next;
}
