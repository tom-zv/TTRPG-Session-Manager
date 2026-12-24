import type { PcCatalogOptionDetail, PcCatalogProficiency } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcAcquireEntity, PcAcquireLine, PcBuild, PcBuildOrigin, PcClassId, PcFeatureChoice, PcOrigin, PcOriginCustom, PcSkill } from "shared/DTO/pcSheets/types.js";
import { PC_SKILL_ABILITIES } from "../pcSheet.js";
import { isPcOriginText, isStartingClass, markOf, replaceWhere, same } from "./origins.js";
import { pcAcquireChoices, skillOf } from "./choices.js";
import { inSelected, isPcSubstituteChoice, isPcToolChoice, pcReplacedByCustom, pcSelectedBranches, valueCategory } from "./branches.js";
import { clampScore, pcAppliedIncreases } from "./scores.js";
import { fixedLineKey, isPcCappedMarkOf, pcLineOwnership } from "./marks.js";
import { withoutFeature } from "./refresh.js";
import { GIVEN, pcCopyOwner, pcFeatHeir, pcFeatTarget, pcHandedOver, pcWithSharedAnotherFeat } from "./sharedFeats.js";

// ─── A background's custom parts ──────────────────────────────────────────────

/** The background an origin is again: the same Compendium entry, or the same typed name. */
export const sameBackground = (a: PcOrigin | undefined, b: PcOrigin | undefined) => a !== undefined && b !== undefined
  && (a.catalogId !== undefined || b.catalogId !== undefined ? a.catalogId === b.catalogId : same(a.name, b.name));

/** Whether two backgrounds place the same increases, in whatever order they are written. */
export function pcSamePlacements(a: PcOriginCustom["abilities"], b: PcOriginCustom["abilities"]): boolean {
  const placed = (list: PcOriginCustom["abilities"] = []) =>
    list.reduce((sums, { ability, amount }) => sums.set(ability, (sums.get(ability) ?? 0) + amount), new Map<PcAbility, number>());
  const [was, now] = [placed(a), placed(b)];
  return was.size === now.size && [...was].every(([ability, amount]) => now.get(ability) === amount);
}

/**
 * The skills and tools a build's other held sources give, besides its background (p4e-R3): what a background's
 * part may not take away when it goes. What a stored answer picked is the owner's own. A class, subclass or species
 * taken before answers were stored has none, so what a choice still leaves open is kept as its list and count: as
 * many of its other values stay held as it asks. A substitute counts only by its stored answer.
 */
export interface PcOtherGrants {
  /** Given outright by another held option, or picked in a stored answer of one. */
  skills: ReadonlySet<PcSkill>;
  tools: readonly string[];
  choices: readonly { skills?: readonly PcSkill[]; tools?: readonly string[]; count: number }[];
}

export const NO_OTHER_GRANTS: PcOtherGrants = { skills: new Set(), tools: [], choices: [] };

/** The catalog options `pcOtherGrants` reads: every held class, subclass, species and catalog feature but the background. */
export function pcOtherGrantIds(build: PcBuild): number[] {
  const ids = [
    ...build.classes.flatMap(entry => [entry.origin.catalogId, entry.subclass?.catalogId]), build.species?.catalogId,
    ...build.features.flatMap(feature => isPcOriginText(build, feature) ? [] : [feature.source.catalogId]),
  ];
  return [...new Set(ids.filter((id): id is number => id !== undefined && id !== build.background?.catalogId))];
}

