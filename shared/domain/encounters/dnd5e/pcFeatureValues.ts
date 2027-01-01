import type { PcCatalogFeatureValue, PcCatalogValueTerm } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcCalculatedSheet, PcClass, PcFeature } from "shared/DTO/pcSheets/types.js";
import type { ChangeDice } from "shared/domain/dnd5e/statChange.js";
import { isPcOriginText, pcLinksOwnOrigin } from "./pcAcquire/origins.js";
import { pcSpellItemDc } from "./pcCastingItems.js";
import { pcDiceLabel, pcFeatureDice } from "./pcFeatureDice.js";
import { pcMarkedValues } from "./pcFeatureValueMarks.js";
import { pcEffectMark } from "./pcSheet.js";
import { pcMartialArtsDieAt } from "./pcUnarmedRules.js";
import { pcMonk } from "./pcMonk/grants.js";

/** One value as the sheet prints it: `label` where the value names its trait, `text` like `1d10+5`, `DC 14` or `Attack +4`. */
export interface PcFeatureValueLine {
  label?: string;
  text: string;
}

/** The same value as a number, before it is a text. `plus` is what the dice are rolled with. */
type FeatureValue = { label?: string } & (
  | { kind: "dice"; count: number; faces: number; plus: number }
  | { kind: "dc" | "attack" | "number"; value: number }
);

const signed = (value: number) => value < 0 ? String(value) : `+${value}`;
const textOf = (value: FeatureValue): string => value.kind === "dice" ? `${value.count}d${value.faces}${value.plus ? signed(value.plus) : ""}`
  : value.kind === "dc" ? `DC ${value.value}` : value.kind === "attack" ? `Attack ${signed(value.value)}` : String(value.value);

const traitOf = (value: PcCatalogFeatureValue): string => `${value.kind}:${value.label ?? ""}`;

type Numbers = Pick<PcCalculatedSheet, "abilities" | "proficiency" | "level" | "monkDcBonus" | "itemModifiers">;

/** A species' lineage, which prints the species' traits again. */
const isLineage = (feature: Pick<PcFeature, "from">): boolean => feature.from?.ref === "species" && feature.from.choice === "lineage";

/** The Martial Arts die of one class: that of the Monk edition its held features fight by. */
function martialArtsFaces(build: PcBuild, classId: PcFeature["classId"], level: number): number | undefined {
  const marks = new Set(build.features.filter(entry => entry.classId === classId).flatMap(entry => entry.source.applied ?? []));
  const faces = (["monk2024", "monk2014"] as const)
    .flatMap(rule => marks.has(pcEffectMark("unarmed", rule)) ? pcMartialArtsDieAt(rule, level) ?? [] : []);
  return faces.length ? Math.max(...faces) : undefined;
}

/**
 * The values this entry shows. A species' values sit on the build's species, which keeps no entry of its own: the feature
 * with its text shows them, or else its lineage, so each is shown once. A lineage's own value stands for the species' one
 * of the same label.
 */
function heldValues(feature: PcFeature, build: PcBuild): PcCatalogFeatureValue[] {
  const own = pcMarkedValues(feature.source);
  const { species } = build;
  if (!species) return own;
  const isText = (entry: PcFeature) => pcLinksOwnOrigin({ species }, entry.source.catalogId) && isPcOriginText(build, entry);
  const text = isText(feature);
  const stands = text || (isLineage(feature) && !build.features.some(isText));
  if (!stands) return own;
  // A species' text entry the player changed stays beside its lineage, which then shows what it prints itself.
  const lineages = text ? build.features.filter(entry => isLineage(entry) && entry.id !== feature.id) : [];
  const shown = new Set([...own, ...lineages.flatMap(entry => pcMarkedValues(entry.source))].map(traitOf));
  return [...own, ...pcMarkedValues(species).filter(value => !shown.has(traitOf(value)))];
}

/** The spell save DC of a class, as its own list of spells has it. `abilities` where that names none. */
function classSpellDc(caster: PcClass, build: PcBuild, { proficiency, abilities, itemModifiers }: Numbers, [named]: readonly PcAbility[]): number {
  const own = build.spellSources.find(source => source.classId === caster.id && source.featureId === undefined);
  return own?.dcOverride ?? 8 + proficiency + abilities[own?.ability ?? named].modifier + pcSpellItemDc(itemModifiers, caster);
}

/** Each line the card of a held feature shows beside its die. */
export function pcFeatureValues(feature: PcFeature, build: PcBuild, numbers: Numbers): PcFeatureValueLine[] {
  return currentValues(feature, build, numbers).map(value => ({ ...(value.label !== undefined ? { label: value.label } : {}), text: textOf(value) }));
}

/**
 * The current values of a held feature. A value by class level reads the class the feature is linked to, never the
 * character level, and shows nothing without that link or below the level the feature is held from.
 */
