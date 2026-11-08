import type {
  PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail, PcCatalogProficiency, PcCatalogResource, PcCatalogSpellcasting,
} from "shared/DTO/pcCatalog/types.js";
import type {
  PcAbility, PcAcquireEntity, PcAcquireLine, PcAcquirePlan, PcBuild, PcBuildPatch, PcClass, PcClassId, PcFeature, PcFeatureChoice,
  PcFeatureId, PcManualPoolId, PcOrigin, PcOriginCustom, PcOriginRef, PcPoolDefinition, PcSkill, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { classCasting } from "./pcClassRules.js";
import { ABILITY_KEYS } from "./playerCharacter.js";
import { calculatePcSheet, initialPcPlayState, PC_LIMITS, PC_SKILL_ABILITIES } from "./pcSheet.js";

// ─── Acquiring catalog options ────────────────────────────────────────────────
// A character keeps a snapshot of what it acquires. resolveAcquirePlan lists what one option adds to
// a build, for the client's preview and again on the server, which applies only the confirmed lines.
// refreshPcOrigin brings one held origin up to its option's current version.

/** The feature category a catalog kind is filed under on the sheet. */
export const PC_KIND_CATEGORY: Record<PcCatalogKind, PcFeature["category"]> = {
  class: "class", subclass: "subclass", classFeature: "class", subclassFeature: "subclass", species: "species",
  lineage: "species", background: "background", feat: "feat", optionalFeature: "class",
};

export const pcCatalogOrigin = (option: PcCatalogOptionDetail): PcOrigin => ({
  name: option.name, book: option.source, ...(option.page !== undefined ? { page: option.page } : {}), catalogId: option.id,
  ...(option.revision !== undefined ? { catalogRevision: option.revision } : {}),
});

export const pcCatalogParagraphs = (option: PcCatalogOptionDetail): string[] =>
  option.sections.map(section => section.title ? `${section.title}. ${section.text}` : section.text);

// ─── Origins ──────────────────────────────────────────────────────────────────

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const replaceWhere = <T>(list: T[], matches: (entry: T) => boolean, update: (entry: T) => T): T[] =>
  list.map(entry => matches(entry) ? update(entry) : entry);

/** Every origin of a build that can link the catalog. */
export function pcBuildOrigins(build: PcBuild): { ref: PcOriginRef; origin: PcOrigin }[] {
  return [
    ...build.classes.flatMap(entry => [
      { ref: `class:${entry.id}` as const, origin: entry.origin },
      ...(entry.subclass ? [{ ref: `subclass:${entry.id}` as const, origin: entry.subclass }] : []),
    ]),
    ...(build.species ? [{ ref: "species" as const, origin: build.species }] : []),
    ...(build.background ? [{ ref: "background" as const, origin: build.background }] : []),
    ...build.features.map(feature => ({ ref: `feature:${feature.id}` as const, origin: feature.source })),
    ...build.spellSources.map(source => ({ ref: `spellSource:${source.id}` as const, origin: source.origin })),
    ...build.pools.map(pool => ({ ref: `pool:${pool.id}` as const, origin: pool.source })),
  ];
}

export const pcOriginAt = (build: PcBuild, ref: PcOriginRef): PcOrigin | undefined =>
  pcBuildOrigins(build).find(entry => entry.ref === ref)?.origin;

/** An origin reference's kind and local ID, which can contain colons itself. */
export function parsePcOriginRef(ref: string): { kind: string; id: string } {
  const at = ref.indexOf(":");
  return at < 0 ? { kind: ref, id: "" } : { kind: ref.slice(0, at), id: ref.slice(at + 1) };
}

function updateOwnerOrigin(build: PcBuild, ref: PcOriginRef, update: (origin: PcOrigin) => PcOrigin): PcBuild {
  const { kind, id } = parsePcOriginRef(ref);
  switch (kind) {
    case "class": return { ...build, classes: replaceWhere(build.classes, entry => entry.id === id, entry => ({ ...entry, origin: update(entry.origin) })) };
    case "subclass": return { ...build, classes: replaceWhere(build.classes, entry => entry.id === id,
      entry => entry.subclass ? { ...entry, subclass: update(entry.subclass) } : entry) };
    case "species": return build.species ? { ...build, species: update(build.species) } : build;
    case "background": return build.background ? { ...build, background: update(build.background) } : build;
    default: return { ...build, features: replaceWhere(build.features, feature => feature.id === id,
      feature => ({ ...feature, source: update(feature.source) })) };
  }
}

// ─── Class rules ──────────────────────────────────────────────────────────────

/** Whether a class gets spells at some level, whatever its level now. */
const isCaster = (entry: PcClass) => classCasting({ ...entry, level: PC_LIMITS.level }).maxSpellLevel >= 0;
const withoutSubclass = (entry: PcClass): PcClass => ({ ...entry, subclass: undefined });

/** A build saved before class rules, such as a Fighter that casts because its subclass is named Eldritch Knight. */
const castsBySubclassName = (entry: PcClass) => !entry.rules && isCaster(entry) && !isCaster(withoutSubclass(entry));

function hasRules(entry: PcClass, block: keyof NonNullable<PcClass["rules"]>, spellcasting: PcCatalogSpellcasting | undefined): boolean {
  if (block === "spellcasting") {
    return entry.rules ? !spellcasting || entry.rules.spellcasting !== undefined : !spellcasting && castsBySubclassName(entry);
  }
  // A rules block switches off the class-name tables, so a subclass never adds one to a class that casts by name.
  return entry.rules?.subclassSpellcasting !== undefined || (!entry.rules && isCaster(withoutSubclass(entry)));
}

function withRules(entry: PcClass, block: keyof NonNullable<PcClass["rules"]>, spellcasting: PcCatalogSpellcasting | undefined): PcClass {
  const rules = { ...entry.rules };
  if (spellcasting) rules[block] = spellcasting;
  else delete rules[block];
  return { ...entry, rules };
}

// ─── Links to pools ───────────────────────────────────────────────────────────

const ANY_ENTITY: Parameters<typeof calculatePcSheet>[0] = { ac: 10, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } };

/** Hit Dice, spell slots and the other pools the classes bring without a definition. Which ones exist depends on the classes only. */
const builtInPoolIds = (build: PcBuild): string[] =>
  calculatePcSheet(ANY_ENTITY, { ...build, pools: [] }, initialPcPlayState()).pools.map(pool => pool.id);

