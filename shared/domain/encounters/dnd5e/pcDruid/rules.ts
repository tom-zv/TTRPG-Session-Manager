import type { PcCatalogOptionDetail, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { PcBuild, PcClass, PcOrigin, PcPlayState, PcPoolId, PcSheet, PcVitals } from "shared/DTO/pcSheets/types.js";
import type { PcDruidBeast, PcDruidBeastChoice, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import { EFA_SHIFTER_MARK, FLUID_FORMS_MARK, fluidFormsPool, fluidSnapshot, isBeast, shiftingHp } from "./shapechanger.js";
import { endGuardian, guardianSnapshot } from "./guardian.js";
import { reconcileInnervate } from "./innervate.js";
import { retainDruidClocks } from "./timing.js";
import { finishDruidStrike } from "./warcraft.js";
import { setBeastUses } from "./beastUses.js";

export const PC_DRUID_MARK = "effect.druid=";
export { INNERVATE_SLOT } from "./innervate.js";
const CIRCLES = {
  "Circle of the Land": "land", "Circle of the Moon": "moon", "Circle of the Sea": "sea", "Circle of the Stars": "stars",
  "Circle of Dreams": "dreams", "Circle of the Shepherd": "shepherd", "Circle of Spores": "spores", "Circle of Wildfire": "wildfire",
} as const;
type Circle = typeof CIRCLES[keyof typeof CIRCLES];

function circleOf(name: string, source: string | undefined): Circle | undefined {
  if (!Object.hasOwn(CIRCLES, name)) return;
  const circle = CIRCLES[name as keyof typeof CIRCLES];
  if (circle === "dreams" || circle === "shepherd") return source === "XGE" ? circle : undefined;
  if (circle === "spores" || circle === "wildfire") return source === "TCE" ? circle : undefined;
  return source === "XPHB" || (source === "WoW" && circle !== "sea") ? circle : undefined;
}

/** Recorded with other accepted effects, including on a hidden owner. No typed class or older printing opts in. */
export function druidMarks(option: PcCatalogOptionDetail): string[] {
  const { kind, name, source, parent } = option;
  if (option.origin !== "imported") return [];
  if (kind === "lineage" && source === "EFA" && name.startsWith("Shifter – ")) return [EFA_SHIFTER_MARK];
  if (kind === "feat" && name === "Boon of Fluid Forms" && source === "FRHoF") return [FLUID_FORMS_MARK];
  if (kind === "class" && name === "Druid" && (source === "XPHB" || source === "WoW")) return [PC_DRUID_MARK + source];
  if (kind === "subclass" && parent?.name === "Druid" && (parent.source === "XPHB" || parent.source === "WoW")) {
    const circle = circleOf(name, source);
    if (circle) return [PC_DRUID_MARK + circle];
  }
  if (kind === "classFeature" && parent?.name === "Druid" && source === "XPHB"
    && (name === "Potent Spellcasting" || name === "Primal Strike")) return [PC_DRUID_MARK + name];
  return [];
}

const marked = (origin: PcOrigin | undefined, name: string) => origin?.applied?.includes(PC_DRUID_MARK + name);

/** The catalog also serves 2014 play. Its old printings stay readable, as do existing links to them. */
export function supersededDruidCircle(option: PcCatalogOptionSummary) {
  if (option.kind !== "subclass" || option.origin !== "imported" || option.parent?.name !== "Druid" || option.parent.source !== "XPHB") return false;
  return (option.source === "PHB" && (option.name === "Circle of the Land" || option.name === "Circle of the Moon"))
    || (option.source === "TCE" && option.name === "Circle of Stars");
}

export function druidCircleIssue(entry: PcClass, option: PcCatalogOptionDetail | null) {
  if (option?.origin !== "imported" || !(marked(entry.origin, "XPHB") || marked(entry.origin, "WoW"))) return;
  if (entry.level < 3) return "Choose your Druid circle at Druid level 3.";
  if (!option.parent || option.parent.name !== "Druid" || supersededDruidCircle(option)
    || !(option.parent.source === "XPHB" || (option.parent.source === "WoW" && marked(entry.origin, "WoW")))) {
    return "Choose a compatible circle for this Druid printing.";
  }
}

export interface PcDruid {
  entry: PcClass;
  level: number;
  warcraft: boolean;
  circle?: Circle;
  shapes?: PcPoolId;
  fluid?: PcPoolId;
  knownLimit: number;
  maxCr: number;
  fury?: "Primal Strike" | "Potent Spellcasting";
  pool: (key: string) => PcPoolId | undefined;
}

/** Existing sheets predate the mark. The class-owned, scaled Wild Shape pool is their evidence. */
export function pcDruid(build: PcBuild): PcDruid | undefined {
  for (const entry of build.classes) {
    const { origin, level, subclass } = entry;
    const pool = (key: string) => build.pools.find(row => row.scaling?.classId === entry.id && row.resourceKey === key)?.id;
    const shapes = pool("wild-shape");
    const legacy = shapes && !marked(origin, "XPHB") && !marked(origin, "WoW") && origin.name === "Druid"
      && (origin.book === "XPHB" || origin.book === "WoW");
    if (!(legacy || marked(origin, "XPHB") || marked(origin, "WoW"))) continue;
    const warcraft = marked(origin, "WoW") || origin.book === "WoW";
    const printing = subclass && circleOf(subclass.name, subclass.book);
    const circle = level >= 3 && printing && (marked(subclass, printing) || (legacy && subclass.catalogId !== undefined))
      ? printing : undefined;
    const fury = level >= 7 ? (["Primal Strike", "Potent Spellcasting"] as const).find(option => build.features.some(feature =>
      feature.classId === entry.id && feature.from && (marked(feature.source, option) ||
        (legacy && feature.source.book === "XPHB" && feature.source.name === option && feature.source.catalogId !== undefined)))) : undefined;
    return {
      entry, level, warcraft, circle, pool, shapes, fury, fluid: fluidFormsPool(build),
      knownLimit: level >= 8 ? 8 : level >= 4 ? 6 : level >= 2 ? 4 : 0,
      maxCr: circle === "moon" ? Math.floor(level / 3) : level >= 8 ? 1 : level >= 4 ? 0.5 : 0.25,
    };
  }
}

/** A feat or vestige holder can use the form projection without gaining Druid levels or resources. */
export function pcFormUser(build: PcBuild, guardian = false): PcDruid | undefined {
  const druid = pcDruid(build);
  if (druid) return druid;
  const fluid = fluidFormsPool(build);
  const entry = build.classes[0];
  if ((!fluid && !guardian) || !entry) return;
  return { entry, fluid, level: 0, warcraft: false, knownLimit: 0, maxCr: 0, pool: () => undefined };
}

export function druidState(druid: PcDruid, play: PcPlayState): PcDruidPlay {
  return play.druid?.classId === druid.entry.id ? play.druid : { classId: druid.entry.id, known: [] };
}

export const eligibleForm = (druid: PcDruid, beast: Pick<PcDruidBeastChoice, "speeds" | "cr" | "creatureType">) =>
  druid.level >= 2 && isBeast(beast) && beast.cr >= 0 && beast.cr <= druid.maxCr && (druid.level >= 8 || !beast.speeds.fly);

export const druidTempHp = (druid: PcDruid) => shiftingHp(druid.level * (druid.circle === "moon" ? 3 : 1), druid.fluid);
export const druidFormHours = (level: number) => Math.floor(level / 2);
export const druidBeastDice = (beast: PcDruidBeast) => Number(/^(\d+)d/i.exec(beast.hpFormula ?? "")?.[1] ?? 0);
export const druidSummonHp = (druid: PcDruid, beast: PcDruidBeast) =>
  beast.hp + (druid.circle === "shepherd" && druid.level >= 6 ? 2 * druidBeastDice(beast) : 0);
export const wildfireHp = (level: number) => 5 + 5 * level;

export function druidIncapacitated(vitals: PcVitals, live: readonly { name: string }[] = []) {
  return vitals.currentHp <= 0 || vitals.exhaustion >= 6 || [...vitals.conditions, ...live]
    .some(({ name }) => /^(incapacitated|unconscious|stunned|paralyzed|petrified|dead)$/i.test(name.trim()));
}

export function druidUnableToAct(sheet: Pick<PcSheet, "vitals" | "context">) {
  const { authority } = sheet.context;
  return druidIncapacitated(sheet.vitals, authority.kind === "live" ? authority.combat.conditions ?? [] : []);
}

/** Only current resources count. A temporary slot is independent of the class spell list and of Font of Magic. */
export function druidSlots(build: PcBuild, play: PcPlayState, created: ReadonlyMap<number, number>): ReadonlyMap<number, number> {
  if (!play.druid) return created;
  const druid = pcDruid(build);
  if (!druid || play.druid.classId !== druid.entry.id) return created;
  const { resurgenceSlot, magicianSlot } = play.druid;
  const slots = new Map(created);
  if (resurgenceSlot && druid.level >= 5) slots.set(1, (slots.get(1) ?? 0) + 1);
  if (magicianSlot && druid.level === 20) slots.set(magicianSlot, (slots.get(magicianSlot) ?? 0) + 1);
  return slots;
}

export function expireDruidBenefits(state: PcDruidPlay, incapacitated: boolean, lostTemp: boolean, endFluid = lostTemp) {
  if (incapacitated || endFluid) endGuardian(state);
  if (endFluid && state.shape?.form === "fluid") delete state.shape;
  if (incapacitated) {
    if (state.shape?.form !== "fluid") delete state.shape;
    delete state.sea;
    delete state.constellation;
    delete state.sanctuary;
    delete state.totem;
    delete state.call;
  }
  if (lostTemp) delete state.symbiosis;
}

/** Build edits, refreshed choices and Undo pass through the same reconciliation. Avoid moving a revision for a no-op. */
export function reconcileDruidPlay(build: PcBuild, play: PcPlayState): PcPlayState {
  if (play.innervate) play = reconcileInnervate(play, pcDruid(build));
  const old = play.druid;
  if (!old) return play;
  const guardian = guardianSnapshot(old);
  const druid = pcFormUser(build, !!guardian);
  const next = { ...play };
  if (!druid || druid.entry.id !== old.classId || (druid.level < 2 && !druid.fluid && !guardian && !(old.strikes && druid.warcraft))) delete next.druid;
  else {
    const { level, circle } = druid;
    const known = old.known.filter(beast => eligibleForm(druid, beast)).slice(0, druid.knownLimit);
    const state = { ...old, known };
    if (!druid.fluid) delete state.fluid;
    if (!druid.warcraft) delete state.strikes;
    else if (level < 7 && state.strikes?.starfall) finishDruidStrike(state, "starfall");
    if (level < 2) { delete state.familiar; delete state.replace; delete state.call; }
    if ((state.call?.kind === "regrowth" && (!druid.warcraft || level < 5))
      || (state.call?.kind === "tranquility" && (!druid.warcraft || level < 11))) delete state.call;
    if (old.shape?.form === "guardian") {
      if (!guardian || guardian.cr > build.classes.reduce((sum, entry) => sum + entry.level, 0)) {
        delete state.shape;
        delete state.guardian;
        delete state.covered;
      } else if (state.covered) {
        const under = reconcileDruidPlay(build, { ...play, druid: { ...old, guardian: undefined, covered: undefined, shape: state.covered } });
        state.covered = under.druid?.shape;
      }
    } else if (old.shape?.form === "fluid") {
      if (!fluidSnapshot(state)) delete state.shape;
    } else if (old.shape) {
      const { form, hours } = old.shape;
      const retained = typeof form === "number" ? known.indexOf(old.known[form]) : druid.warcraft && circle === "moon" ? form : -1;
      if (retained === -1) delete state.shape;
      else state.shape = { ...old.shape, form: retained, hours: Math.min(hours, druidFormHours(level)) };
    }
    if (level < 5) { delete state.resurgenceUsed; delete state.resurgenceSlot; }
    if (level < 20) delete state.magicianSlot;
    if (!druid.warcraft || level < 15) delete state.tree;
    if (druid.fury !== "Primal Strike") delete state.primalStrike;
    if (circle !== "sea" || (level < 14 && state.sea !== "self")) delete state.sea;
    if (circle !== "stars") { delete state.constellation; delete state.starMap; }
    if (circle !== "stars" || level < 6) delete state.omen;
    if (circle !== "land" || level < 14) delete state.sanctuary;
    if (circle !== "moon" || level < 10) delete state.step;
    if (circle !== "moon" || level < 14) delete state.lunar;
    if (circle !== "spores") delete state.symbiosis;
    if (circle !== "spores" || level < 6) delete state.zombies;
    if (level < 10 && state.symbiosis === "cube") state.symbiosis = "halo";
    if (circle !== "wildfire") delete state.spiritHp;
    else if (state.spiritHp) state.spiritHp = Math.min(state.spiritHp, wildfireHp(level));
    if (circle !== "shepherd") delete state.totem;
    if (circle !== "shepherd" || level < 14) { delete state.summons; delete state.summonsExpired; }
    if (state.familiar && state.familiar.hp > druidSummonHp(druid, state.familiar.beast)) {
      state.familiar = { ...state.familiar, hp: druidSummonHp(druid, state.familiar.beast) };
    }
    setBeastUses(state, old.beastUses?.flatMap(use => {
      if (typeof use.form === "number") {
        const form = known.indexOf(old.known[use.form]);
        return form < 0 ? [] : [{ ...use, form }];
      }
      if (typeof use.actor === "number" && !state.summons?.[use.actor] || use.actor === "familiar" && !state.familiar) return [];
      return [use];
    }));
    retainDruidClocks(state);
    if (sameJson(old, state)) return play;
    next.druid = state;
  }
  if (old.shape?.guardianTemp && !next.druid?.shape?.guardianTemp) next.tempHp = 0;
  // Retiring a spent temporary slot must not leave a phantom debit on the normal pool.
  for (const [rank, before, after] of [[1, Number(!!old.resurgenceSlot), Number(!!next.druid?.resurgenceSlot)],
    [old.magicianSlot ?? 0, Number(!!old.magicianSlot), Number(!!next.druid?.magicianSlot)]]) {
    const key = `slot:${rank}` as PcPoolId;
    if (before > after && next.spent[key]) {
      next.spent = { ...next.spent, [key]: Math.max(0, next.spent[key]! - before + after) };
      if (!next.spent[key]) delete next.spent[key];
    }
  }
  return next;
}