/** What the build's other held sources give in skills and tools, from their options (`pcOtherGrantIds`); one not read gives nothing. */
export function pcOtherGrants(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcOtherGrants {
  const skills = new Set<PcSkill>();
  const tools: string[] = [];
  const choices: PcOtherGrants["choices"][number][] = [];
  const characterLevel = build.classes.reduce((sum, entry) => sum + entry.level, 0);
  const fixed = (list: readonly PcCatalogProficiency[] | undefined) => list?.forEach(({ kind, value, label }) => {
    const skill = kind === "skill" ? skillOf(value) : undefined;
    if (skill) skills.add(skill);
    else if (kind === "tool") tools.push(label);
  });
  /** What the picks of a stored answer gave. */
  const picked = (option: PcCatalogOptionDetail, answer: PcFeatureChoice) => {
    const choice = option.choices.find(entry => entry.key === answer.key);
    // An upgrade pick at Expertise gives no proficiency (`pcUpgradeAnswers`).
    if (answer.rank === "expertise" && choice?.kind === "skill" && choice.upgrade) return;
    for (const pick of answer.selections) {
      const value = choice?.kind === "proficiency" ? choice.values.find(entry => entry.value === pick.key) ?? { value: pick.key } : undefined;
      const category = choice?.kind === "skill" ? "skill" : choice && value ? valueCategory(choice, value) : undefined;
      const skill = category === "skill" ? skillOf(pick.key) ?? skillOf(pick.label) : undefined;
      if (skill) skills.add(skill);
      else if (category === "tool") tools.push(pick.label);
    }
  };
  const asked = (option: PcCatalogOptionDetail, origin: PcBuildOrigin, classId?: PcClassId) => {
    origin.choices?.forEach(answer => picked(option, answer));
    for (const choice of pcAcquireChoices(option, { build, classId, characterLevel })) {
      // A substitute is seldom asked, so its list says nothing about what was given. Its stored answer was.
      if (isPcSubstituteChoice(choice) || (choice.kind !== "skill" && choice.kind !== "proficiency")) continue;
      const taken = origin.choices?.find(answer => answer.key === choice.key)?.selections ?? [];
      const count = choice.count - taken.length;
      if (count <= 0) continue;
      const open = (value: { value: string }) => !taken.some(pick => pick.key === value.value);
      if (choice.kind === "skill") {
        const values = choice.values.length > 0 ? choice.values.filter(open).flatMap(value => skillOf(value.value) ?? skillOf(value.label) ?? [])
          : (Object.keys(PC_SKILL_ABILITIES) as PcSkill[]).filter(skill => open({ value: skill }));
        choices.push({ skills: values, count });
      } else {
        // A mixed pick (Skilled) can keep a skill or a tool; each value counts in its own destination.
        const values = choice.values.filter(open);
        const offered = values.flatMap(value => valueCategory(choice, value) === "skill" ? skillOf(value.value) ?? [] : []);
        const instruments = values.flatMap(value => valueCategory(choice, value) === "tool" ? [value.label] : []);
        if (offered.length > 0 || instruments.length > 0) {
          choices.push({ ...(offered.length ? { skills: offered } : {}), ...(instruments.length ? { tools: instruments } : {}), count });
        }
      }
    }
  };
  for (const entry of build.classes) {
    const own = entry.origin.catalogId === undefined ? undefined : options.get(entry.origin.catalogId);
    if (own) {
      fixed(isStartingClass(own, build, entry) ? own.metadata.startingProficiencies : own.metadata.multiclassProficiencies);
      fixed(own.metadata.proficiencies);
      asked(own, entry.origin, entry.id);
    }
    const subclass = entry.subclass?.catalogId === undefined ? undefined : options.get(entry.subclass.catalogId);
    if (entry.subclass && subclass) {
      fixed(subclass.metadata.proficiencies);
      asked(subclass, entry.subclass, entry.id);
    }
  }
  const species = build.species?.catalogId === undefined ? undefined : options.get(build.species.catalogId);
  if (build.species && species) {
    fixed(species.metadata.proficiencies);
    asked(species, build.species);
  }
  for (const feature of build.features) {
    if (isPcOriginText(build, feature)) continue;
    const option = feature.source.catalogId === undefined || feature.source.catalogId === build.background?.catalogId ? undefined : options.get(feature.source.catalogId);
    if (!option) continue;
    fixed(option.metadata.proficiencies);
    feature.choices.forEach(answer => picked(option, answer));
  }
  return { skills, tools, choices };
}

const holdsSkill = (build: PcBuild, skill: PcSkill) => ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? "");
const holdsTool = (build: PcBuild, tool: string) => build.training.tools.some(known => same(known, tool));