/** The built-in pools a change took away, such as Arcane Recovery once a Wizard gets a rules block. */
function lostBuiltInPools(before: PcBuild, after: PcBuild): Set<string> {
  const left = new Set(builtInPoolIds(after));
  return new Set(builtInPoolIds(before).filter(id => !left.has(id)));
}

/** `next` without links to the built-in pools it no longer has, such as a slot level lost with a lower class level. */
export const withoutLostPoolLinks = (previous: PcBuild, next: PcBuild): PcBuild => withoutPoolLinks(next, lostBuiltInPools(previous, next));

export function withoutPoolLinks(build: PcBuild, lost: ReadonlySet<string>): PcBuild {
  if (lost.size === 0) return build;
  return {
    ...build,
    features: replaceWhere(build.features, feature => feature.poolIds?.some(id => lost.has(id)) ?? false,
      feature => ({ ...feature, poolIds: feature.poolIds?.filter(id => !lost.has(id)) })),
    spellSources: build.spellSources.map(source => ({
      ...source,
      spells: replaceWhere(source.spells, spell => spell.freeUsePoolId !== undefined && lost.has(spell.freeUsePoolId), spell => {
        const kept = { ...spell };
        delete kept.freeUsePoolId;
        return kept;
      }),
    })),
  };
}

// ─── The plan ─────────────────────────────────────────────────────────────────

export interface PcAcquireContext {
  build: PcBuild;
  /** Shows which speeds and senses the character already has. */
  entity?: PcAcquireEntity;
  classId?: PcClassId;
  /** Defaults to the class's level in `build`. */
  classLevel?: number;
  characterLevel: number;
  /** The feature that holds the option, for one that can be taken twice. Defaults to the last one. */
  featureId?: PcFeatureId;
  /** Answers by choice key. Defaults to the holding feature's. */
  selections?: PcFeatureChoice[];
}

const CLASS_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "classFeature", "subclassFeature"];
const ORIGIN_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "species", "background"];
/** Held as an origin of the build itself. Every other kind is held as a feature. */
export const isPcOriginKind = (kind: PcCatalogKind) => ORIGIN_KINDS.includes(kind);

export function pcAcquireOwner(option: PcCatalogOptionDetail, { build, classId, featureId }: Pick<PcAcquireContext, "build" | "classId" | "featureId">): PcOriginRef | undefined {
  const ref = option.kind === "class" || option.kind === "subclass" ? classId && `${option.kind}:${classId}` as const
    : option.kind === "species" || option.kind === "background" ? option.kind
      : undefined;
  if (isPcOriginKind(option.kind)) return ref && pcOriginAt(build, ref)?.catalogId === option.id ? ref : undefined;
  const feature = build.features.filter(entry => entry.source.catalogId === option.id && (!featureId || entry.id === featureId)).at(-1);
  return feature && `feature:${feature.id}`;
}

const ownerFeature = (build: PcBuild, owner: PcOriginRef | undefined) =>
  owner?.startsWith("feature:") ? build.features.find(feature => `feature:${feature.id}` === owner) : undefined;

/** The class a class option belongs to: the one named, else the one that links its parent. */
function owningClass(option: PcCatalogOptionDetail, { build, classId }: Pick<PcAcquireContext, "build" | "classId">): PcClass | undefined {
  if (classId) return build.classes.find(entry => entry.id === classId);
  const parent = option.parent?.id;
  return parent === undefined ? undefined
    : build.classes.find(entry => entry.origin.catalogId === parent || entry.subclass?.catalogId === parent);
}

/** A class or subclass plan links the features it adds to its class. */
const linksFeaturesToClass = (option: PcCatalogOptionDetail) => option.kind === "class" || option.kind === "subclass";

const abilityOf = (value: string | undefined): PcAbility | undefined => ABILITY_KEYS.find(key => key === value?.trim().toLowerCase().slice(0, 3));
const signed = (amount: number) => amount >= 0 ? `+${amount}` : String(amount);

const selectionsOf = (choice: Pick<PcCatalogChoice, "key">, selections: PcFeatureChoice[]) =>
  selections.find(entry => entry.key === choice.key)?.selections ?? [];
const isCastingAbilityChoice = (choice: PcCatalogChoice) => choice.kind === "ability" && choice.context === "spellcasting";

/** The ability of a spell source that follows no class. */
function castingAbility(option: PcCatalogOptionDetail, selections: PcFeatureChoice[]): PcAbility | undefined {
  const fixed = option.metadata.spellcasting?.ability ?? abilityOf(option.metadata.spellcastingAbility);
  const choice = option.choices.find(isCastingAbilityChoice);
  return fixed ?? (choice && abilityOf(selectionsOf(choice, selections)[0]?.key));
}

/** Whether the option's spells belong to its class's own spell source. */
function castsWithClass(option: PcCatalogOptionDetail, entry: PcClass | undefined): entry is PcClass {
  if (!entry || !CLASS_KINDS.includes(option.kind)) return false;
  const { spellcasting } = option.metadata;
  const block = option.kind === "class" ? "spellcasting" : option.kind === "subclass" ? "subclassSpellcasting" : undefined;
  return isCaster(block && !hasRules(entry, block, spellcasting) && (spellcasting || block === "spellcasting") ? withRules(entry, block, spellcasting) : entry);
}

const ownSource = (option: PcCatalogOptionDetail, owner: PcOriginRef | undefined) => (source: PcSpellSource) =>
  source.origin.catalogId === option.id && source.classId === undefined
  && (source.featureId === undefined || `feature:${source.featureId}` === owner);

/**
 * The spell sources that hold a class's own spells. Without a linked one, that is the source made
 * before class links existed or left by a removed class, which is linked once the plan is applied.
 */
function classSources(build: PcBuild, entry: PcClass): PcSpellSource[] {
  const linked = build.spellSources.filter(source => source.classId === entry.id);
  if (linked.length > 0) return linked;
  const unlinked = build.spellSources.find(({ classId, featureId, origin }) => classId === undefined && featureId === undefined
    && [entry.origin, entry.subclass].some(link => link && (origin.catalogId !== undefined
      ? origin.catalogId === link.catalogId : same(origin.name, link.name))));
  return unlinked ? [unlinked] : [];
}

const TRAINING_LISTS = { armor: "armor", weapon: "weapons", tool: "tools", language: "languages" } as const;
/** A proficiency choice names its kind only in its key or label; tools are the usual ones. */
const trainingListOf = (choice: PcCatalogChoice) =>
  TRAINING_LISTS[(/armor|weapon|language/i.exec(`${choice.key} ${choice.label}`)?.[0].toLowerCase() ?? "tool") as keyof typeof TRAINING_LISTS];

