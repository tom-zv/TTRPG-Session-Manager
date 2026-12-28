import type { PcDruidBeast, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type {
  PcAbility, PcBuild, PcCalculatedModifier, PcCalculatedSheet, PcInventoryRow, PcPlayState, PcSheet, PcSheetAuthority, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { activeWizardForm } from "../pcWizard/shape.js";
import { pcAcceptedTraits } from "../pcAcquire/traits.js";
import { itemArmorClass } from "../pcItemEffects.js";
import { pcArmorBonus, pcArmorWearer } from "../pcVitals.js";
import { druidState, pcFormUser, type PcDruid } from "./rules.js";
import { afterLiveDruidVitals } from "./recovery.js";
import { withInnervate } from "./innervate.js";
import { fluidSnapshot } from "./shapechanger.js";
import { guardianPool, guardianSnapshot, wornGuardian } from "./guardian.js";
import { druidTerrain } from "./land.js";
import { druidSpellEffects, druidSpellOwners } from "./spells.js";

type Calculate = typeof import("../pcSheet.js").calculatePcSheet;

/** A different body, a Tree spell or gear left on the ground can change the
 * bound combatant's AC while the original template and other copies stay put. */
export function druidArmor(sheet: PcSheet) {
  const state = sheet.play.druid;
  return sheet.calculated.druidForm || state?.tree || state?.dropped?.length ? sheet.calculated.ac.total : undefined;
}

export function druidForm(state: PcDruidPlay) {
  const form = state.shape?.form;
  if (form === "fluid") return fluidSnapshot(state);
  if (form === "guardian") return guardianSnapshot(state);
  return typeof form === "number" ? state.known[form] : form;
}

/** Keep the skill's own adjustments and expertise. Adopt a new proficiency just once, using the PC's PB. */
function withProficiencies<K extends PcSkill | PcAbility>(own: PcBuild["skills"] | PcBuild["saves"], printed?: Record<string, string>) {
  const ranks = { ...own } as Partial<Record<K, NonNullable<PcBuild["initiative"]>>>;
  for (const key of Object.keys(printed ?? {})) {
    const normalized = key.toLowerCase().replaceAll("_", " ") as K;
    const previous = Object.hasOwn(ranks, normalized) ? ranks[normalized] : undefined;
    if (previous?.rank !== "expertise") ranks[normalized] = { ...previous, rank: "proficient" };
  }
  return ranks;
}

function useHigher<K extends string>(totals: Record<K, PcCalculatedModifier>, printed: Record<string, string> | undefined) {
  for (const [key, text] of Object.entries(printed ?? {})) {
    const normalized = key.toLowerCase().replaceAll("_", " ") as K;
    if (!Object.hasOwn(totals, normalized)) continue;
    const total = totals[normalized];
    const bonus = Number(text);
    if (Number.isFinite(bonus) && bonus > (typeof total.total === "number" ? total.total : total.derived)) {
      total.override = total.total = bonus;
      total.overrideText = text;
    }
  }
}

function addDefense(calculated: PcCalculatedSheet, category: keyof PcCalculatedSheet["defenses"], ...values: string[]) {
  const entries = calculated.defenses[category];
  for (const value of values) if (!entries.some(entry => entry.value.toLowerCase() === value.toLowerCase() && !entry.note)) entries.push({ value });
}

function retainedTraits(build: PcBuild, sheet: PcCalculatedSheet, senses: string[]) {
  for (const grant of pcAcceptedTraits(build)) {
    if (grant.kind === "defense") {
      const category = ({
        conditionImmunities: "conditionImmune", immunities: "immune", resistances: "resist", vulnerabilities: "vulnerable",
      } as const)[grant.category];
      if (grant.conditionNote) sheet.defenses[category].push({ value: grant.value, note: grant.conditionNote });
      else addDefense(sheet, category, grant.value);
    } else if (grant.kind === "sense") {
      const current = senses.findIndex(value => value.toLowerCase().startsWith(grant.sense.toLowerCase()));
      const old = Number(/\d+/.exec(senses[current] ?? "")?.[0] ?? 0);
      const range = grant.mode === "add" ? old + grant.distance : Math.max(old, grant.distance);
      if (current < 0 || range > old) senses[current < 0 ? senses.length : current] = `${grant.sense} ${range} ft.`;
    } else {
      sheet.speeds[grant.mode] = Math.max(sheet.speeds[grant.mode] ?? 0, grant.distance);
    }
  }
}

function wildShape(
  entity: DnD5eEntityDetails, build: PcBuild, play: PcPlayState, rows: readonly PcInventoryRow[],
  calculate: Calculate, druid: PcDruid, form: PcDruidBeast | "cat" | "bear",
) {
  const beast = typeof form === "object" ? form : undefined;
  const fluid = play.druid?.shape?.form === "fluid";
  const guardian = play.druid?.shape?.form === "guardian";
  const cat = form === "cat";
  const { str, dex, con } = beast?.abilityScores ?? { str: entity.abilityScores.wis, dex: entity.abilityScores.wis, con: entity.abilityScores.con };
  const skills = beast?.skills ?? (cat ? { stealth: "" } : undefined);
  const size = beast?.size ?? (cat ? "medium" : "large");
  const body = {
    abilityScores: { ...entity.abilityScores, str, dex, con }, size, alignment: entity.alignment,
    ac: beast?.ac ?? 0, speeds: beast?.speeds ?? { walk: cat ? 40 : 30 },
    resistances: beast?.resistances, immunities: beast?.immunities, conditionImmunities: beast?.conditionImmunities, vulnerabilities: beast?.vulnerabilities,
  };
  const retained: PcBuild = {
    ...build, species: undefined, background: undefined, sizeOverride: null, passivePerceptionOverride: null,
    features: fluid || guardian ? [] : build.features.filter(feature => feature.category !== "species" && feature.category !== "background"),
    skills: withProficiencies<PcSkill>(guardian ? {} : build.skills, skills),
    saves: withProficiencies<PcAbility>(guardian ? {} : build.saves, beast?.saves),
    ...(guardian && { proficiencyOverride: 2, attacks: [], initiative: undefined, jackOfAllTrades: false }),
    armor: { options: [], manual: null, selectedId: build.armor.selectedId },
  };
  const sheet = calculate(body, retained, play, rows);
  const wisdom = sheet.abilities.wis.modifier;
  const moon = !fluid && !guardian && druid.circle === "moon";
  const ac = Math.max(beast?.ac ?? 0, moon ? (form === "bear" ? 15 : 13) + wisdom : 0);
  const worn = itemArmorClass(sheet.itemModifiers, rows, { base: ac, shield: 0 }, sheet.abilities.dex.modifier,
    pcArmorWearer(retained, rows)) + pcArmorBonus(retained, rows);
  const selected = sheet.ac.formulas.find(formula => formula.id === sheet.ac.selectedId);
  sheet.ac.total = Math.max(worn, selected?.total ?? 0);
  sheet.size = size;
  const senses = [...(beast ? beast.senses ?? [] : ["Darkvision 60 ft."])];
  if (!fluid && !guardian) retainedTraits(retained, sheet, senses);
  sheet.druidForm = { name: beast?.name ?? (cat ? "Cat Form" : "Bear Form"), senses };
  const perception = sheet.skills.perception;
  const extra = sheet.passivePerception.derived - perception.derived;
  if (guardian && beast) {
    // Preserve each printed proficiency (including doubled Perception) with the wearer's mental modifiers.
    const adjust = <K extends string>(totals: Record<K, PcCalculatedModifier>, printed?: Record<string, string>) => {
      for (const [key, text] of Object.entries(printed ?? {})) {
        const row = totals[key.toLowerCase().replaceAll("_", " ") as K];
        if (!row || !Number.isFinite(Number(text))) continue;
        const printedModifier = Math.floor((beast.abilityScores[row.ability] - 10) / 2);
        row.proficiency = Number(text) - printedModifier;
        row.rank = row.proficiency === 4 ? "expertise" : "proficient";
        row.derived = row.total = row.abilityModifier + row.proficiency;
      }
    };
    adjust(sheet.skills, beast.skills);
    adjust(sheet.saves, beast.saves);
    sheet.attacks = [];
  } else {
    useHigher(sheet.skills, beast?.skills);
    useHigher(sheet.saves, beast?.saves);
  }
  sheet.passivePerception.total = Math.max(extra + (typeof perception.total === "number" ? perception.total : perception.derived),
    guardian ? 0 : beast?.passivePerception ?? 0);
  if (moon && druid.level >= 6 && wisdom > 0) {
    const save = sheet.saves.con;
    save.granted = (save.granted ?? 0) + wisdom;
    save.grantedBy = [...save.grantedBy ?? [], { source: "Increased Toughness", amount: wisdom }];
    save.derived += wisdom;
    if (typeof save.total === "number") save.total += wisdom;
  }
  return sheet;
}

function circleEffects(sheet: PcCalculatedSheet, druid: PcDruid, state: PcDruidPlay) {
  const { circle, level } = druid;
  if (circle === "land" && level >= 10) {
    const terrain = druidTerrain(druid);
    if (terrain) addDefense(sheet, "resist", terrain.resistance);
    addDefense(sheet, "conditionImmune", "poisoned");
  }
  if (circle === "sea" && level >= 6) {
    const { speeds } = sheet;
    speeds.swim = Math.max(speeds.swim ?? 0, speeds.walk ?? 0);
    if (level >= 10 && (state.sea === "self" || state.sea === "both")) {
      speeds.fly = Math.max(speeds.fly ?? 0, speeds.walk ?? 0);
      addDefense(sheet, "resist", "cold", "lightning", "thunder");
    }
  }
  if (circle === "stars" && state.constellation) {
    if (state.constellation === "dragon" && level >= 10) sheet.speeds.fly = Math.max(20, sheet.speeds.fly ?? 0);
    if (level >= 14) addDefense(sheet, "resist", "bludgeoning", "piercing", "slashing");
  }
  if (circle === "spores" && level >= 14) {
    addDefense(sheet, "conditionImmune", "blinded", "deafened", "frightened", "poisoned");
    sheet.criticalProtection = "fungalBody";
  }
  if (state.tree) {
    sheet.size = "large";
    sheet.speeds.walk = 10;
    sheet.ac.total += 2;
    addDefense(sheet, "conditionImmune", "paralyzed", "restrained");
  }
}

/** Resolve the current body and its equipment together, including an expired live form. */
function druidBody(build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[], authority: PcSheetAuthority) {
  if (authority.kind === "live" && play.druid) play = afterLiveDruidVitals(play, authority.vitals, authority.combat);
  const hide = wornGuardian(items, play.druid);
  const druid = pcFormUser(build, !!hide || play.druid?.shape?.form === "guardian");
  if (!druid) return { play, worn: items };
  const state = druidState(druid, play);
  const form = druidForm(state);
  const fluid = state.shape?.form === "fluid";
  const guardian = state.shape?.form === "guardian";
  const worn = items.filter(row => !state.dropped?.includes(row.rowId) &&
    (!form || row === hide || !guardian && (fluid || state.shape?.worn.includes(row.rowId))));
  return { play, worn, druid, state, form, fluid, guardian, hide };
}

/** Commands and their controls use the same rows as attacks, armor and other effects. */
export function activeGear({ build, play, inventory, context }: PcSheet) {
  if (activeWizardForm(build, play)) return [];
  return play.druid ? druidBody(build, play, inventory.items, context.authority).worn : inventory.items;
}

/** The stat block and HP credit always work from the normal body. */
export function calculateDruidSheet(
  entity: DnD5eEntityDetails, build: PcBuild, stored: PcPlayState, items: readonly PcInventoryRow[], calculate: Calculate,
  authority: PcSheetAuthority, otherBody?: PcCalculatedSheet,
) {
  const { play, worn, druid, state, form, fluid, guardian, hide } = druidBody(build, stored, otherBody ? [] : items, authority);
  const normal = otherBody ?? calculate(entity, build, play, items);
  if (!druid) return { calculated: withInnervate(normal, play), worn };
  const sheet = otherBody ?? (form ? wildShape(entity, build, play, worn, calculate, druid, form)
    : worn.length !== items.length ? calculate(entity, build, play, worn) : normal);
  sheet.hp = normal.hp;
  sheet.attunement = normal.attunement;
  if (hide) sheet.pools.push(guardianPool(hide, play));
  if (!fluid && !guardian) circleEffects(sheet, druid, state);
  if (druid.warcraft && state.call?.kind === "tranquility" && state.call.choice === 1) {
    addDefense(sheet, "resist", "bludgeoning", "piercing", "slashing");
  }
  druidSpellOwners(build, sheet.spells, play);
  if (!fluid && !guardian) druidSpellEffects(build, play, sheet.spells, sheet.abilities.wis.modifier);
  for (const attack of sheet.attacks) {
    const { roll } = attack;
    if (roll.kind !== "spell") continue;
    const spell = sheet.spells.find(row => row.id === roll.spellId && row.sourceId === roll.sourceId);
    if (roll.roll === "save" && spell) attack.rollValue = spell.dc;
    const bonus = spell?.potentSpellcasting;
    if (bonus === undefined) continue;
    if (druid.level >= 15 && spell?.details?.range) attack.range = spell.details.range;
    if (bonus && attack.damageValues[0]) attack.damageValues[0].expression += bonus > 0 ? `+${bonus}` : String(bonus);
  }
  return { calculated: withInnervate(sheet, play), worn };
}
