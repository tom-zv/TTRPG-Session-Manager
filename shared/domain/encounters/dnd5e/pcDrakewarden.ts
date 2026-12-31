import type { DrakeGrant, PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcBuild, PcFeature, PcFeatureId, PcPlayState, PcPoolId, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { beastFeature, isDrakewarden, type BeastPrintings } from "./pcBeastAwards.js";
import { BEAST_GONE, changeBeastHp, rangerUnable, refuseBeast, restBeastFully, spendBeastDice, type BeastFailure, type BeastPlan } from "./pcBeastBody.js";
import { rangerDied, revivalSlots } from "./pcRangerBeast.js";

/** The revised parent's FTD subclass grants the original printing's features. Follow their award chain and
 * the exact linked counters, including on older sheets whose catalog links are now private. */
export function drakeGrant(build: PcBuild, printed: BeastPrintings, body?: PcPlayState["drake"]): DrakeGrant | undefined {
  const owners = build.classes.filter(entry => isDrakewarden(entry, printed));
  // An older Ranger/Hunter pair can take the same subclass twice. Only a living drake can
  // disambiguate its owner, and only while the exact award that summoned it is still held.
  const owner = owners.length === 1 ? owners[0] : owners.find(entry => entry.id === body?.classId);
  if (!owner) return;
  const { id: classId, level } = owner;
  const held = (id: number | undefined, at: number) => id && level >= at ? beastFeature(build, classId, id, printed) : undefined;
  const companion = held(printed.drake, 3);
  if (!companion || (owners.length > 1 && companion.id !== body?.featureId)) return;
  const counter = (feature: PcFeature | undefined, key: string) => {
    if (!feature) return;
    // Make manual removes scaling but keeps the award link and the server-owned resource key.
    const matches = build.pools.filter(pool => pool.source.catalogId === feature.source.catalogId
      && pool.resourceKey === key && feature.poolIds?.includes(pool.id));
    const [pool] = matches;
    if (matches.length === 1 && (!pool.scaling || pool.scaling.classId === classId)) return pool.id;
  };
  const perfected = held(printed.perfected, 15);
  return {
    classId, featureId: companion.id, summon: counter(companion, "drake-companion"),
    fang: !!held(printed.fang, 7), breath: counter(held(printed.breath, 11), "drake-s-breath"),
    perfected: !!perfected, resistance: counter(perfected, "reflexive-resistance"),
  };
}

const maximum = (level: number) => 5 + 5 * level;

export function drakeCompanion({ build, ranger, play }: Pick<PcSheet, "build" | "ranger" | "play">) {
  const companion = companionOf(build, play, ranger?.drake);
  // On an older Ranger/Hunter pair the present body wins. Without one, keep the Beast Master fallback.
  if (companion?.beast || !ranger?.beasts?.length) return companion;
}

function companionOf(build: PcBuild, play: PcPlayState, grant: DrakeGrant | undefined) {
  const level = grant && build.classes.find(entry => entry.id === grant.classId)?.level;
  if (!grant || !level) return;
  const body = play.drake;
  const beast = body?.classId === grant.classId && body.featureId === grant.featureId ? body : undefined;
  return { grant, level, beast };
}

type Companion = NonNullable<ReturnType<typeof drakeCompanion>>;

/** Perfected Bond prints its reaction inside a list, so the import cannot give it a timing. Only a present drake allows it. */
export function drakeReaction(sheet: Pick<PcSheet, "build" | "ranger" | "play">, features: PcFeature[]): PcFeature[] {
  const pool = sheet.ranger?.drake?.resistance;
  if (!pool) return features;
  const present = !!drakeCompanion(sheet)?.beast?.hp;
  return features.flatMap(feature => {
    if (!feature.poolIds?.includes(pool)) return [feature];
    return present ? [{ ...feature, name: "Reflexive Resistance", timing: "reaction" as const, poolIds: [pool] }] : [];
  });
}
/** The Play key of that reaction. */
export const isResistance = (sheet: Pick<PcSheet, "ranger">, feature: { id: PcFeatureId; poolIds?: readonly PcPoolId[] }) =>
  !!sheet.ranger?.drake?.resistance && !!feature.poolIds?.includes(sheet.ranger.drake.resistance);

const drakeDice = (level: number) => ({ max: maximum(level), dice: level, die: 10, con: 2 });

export function drakeStats({ grant: { fang, perfected }, level }: Companion, proficiency: number) {
  return {
    ...drakeDice(level), ac: 14 + proficiency,
    dexSave: 1 + proficiency, wisSave: 2 + proficiency, attack: 3 + proficiency, piercing: proficiency,
    essenceDice: perfected ? 2 : fang ? 1 : 0, breathDice: perfected ? 10 : 8,
    size: perfected ? "Large" : fang ? "Medium" : "Small",
  };
}

/** A level loss clamps HP. Losing the award retires the body. Undo can also remove the counter itself:
 * remember its debit only until a Long Rest or until the new local counter takes it back. */
export function settleDrake(play: PcPlayState, stored: PcBuild | null, build: PcBuild, printed: BeastPrintings) {
  const before = stored && drakeGrant(stored, printed, play.drake);
  const grant = drakeGrant(build, printed, play.drake);
  if (!before && !grant && !play.drake && !play.drakeOnReset) return play;
  let next = play;
  if (play.drake) {
    const companion = companionOf(build, play, grant);
    if (!companion?.beast) {
      next = { ...play };
      delete next.drake;
    } else if (play.drake.hp > maximum(companion.level)) {
      next = { ...play, drake: { ...play.drake, hp: maximum(companion.level) } };
    }
  }
  const { drakeOnReset } = next;
  if (drakeOnReset && (drakeOnReset.classId !== grant?.classId || drakeOnReset.featureId !== grant.featureId)) {
    next = { ...next };
    delete next.drakeOnReset;
  }
  let retired = play.retiredDrakeUses;
  for (const key of ["summon", "breath", "resistance"] as const) {
    const previous = before?.[key];
    const current = grant?.[key];
    if (previous === current) continue;
    const count = previous ? play.spent[previous] : retired?.[key];
    if (!count) continue;
    retired = { ...retired };
    if (current) {
      next = { ...next, spent: { ...next.spent, [current]: Math.max(count, play.spent[current] ?? 0) } };
      delete retired[key];
    } else retired[key] = count;
  }
  if (!retired || retired === play.retiredDrakeUses) return next;
  const settled: PcPlayState = { ...next, retiredDrakeUses: retired };
  if (!Object.keys(retired).length) delete settled.retiredDrakeUses;
  return settled;
}

export const drakeSlots = (sheet: PcSheet, minimum: number) =>
  revivalSlots(sheet.calculated.pools).filter(pool => pool.current > 0 && pool.slotLevel! >= minimum);

export function planDrake(sheet: PcSheet, { grant, level, beast }: Companion, action: PrimalBeastAction, spend: (id: PcPoolId) => BeastPlan): BeastPlan {
  const { play, vitals } = sheet;
  const { classId, featureId } = grant;
  if (action.type === "summonDrake" || action.type === "breath") {
    const summon = action.type === "summonDrake";
    if (summon && sheet.context.authority.kind !== "persistent") return refuseBeast("Summon your drake after this encounter.", "liveAuthority");
    if (summon && action.stamp !== beast?.stamp) return refuseBeast(BEAST_GONE, "stale");
    if (rangerUnable(sheet)) return refuseBeast("You can’t take an action right now.");
    const id = summon ? grant.summon : grant.breath;
    const allowance = sheet.calculated.pools.find(pool => pool.id === id);
    if (!allowance) return refuseBeast("This action needs its Drakewarden feature and counter.");
    const slot = action.poolId;
    if (allowance.current && slot) return refuseBeast("Spend the free use before spending a slot.", "resource");
    if (!allowance.current && !drakeSlots(sheet, summon ? 1 : 3).some(pool => pool.id === slot)) {
      return refuseBeast(summon ? "Choose an available spell slot." : "Choose an available slot of level 3 or higher.", "resource");
    }
    const paid = spend(slot ?? allowance.id);
    if ("ok" in paid) return paid;
    if (!summon) return paid;
    const drake = { classId, featureId, stamp: sheet.revisions.play + 1, essence: action.essence, hp: maximum(level) };
    return { change: { play: { ...paid.change.play ?? play, drake } } };
  }
  if (action.type !== "damage" && action.type !== "tempHp" && action.type !== "heal" && action.type !== "ownerDied") {
    return refuseBeast("Only a new summon brings a drake.");
  }
  if (!beast || action.stamp !== beast.stamp) return refuseBeast(BEAST_GONE, "stale");
  const next = { ...play };
  if (action.type === "ownerDied") {
    if (vitals.currentHp > 0 && !rangerDied(vitals)) return refuseBeast("The drake vanishes only if you die.");
    delete next.drake;
  } else {
    const changed = changeBeastHp(beast, action.type, action.amount, maximum(level));
    if ("ok" in changed) return changed;
    if (changed.hp) next.drake = changed;
    else delete next.drake;
  }
  return { change: { play: next } };
}

export function restDrake(companion: Companion, rested: PcPlayState, rest: Extract<PcRest, { completed: true }>): BeastFailure | undefined {
  const { beast, level } = companion;
  if (rest.beast && rest.beast.stamp !== beast?.stamp) return refuseBeast(BEAST_GONE, "stale");
  if (rest.kind === "long") {
    if (rest.beast) return refuseBeast("A Long Rest doesn’t replace your drake.");
    if (beast) rested.drake = restBeastFully(beast, maximum(level));
  } else if (beast && rest.beast?.hitDice.length) {
    const next = spendBeastDice(beast, rest.beast.hitDice, drakeDice(level));
    if ("ok" in next) return next;
    rested.drake = next;
  }
}