export const sensePattern = (sense: string) => new RegExp(`^\\s*${sense}\\b\\D*(\\d+)`, "i");
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The custom parts of the background an option is, when the build holds it as its background. */
function backgroundCustomOf(option: PcCatalogOptionDetail, build: PcBuild): PcOriginCustom | undefined {
  return option.kind === "background" && build.background?.catalogId === option.id ? build.background.custom : undefined;
}

/** A background's tool choices, also one imported as typed text ("Choose 1 musical instrument"). */
/** A background's choice of tools: its training list is tools, or it is typed under a tool-like key. */
export const isPcToolChoice = (choice: PcCatalogChoice) => (choice.kind === "proficiency" && trainingListOf(choice) === "tools")
  || (choice.kind === "manual" && /tool|instrument|gaming|kit/i.test(choice.key));

/** Whether a background's choice is one of the standard parts its custom parts replace. */
function replacedByCustom(choice: PcCatalogChoice, custom: PcOriginCustom): boolean {
  return (custom.abilities !== undefined && (choice.kind === "weightedAbility" || (choice.kind === "ability" && !isCastingAbilityChoice(choice))))
    || (custom.feat !== undefined && choice.kind === "feat")
    || (custom.skills !== undefined && choice.kind === "skill")
    || (custom.tools !== undefined && isPcToolChoice(choice));
}

/**
 * The choices that can be answered at the context's level. A class asks either its starting or its
 * multiclass questions.
 */
export function pcAcquireChoices(option: PcCatalogOptionDetail, context: Pick<PcAcquireContext, "build" | "classId" | "classLevel" | "characterLevel">): PcCatalogChoice[] {
  const entry = owningClass(option, context);
  const classLevel = context.classLevel ?? entry?.level;
  const limit = CLASS_KINDS.includes(option.kind) && classLevel !== undefined ? classLevel : context.characterLevel;
  const starting = isStartingClass(option, context.build, entry);
  const custom = backgroundCustomOf(option, context.build);
  // A catalog imported before expanded spell lists were dropped still holds them as typed "Choose spells".
  return option.choices.filter(choice => !(choice.kind === "manual" && choice.key.includes("-expanded-"))
    && !(custom && replacedByCustom(choice, custom))
    && (choice.level === undefined || choice.level <= limit)
    && !("context" in choice && (choice.context === "starting" || choice.context === "multiclass") && (choice.context === "starting") !== starting));
}

const isStartingClass = (option: PcCatalogOptionDetail, build: PcBuild, entry: PcClass | undefined) =>
  option.kind === "class" && (build.startingClassId ?? build.classes[0]?.id) === entry?.id;

/**
 * What an option adds to a build, in the order it is applied. A line the build already satisfies is
 * marked `alreadyPresent`, so levelling up is the same call with the next class level.
 */