/** Whether another held source still gives a skill or tool, so taking it away would take theirs. */
function givenElsewhere(build: PcBuild, others: PcOtherGrants, what: { skill: PcSkill } | { tool: string }): boolean {
  if ("skill" in what) {
    return others.skills.has(what.skill) || others.choices.some(choice => choice.skills?.includes(what.skill)
      && choice.skills.filter(skill => skill !== what.skill && holdsSkill(build, skill)).length < choice.count);
  }
  return others.tools.some(tool => same(tool, what.tool)) || others.choices.some(choice => choice.tools?.some(tool => same(tool, what.tool))
    && choice.tools.filter(tool => !same(tool, what.tool) && holdsTool(build, tool)).length < choice.count);
}

const withSkill = (build: PcBuild, skill: PcSkill, held: boolean, others: PcOtherGrants = NO_OTHER_GRANTS): PcBuild => {
  const rank = build.skills[skill]?.rank;
  if (held ? rank === "proficient" || rank === "expertise" : rank !== "proficient") return build;
  if (!held && givenElsewhere(build, others, { skill })) return build;
  return { ...build, skills: { ...build.skills, [skill]: { ...build.skills[skill], rank: held ? "proficient" : "none" } } };
};
const withoutTool = (build: PcBuild, tool: string, others: PcOtherGrants): PcBuild => {
  const at = build.training.tools.findIndex(known => same(known, tool));
  if (at < 0 || givenElsewhere(build, others, { tool })) return build;
  return { ...build, training: { ...build.training, tools: build.training.tools.filter((_, index) => index !== at) } };
};
const withTool = (build: PcBuild, tool: string): PcBuild =>
  build.training.tools.some(known => same(known, tool)) ? build : { ...build, training: { ...build.training, tools: [...build.training.tools, tool] } };

/**
 * A background's custom parts, applied once as the difference from the stored build (design: one rule for
 * the save and its preview). Run by the server on every build save and by the client over its preview, both
 * with the build as sent: the scores sent (or held) are those before this save's custom change.
 *
 * - The same background as stored: what its custom parts were comes off and what they are goes on, so a
 *   part saved again adds nothing, one reset takes it off once, and one changed moves it.
 * - A part turned on replaces the standard part it held, given the background's `option`: the increases its
 *   marks stand for (marks dropped), its fixed skills and tools, its granted feat.
 * - `options`: the details of the options held (`pcHeirOptionIds`), for a feat that goes here and that another owner gives too.
 * - A new background (none stored, or another one): its custom parts go on. What a replaced background
 *   added, custom parts included, is taken away by the caller that replaces it (`resolveChangePlan`,
 *   `withoutPcBackgroundCustom`), as its standard parts are.
 */
