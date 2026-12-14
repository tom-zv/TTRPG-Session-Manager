import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { ValidationError } from "src/api/HttpErrors.js";
import type {
  PcAcquireEntity, PcAcquireRequest, PcBuild, PcBuildOrigin, PcClass, PcFeatureChoice,
  PcFeatureChoiceSelection, PcFeature, PcFieldIssue, PcOrigin, PcOriginRef, PcPoolDefinition, PcSpell, PcSpellSource,
} from "shared/DTO/pcSheets/types.js";
import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_LIMITS, pcCustomIncreaseIssue } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { buildSpellLookup, resolveSpell } from "shared/domain/dnd5e/spell.js";
import {
  applyAcquireLines, applyPcBackgroundCustom, isPcBuildOriginRef, isPcOriginKind, isPcOwnershipMark, NO_OTHER_GRANTS, PC_GRANT_MARK, PC_PRIOR_MARK,
  pcAcquireOwner, pcBackgroundCustomTakes, pcCustomPartIssue, pcTrainingMark,
  pcOriginAt, pcOtherGrantIds, pcOtherGrants, pcProgressionGrantIds, pcCatalogOrigin as originOf, pcCatalogParagraphs as sectionParagraphs, pcWithOriginAnswers, pcWithoutLostPicks, resolveAcquirePlan,
  type PcAcquireContext, type PcOtherGrants,
} from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { pcTypedFallback } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { findAssignablePcOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { fetchSpellById, fetchSpellRefIndex, type SpellWithTags } from "src/api/compendium/spells/spellModel.js";
import { samePcJson } from "./pcSheetModel.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { linkScope, redactSelection, typedOrigin, type LinkScope } from "./pcSheetView.js";

// ─── Catalog references ───────────────────────────────────────────────────────

const buildIssue = (path: string, message: string) => new ValidationError("Invalid character build.", [{ path, message }]);

const LINKED_CHOICES: readonly PcCatalogChoice["kind"][] = ["lineage", "variant", "catalog", "feat", "optionalFeature"];
const linked = (selection: PcFeatureChoiceSelection) => selection.catalogId !== undefined || selection.spellId !== undefined;
const sameOriginText = (a: PcOrigin, b: PcOrigin) => a.name === b.name && a.book === b.book && a.page === b.page;

/** A compendium spell against a catalog spell filter (levels, classes, sources, damage types). */
function spellFits(filter: Extract<PcCatalogChoice, { kind: "spell" }>["filter"], found: SpellWithTags): boolean {
  const lower = (value: string) => value.split("|")[0].trim().toLowerCase();
  const tagged = (type: string) => new Set(found.tags.filter(tag => tag.tag_type === type).map(tag => lower(tag.tag)));
  const { spell } = found;
  if (filter.levels?.length && !filter.levels.includes(spell.level)) return false;
  if (filter.classes?.length && !filter.classes.some(name => tagged("class").has(lower(name)))) return false;
  if (filter.sources?.length && !filter.sources.some(source => lower(source) === lower(spell.source))) return false;
  if (filter.damageTypes?.length && !filter.damageTypes.some(type => tagged("damage").has(lower(type)))) return false;
  return true;
}

const textParagraphs = (value: string): string[] => value.split(/\n\s*\n/).map(text => text.trim()).filter(text => text.length > 0);

/** A compendium spell as a character acquires it, with its text. */
function acquiredSpell({ spell }: SpellWithTags): Omit<PcSpell, "id" | "availability"> {
  const components = [spell.comp_v ? "V" : "", spell.comp_s ? "S" : "", spell.comp_m ? (spell.material ? `M (${spell.material})` : "M") : ""];
  const cost = [spell.material_cost_cp ? `worth ${spell.material_cost_cp / 100} GP` : "", spell.material_consumed ? "consumed" : ""];
  const clip = (parts: string[]) => parts.filter(Boolean).join(", ").slice(0, PC_LIMITS.label);
  const materialCost = clip(cost);
  return {
    name: spell.name, source: spell.source, spellId: spell.id, level: spell.level, ...(spell.ritual ? { ritual: true } : {}),
    details: {
      castingTime: spell.casting_time, range: spell.range_text, duration: spell.duration, components: clip(components),
      ...(spell.concentration ? { concentration: true } : {}), ...(materialCost ? { materialCost } : {}),
      paragraphs: textParagraphs(spell.description), ...(spell.higher_levels ? { higherLevels: textParagraphs(spell.higher_levels) } : {}),
    },
  };
}

/** Linked picks get server-owned keys (`pick-<n>`), so a redacted pick never shows its target's ID. */
function withPickKeys(selections: PcFeatureChoiceSelection[]): PcFeatureChoiceSelection[] {
  const used = new Set(selections.map(selection => selection.key).filter(key => key !== ""));
  let next = 0;
  return selections.map(selection => {
    if (selection.key !== "") return selection;
    do next += 1; while (used.has(`pick-${next}`));
    used.add(`pick-${next}`);
    return { ...selection, key: `pick-${next}` };
  });
}

function withoutSourceText(feature: PcFeature): PcFeature {
  const next = { ...feature };
  delete next.sourceParagraphs;
  return next;
}

/**
 * A held catalog feature's text. The acquired text is server-owned: a save that marks its text as custom
 * (`sourceParagraphs`) keeps the acquired text beside it, and any other save gets the acquired text.
 */
function withFeatureText(feature: PcFeature, previous: PcFeature): PcFeature {
  const acquired = previous.sourceParagraphs ?? previous.paragraphs;
  return feature.sourceParagraphs && !samePcJson(feature.paragraphs, acquired)
    ? { ...feature, sourceParagraphs: acquired }
    : { ...withoutSourceText(feature), paragraphs: acquired };
}

/**
 * A catalog class or subclass keeps the rules the server copied from its option, whatever the request
 * says; a newly linked one gets them through its acquire plan. A custom one keeps its typed rules.
 */
function withOwnedRules(entry: PcClass, previous: PcClass | undefined): PcClass {
  const block = (key: "spellcasting" | "subclassSpellcasting", origin: PcOrigin | undefined, before: PcOrigin | undefined) => {
    if (!origin) return undefined;
    if (origin.catalogId === undefined) return entry.rules?.[key];
    return before?.catalogId === origin.catalogId ? previous?.rules?.[key] : undefined;
  };
  const spellcasting = block("spellcasting", entry.origin, previous?.origin);
  const subclassSpellcasting = block("subclassSpellcasting", entry.subclass, previous?.subclass);
  const ruled = entry.origin.catalogId === undefined ? entry.rules !== undefined
    : previous?.origin.catalogId === entry.origin.catalogId && previous.rules !== undefined;
  const next = { ...entry };
  delete next.rules;
  return ruled || subclassSpellcasting
    ? { ...next, rules: { ...(spellcasting ? { spellcasting } : {}), ...(subclassSpellcasting ? { subclassSpellcasting } : {}) } }
    : next;
}

/** Records a newly linked species' or lineage's walking speed when the character already has it. */
function withEqualWalkMark<T extends PcOrigin>(origin: T, detail: PcCatalogOptionDetail, entity: PcAcquireEntity | undefined): T {
  const walk = detail.metadata.speeds?.walk;
  if (walk === undefined || entity?.speeds.walk !== walk) return origin;
  const mark = `speed.walk.${walk}`;
  const kept = (origin.applied ?? []).filter(entry => !entry.startsWith("speed.walk."));
  return { ...origin, applied: [...kept, mark] };
}

/** A catalog pool's scaling comes from its option. A request can drop it, which makes the pool manual. */
function withOwnedScaling(pool: PcPoolDefinition, previous: PcPoolDefinition | undefined): PcPoolDefinition {
  const next = { ...pool };
  delete next.resourceKey;
  if (pool.source.catalogId === undefined) return next;
  delete next.scaling;
  const held = previous?.source.catalogId === pool.source.catalogId ? previous : undefined;
  return {
    ...next, ...(held?.resourceKey !== undefined ? { resourceKey: held.resourceKey } : {}),
    ...(pool.scaling && held?.scaling ? { scaling: held.scaling } : {}),
  };
}

/**
 * Resolves new or changed catalog references in the requested campaign with player visibility
 * (also for GMs), saving the approved catalog text. An unchanged reference, choice or selection
 * keeps the snapshot stored with the character, so catalog edits and reimports never rewrite
 * acquired choices or text. A redacted stored link sent back unchanged keeps its stored link. An
 * unassignable option or spell (hidden, out of campaign, wrong kind, filtered out or missing) is a
 * 400 on its path.
 */
export class BuildResolver {
  private readonly cache = new Map<number, Promise<PcCatalogOptionDetail | null>>();
  private scope: LinkScope = { options: new Map(), spells: new Set() };
  /** The stored build of the save being resolved (`build`): which acquisitions are new. Undefined outside a build save. */
  private stored: PcBuild | null | undefined;

  constructor(private readonly connection: PoolConnection, private readonly viewer: PcSheetViewer) {}

  option(optionId: number): Promise<PcCatalogOptionDetail | null> {
    let found = this.cache.get(optionId);
    if (!found) {
      found = findAssignablePcOption({ campaignId: this.viewer.campaignId, optionId }, this.connection);
      this.cache.set(optionId, found);
    }
    return found;
  }

  async require(optionId: number, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcCatalogOptionDetail> {
    const detail = await this.option(optionId);
    if (!detail || (kinds && !kinds.includes(detail.kind))) throw buildIssue(path, "The option is not available.");
    return detail;
  }

  /** The stored origin when the request repeats its redacted form (same text, link out of scope). */
  private restore(origin: PcOrigin, previous: PcOrigin | undefined): PcOrigin {
    return origin.catalogId === undefined && previous?.catalogId !== undefined && !this.scope.options.has(previous.catalogId)
      && sameOriginText(origin, previous) ? previous : origin;
  }

  /**
   * A stored linked selection, only where the request repeats exactly the redacted form this viewer
   * reads (same key, label, paragraphs and weight; the out-of-scope link removed). Any other
   * selection is a new or changed pick and is validated as one: a changed label without a link is
   * refused, never replaced by the stored pick.
   */
  private restoreChoices(choices: PcFeatureChoice[], previous: PcFeatureChoice[] | undefined): PcFeatureChoice[] {
    return choices.map(choice => {
      const stored = previous?.find(entry => entry.key === choice.key);
      if (!stored) return choice;
      return {
        ...choice,
        selections: choice.selections.map(selection => linked(selection)
          ? selection
          : stored.selections.find(entry => entry.key === selection.key && linked(entry)
            && samePcJson(redactSelection(entry, this.scope), selection)) ?? selection),
      };
    });
  }

  async origin(origin: PcOrigin, previous: PcOrigin | undefined, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcOrigin> {
    const requested = this.restore(origin, previous);
    // A background's custom parts are the player's, as sent (`validatePcBuild` checks them, `backgroundCustom` applies them).
    const custom = (resolved: PcOrigin): PcOrigin => {
      const next = { ...resolved };
      delete next.custom;
      return origin.custom ? { ...next, custom: origin.custom } : next;
    };
    if (requested.catalogId === undefined) return custom(typedOrigin(requested));
    // The marks the request carries (a typed answer of the origin's own `manual` choice, besides the
    // increases already applied) are kept; the rest of the origin is the stored or the option's. Training ownership
    // marks are server-owned (02): a request can drop a stored `prior.` mark (a change plan that hands the training to
    // the answer that stays) but adds none, and every stored `grant.` mark stays.
    const stored = previous?.catalogId !== undefined && previous.catalogId === requested.catalogId ? previous.applied ?? [] : [];
    const kept = (resolved: PcOrigin): PcOrigin => {
      if (requested.applied === undefined) return custom(resolved);
      const applied = [...new Set([
        ...requested.applied.filter(mark => !isPcOwnershipMark(mark) || (mark.startsWith(PC_PRIOR_MARK) && stored.includes(mark))),
        ...stored.filter(mark => mark.startsWith(PC_GRANT_MARK)),
      ])];
      return custom({ ...resolved, applied });
    };
    if (previous?.catalogId === requested.catalogId) return kept(previous);
    const linked = originOf(await this.require(requested.catalogId, `${path}.catalogId`, kinds));
    return kept(linked);
  }

  /**
   * A class, subclass, species or background, which stores the answers to its choices (10-r7). They are server-owned: a
   * held link keeps the stored ones whatever the request says, and a newly linked one starts with none.
   */
  async buildOrigin(origin: PcBuildOrigin, previous: PcBuildOrigin | undefined, path: string, kinds: readonly PcCatalogKind[]): Promise<PcBuildOrigin> {
    const resolved = await this.origin(origin, previous, path, kinds);
    const { catalogId } = resolved;
    if (catalogId === undefined) return typedOrigin(resolved);
    const held = previous?.catalogId === catalogId ? previous : undefined;
    return { ...resolved, catalogId, choices: held?.catalogId !== undefined ? held.choices : [] };
  }

  /**
   * The background's custom parts, applied once against the stored build (`applyPcBackgroundCustom`): before
   * the save's acquire lines, as the client's preview applies them. Their rule (+2/+1 or +1/+1/+1 on different
   * abilities, a feat of the build) is refused on its path.
   */
  async backgroundCustom(stored: PcBuild | null, state: { build: PcBuild; entity: PcAcquireEntity }): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const background = state.build.background;
    const custom = background?.custom;
    if (!custom && !stored?.background?.custom) return state;
    const wrong = custom?.abilities && pcCustomIncreaseIssue(custom.abilities);
    if (wrong) throw buildIssue("build.background.custom.abilities", wrong);
    if (custom?.feat !== undefined && !state.build.features.some(feature => feature.id === custom.feat && feature.category === "feat")) {
      throw buildIssue("build.background.custom.feat", "Change this feat at Origin: Background › Customize.");
    }
    const option = background?.catalogId !== undefined && custom ? await this.option(background.catalogId) : null;
    const short = option && custom && pcCustomPartIssue(custom, stored?.background?.catalogId === option.id ? stored.background.custom : undefined, option);
    if (short) throw buildIssue(`build.background.custom.${short.part}`, short.message);
    // A skill or tool the build's other sources still give stays when a part goes (p4e-R3): they are read only then.
    const others = pcBackgroundCustomTakes(stored, state.build) ? await this.otherGrants(state.build) : NO_OTHER_GRANTS;
    return applyPcBackgroundCustom(stored, state.build, state.entity, option ?? undefined, others);
  }

  /** What the build's held sources other than its background give in skills and tools (`pcOtherGrants`). */
  private async otherGrants(build: PcBuild): Promise<PcOtherGrants> {
    const ids = pcOtherGrantIds(build);
    const read = await Promise.all(ids.map(async id => [id, await this.option(id)] as const));
    return pcOtherGrants(build, new Map(read.flatMap(([id, option]) => option ? [[id, option] as const] : [])));
  }

  /**
   * One new or changed answer against the option's current choice definition. `owner`: the option the choice is
   * on, whose outright grants its progression picks cannot take again (`pcProgressionGrantIds`).
   */
  private async choice(
    definition: PcCatalogChoice, choice: PcFeatureChoice, stored: PcFeatureChoice | undefined, at: string, owner: PcCatalogOptionDetail,
  ): Promise<PcFeatureChoice> {
    const issue = (path: string, message: string) => buildIssue(`${at}.${path}`, message);
    // A selection the character already holds keeps its acquired snapshot.
    const kept = (selection: PcFeatureChoiceSelection) => stored?.selections.find(entry => samePcJson(entry, selection));
    if (definition.kind !== "weightedAbility" && choice.distribution !== undefined) {
      throw issue("distribution", "Only a weighted ability choice takes a distribution.");
    }
    const count = definition.kind === "manual" ? PC_LIMITS.entries
      : definition.kind === "weightedAbility" ? choice.distribution?.length ?? 0 : definition.count;
    if (definition.kind === "weightedAbility" ? choice.selections.length !== count : choice.selections.length > count) {
      throw issue("selections", definition.kind === "weightedAbility" ? `Choose ${count} different abilities.` : `Choose at most ${count}.`);
    }

    switch (definition.kind) {
      case "ability":
      case "skill":
      case "expertise":
      case "proficiency":
      case "weightedAbility": {
        const weights = definition.kind === "weightedAbility" ? choice.distribution : undefined;
        if (weights && definition.kind === "weightedAbility" && !definition.distributions.some(entry => samePcJson(entry, weights))) {
          throw issue("distribution", "Not one of this choice's distributions.");
        }
        const selections = choice.selections.map((selection, s): PcFeatureChoiceSelection => {
          const value = definition.values.find(entry => entry.value === selection.key);
          if (!value || linked(selection)) throw issue(`selections.${s}.key`, "Not one of this choice's values.");
          const weight = weights?.[s];
          if (selection.weight !== weight) {
            throw issue(`selections.${s}.weight`, weight === undefined ? "Only a weighted ability choice takes weights." : `Expected the weight ${weight}.`);
          }
          return kept(selection) ?? { key: value.value, label: value.label, ...(weight !== undefined ? { weight } : {}) };
        });
        return {
          key: choice.key, ...(weights ? { distribution: [...weights] } : {}), ...(definition.kind === "expertise" ? { rank: "expertise" as const } : {}), selections,
        };
      }
      case "spell": {
        const selections: PcFeatureChoiceSelection[] = [];
        for (const [s, selection] of choice.selections.entries()) {
          const held = kept(selection);
          if (held) {
            selections.push(held);
            continue;
          }
          const found = selection.spellId === undefined || selection.catalogId !== undefined || selection.weight !== undefined ? null
            : await fetchSpellById(this.connection, selection.spellId, { isGm: false, campaignId: this.viewer.campaignId });
          if (!found || !spellFits(definition.filter, found)) throw issue(`selections.${s}.spellId`, "The spell is not available.");
          selections.push({ key: "", label: found.spell.name, paragraphs: textParagraphs(found.spell.description), spellId: found.spell.id });
        }
        if (new Set(selections.map(selection => selection.spellId)).size !== selections.length) throw issue("selections", "A selection is repeated.");
        return { key: choice.key, selections: withPickKeys(selections) };
      }
      case "manual": {
        const at = choice.selections.findIndex(selection => linked(selection) || selection.weight !== undefined);
        if (at >= 0) throw issue(`selections.${at}`, "A manual choice takes text only.");
        // A typed fallback is training in its destination: as many answers as it grants, each a real value there.
        const { training } = definition;
        if (training) {
          if (choice.selections.length > training.count) throw issue("selections", `Choose at most ${training.count}.`);
          const wrong = choice.selections.findIndex(selection => !pcTypedFallback(training.kind, selection.label || selection.key, PC_LIMITS.label));
          if (wrong >= 0) {
            throw issue(`selections.${wrong}.label`, training.kind === "skill" ? "Type a skill's name." : training.kind === "save" ? "Type an ability's name." : `Type the ${training.kind}'s name.`);
          }
        }
        return { key: choice.key, selections: choice.selections };
      }
      default: {
        if (!LINKED_CHOICES.includes(definition.kind)) throw issue("key", "Unsupported choice.");
        const granted = pcProgressionGrantIds(owner, definition);
        const selections: PcFeatureChoiceSelection[] = [];
        for (const [s, selection] of choice.selections.entries()) {
          const held = kept(selection);
          if (held) {
            selections.push(held);
            continue;
          }
          const picked = selection.catalogId === undefined || selection.spellId !== undefined || selection.weight !== undefined ? null
            : await this.option(selection.catalogId);
          const fits = picked !== null && ("options" in definition
            ? definition.options.some(option => option.id === picked.id)
            : picked.kind === definition.kind
              && (definition.filter.families.length === 0 || (picked.families ?? []).some(family => definition.filter.families.includes(family)))
              && (!definition.filter.sources?.length || definition.filter.sources.includes(picked.source)));
          if (!picked || !fits) throw issue(`selections.${s}.catalogId`, "The option is not available.");
          if (granted.has(picked.id)) throw issue(`selections.${s}.catalogId`, `${owner.name} grants ${picked.name} already: choose another.`);
          selections.push({ key: "", label: picked.name, paragraphs: sectionParagraphs(picked), catalogId: picked.id });
        }
        if (new Set(selections.map(selection => selection.catalogId)).size !== selections.length) throw issue("selections", "A selection is repeated.");
        return { key: choice.key, selections: withPickKeys(selections) };
      }
    }
  }

  private async choices(
    detail: PcCatalogOptionDetail, choices: PcFeatureChoice[], stored: PcFeatureChoice[], path: string,
  ): Promise<PcFeatureChoice[]> {
    const resolved: PcFeatureChoice[] = [];
    for (const [index, choice] of choices.entries()) {
      const at = `${path}.${index}`;
      if (resolved.some(entry => entry.key === choice.key)) throw buildIssue(`${at}.key`, "Unknown or repeated choice.");
      const previous = stored.find(entry => entry.key === choice.key);
      // An unchanged answer stays as acquired, even if a reimport changed or removed its definition.
      if (previous && samePcJson(previous, choice)) {
        resolved.push(previous);
        continue;
      }
      const definition = detail.choices.find(entry => entry.key === choice.key);
      if (!definition) throw buildIssue(`${at}.key`, "Unknown or repeated choice.");
      const keys = choice.selections.map(selection => selection.key);
      if (new Set(keys).size !== keys.length) throw buildIssue(`${at}.selections`, "A selection is repeated.");
      resolved.push(await this.choice(definition, choice, previous, at, detail));
    }
    return resolved;
  }

  /** A feature with the choice it was acquired for, which is server-owned: the stored one, never the request's. */
  async feature(feature: PcFeature, previous: PcFeature | undefined, path: string, entity?: PcAcquireEntity): Promise<PcFeature> {
    const resolved = await this.featureLinks(feature, previous, path, entity);
    const next = { ...resolved };
    delete next.from;
    return previous?.from ? { ...next, from: previous.from } : next;
  }

  private async featureLinks(feature: PcFeature, previous: PcFeature | undefined, path: string, entity?: PcAcquireEntity): Promise<PcFeature> {
    const source = this.restore(feature.source, previous?.source);
    const choices = this.restoreChoices(feature.choices, previous?.choices);
    const catalogId = source.catalogId;
    if (catalogId === undefined) {
      const at = choices.findIndex(choice => choice.distribution !== undefined
        || choice.selections.some(selection => linked(selection) || selection.weight !== undefined));
      if (at >= 0) throw buildIssue(`${path}.choices.${at}`, "Only a catalog feature's choices link or weigh selections.");
      return { ...feature, source: typedOrigin(source), choices };
    }
    const sameSource = previous?.source.catalogId === catalogId;
    if (sameSource && samePcJson(previous.choices, choices)) {
      return { ...withFeatureText(feature, previous), source: previous.source, choices: previous.choices };
    }
    // A new reference, or new choices on an existing one, needs the option to be assignable now.
    const detail = await this.require(catalogId, `${path}.source.catalogId`);
    const resolved = await this.choices(detail, choices, sameSource ? previous.choices : [], `${path}.choices`);
    return sameSource
      ? { ...withFeatureText(feature, previous), source: previous.source, choices: resolved }
      : {
        ...withoutSourceText(feature),
        name: detail.name,
        source: detail.kind === "lineage" ? withEqualWalkMark(originOf(detail), detail, entity) : originOf(detail),
        paragraphs: sectionParagraphs(detail),
        choices: resolved,
      };
  }

  /**
   * A held feature's answers against the option as it is now. An answer that no longer fits is dropped
   * and reported. A pick the campaign hides at the moment cannot be judged, so it stays.
   */
  async fitChoices(detail: PcCatalogOptionDetail, stored: PcFeatureChoice[]): Promise<{ choices: PcFeatureChoice[]; issues: PcFieldIssue[] }> {
    const choices: PcFeatureChoice[] = [];
    const issues: PcFieldIssue[] = [];
    for (const choice of stored) {
      const judged: PcFeatureChoiceSelection[] = [];
      for (const selection of choice.selections) {
        const hidden = selection.catalogId !== undefined ? !await this.option(selection.catalogId)
          : selection.spellId !== undefined && !await this.spell(selection.spellId);
        if (!hidden) judged.push(selection);
      }
      const definition = detail.choices.find(entry => entry.key === choice.key);
      let fits = judged.length < choice.selections.length;
      if (definition && (judged.length > 0 || !fits)) {
        try {
          await this.choice(definition, { ...choice, selections: judged }, undefined, choice.key, detail);
          fits = true;
        } catch (error) {
          if (!(error instanceof ValidationError)) throw error;
          fits = false;
        }
      }
      if (fits) choices.push(choice);
      else issues.push({
        field: `choices.${choice.key}`,
        message: `${definition?.label ?? "A choice"} no longer fits and was removed: ${choice.selections.map(selection => selection.label).join(", ") || "no selection"}.`,
      });
    }
    return { choices, issues };
  }

  private spell(id: number): Promise<SpellWithTags | null> {
    return fetchSpellById(this.connection, id, { isGm: false, campaignId: this.viewer.campaignId });
  }

  private async findSpells(refs: { name: string; source?: string }[]): Promise<(ref: { name: string; source?: string }) => number | undefined> {
    const lookup = buildSpellLookup(await fetchSpellRefIndex(this.connection, [...new Set(refs.map(ref => ref.name))]));
    return ref => resolveSpell(lookup, { name: ref.name, source: ref.source })?.id;
  }

  /**
   * Links new sheet spells to the compendium spell they name, so they follow a rename. A held spell
   * keeps its link. A new link must name a spell this viewer can read.
   */
  private async linkSpells(sources: PcSpellSource[], stored: PcBuild | null): Promise<PcSpellSource[]> {
    const held = new Map(stored?.spellSources.flatMap(source => source.spells).map(spell => [spell.id, spell]));
    const heldIds = new Set([...held.values()].map(spell => spell.spellId));
    const viewer = { isGm: this.viewer.isGm, campaignId: this.viewer.campaignId };
    const isSame = (spell: PcSpell) => {
      const previous = held.get(spell.id);
      return previous !== undefined && previous.name === spell.name && previous.source === spell.source;
    };
    const unlinked = sources.flatMap(source => source.spells)
      .filter(spell => spell.spellId === undefined && spell.source !== undefined && !isSame(spell));
    const find = unlinked.length ? await this.findSpells(unlinked) : undefined;
    const linkedSources: PcSpellSource[] = [];
    for (const [s, source] of sources.entries()) {
      const spells: PcSpell[] = [];
      for (const [index, spell] of source.spells.entries()) {
        let spellId = spell.spellId;
        if (spellId !== undefined) {
          if (!heldIds.has(spellId) && !await fetchSpellById(this.connection, spellId, viewer)) {
            throw buildIssue(`build.spellSources.${s}.spells.${index}.spellId`, "The spell is not available.");
          }
        } else if (isSame(spell)) spellId = held.get(spell.id)?.spellId;
        else if (spell.source !== undefined) {
          const match = find?.(spell);
          if (match !== undefined && await fetchSpellById(this.connection, match, viewer)) spellId = match;
        }
        spells.push(spellId === undefined || spellId === spell.spellId ? spell : { ...spell, spellId });
      }
      linkedSources.push({ ...source, spells });
    }
    return linkedSources;
  }

  /**
   * Applies the confirmed lines of one option's acquire plan. The plan is resolved here from the option
   * a player of the campaign sees, so a request can only pick from what the option grants. A refused
   * key, option or owner is a 400 on its path.
   */
  async acquire(
    state: { build: PcBuild; entity: PcAcquireEntity }, request: PcAcquireRequest, path: string, movedLevel?: number,
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const issue = (field: string, message: string) => buildIssue(path ? `${path}.${field}` : field, message);
    const { classId, featureId, keys } = request;
    const option = await this.require(request.optionId, path ? `${path}.optionId` : "originRef");
    let { build } = state;
    const entry = build.classes.find(candidate => candidate.id === classId);
    if (classId !== undefined && !entry) throw issue("classId", "Unknown class.");
    if (request.classLevel !== undefined && (!entry || request.classLevel > entry.level)) {
      throw issue("classLevel", "The character has not reached this class level.");
    }
    const owner = pcAcquireOwner(option, { build, classId, featureId });
    if (!owner && isPcOriginKind(option.kind)) {
      throw issue(option.kind === "class" || option.kind === "subclass" ? "classId" : "optionId", `The character does not have this ${option.kind}.`);
    }
    if (!owner && featureId !== undefined) throw issue("featureId", "The character does not have this feature.");

    let selections: PcFeatureChoice[] | undefined;
    if (request.selections) {
      const feature = build.features.find(candidate => `feature:${candidate.id}` === owner);
      const stored = feature?.choices ?? (isPcBuildOriginRef(owner) ? pcOriginAt(build, owner)?.choices : undefined) ?? [];
      // A stored pick sent back in the redacted form this viewer reads keeps its stored link.
      selections = await this.choices(option, this.restoreChoices(request.selections, stored), stored, path ? `${path}.selections` : "selections");
      if (feature) {
        const answered = new Map([...feature.choices, ...selections].map(choice => [choice.key, choice]));
        selections = [...answered.values()];
        build = { ...build, features: build.features.map(candidate => candidate === feature ? { ...feature, choices: [...answered.values()] } : candidate) };
      } else if (isPcBuildOriginRef(owner)) {
        // A class's, subclass's, species' or background's answers are stored on it, per choice key (10-r7).
        build = pcWithOriginAnswers(build, owner, selections);
      }
    }

    const context: PcAcquireContext & { entity: PcAcquireEntity } = {
      build, entity: state.entity, classId, classLevel: request.classLevel, featureId, selections,
      characterLevel: Math.max(1, build.classes.reduce((sum, candidate) => sum + candidate.level, 0)),
    };
    const { lines } = resolveAcquirePlan(option, context);
    // An Expertise pick makes a line only for a skill or tool the character is proficient in (N2), and a training pick
    // only for a value it may take (eligibility, rank, a substitute's trigger): any other is refused, never dropped.
    // A pick the stored character already took for this option was judged then; the value it made held is its own.
    const taken = this.takenAnswers(option, owner);
    for (const [c, answer] of (request.selections ?? []).entries()) {
      const definition = option.choices.find(choice => choice.key === answer.key);
      if (definition?.kind !== "expertise" && definition?.kind !== "proficiency") continue;
      const accepted = new Set(taken.find(choice => choice.key === answer.key)?.selections.map(pick => pick.key));
      const made = (pick: PcFeatureChoiceSelection) => accepted.has(pick.key) || lines.some(line => line.key.endsWith(`:choice.${answer.key}.${pick.key}`)
        || line.key.endsWith(`:choice.${answer.key}.${pick.key}.expertise`));
      const at = answer.selections.findIndex(pick => !made(pick));
      if (at < 0) continue;
      throw issue(`selections.${c}.selections.${at}.key`, definition.kind === "expertise"
        ? "Choose a skill the character is proficient in." : "The character cannot take this value now.");
    }
    const confirmed = new Map<string, string>();
    for (const [index, key] of keys.entries()) {
      const line = lines.find(candidate => candidate.key === key);
      if (!line) throw issue(`keys.${index}`, "The option does not grant this.");
      if (!line.apply && !line.alreadyPresent) {
        throw issue(`keys.${index}`, line.unticked === "class" ? "Choose the class this belongs to." : "Answer the choice first.");
      }
      confirmed.set(key, `keys.${index}`);
    }
    if (!owner && !isPcOriginKind(option.kind) && keys.length > 0 && !confirmed.has(`${option.id}:feature:${option.id}`)) {
      throw issue("keys", "Add the feature itself first.");
    }

    const added = lines.filter(line => confirmed.has(line.key) && !line.alreadyPresent);
    const options = new Map<number, PcCatalogOptionDetail>();
    const spells = new Map<string, Omit<PcSpell, "id" | "availability">>();
    for (const { key, apply } of added) {
      const at = confirmed.get(key)!;
      if (apply?.kind === "feature") options.set(apply.optionId, await this.require(apply.optionId, path ? `${path}.${at}` : at));
      if (apply?.kind === "spell") {
        const { spell } = apply;
        const id = spell.spellId ?? (await this.findSpells([spell]))(spell);
        const found = id === undefined ? null : await this.spell(id);
        if (!found) throw issue(at, `${spell.name} is not available.`);
        spells.set(key, acquiredSpell(found));
      }
    }
    // Training the character already had when this save first acquires the option stays its own (`prior.`, 06-F003).
    // Only in a build save, whose stored character says which acquisitions are new; a new sheet holds none.
    const before = this.stored && owner !== undefined ? pcOriginAt(this.stored, owner) : undefined;
    const fresh = this.stored !== undefined && owner !== undefined && before?.catalogId !== option.id;
    const prior = fresh ? lines.filter(line => line.alreadyPresent && pcTrainingMark(line.apply) !== undefined) : [];
    // A move can grant a feature on an earlier record. Eligibility still uses the full character level.
    const applied = applyAcquireLines(option, movedLevel ? { ...context, characterLevel: movedLevel } : context, added, { options, spells, newId: prefix => `${prefix}-${randomUUID()}` }, prior);
    // Expertise in a skill whose proficiency line was left out is refused, not dropped.
    const raised = added.find(({ apply }) => apply?.kind === "skill" && apply.rank === "expertise" && applied.build.skills[apply.skill]?.rank !== "expertise");
    if (raised) throw issue(confirmed.get(raised.key)!, "Choose a skill the character is proficient in.");
    return applied;
  }

  /** The answers the stored character holds for this option at this owner: none outside a build save or for a new owner. */
  private takenAnswers(option: PcCatalogOptionDetail, owner: PcOriginRef | undefined): readonly PcFeatureChoice[] {
    if (!this.stored || owner === undefined) return [];
    if (owner.startsWith("feature:")) {
      const feature = this.stored.features.find(candidate => `feature:${candidate.id}` === owner);
      return feature?.source.catalogId === option.id ? feature.choices : [];
    }
    const origin = isPcBuildOriginRef(owner) ? pcOriginAt(this.stored, owner) : undefined;
    return origin?.catalogId === option.id ? origin.choices ?? [] : [];
  }

  async build(build: PcBuild, stored: PcBuild | null, entity?: PcAcquireEntity): Promise<PcBuild> {
    this.scope = await linkScope(this.connection, stored, this.viewer);
    this.stored = stored;
    const byId = <T extends { id: string }>(list: readonly T[] | undefined, id: string) => list?.find(entry => entry.id === id);
    const classes = [];
    for (const [index, entry] of build.classes.entries()) {
      const previous = byId(stored?.classes, entry.id);
      const path = `build.classes.${index}`;
      classes.push(withOwnedRules({
        ...entry,
        origin: await this.buildOrigin(entry.origin, previous?.origin, `${path}.origin`, ["class"]),
        ...(entry.subclass ? { subclass: await this.buildOrigin(entry.subclass, previous?.subclass, `${path}.subclass`, ["subclass"]) } : {}),
      }, previous));
    }
    const features = [];
    for (const [index, feature] of build.features.entries()) {
      features.push(await this.feature(feature, byId(stored?.features, feature.id), `build.features.${index}`, entity));
    }
    const spellSources = [];
    for (const [index, source] of build.spellSources.entries()) {
      spellSources.push({ ...source, origin: await this.origin(source.origin, byId(stored?.spellSources, source.id)?.origin, `build.spellSources.${index}.origin`) });
    }
    const pools = [];
    for (const [index, pool] of build.pools.entries()) {
      const previous = byId(stored?.pools, pool.id);
      pools.push(withOwnedScaling({ ...pool, source: await this.origin(pool.source, previous?.source, `build.pools.${index}.source`) }, previous));
    }
    let species = build.species ? await this.buildOrigin(build.species, stored?.species, "build.species", ["species"]) : undefined;
    if (species?.catalogId !== undefined && stored?.species?.catalogId !== species.catalogId) {
      const detail = await this.option(species.catalogId);
      if (detail?.kind === "species") species = withEqualWalkMark(species, detail, entity);
    }
    const resolved: PcBuild = {
      ...build,
      classes,
      ...(species ? { species } : {}),
      ...(build.background ? { background: await this.buildOrigin(build.background, stored?.background, "build.background", ["background"]) } : {}),
      features,
      spellSources: await this.linkSpells(spellSources, stored),
      pools,
    };
    // A feature acquired for a choice no longer answers it once that origin goes or links another option.
    const kept = (ref: NonNullable<PcFeature["from"]>["ref"]) => {
      const now = pcOriginAt(resolved, ref)?.catalogId;
      return now !== undefined && stored !== null && pcOriginAt(stored, ref)?.catalogId === now;
    };
    const linked: PcBuild = {
      ...resolved,
      features: resolved.features.map(feature => {
        if (!feature.from || kept(feature.from.ref)) return feature;
        const next = { ...feature };
        delete next.from;
        return next;
      }),
    };
    // A pick whose feature or spell the save removed no longer answers its choice, which reopens (10r7-R1).
    return stored ? pcWithoutLostPicks(stored, linked) : linked;
  }
}