export function resolveAcquirePlan(option: PcCatalogOptionDetail, context: PcAcquireContext): PcAcquirePlan {
  const { build, entity } = context;
  const { metadata } = option;
  const entry = owningClass(option, context);
  const classLevel = context.classLevel ?? entry?.level;
  const limit = CLASS_KINDS.includes(option.kind) && classLevel !== undefined ? classLevel : context.characterLevel;
  const reached = (level: number | undefined) => level === undefined || level <= limit;
  const owner = pcAcquireOwner(option, context);
  const held = ownerFeature(build, owner);
  const selections = context.selections ?? held?.choices ?? [];
  const lines = new Map<string, PcAcquireLine>();
  const add = (kind: PcAcquireLine["kind"], detail: string, label: string, line: {
    apply?: PcBuildPatch; present?: boolean; unticked?: PcAcquireLine["unticked"]; level?: number;
  }) => {
    const key = `${option.id}:${kind}:${detail}`;
    if (lines.has(key)) return;
    lines.set(key, {
      key, kind, label, ...(line.apply ? { apply: line.apply } : {}), ...(line.level !== undefined ? { level: line.level } : {}),
      ...(line.present ? { alreadyPresent: true } : line.unticked ? { unticked: line.unticked } : {}),
    });
  };
  const choices = pcAcquireChoices(option, context);

  // A class or subclass plan counts its own class's copies, so another class's copy of a shared option
  // does not stand in for this one's. A copy without a class link counts for every class.
  const planClass = linksFeaturesToClass(option) ? entry?.id : undefined;
  const heldCount = (id: number) => build.features.filter(feature => feature.source.catalogId === id
    && (planClass === undefined || feature.classId === undefined || feature.classId === planClass)).length;
  const seen = new Map<number, number>();
  const addFeature = (target: { id: number; name: string; kind: PcCatalogKind }, level: number | undefined, detail?: string) => {
    const nth = (seen.get(target.id) ?? 0) + 1;
    seen.set(target.id, nth);
    add("feature", detail ?? (nth > 1 ? `${target.id}.${nth}` : String(target.id)), target.name, {
      apply: { kind: "feature", optionId: target.id, name: target.name, optionKind: target.kind, ...(level !== undefined ? { level } : {}) },
      present: heldCount(target.id) >= nth, level,
    });
  };
  if (!isPcOriginKind(option.kind)) {
    add("feature", String(option.id), option.name, {
      apply: { kind: "feature", optionId: option.id, name: option.name, optionKind: option.kind, ...(option.level !== undefined ? { level: option.level } : {}) },
      present: owner !== undefined, level: option.level,
    });
  }

  if (option.kind === "class" && entry) {
    const rulesHeld = hasRules(entry, "spellcasting", metadata.spellcasting);
    if (metadata.hitDie) {
      const { faces } = metadata.hitDie;
      add("hitDie", "class", `Hit Die d${faces}`, { apply: { kind: "hitDie", hitDie: faces }, present: entry.hitDie === faces || rulesHeld });
    }
    add("classRules", "class", `${option.name} rules`, {
      apply: { kind: "classRules", block: "spellcasting", ...(metadata.spellcasting ? { spellcasting: metadata.spellcasting } : {}) }, present: rulesHeld,
    });
  }
  if (option.kind === "subclass" && entry && metadata.spellcasting) {
    add("classRules", "subclass", `${option.name} spellcasting`, {
      apply: { kind: "classRules", block: "subclassSpellcasting", spellcasting: metadata.spellcasting },
      present: hasRules(entry, "subclassSpellcasting", metadata.spellcasting),
    });
  }

  // Saving throws and full proficiencies come from the starting class only.
  const starting = isStartingClass(option, build, entry);
  const addSave = (value: string, detail = value) => {
    const ability = abilityOf(value);
    if (ability) add("save", detail, `${ability.toUpperCase()} saving throws`, {
      apply: { kind: "save", ability }, present: ["proficient", "expertise"].includes(build.saves[ability]?.rank ?? ""),
    });
  };
  const addSkill = (value: string, detail = value, level?: number) => {
    const skill = (Object.keys(PC_SKILL_ABILITIES) as PcSkill[]).find(key => same(key, value));
    if (skill) add("skill", detail, titleCase(skill), {
      apply: { kind: "skill", skill }, present: ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? ""), level,
    });
  };
  const addTraining = (list: keyof PcBuild["training"], value: string, detail: string, level?: number) => add("training", detail, value, {
    apply: { kind: "training", list, value }, present: build.training[list].some(known => same(known, value)), level,
  });
  const addProficiency = ({ kind, value, label }: PcCatalogProficiency) => {
    if (kind === "save") addSave(value);
    else if (kind === "skill") addSkill(value);
    else addTraining(TRAINING_LISTS[kind], label, `${kind}.${value}`);
  };
  if (starting) metadata.savingThrows?.forEach(value => addSave(value));
  if (option.kind === "class") (starting ? metadata.startingProficiencies : metadata.multiclassProficiencies)?.forEach(addProficiency);
  // A background's custom part stands in for its standard one: the replaced lines are not offered.
  const custom = backgroundCustomOf(option, build);
  metadata.proficiencies?.filter(({ kind }) => !(kind === "skill" && custom?.skills) && !(kind === "tool" && custom?.tools)).forEach(addProficiency);

  for (const [mode, distance] of Object.entries(metadata.speeds ?? {})) {
    // A species sets the walking speed, also a slower one. Anything else only raises a speed.
    const exact = mode === "walk" && (option.kind === "species" || option.kind === "lineage");
    const current = entity?.speeds[mode];
    add("speed", mode, `${titleCase(mode)} speed ${distance} ft.`, {
      apply: { kind: "speed", mode, distance }, present: current !== undefined && (exact ? current === distance : current >= distance),
    });
  }
  for (const [sense, distance] of Object.entries(metadata.senses ?? {})) {
    add("sense", sense, `${titleCase(sense)} ${distance} ft.`, {
      apply: { kind: "sense", sense, distance },
      present: entity?.senses?.some(text => Number(sensePattern(sense).exec(text)?.[1] ?? -1) >= distance),
    });
  }

  const applied = (owner && pcOriginAt(build, owner)?.applied) ?? [];
  const addIncrease = (ability: PcAbility, amount: number, mark: string, level?: number) => add("abilityIncrease", mark, `${ability.toUpperCase()} ${signed(amount)}`, {
    apply: { kind: "abilityIncrease", ability, amount, mark }, present: applied.includes(mark), unticked: "abilityIncrease", level,
  });
  for (const ability of custom?.abilities ? [] : ABILITY_KEYS) {
    const amount = (metadata.abilityIncreases ?? []).reduce((sum, increase) => abilityOf(increase.ability) === ability ? sum + increase.amount : sum, 0);
    if (amount !== 0) addIncrease(ability, amount, `fixed.${ability}`);
  }

  // Options offered by a choice are links of the option too, but only a pick grants one.
  const offered = new Set(option.choices.flatMap(choice => "options" in choice ? choice.options.map(target => target.id) : []));
  for (const reference of option.references) {
    if (reference.relation !== "progression" && reference.relation !== "feature" && reference.relation !== "grant") continue;
    if (custom?.feat !== undefined && reference.option.kind === "feat") continue;
    const level = reference.level ?? (reference.relation === "grant" ? undefined : reference.option.level);
    if (reached(level) && !offered.has(reference.option.id)) addFeature(reference.option, level);
  }

  const withClass = castsWithClass(option, entry);
  const sources = withClass ? classSources(build, entry) : build.spellSources.filter(ownSource(option, owner));
  const suggestions = (metadata.spellSuggestions ?? []).filter(spell => spell.mode !== "expanded" && reached(spell.level));
  const spellChoices = choices.filter(choice => choice.kind === "spell" && !choice.filter.known && !choice.key.includes("-expanded-"));
  const castingChoice = withClass ? undefined : choices.find(isCastingAbilityChoice);
  const grantsCasting = withClass ? metadata.spellcasting !== undefined
    : suggestions.length > 0 || spellChoices.length > 0 || castingChoice !== undefined
      || (metadata.spellcasting !== undefined && !CLASS_KINDS.includes(option.kind));
  if (grantsCasting) {
    add("spellSource", withClass ? "class" : "own", `${option.name} spells`, {
      apply: { kind: "spellSource" }, present: sources.some(source => !withClass || source.classId !== undefined),
      unticked: castingChoice && !castingAbility(option, selections) ? "choice" : undefined,
    });
  }
  const addSpell = (spell: Extract<PcBuildPatch, { kind: "spell" }>["spell"], detail: string, unticked?: "choice", level?: number) => add("spell", detail, spell.name, {
    apply: { kind: "spell", spell }, unticked, level,
    present: sources.some(source => source.spells.some(known => spell.spellId !== undefined && known.spellId !== undefined
      ? known.spellId === spell.spellId
      : same(known.name, spell.name) && (!spell.source || !known.source || same(known.source, spell.source)))),
  });
  // Alternative spell packages are not a structured choice: the player ticks one package's spells.
  const packages = option.choices.some(choice => choice.key === "spell-package");
  for (const { name, source, mode, group, level } of suggestions) {
    addSpell({ name, source, mode: mode === "known" || mode === "innate" ? mode : "prepared" }, [group, name, source].filter(Boolean).join("|").toLowerCase(), packages ? "choice" : undefined, level);
  }

  for (const choice of choices) {
    if (choice.kind === "manual" || isCastingAbilityChoice(choice)) continue;
    if (choice.kind === "spell" && !spellChoices.includes(choice)) continue;
    const picks = selectionsOf(choice, selections);
    const at = (value: string | number) => `choice.${choice.key}.${value}`;
    let kind: PcAcquireLine["kind"];
    switch (choice.kind) {
      case "skill":
        kind = "skill";
        picks.forEach(pick => addSkill(pick.key, at(pick.key), choice.level));
        break;
      case "proficiency":
        kind = "training";
        picks.forEach(pick => addTraining(trainingListOf(choice), pick.label, at(pick.key), choice.level));
        break;
      case "ability":
      case "weightedAbility":
        kind = "abilityIncrease";
        picks.forEach(pick => {
          const ability = abilityOf(pick.key);
          if (ability) addIncrease(ability, pick.weight ?? ("amount" in choice ? choice.amount : undefined) ?? 1, at(ability), choice.level);
        });
        break;
      case "spell":
        kind = "spell";
        picks.forEach(pick => {
          const mode = /-(innate|prepared)-/.exec(choice.key)?.[1] as "innate" | "prepared" | undefined;
          if (pick.spellId !== undefined) addSpell({ name: pick.label, spellId: pick.spellId, mode: mode ?? "known" }, at(pick.spellId), undefined, choice.level);
        });
        break;
      default:
        kind = "feature";
        // A feature already shows its picks. A class, species or background keeps none, so each becomes a feature.
        if (!held && isPcOriginKind(option.kind)) picks.forEach(pick => {
          if (pick.catalogId === undefined) return;
          const target = "options" in choice ? choice.options.find(offer => offer.id === pick.catalogId) : undefined;
          addFeature({ id: pick.catalogId, name: pick.label, kind: target?.kind ?? (choice.kind === "feat" ? "feat" : "optionalFeature") }, choice.level, at(pick.catalogId));
        });
    }
    const count = choice.kind === "weightedAbility" ? 1 : choice.count;
    if (picks.length < count) add(kind, `choice.${choice.key}`, choice.label, { unticked: "choice", level: choice.level });
  }

  for (const resource of metadata.resources ?? []) {
    const { capacity } = resource;
    const byClass = "by" in capacity && capacity.by === "classLevel";
    // A table resource that starts at a later level joins the plan then.
    if (capacity.kind === "table") {
      const level = byClass ? classLevel : context.characterLevel;
      if (level !== undefined && capacity.table[Math.min(Math.max(level, 1), capacity.table.length) - 1] === 0) continue;
    }
    const present = build.pools.some(pool => isPoolOf(pool, option, resource, entry?.id));
    if (byClass && !entry) add("pool", resource.key, resource.label, { present, unticked: "class" });
    else add("pool", resource.key, resource.label, { present, apply: { kind: "pool", resource } });
  }
  return { lines: [...lines.values()] };
}