export function applyPcBackgroundCustom(
  stored: PcBuild | null, build: PcBuild, entity: PcAcquireEntity, option?: PcCatalogOptionDetail, others: PcOtherGrants = NO_OTHER_GRANTS,
  options: ReadonlyMap<number, PcCatalogOptionDetail> = new Map(),
): { build: PcBuild; entity: PcAcquireEntity } {
  const now = build.background;
  const again = sameBackground(stored?.background, now);
  const was: PcOriginCustom = again ? stored?.background?.custom ?? {} : {};
  const next: PcOriginCustom = now?.custom ?? {};
  let result = build;
  const delta = new Map<PcAbility, number>();
  const bump = (ability: PcAbility, amount: number) => delta.set(ability, (delta.get(ability) ?? 0) + amount);
  const standard = again && option?.id === now?.catalogId ? option : undefined;

  if (!pcSamePlacements(was.abilities, next.abilities)) {
    was.abilities?.forEach(({ ability, amount }) => bump(ability, -amount));
    next.abilities?.forEach(({ ability, amount }) => bump(ability, amount));
  }
  if (now && standard && next.abilities && !was.abilities) {
    // By the stored answer's weights: one an update kept in part fits no distribution of the choice.
    const gone = pcAppliedIncreases(now, stored?.background?.choices ?? [], standard);
    gone.forEach(({ ability, amount }) => bump(ability, -amount));
    const marks = (now.applied ?? []).filter(mark => !gone.some(entry => entry.mark === mark || isPcCappedMarkOf(mark, entry.mark)));
    const background: PcBuildOrigin = { ...now, applied: marks };
    if (marks.length === 0) delete background.applied;
    result = { ...result, background };
  }

  // A skill or tool another held source still gives stays (`others`). A part saved again adds only what it did not
  // have before, so a skill or tool the player took away in Details stays away (p4e-R4).
  // Only the selected alternative of a group gave anything (14b-R5), and only what the background owns: a fixed grant or
  // pick it found held or declined (`prior.`), or one an edit added since, stays the character's own.
  const held = standard && now ? inSelected(pcSelectedBranches(standard, [], now.choices ?? [])) : () => true;
  const ownedLine = (key: string, kind: PcAcquireLine["kind"], apply: PcAcquireLine["apply"]) =>
    standard !== undefined && now !== undefined && pcLineOwnership(now, standard, { key, kind, label: "", apply }) === "owned";
  const ownedTool = (key: string, value: string) => ownedLine(key, "training", { kind: "training", list: "tools", value });
  if (standard && next.skills && !was.skills) {
    for (const entry of (standard.metadata.proficiencies ?? []).filter(held)) {
      const skill = skillOf(entry.value);
      if (entry.kind === "skill" && skill && ownedLine(fixedLineKey(standard, entry), "skill", { kind: "skill", skill })) result = withSkill(result, skill, false, others);
    }
    // As with the tools below, only the picks a stored answer names go.
    for (const choice of standard.choices.filter(entry => pcReplacedByCustom(entry, { skills: [] }) && held(entry))) {
      for (const pick of now?.choices?.find(entry => entry.key === choice.key)?.selections ?? []) {
        const skill = skillOf(pick.key);
        if (skill && ownedLine(`${standard.id}:skill:choice.${choice.key}.${pick.key}`, "skill", { kind: "skill", skill })) result = withSkill(result, skill, false, others);
      }
    }
  }
  for (const skill of was.skills ?? []) if (!next.skills?.includes(skill)) result = withSkill(result, skill, false, others);
  for (const skill of next.skills ?? []) if (!was.skills?.includes(skill)) result = withSkill(result, skill, true);

  if (standard && next.tools && !was.tools) {
    for (const entry of (standard.metadata.proficiencies ?? []).filter(held)) if (entry.kind === "tool" && ownedTool(fixedLineKey(standard, entry), entry.label)) result = withoutTool(result, entry.label, others);
    const choices = standard.choices.filter(choice => isPcToolChoice(choice) && held(choice));
    for (const choice of choices) {
      if (choice.kind !== "proficiency") continue;
      // Only the picks its stored answer names go, none another source needs; an unanswered choice gave nothing (14b-R5).
      for (const pick of now?.choices?.find(entry => entry.key === choice.key)?.selections ?? []) {
        const value = choice.values.find(entry => entry.value === pick.key);
        if (value && ownedTool(`${standard.id}:training:choice.${choice.key}.${pick.key}`, value.label)) result = withoutTool(result, value.label, others);
      }
    }
    const keys = new Set(choices.map(choice => choice.key));
    const background = result.background;
    if (background?.applied?.some(mark => markOf(mark, keys))) {
      const marks = background.applied.filter(mark => !markOf(mark, keys));
      const kept: PcBuildOrigin = { ...background, applied: marks };
      if (marks.length === 0) delete kept.applied;
      result = { ...result, background: kept };
    }
  }
  for (const tool of was.tools ?? []) if (!next.tools?.some(entry => same(entry, tool))) result = withoutTool(result, tool, others);
  for (const tool of next.tools ?? []) if (!was.tools?.some(entry => same(entry, tool))) result = withTool(result, tool);

  if (standard && next.feat !== undefined && was.feat === undefined) {
    // A package's feat is a pick of its choice (14b-R6): only the copy the background took for it goes, never another copy.
    const picked = new Set(standard.choices.flatMap(choice => choice.branch !== undefined && "options" in choice ? choice.options.map(target => target.id) : []));
    const granted = standard.references.filter(reference => GIVEN.has(reference.relation) && reference.option.kind === "feat" && !picked.has(reference.option.id))
      .map(reference => reference.option);
    for (const target of granted) {
      const copy = result.features.find(feature => feature.source.catalogId === target.id && feature.id !== next.feat && feature.classId === undefined && !feature.from
        && pcCopyOwner(feature) !== "species");
      if (!copy) continue;
      // Another owner's answer names the same feat, which is held once: the copy is that one's now.
      const heir = pcFeatHeir(result, copy, target, ref => ref === "background", options);
      result = heir ? { ...result, features: replaceWhere(result.features, entry => entry.id === copy.id, entry => pcHandedOver(entry, heir)) } : withoutFeature(result, copy.id, options);
    }
    for (const feature of result.features.filter(entry => entry.from?.ref === "background" && entry.id !== next.feat)) {
      const choice = standard.choices.find(entry => entry.key === feature.from!.choice);
      // A pick whose choice the campaign now hides is still the package's feat.
      const replaced = choice ? choice.branch !== undefined && pcReplacedByCustom(choice, next) : Boolean(standard.metadata.groups?.length) && feature.category === "feat";
      if (!replaced) continue;
      // One whose text the player changed stays as theirs, as a removal keeps it (design §1).
      const heir = pcFeatHeir(result, feature, pcFeatTarget(options, feature), ref => ref === "background", options);
      if (heir) result = { ...result, features: replaceWhere(result.features, entry => entry.id === feature.id, entry => pcHandedOver(entry, heir)) };
      else result = feature.sourceParagraphs ? { ...result, features: replaceWhere(result.features, entry => entry.id === feature.id, entry => {
        const kept = { ...entry };
        delete kept.from;
        return kept;
      }) } : withoutFeature(result, feature.id, options);
    }
  }
  const old = was.feat === undefined || was.feat === next.feat ? undefined : result.features.find(feature => feature.id === was.feat);
  // One another owner took over is that one's.
  if (old && pcCopyOwner(old) === undefined) {
    const heir = pcFeatHeir(result, old, pcFeatTarget(options, old), () => false, options, "background");
    result = heir ? { ...result, features: replaceWhere(result.features, entry => entry.id === old.id, entry => pcHandedOver(entry, heir)) } : withoutFeature(result, old.id, options);
  }
  if (next.feat !== undefined && next.feat !== was.feat) result = pcWithSharedAnotherFeat(result, next.feat, options);

  if (delta.size === 0) return { build: result, entity };
  const abilityScores = { ...entity.abilityScores };
  delta.forEach((amount, ability) => { abilityScores[ability] = clampScore(abilityScores[ability] + amount); });
  return { build: result, entity: { ...entity, abilityScores } };
}

/**
 * The build and scores without the background's custom parts: what replacing the background (or linking a
 * typed one to the Compendium) takes away besides its standard parts. The background itself stays.
 */
export function withoutPcBackgroundCustom(
  build: PcBuild, entity: PcAcquireEntity, others: PcOtherGrants = NO_OTHER_GRANTS,
): { build: PcBuild; entity: PcAcquireEntity } {
  const background = build.background;
  if (!background?.custom) return { build, entity };
  const kept: PcBuildOrigin = { ...background };
  delete kept.custom;
  return applyPcBackgroundCustom(build, { ...build, background: kept }, entity, undefined, others);
}

/** Whether a save could take a skill or tool away for the background's custom parts: only then are the other sources read. */
export function pcBackgroundCustomTakes(stored: PcBuild | null, build: PcBuild): boolean {
  const was = sameBackground(stored?.background, build.background) ? stored?.background?.custom ?? {} : {};
  const next = build.background?.custom ?? {};
  return (next.skills !== undefined && was.skills === undefined) || (next.tools !== undefined && was.tools === undefined)
    || (was.skills ?? []).some(skill => !next.skills?.includes(skill)) || (was.tools ?? []).some(tool => !next.tools?.some(entry => same(entry, tool)));
}