function currentValues(feature: PcFeature, build: PcBuild, numbers: Numbers): FeatureValue[] {
  const values = heldValues(feature, build);
  if (values.length === 0) return [];
  const linked = feature.classId === undefined ? undefined : build.classes.find(entry => entry.id === feature.classId)?.level;
  const classLevel = linked !== undefined && linked >= (feature.level ?? 1) ? linked : undefined;
  // A species is judged at a level of at least 1 before any class is taken.
  const level = Math.max(1, numbers.level);
  const termOf = (term: PcCatalogValueTerm): number | undefined => term === "proficiency" ? numbers.proficiency
    : term === "characterLevel" ? level : term === "classLevel" ? classLevel : numbers.abilities[term].modifier;
  const upgrades = build.features.flatMap(entry => pcMarkedValues(entry.source))
    .flatMap(value => value.kind === "dice" && value.upgrade ? [value] : []);

  return values.flatMap((value): FeatureValue[] => {
    const label = value.label !== undefined ? { label: value.label } : {};
    if (value.kind === "dc" || value.kind === "attack") {
      if (level < (value.from ?? 1)) return [];
      const abilities = value.answeredBy === undefined ? value.abilities : answered(feature, build, value.answeredBy, value.abilities);
      if (abilities.length === 0) return [];
      const caster = value.kind === "dc" && value.spell ? build.classes.find(entry => entry.id === feature.classId) : undefined;
      if (caster) return [{ ...label, kind: "dc", value: classSpellDc(caster, build, numbers, abilities) }];
      const bonus = numbers.proficiency + Math.max(...abilities.map(ability => numbers.abilities[ability].modifier));
      const belt = numbers.monkDcBonus && [...pcMonk(build)?.features.values() ?? []].some(row => row.id === feature.id) ? numbers.monkDcBonus : 0;
      return [{ ...label, kind: value.kind, value: value.kind === "dc" ? 8 + bonus + belt : bonus }];
    }
    if (value.kind === "dice" && value.upgrade) return [];
    const at = value.by === "classLevel" ? classLevel : level;
    if (at === undefined) return [];
    if (value.kind === "number") {
      const step = value.steps.filter(entry => entry.level <= at).at(-1);
      return step ? [{ ...label, kind: "number", value: step.value }] : [];
    }
    const step = value.steps.filter(entry => entry.level <= at).at(-1);
    if (!step) return [];
    const raised = upgrades.filter(entry => entry.label === value.label).flatMap(entry => entry.steps.filter(next => next.level <= level));
    const own = value.facesFrom === "martialArts" ? martialArtsFaces(build, feature.classId, at) : step.faces;
    if (own === undefined) return [];
    const faces = Math.max(own, ...raised.flatMap(entry => entry.faces ?? []));
    const count = value.count === undefined ? step.count : Math.max(1, termOf(value.count) ?? 1);
    const plus = value.plus === undefined ? 0 : termOf(value.plus);
    if (plus === undefined) return [];
    return [{ ...label, kind: "dice", count, faces, plus }];
  });
}

export interface PcFeaturePrint {
  /** Without a `count` it is the plain number in `plus`. */
  dice?: { count: number; faces: number; plus: number };
  dc?: number;
  attack?: number;
}

/** What a use of the feature can rest on: the dice, or the plain number of a card without dice, the DC and the attack bonus of its card, where it shows one of that kind. */
export function pcFeaturePrint(feature: PcFeature, build: PcBuild, numbers: Numbers): PcFeaturePrint {
  const values = currentValues(feature, build, numbers);
  const die = pcFeatureDice(feature, build.classes);
  const dice = [...die ? [{ ...die, plus: 0 }] : [], ...values.flatMap(value => value.kind === "dice" ? [{ count: value.count, faces: value.faces, plus: value.plus }] : [])];
  const only = <T,>(found: T[]) => found.length === 1 ? found[0] : undefined;
  const number = (kind: "dc" | "attack" | "number") => only(values.flatMap(value => value.kind === kind ? [value.value] : []));
  const plain = dice.length ? undefined : number("number");
  return { dice: plain === undefined ? only(dice) : { count: 0, faces: 0, plus: plain }, dc: number("dc"), attack: number("attack") };
}

/** The dice of a card as one amount. A die with a number beside it is none. */
export const printedAmount = ({ dice }: Pick<PcFeaturePrint, "dice">): number | ChangeDice | undefined =>
  !dice ? undefined : !dice.count ? dice.plus : dice.plus ? undefined : { count: dice.count, sides: dice.faces };

/** The die and the values a held feature shows now, one short text each: `1d8`, `1d10+5`, `Breath Weapon DC 13`. */
export function pcFeatureNumbers(feature: PcFeature, build: PcBuild, numbers: Numbers): string[] {
  const dice = pcFeatureDice(feature, build.classes);
  return [...dice ? [pcDiceLabel(dice)] : [], ...pcFeatureValues(feature, build, numbers).map(({ label, text }) => label ? `${label} ${text}` : text)];
}

/**
 * The answered ability among `allowed` of the held feature of that name: the one its spells cast with, or, where the
 * entry names itself, the one its ability increase went to.
 */
function answered(feature: PcFeature, build: PcBuild, name: string, allowed: readonly PcAbility[]): PcAbility[] {
  const own = feature.source.name === name;
  const selections = (own ? [feature] : build.features.filter(entry => entry.source.name === name))
    .flatMap(entry => entry.choices.filter(choice => own ? /^ability-\d+$/.test(choice.key) : choice.key.startsWith("spellcasting-ability")))
    .flatMap(choice => choice.selections.map(selection => selection.key));
  return allowed.filter(ability => selections.includes(ability)).slice(0, 1);
}