/** The pool tracking this resource, also one the player made manual. */
function isPoolOf(pool: PcPoolDefinition, option: PcCatalogOptionDetail, resource: PcCatalogResource, classId: PcClassId | undefined): boolean {
  return pool.source.catalogId === option.id && pool.resourceKey === resource.key
    && (classId === undefined || pool.scaling?.classId === undefined || pool.scaling.classId === classId);
}

// ─── Applying lines ───────────────────────────────────────────────────────────

/** The catalog data a plan line names but does not hold. */
export interface PcAcquireData {
  options: ReadonlyMap<number, PcCatalogOptionDetail>;
  /** By line key. */
  spells: ReadonlyMap<string, Omit<PcSpell, "id" | "availability">>;
  newId: (prefix: "feature" | "pool" | "source" | "spell") => string;
}

/** Applies confirmed plan lines in plan order. The caller has checked the keys and loaded `data` for them. */
export function applyAcquireLines(
  option: PcCatalogOptionDetail, context: PcAcquireContext & { entity: PcAcquireEntity }, lines: readonly PcAcquireLine[], data: PcAcquireData,
): { build: PcBuild; entity: PcAcquireEntity } {
  let { build, entity } = context;
  const classId = owningClass(option, context)?.id;
  const featureClassId = linksFeaturesToClass(option) ? classId : undefined;
  const classEntry = () => build.classes.find(entry => entry.id === classId);
  const editClass = (update: (entry: PcClass) => PcClass) => {
    build = { ...build, classes: replaceWhere(build.classes, entry => entry.id === classId, update) };
  };
  let owner = pcAcquireOwner(option, context);
  const selections = context.selections ?? ownerFeature(build, owner)?.choices ?? [];

  const ensureSource = (): PcSpellSourceId => {
    const entry = classEntry();
    const withClass = castsWithClass(option, entry);
    const [existing] = withClass ? classSources(build, entry) : build.spellSources.filter(ownSource(option, owner));
    if (existing) {
      if (withClass && existing.classId === undefined) {
        build = { ...build, spellSources: replaceWhere(build.spellSources, source => source === existing, source => ({ ...source, classId })) };
      }
      return existing.id;
    }
    const id = data.newId("source") as PcSpellSourceId;
    const ability = withClass ? undefined : castingAbility(option, selections);
    const featureId = withClass ? undefined : ownerFeature(build, owner)?.id;
    // A class feature's spells go to the class's source, which is named after the class.
    const origin = withClass && !isPcOriginKind(option.kind) ? { ...entry.origin, applied: undefined } : pcCatalogOrigin(option);
    build = { ...build, spellSources: [...build.spellSources, {
      id, origin, ...(withClass ? { classId } : {}), ...(featureId ? { featureId } : {}), ...(ability ? { ability } : {}), spells: [],
    }] };
    return id;
  };

  for (const { key, apply, alreadyPresent } of lines) {
    if (!apply || alreadyPresent) continue;
    switch (apply.kind) {
      case "hitDie":
        editClass(entry => ({ ...entry, hitDie: apply.hitDie }));
        break;
      case "classRules":
        editClass(entry => withRules(entry, apply.block, apply.spellcasting));
        break;
      case "save":
        build = { ...build, saves: { ...build.saves, [apply.ability]: { ...build.saves[apply.ability], rank: "proficient" } } };
        break;
      case "skill":
        build = { ...build, skills: { ...build.skills, [apply.skill]: { ...build.skills[apply.skill], rank: "proficient" } } };
        break;
      case "training":
        if (!build.training[apply.list].some(known => same(known, apply.value))) {
          build = { ...build, training: { ...build.training, [apply.list]: [...build.training[apply.list], apply.value] } };
        }
        break;
      case "speed":
        entity = { ...entity, speeds: { ...entity.speeds, [apply.mode]: apply.distance } };
        break;
      case "sense":
        entity = { ...entity, senses: [
          ...(entity.senses ?? []).filter(text => !sensePattern(apply.sense).test(text)), `${apply.sense} ${apply.distance} ft.`,
        ] };
        break;
      case "abilityIncrease":
        if (!owner) break;
        entity = { ...entity, abilityScores: {
          ...entity.abilityScores, [apply.ability]: Math.min(30, Math.max(1, entity.abilityScores[apply.ability] + apply.amount)),
        } };
        build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [...origin.applied ?? [], apply.mark] }));
        break;
      case "feature": {
        const detail = data.options.get(apply.optionId);
        if (!detail) break;
        const entry = classEntry();
        // Only a feature of the level just reached was surely gained at the character's current level.
        const gainedNow = apply.optionId === option.id
          || (entry !== undefined && apply.level === entry.level && (context.classLevel ?? entry.level) === entry.level);
        const id = data.newId("feature") as PcFeatureId;
        const isOwner = apply.optionId === option.id;
        build = { ...build, features: [...build.features, {
          id, name: detail.name, source: pcCatalogOrigin(detail), category: PC_KIND_CATEGORY[detail.kind],
          ...(apply.level !== undefined ? { level: apply.level } : {}),
          ...(gainedNow && build.classes.length > 0 ? { acquiredAtLevel: context.characterLevel } : {}),
          ...(featureClassId !== undefined ? { classId: featureClassId } : {}),
          choices: isOwner ? selections : [], paragraphs: pcCatalogParagraphs(detail),
        }] };
        if (isOwner) owner = `feature:${id}`;
        break;
      }
      case "spellSource":
        ensureSource();
        break;
      case "spell": {
        const spell = data.spells.get(key);
        if (!spell) break;
        const sourceId = ensureSource();
        const source = build.spellSources.find(entry => entry.id === sourceId);
        const entry = classEntry();
        const learned = spell.level === 0 || (apply.spell.mode === "known" && source?.classId !== undefined && entry && classCasting(entry).knowsSpells);
        const added: PcSpell = {
          ...spell, id: data.newId("spell") as PcSpellId, availability: learned ? "learned" : "alwaysPrepared",
          ...(apply.spell.mode === "innate" && source?.classId !== undefined ? { withSlot: false } : {}),
        };
        build = { ...build, spellSources: replaceWhere(build.spellSources, entry => entry.id === sourceId, entry => ({ ...entry, spells: [...entry.spells, added] })) };
        break;
      }
      case "pool": {
        const { resource } = apply;
        const id = data.newId("pool") as PcManualPoolId;
        build = { ...build, pools: [...build.pools, {
          id, label: resource.label, capacity: 0, scaling: { ...resource.capacity, ...(classId ? { classId } : {}) },
          source: pcCatalogOrigin(option), resourceKey: resource.key, recovery: resource.recovery,
        }] };
        // A class resource belongs to the feature it is named after: Rages to Rage.
        const granted = new Set(option.references.map(reference => reference.option.id));
        const feature = ownerFeature(build, owner) ?? build.features.find(candidate => candidate.source.catalogId !== undefined
          && granted.has(candidate.source.catalogId)
          && (same(candidate.source.name, resource.label) || same(`${candidate.source.name}s`, resource.label)));
        build = { ...build, features: replaceWhere(build.features, candidate => candidate === feature,
          candidate => ({ ...candidate, poolIds: [...candidate.poolIds ?? [], id] })) };
      }
    }
  }
  return { build: withoutPoolLinks(build, lostBuiltInPools(context.build, build)), entity };
}

