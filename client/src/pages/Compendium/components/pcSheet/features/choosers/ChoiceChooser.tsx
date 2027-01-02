import { createContext, useContext, useId, type ReactNode } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { pcCastingListIds, pcClassSpellSources, pcSiblingNamedSpells, pcSpellbookClass, pcSpellbookIds } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { isPcBranchChoice, pcNamesListed } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcProgressionGrantIds } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { pcAnswersPick, pcTrainingOwners } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import type { PcAbility, PcBuild, PcClass, PcClassId, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { RANGER_MARK, rangerMarks } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { isPcMasteryChoice } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { isKenseiWeaponChoice } from "shared/domain/encounters/dnd5e/pcMonk/kensei.js";
import { isPcBookChoice, pcBookRankFits, type PcBookChoice } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { pcSubclassLenders, pcTakesSubclass } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { pcWeaponTrained } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { isPcTrainingCategory, pcHoldsExpertise, pcHoldsTraining, pcTypedTraining } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { RichText } from "../../../RichText/RichText.js";
import { artificerOf } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { PlanPicker } from "../../artificer/PlanPicker.js";
import { AbilityChooser } from "./AbilityChooser.js";
import { ChipChooser, skillAbility, type Chip } from "./ChipChooser.js";
import { proficiencyKindOf, valueLabel } from "./valueLabels.js";
import { eligibilityDraft, usePcCatalogAdapter, type PcCatalogDetails, type PcEligibilityDraft } from "../../catalogAdapter.js";
import { OptionChooser } from "./OptionChooser.js";
import { SpellChooser } from "./SpellChooser.js";
import { spellFitsFilter, TAKEN_WORDS } from "./fits.js";
import { linkedOptions, type ChoiceDraft, type Pick } from "./draft.js";
import styles from "./Choosers.module.css";

/**
 * The spells a Level stop's two kinds of pick take (design §6): the class's ordinary picks (its Spells row) and a school's
 * free book picks. Each leaves out what the other takes, so the same spell never answers both. Outside a Level stop both are empty.
 */
export type StopSpellPicks = {
  ordinary: readonly number[]; free: readonly number[];
  /** The class the ordinary picks go to, where it writes them in its spellbook: a choice from that book takes them too. */
  bookOf?: PcClassId;
};
export const StopSpellPicksContext = createContext<StopSpellPicks>({ ordinary: [], free: [] });

const HELD_WORDS = "Already proficient";
const EXPERT_WORDS = "Already expert";
const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

export type ChoiceChooserProps = {
  definition: PcCatalogChoice;
  draft: ChoiceDraft;
  /** The new draft, already marked as changed. */
  onChange: (draft: ChoiceDraft) => void;
  error?: string;
  /** The character's scores before the choice, so ability tiles show what they become. */
  scores?: Partial<Record<PcAbility, number>>;
  /** Ability choices offer all six abilities, not only the listed ones. */
  anyAbility?: boolean;
  /** Spells the character already holds, by ID, not offered again by a spell choice. */
  heldSpells?: readonly number[];
  /**
   * What the character has already, besides this choice's own picks (N9): a skill or proficiency chip reads
   * "Already proficient" and cannot be pressed. Values are compared without case.
   */
  held?: { skills: ReadonlySet<string>; proficiencies: ReadonlySet<string> };
  /**
   * The build the choice is made on. A typed value that can only be taken untrained (a training substitute, 15) reads
   * "Already proficient" and cannot be pressed when the build holds it, so no pick is refused on save.
   */
  build?: PcBuild;
  eligibility?: PcEligibilityDraft;
  /** Variants and spells (by ID) and answers (by key) the character has from another choice: marked, still selectable (D2). */
  taken?: ReadonlySet<number | string>;
  /** The picks this choice already has saved: the build holding them is this answer, so they stay pickable after being cleared. */
  saved?: readonly Pick[];
  disabled?: boolean;
  /**
   * The option the choice is on: a progression pick never offers what it grants outright (`pcProgressionGrantIds`), and
   * a package's "a different spell" pick never offers the spell its other package names (`pcSiblingNamedSpells`).
   */
  owner?: {
    references: PcCatalogOptionDetail["references"]; metadata?: PcCatalogOptionDetail["metadata"]; choices?: PcCatalogChoice[]; spellPairs?: PcCatalogOptionDetail["spellPairs"];
    /** A school's book picks (design §6) and `classList` choices read the owning class's spell list. */
    id?: number; kind?: PcCatalogOptionDetail["kind"]; source?: string; parent?: PcCatalogOptionDetail["parent"]; placement?: PcCatalogOptionDetail["placement"];
  };
  /** The class this choice is made for, where two classes can hold the same subclass. */
  classId?: PcClassId;
};

/**
 * What a school's free book pick offers (design §6, 08's contract): the owning class's list (the Wizard's, or the Mage's
 * for the WoW copy), ranks up to the class's at the award, and never a spell the class's book holds but this award's own
 * picks, saved or drafted. The book in `build` is the stop's preview, so the stop's other free picks are in it already.
 */
function bookOffer(definition: PcBookChoice, build: PcBuild | undefined, entry: PcClass | undefined, lenders: readonly number[], owner: ChoiceChooserProps["owner"], own: readonly Pick[]) {
  const classId = entry?.origin.catalogId;
  if (!entry || !build || classId === undefined || !owner?.parent || !pcTakesSubclass(classId, lenders, owner.parent.id)) return undefined;
  const mine = new Set(own.flatMap(pick => pick.spellId ?? []));
  // The class's book as the server finds it (09-R2): its linked source, else a legacy one matched by origin. A feature's source is its own.
  const book = pcClassSpellSources(build, entry)
    .flatMap(source => source.spells.flatMap(spell => spell.spellId === undefined || mine.has(spell.spellId) ? [] : [spell.spellId]));
  return { listOptionId: classId, levels: (definition.filter.levels ?? []).filter(rank => pcBookRankFits(entry, definition, rank)), book };
}

/** Whether a value that must be untrained (`eligibility`) is held already: its destination's own check, by key or by name. */
function holdsUntrained(build: PcBuild | undefined, { value, label, category, eligibility }: PcCatalogValue, own: readonly Pick[]): boolean {
  // A pick already in the draft is the choice's own, saved or new: the build holding it is this answer, not an earlier grant.
  if (!build || own.some(pick => pick.key === value) || eligibility !== "untrained" || !category || !isPcTrainingCategory(category)) return false;
  const key = value.startsWith(`${category}:`) ? value.slice(category.length + 1) : value;
  return pcHoldsTraining(build, category, key) || pcHoldsTraining(build, category, label);
}

/**
 * Whether a value that grants Expertise (`rank`) is raised already. It raises a skill or tool the character holds at proficiency, so
 * proficiency alone never holds it (09-R5): only Expertise in it does, unless the pick is the choice's own.
 */
function holdsExpertise(build: PcBuild | undefined, value: PcCatalogValue, kind: PcCatalogChoice["kind"], own: readonly Pick[]): boolean {
  if (!build || own.some(pick => pick.key === value.value)) return false;
  const category = pcTypedTraining(value)?.category ?? (kind === "skill" ? "skill" : value.category);
  if (!category || !isPcTrainingCategory(category)) return false;
  const typed = pcTypedTraining(value);
  const key = typed?.key ?? value.value;
  return pcHoldsExpertise(build, category, key) || pcHoldsExpertise(build, category, value.label);
}

/** What each pick of a choice held as a feature was answered with itself: the last question says it (an item typed for an open row). */
function copyTargets(build: PcBuild, owner: PcOriginRef, key: string): ReadonlyMap<string, string> {
  const picks = pcTrainingOwners(build).find(entry => entry.ref === owner)?.selections.find(answer => answer.key === key)?.selections ?? [];
  return new Map(build.features.filter(({ from }) => from?.ref === owner && from.choice === key).flatMap(feature => {
    const pick = picks.find(pcAnswersPick(build, feature));
    const target = feature.choices.at(-1)?.selections.map(({ label }) => label).join(", ");
    return pick && target ? [[pick.key, target] as const] : [];
  }));
}

/** The spells on any of these casting lists, one read for each: the lookup takes one list at a time. */
function OnLists({ lists, levels, found = new Set(), children }: {
  lists: readonly number[]; levels?: number[]; found?: ReadonlySet<number>; children: (found: ReadonlySet<number>) => ReactNode;
}) {
  const catalog = usePcCatalogAdapter();
  const [list, ...rest] = lists;
  const result = catalog?.useSpellSearch({ listOptionId: list, levels, q: "", limit: 2_000 }, { enabled: list !== undefined });
  if (list === undefined || !result) return children(found);
  if (result.status === "loading") return <p className={styles.muted}>Reading the spells…</p>;
  if (result.status === "error") {
    return <p className={styles.error}>Could not load spells. <button type="button" className={styles.linkButton} onClick={result.retry}>Retry</button></p>;
  }
  return <OnLists lists={rest} levels={levels} found={new Set([...found, ...(result.data ?? []).map(spell => spell.id)])}>{children}</OnLists>;
}

/**
 * One choice's answer, drawn as the control that fits its kind: ability tiles, chips, a spell or
 * option list, or a text box for what the import cannot express. It presents only; the save's
 * validators and the server decide what is accepted.
 */
export function ChoiceChooser({ definition, draft, onChange, error, scores, anyAbility, heldSpells, held, build, eligibility, taken, saved, disabled, owner, classId }: ChoiceChooserProps) {
  const textId = useId();
  const catalog = usePcCatalogAdapter();
  const stopPicks = useContext(StopSpellPicksContext);
  const companion = definition.key === "branch.primal-companion" && owner?.source === "XPHB";
  // Both the companion, a school’s book picks and a non-class `classList` choice read the owning class.
  const holder = companion ? build?.classes.find(entry => entry.id === classId)
    : isPcBookChoice(definition) ? build?.classes.find(entry => owner?.id !== undefined
      && entry.subclass?.catalogId === owner.id && (classId === undefined || entry.id === classId))
    : definition.kind === "spell" && definition.filter.classList && owner?.kind !== "class"
      ? build?.classes.find(entry => entry.id === classId) : undefined;
  const holderId = holder?.origin.catalogId;
  const holderClass = (catalog?.useDetails ?? noDetails)(holderId === undefined ? [] : [holderId]).options.get(holderId ?? -1);
  const printing = companion && (holder?.origin.applied?.find(mark => mark.startsWith(RANGER_MARK))
    ?? (holderClass && rangerMarks(holderClass)[0]));
  const familyDecides = printing === RANGER_MARK + "Hunter" || printing === RANGER_MARK + "Demon Hunter";
  const lenders = pcSubclassLenders(holderClass?.references);
  // What of this answer may be exchanged (C6c-3). A line of an optional rule shows to a holder of its feature only.
  const allowance = definition.allowances?.filter(({ feature }) => feature === undefined
    || build?.features.some(held => held.source.name === feature && (classId === undefined || held.classId === classId)))
    .map(line => line.text).join(" ");
  // A pick by hand is the player's answer, no longer the preview's default.
  const setPicks = (picks: Pick[]) => {
    onChange({ ...draft, fallback: false, picks, dirty: true });
  };
  const targets = build && eligibility?.choice && copyTargets(build, eligibility.choice.owner, definition.key);
  let body;
  switch (definition.kind) {
    case "weightedAbility":
    case "ability":
      body = <AbilityChooser definition={definition} draft={draft} onChange={onChange} scores={scores} anyAbility={anyAbility} disabled={disabled} />;
      break;
    case "skill":
    case "expertise":
    case "proficiency": {
      // A weapon mastery award is no training (design §5): proficiency with the weapon neither blocks nor gives it. The kinds
      // another award holds are left out of its values by the preview.
      if (isPcMasteryChoice(definition)) {
        // A kind the character is not trained with is marked, never hidden (D2): the override stays.
        const chips: Chip[] = definition.values.map(value => ({ pick: { key: value.value, label: value.label },
          ...(build && value.weaponCategory && !pcWeaponTrained(build.training.weapons, value.weaponCategory, value.label) ? { hint: "Not proficient" } : {}) }));
        body = <ChipChooser label={definition.label} count={definition.count} picks={draft.picks} chips={chips} onChange={setPicks} disabled={disabled} noun="weapons" />;
        break;
      }
      const skills = definition.kind !== "proficiency";
      const kensei = !skills && isKenseiWeaponChoice(owner?.metadata?.monkRule, definition.key);
      // An Expertise choice raises a skill held already: only a skill or proficiency choice can be wasted on one.
      const holds = (category: string | undefined) => definition.kind === "skill" || (definition.kind === "proficiency" && category === "skill") ? held?.skills
        : definition.kind === "proficiency" ? held?.proficiencies : undefined;
      const own = [...draft.picks, ...saved ?? []];
      const chips: Chip[] = definition.values.map(value => {
        const has = holds(value.category);
        // A value that raises a trained skill or tool to Expertise is not blocked by the training (09-R5): only by the Expertise.
        // So is one an upgrading choice raises.
        const raises = value.rank === "expertise" || (definition.kind === "skill" && definition.upgrade === true);
        const expert = raises && holdsExpertise(build, value, definition.kind, own);
        const trained = !raises && !kensei && has && [value.value, value.label].some(name => has.has(name.trim().toLowerCase()));
        return {
          pick: { key: value.value, label: valueLabel(value.label, proficiencyKindOf(definition.label)) },
          hint: skills ? skillAbility(value.value, value.label)
            : [value.level && `Level ${value.level}+`, taken?.has(value.value) && TAKEN_WORDS].filter(Boolean).join(" · ") || undefined,
          item: value.item,
          ...(expert ? { held: EXPERT_WORDS } : trained || holdsUntrained(build, value, own) ? { held: HELD_WORDS } : {}),
        };
      });
      body = <ChipChooser label={definition.label} count={definition.count} picks={draft.picks} chips={chips} onChange={setPicks} disabled={disabled} noun={skills ? "skills" : isPcBranchChoice(definition.key) ? "options" : "proficiencies"} />;
      break;
    }
    case "lineage":
    case "variant":
    case "catalog": {
      if (definition.kind === "catalog" && catalog?.useEligible && (eligibility || build)) {
        body = <OptionChooser definition={definition} eligibility={eligibility ?? (build && eligibilityDraft(build))} picks={draft.picks} onChange={setPicks} disabled={disabled} targets={targets} />;
        break;
      }
      // A target players cannot see is not offered (the save would refuse it), but a pick already held stays.
      const offered = definition.options.filter(option => !option.hidden);
      const options = linkedOptions(offered.map(option => ({ key: `new-${option.id}`, label: option.name, catalogId: option.id })), draft.picks);
      body = <ChipChooser label={definition.label} count={definition.count} picks={draft.picks} chips={options.map(pick => ({ pick, ...(pick.catalogId !== undefined && taken?.has(pick.catalogId) ? { hint: TAKEN_WORDS } : {}) }))} onChange={setPicks} disabled={disabled} noun="options" />;
      break;
    }
    case "feat":
    case "optionalFeature":
      body = <OptionChooser definition={definition} eligibility={eligibility ?? (build && eligibilityDraft(build))} picks={draft.picks} onChange={setPicks} disabled={disabled} exclude={owner && pcProgressionGrantIds(owner, definition)} targets={targets} />;
      break;
    case "spell": {
      const named = owner?.metadata && owner.choices ? pcSiblingNamedSpells({ metadata: owner.metadata, choices: owner.choices, spellPairs: owner.spellPairs }, definition) : new Set<string>();
      if (isPcBookChoice(definition)) {
        const offer = bookOffer(definition, build, holder, lenders, owner, [...draft.picks, ...saved ?? []]);
        body = !offer || offer.levels.length === 0 ? <p className={styles.muted}>{offer ? "No spell rank of this award is reached yet." : "Choose the class's school first."}</p> : (
          <SpellChooser
            label={definition.label}
            count={definition.count}
            query={{ listOptionId: offer.listOptionId, levels: offer.levels, classes: definition.filter.classes }}
            fits={spell => spellFitsFilter({ ...definition.filter, levels: offer.levels }, spell)}
            picks={draft.picks}
            onChange={setPicks}
            // Ordinary picks of this stop are left out too: the same spell never answers both (`StopSpellPicksContext`).
            exclude={[...offer.book, ...stopPicks.ordinary]}
            occupied={[...offer.book, ...stopPicks.ordinary]}
            disabled={disabled}
          />
        );
        break;
      }
      // A `known` pick is among the spells the character holds (and the picks it saved), never a new one (D3).
      const known = definition.filter.known ? new Set([
        ...heldSpells ?? [],
        ...build?.spellSources.flatMap(source => source.spells.flatMap(spell => spell.spellId ?? [])) ?? [],
        ...saved?.flatMap(pick => pick.spellId ?? []) ?? [],
      ]) : undefined;
      // A pick from the spellbook copies nothing out of it: what the book holds is offered, with what this stop writes in it.
      const caster = definition.filter.inSpellbook && build ? pcSpellbookClass(build, owner ?? {}, classId) : undefined;
      const book = definition.filter.inSpellbook ? new Set([
        ...build ? pcSpellbookIds(build, caster) : [],
        ...caster && stopPicks.bookOf === caster.id ? stopPicks.ordinary : [],
      ]) : undefined;
      const classHidden = definition.filter.classList
        && (owner?.kind === "class" ? owner.placement?.hidden === true : holderClass?.placement?.hidden === true);
      const classListId = definition.filter.classList && !classHidden
        ? (owner?.kind === "class" ? owner.id : holderId)
        : undefined;
      const chooser = (listed?: ReadonlySet<number>) => (
        <SpellChooser
          label={definition.label}
          count={definition.count}
          query={{
            ...(classListId !== undefined ? { listOptionId: classListId } : {}),
            levels: definition.filter.levels, classes: definition.filter.classes, sources: definition.filter.sources, damageTypes: definition.filter.damageTypes,
          }}
          starting={definition.startsAs ? definition : undefined}
          fits={(spell, isStarting) => (isStarting || spellFitsFilter(definition.filter, spell)) && !named.has(spell.name.toLowerCase())
            && (known?.has(spell.id) ?? true) && (book?.has(spell.id) ?? true) && (listed?.has(spell.id) ?? true)}
          picks={draft.picks}
          onChange={setPicks}
          exclude={known || book ? undefined : heldSpells}
          occupied={definition.branch?.groupId === "granted-cantrip" ? heldSpells : undefined}
          taken={taken}
          none={book ? "No spell in the spellbook fits yet." : undefined}
          disabled={disabled}
        />
      );
      body = definition.filter.classList && classListId === undefined
        ? <p className={styles.muted}>No spell list is available for this class.</p>
        : definition.filter.ownList
          ? <OnLists lists={build ? pcCastingListIds(build) : []} levels={definition.filter.levels}>{chooser}</OnLists>
          : chooser();
      break;
    }
    case "manual":
      if (definition.key.startsWith("item-plan-") && build && artificerOf(build)) {
        body = <PlanPicker question={definition.key} value={draft.text ?? ""} disabled={disabled}
          change={text => onChange({ ...draft, text, dirty: true })} />;
        break;
      }
      body = (
        <>
          <label htmlFor={textId} className={styles.muted}><RichText inline text={definition.text} /></label>
          <textarea
            id={textId}
            rows={2}
            value={draft.text ?? ""}
            disabled={disabled}
            onChange={event => onChange({ ...draft, text: event.target.value, dirty: true })}
          />
          {taken && pcNamesListed(draft.text ?? "", taken) && <p className={styles.muted} role="status">{TAKEN_WORDS}</p>}
        </>
      );
      break;
  }
  return (
    <div className={styles.chooser}>
      {"missingDefault" in definition && <p className={styles.muted}>Not available in this campaign.</p>}
      {allowance && <p className={styles.muted}>{allowance}</p>}
      {familyDecides && <p className={styles.muted}>Build saves this choice. Your pet family determines the beast’s form when you summon it.</p>}
      {body}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  );
}