// ─── Refreshing an origin ─────────────────────────────────────────────────────

const refreshedOrigin = (option: PcCatalogOptionDetail, { applied }: PcOrigin): PcOrigin =>
  ({ ...pcCatalogOrigin(option), ...(applied ? { applied } : {}) });

/** The player's own text stays in `paragraphs`, beside the new acquired text. */
function refreshedFeature(feature: PcFeature, option: PcCatalogOptionDetail, choices: PcFeatureChoice[]): PcFeature {
  const acquired = pcCatalogParagraphs(option);
  return {
    ...feature, choices, source: refreshedOrigin(option, feature.source),
    name: feature.name === feature.source.name ? option.name : feature.name,
    ...(feature.sourceParagraphs ? { sourceParagraphs: acquired } : { paragraphs: acquired }),
  };
}

/**
 * One origin at its option's current version: its text, and for a class its Hit Die and casting. The
 * option's pools and spell sources follow, except those tied to another class. A pool the player made
 * manual keeps its number. `choices` are the feature's answers that still fit. Undefined when the
 * origin does not link this option.
 */
export function refreshPcOrigin(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, choices?: PcFeatureChoice[]): PcBuild | undefined {
  if (pcOriginAt(build, ref)?.catalogId !== option.id) return undefined;
  const { kind, id } = parsePcOriginRef(ref);
  const { metadata } = option;
  const classId = kind === "class" || kind === "subclass" ? id : undefined;
  const single = kind === "pool" || kind === "spellSource";
  const follows = (linked: PcClassId | undefined) => linked === undefined || classId === undefined || linked === classId;

  const pools = build.pools.map(pool => {
    if (pool.source.catalogId !== option.id || (single ? kind !== "pool" || pool.id !== id : !follows(pool.scaling?.classId))) return pool;
    const source = refreshedOrigin(option, pool.source);
    const resource = metadata.resources?.find(entry => entry.key === pool.resourceKey);
    if (!resource || !pool.scaling) return { ...pool, source };
    const owner = pool.scaling.classId ?? classId as PcClassId | undefined ?? owningClass(option, { build })?.id;
    if ("by" in resource.capacity && resource.capacity.by === "classLevel" && !owner) return { ...pool, source };
    return { ...pool, source, scaling: { ...resource.capacity, ...(owner ? { classId: owner } : {}) }, recovery: resource.recovery };
  });
  const ability = metadata.spellcasting?.ability ?? abilityOf(metadata.spellcastingAbility);
  const spellSources = build.spellSources.map(source => {
    if (source.origin.catalogId !== option.id || (single ? kind !== "spellSource" || source.id !== id : !follows(source.classId))) return source;
    return { ...source, origin: refreshedOrigin(option, source.origin), ...(ability && source.classId === undefined ? { ability } : {}) };
  });
  const next = { ...build, pools, spellSources };
  if (single) return next;
  const withClasses = (classes: PcClass[]): PcBuild => {
    const refreshed = { ...next, classes };
    return withoutPoolLinks(refreshed, lostBuiltInPools(build, refreshed));
  };
  switch (kind) {
    case "class":
      return withClasses(replaceWhere(build.classes, entry => entry.id === id, entry => {
        const refreshed = { ...entry, origin: refreshedOrigin(option, entry.origin), hitDie: metadata.hitDie?.faces ?? entry.hitDie };
        return !metadata.spellcasting && castsBySubclassName(entry) ? refreshed : withRules(refreshed, "spellcasting", metadata.spellcasting);
      }));
    case "subclass":
      return withClasses(replaceWhere(build.classes, entry => entry.id === id, entry => {
        // Checked under the old name, which can be what makes an older build cast.
        const keepsTables = !entry.rules && (!metadata.spellcasting || isCaster(withoutSubclass(entry)));
        const subclass = entry.subclass && refreshedOrigin(option, entry.subclass);
        return keepsTables ? { ...entry, subclass } : withRules({ ...entry, subclass }, "subclassSpellcasting", metadata.spellcasting);
      }));
    case "species":
    case "background":
      return updateOwnerOrigin(next, kind, origin => refreshedOrigin(option, origin));
    default:
      return { ...next, features: replaceWhere(build.features, feature => feature.id === id, feature => refreshedFeature(feature, option, choices ?? feature.choices)) };
  }
}

// ─── Removing a class ─────────────────────────────────────────────────────────

/**
 * Settles what a removed class leaves behind, so the build stays valid. Uses acquired with the class (or
 * with a subclass or class option replaced in place) go with it. Uses the player made keep their last
 * maximum as a manual number, spell sources keep their spells, and both they and features lose the class
 * link. Links to
 * the pools that went, also built-in ones such as spell slots, are dropped.
 */
export function detachRemovedClasses(previous: PcBuild | null, next: PcBuild, entity: DnD5eEntityDetails): PcBuild {
  if (!previous) return next;
  const current = new Map(next.classes.map(entry => [entry.id, entry]));
  const before = new Map(previous.classes.map(entry => [entry.id, entry]));
  const isGone = (classId: PcClassId | undefined) => classId !== undefined && before.has(classId) && !current.has(classId);
  const isReplaced = ({ scaling, source }: PcPoolDefinition) => {
    const [was, now] = scaling?.classId ? [before.get(scaling.classId), current.get(scaling.classId)] : [];
    const links = (entry: PcClass | undefined) => source.catalogId !== undefined
      && [entry?.origin.catalogId, entry?.subclass?.catalogId].includes(source.catalogId);
    return now !== undefined && links(was) && !links(now);
  };
  const removed = new Set<string>(next.pools
    .filter(pool => pool.resourceKey !== undefined && (isGone(pool.scaling?.classId) || isReplaced(pool))).map(pool => pool.id));
  const classGone = previous.classes.some(entry => isGone(entry.id));
  if (removed.size === 0 && !classGone) return next;

  const detached = next.pools.some(pool => !removed.has(pool.id) && isGone(pool.scaling?.classId));
  const capacities = detached ? new Map(calculatePcSheet(entity, previous, initialPcPlayState()).pools.map(pool => [pool.id, pool.capacity])) : undefined;
  const settled = {
    ...next,
    pools: next.pools.filter(pool => !removed.has(pool.id)).map(pool => {
      if (!isGone(pool.scaling?.classId)) return pool;
      const manual = { ...pool, capacity: capacities?.get(pool.id) ?? pool.capacity };
      delete manual.scaling;
      return manual;
    }),
    spellSources: next.spellSources.map(source => {
      if (!isGone(source.classId)) return source;
      const unlinked = { ...source };
      delete unlinked.classId;
      return unlinked;
    }),
    features: next.features.map(feature => {
      if (!isGone(feature.classId)) return feature;
      const unlinked = { ...feature };
      delete unlinked.classId;
      return unlinked;
    }),
  };
  return withoutPoolLinks(settled, new Set([...removed, ...(classGone ? lostBuiltInPools(previous, next) : [])]));
}

// ─── A background's custom parts ──────────────────────────────────────────────

/** The background an origin is again: the same Compendium entry, or the same typed name. */
const sameBackground = (a: PcOrigin | undefined, b: PcOrigin | undefined) => a !== undefined && b !== undefined
  && (a.catalogId !== undefined || b.catalogId !== undefined ? a.catalogId === b.catalogId : same(a.name, b.name));

const clampScore = (score: number) => Math.min(30, Math.max(1, score));

/**
 * A feature with what only it owns: the spell sources it grants and manual pools nothing else refers to
 * (the shared twin of the sheet's own removal, for a part the save takes away).
 */
function withoutFeature(build: PcBuild, id: PcFeatureId): PcBuild {
  const feature = build.features.find(entry => entry.id === id);
  if (!feature) return build;
  const features = build.features.filter(entry => entry.id !== id);
  const gone = new Set(build.spellSources.filter(source => source.featureId === id).map(source => source.id));
  const spellSources = build.spellSources.filter(source => !gone.has(source.id));
  const attacks = build.attacks
    .filter(attack => attack.roll.kind !== "spell" || !gone.has(attack.roll.sourceId))
    .map(attack => attack.featureId === id ? { ...attack, featureId: undefined } : attack);
  const used = new Set<string>([...features.flatMap(entry => entry.poolIds ?? []),
    ...spellSources.flatMap(source => source.spells.flatMap(spell => spell.freeUsePoolId ? [spell.freeUsePoolId] : []))]);
  const owned = new Set<string>(feature.poolIds ?? []);
  return { ...build, features, spellSources, attacks, pools: build.pools.filter(pool => !owned.has(pool.id) || used.has(pool.id)) };
}

const withSkill = (build: PcBuild, skill: PcSkill, held: boolean): PcBuild => {
  const rank = build.skills[skill]?.rank;
  if (held ? rank === "proficient" || rank === "expertise" : rank !== "proficient") return build;
  return { ...build, skills: { ...build.skills, [skill]: { ...build.skills[skill], rank: held ? "proficient" : "none" } } };
};
const withoutTool = (build: PcBuild, tool: string): PcBuild => {
  const at = build.training.tools.findIndex(known => same(known, tool));
  return at < 0 ? build : { ...build, training: { ...build.training, tools: build.training.tools.filter((_, index) => index !== at) } };
};
const withTool = (build: PcBuild, tool: string): PcBuild =>
  build.training.tools.some(known => same(known, tool)) ? build : { ...build, training: { ...build.training, tools: [...build.training.tools, tool] } };

/** `choice.<key>.<value>` of one of these choices. */
const markOf = (mark: string, keys: ReadonlySet<string>) => [...keys].some(key => mark.startsWith(`choice.${key}.`));

/**
 * The increase each of a background's standard ability marks stands for (`fixed.<ability>`, `choice.<key>.<ability>`),
 * as the sheet reads them: a split gives its weights in the order the abilities were chosen.
 */
function standardIncreases(origin: PcOrigin, option: PcCatalogOptionDetail): { mark: string; ability: PcAbility; amount: number }[] {
  const marks = origin.applied ?? [];
  return marks.flatMap(mark => {
    const fixed = /^fixed\.(\w+)$/.exec(mark);
    if (fixed) {
      const ability = abilityOf(fixed[1]);
      const amount = (option.metadata.abilityIncreases ?? []).reduce((sum, entry) => abilityOf(entry.ability) === ability ? sum + entry.amount : sum, 0);
      return ability ? [{ mark, ability, amount }] : [];
    }
    const picked = /^choice\.(.+)\.(\w+)$/.exec(mark);
    const choice = picked ? option.choices.find(entry => entry.key === picked[1]) : undefined;
    const ability = abilityOf(picked?.[2]);
    if (!picked || !ability || !choice || (choice.kind !== "weightedAbility" && (choice.kind !== "ability" || isCastingAbilityChoice(choice)))) return [];
    if (choice.kind !== "weightedAbility") return [{ mark, ability, amount: "amount" in choice ? choice.amount ?? 1 : 1 }];
    const ofChoice = marks.filter(entry => entry.startsWith(`choice.${picked[1]}.`));
    const weights = choice.distributions.find(distribution => distribution.length === ofChoice.length) ?? [];
    return [{ mark, ability, amount: weights[ofChoice.indexOf(mark)] ?? 1 }];
  });
}

/**
 * A background's custom parts, applied once as the difference from the stored build (design: one rule for
 * the save and its preview). Run by the server on every build save and by the client over its preview, both
 * with the build as sent: the scores sent (or held) are those before this save's custom change.
 *
 * - The same background as stored: what its custom parts were comes off and what they are goes on, so a
 *   part saved again adds nothing, one reset takes it off once, and one changed moves it.
 * - A part turned on replaces the standard part it held, given the background's `option`: the increases its
 *   marks stand for (marks dropped), its fixed skills and tools, its granted feat.
 * - A new background (none stored, or another one): its custom parts go on. What a replaced background
 *   added, custom parts included, is taken away by the caller that replaces it (`resolveChangePlan`,
 *   `withoutPcBackgroundCustom`), as its standard parts are.
 */
export function applyPcBackgroundCustom(
  stored: PcBuild | null, build: PcBuild, entity: PcAcquireEntity, option?: PcCatalogOptionDetail,
): { build: PcBuild; entity: PcAcquireEntity } {
  const now = build.background;
  const again = sameBackground(stored?.background, now);
  const was: PcOriginCustom = again ? stored?.background?.custom ?? {} : {};
  const next: PcOriginCustom = now?.custom ?? {};
  let result = build;
  const delta = new Map<PcAbility, number>();
  const bump = (ability: PcAbility, amount: number) => delta.set(ability, (delta.get(ability) ?? 0) + amount);
  const standard = again && option?.id === now?.catalogId ? option : undefined;

  if (JSON.stringify(was.abilities ?? []) !== JSON.stringify(next.abilities ?? [])) {
    was.abilities?.forEach(({ ability, amount }) => bump(ability, -amount));
    next.abilities?.forEach(({ ability, amount }) => bump(ability, amount));
  }
  if (now && standard && next.abilities && !was.abilities) {
    const gone = standardIncreases(now, standard);
    gone.forEach(({ ability, amount }) => bump(ability, -amount));
    const marks = (now.applied ?? []).filter(mark => !gone.some(entry => entry.mark === mark));
    const background: PcOrigin = { ...now, applied: marks };
    if (marks.length === 0) delete background.applied;
    result = { ...result, background };
  }

  if (standard && next.skills && !was.skills) {
    for (const { kind, value } of standard.metadata.proficiencies ?? []) {
      const skill = (Object.keys(PC_SKILL_ABILITIES) as PcSkill[]).find(key => same(key, value));
      if (kind === "skill" && skill) result = withSkill(result, skill, false);
    }
  }
  for (const skill of was.skills ?? []) if (!next.skills?.includes(skill)) result = withSkill(result, skill, false);
  for (const skill of next.skills ?? []) result = withSkill(result, skill, true);

  if (standard && next.tools && !was.tools) {
    for (const { kind, label } of standard.metadata.proficiencies ?? []) if (kind === "tool") result = withoutTool(result, label);
    const choices = standard.choices.filter(isPcToolChoice);
    for (const choice of choices) {
      if (choice.kind !== "proficiency") continue;
      const held = choice.values.filter(value => result.training.tools.some(known => same(known, value.label))).slice(0, choice.count);
      held.forEach(value => { result = withoutTool(result, value.label); });
    }
    const keys = new Set(choices.map(choice => choice.key));
    const background = result.background;
    if (background?.applied?.some(mark => markOf(mark, keys))) {
      const marks = background.applied.filter(mark => !markOf(mark, keys));
      const kept: PcOrigin = { ...background, applied: marks };
      if (marks.length === 0) delete kept.applied;
      result = { ...result, background: kept };
    }
  }
  for (const tool of was.tools ?? []) if (!next.tools?.some(entry => same(entry, tool))) result = withoutTool(result, tool);
  for (const tool of next.tools ?? []) result = withTool(result, tool);

  if (standard && next.feat !== undefined && was.feat === undefined) {
    const granted = standard.references.filter(reference => GIVEN.has(reference.relation) && reference.option.kind === "feat").map(reference => reference.option.id);
    for (const id of granted) {
      const copy = result.features.find(feature => feature.source.catalogId === id && feature.id !== next.feat && feature.classId === undefined);
      if (copy) result = withoutFeature(result, copy.id);
    }
  }
  if (was.feat !== undefined && was.feat !== next.feat) result = withoutFeature(result, was.feat);

  if (delta.size === 0) return { build: result, entity };
  const abilityScores = { ...entity.abilityScores };
  delta.forEach((amount, ability) => { abilityScores[ability] = clampScore(abilityScores[ability] + amount); });
  return { build: result, entity: { ...entity, abilityScores } };
}

/** What a background gives outright. */
const GIVEN = new Set(["grant", "feature", "progression"]);

/**
 * The build and scores without the background's custom parts: what replacing the background (or linking a
 * typed one to the Compendium) takes away besides its standard parts. The background itself stays.
 */
export function withoutPcBackgroundCustom(build: PcBuild, entity: PcAcquireEntity): { build: PcBuild; entity: PcAcquireEntity } {
  const background = build.background;
  if (!background?.custom) return { build, entity };
  const kept: PcOrigin = { ...background };
  delete kept.custom;
  return applyPcBackgroundCustom(build, { ...build, background: kept }, entity);
}
