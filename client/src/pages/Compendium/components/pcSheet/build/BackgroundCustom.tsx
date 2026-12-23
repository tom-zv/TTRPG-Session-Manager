import { useId, useMemo, useState } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcAcquireLine, PcAcquireRequest, PcBuild, PcFeature, PcFeatureChoice, PcFeatureId, PcOriginCustom, PcSkill } from "shared/DTO/pcSheets/types.js";
import {
  isPcBranchChoice, isPcToolChoice, pcBackgroundGrantCounts, pcChoiceReplacedByCustom, pcReplacedByCustom, pcInSelectedBranch,
} from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcOtherGrantIds, pcOtherGrants, type PcOtherGrants } from "shared/domain/encounters/dnd5e/pcAcquire/background.js";
import { skillOf } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { pcOriginPackage, type PcOwedPart } from "shared/domain/encounters/dnd5e/pcAcquire/originPackage.js";
import { PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { Button } from "src/components/Button/Button.js";
import { eligibilityDraft, usePcCatalogAdapter, type PcCatalogDetails, type PcToolItem } from "../catalogAdapter.js";
import { NO_ANSWERS } from "../features/acquireDraft.js";
import { AbilityChooser } from "../features/choosers/AbilityChooser.js";
import { ChipChooser, skillAbility, type Chip } from "../features/choosers/ChipChooser.js";
import type { ChoiceDraft, Pick } from "../features/choosers/draft.js";
import { OptionChooser, PendingOptionTag } from "../features/choosers/OptionChooser.js";
import type { FamilyChoice } from "../features/choosers/fits.js";
import { useAcquirePreview, type AcquirePreviewBase } from "../features/useAcquirePreview.js";
import type { StopDecision } from "./BuildShell.js";
import { describeAnswer } from "./choiceDecisions.js";
import type { BackgroundPart } from "./marks.js";
import styles from "./OriginStop.module.css";

// A background's custom parts at the Origin stop (O6, O7): the switches of a Compendium background and the
// rows that answer a custom part, also every part of a typed background.

const ABILITY_NAMES: Record<PcAbility, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};
const SKILLS = Object.keys(PC_SKILL_ABILITIES) as PcSkill[];
const titleCase = (value: string) => value.replace(/\b\w/g, letter => letter.toUpperCase()).replace(/ Of /g, " of ");

/** The increases any background takes when they are its own: +2/+1 or +1/+1/+1 on any of the six. */
const ANY_ABILITY: Extract<PcCatalogChoice, { kind: "weightedAbility" }> = {
  kind: "weightedAbility", key: "custom-abilities", label: "Ability score increases",
  values: ABILITY_KEYS.map(ability => ({ value: ability, label: ABILITY_NAMES[ability] })), distributions: [[2, 1], [1, 1, 1]], ceiling: 20,
};
const ANY_FEAT: FamilyChoice = { kind: "feat", key: "custom-feat", label: "Feat", count: 1, filter: { families: [] } };

/**
 * The tools a 2024 character can be proficient with, by the rules' names. A Compendium background's own tool
 * list (its instruments, with their items) comes first; these are offered beside it and for a typed one.
 */
const RULE_TOOLS = [
  "Alchemist's Supplies", "Brewer's Supplies", "Calligrapher's Supplies", "Carpenter's Tools", "Cartographer's Tools", "Cobbler's Tools",
  "Cook's Utensils", "Glassblower's Tools", "Jeweler's Tools", "Leatherworker's Tools", "Mason's Tools", "Painter's Supplies", "Potter's Tools",
  "Smith's Tools", "Tinker's Tools", "Weaver's Tools", "Woodcarver's Tools", "Disguise Kit", "Forgery Kit", "Herbalism Kit", "Navigator's Tools",
  "Poisoner's Kit", "Thieves' Tools", "Dice Set", "Dragonchess Set", "Playing Cards", "Three-Dragon Ante Set", "Bagpipes", "Drum", "Dulcimer",
  "Flute", "Horn", "Lute", "Lyre", "Pan Flute", "Shawm", "Viol",
];

/**
 * The custom parts while Origin is open. A key that is present is that part made custom (a switch that is on);
 * a blank part is present and empty. The proficiencies switch holds skills and tools together.
 */
export type CustomDraft = {
  abilities?: ChoiceDraft;
  /** The feat chosen in place of the background's own; `null` while none is chosen yet. */
  feat?: { feature: PcFeature; optionId: number } | null;
  /** The name of a stored feat this viewer cannot read from the Compendium. It is an answer, kept until another is chosen. */
  unreadFeat?: string;
  skills?: string[];
  tools?: string[];
};

/** The parts a Compendium background prints none of, and those of them Origin asks now (`pcOriginPackage`). An answer to one is no customization. */
export type OwedParts = { owed: readonly PcOwedPart[]; asked: readonly PcOwedPart[] };
export const NONE_OWED: OwedParts = { owed: [], asked: [] };

export function owedParts(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): OwedParts {
  const owed = (build.background?.catalogId === undefined ? undefined : options.get(build.background.catalogId))?.metadata.owes ?? [];
  if (owed.length === 0) return NONE_OWED;
  const { asks } = pcOriginPackage(build, options);
  return { owed, asked: owed.filter(part => asks[part]) };
}

const isOwed = ({ owed }: OwedParts, part: BackgroundPart) => part !== "proficiencies" && owed.includes(part);
const isAsked = ({ asked }: OwedParts, part: PcOwedPart) => asked.includes(part);

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

/**
 * What the build's sources other than its background give in skills and tools, read from their options: a
 * background's part that goes leaves those (p4e-R3). The server reads the same before it saves.
 */
export function useOtherGrants(build: PcBuild): { others: PcOtherGrants; options: ReadonlyMap<number, PcCatalogOptionDetail>; loading: boolean } {
  const catalog = usePcCatalogAdapter();
  const details = (catalog?.useDetails ?? noDetails)(pcOtherGrantIds(build));
  const others = useMemo(() => pcOtherGrants(build, details.options), [build, details.options]);
  return { others, options: details.options, loading: details.loading };
}

/** The plan lines of a background's standard part. */
const PART_LINES: Record<BackgroundPart, (line: PcAcquireLine) => boolean> = {
  abilities: () => false,
  feat: line => line.apply?.kind === "feature" && line.apply.optionKind === "feat",
  proficiencies: line => line.apply?.kind === "skill" || (line.apply?.kind === "training" && line.apply.list === "tools"),
};

/**
 * Whether a line of the background's own plan is one of the standard parts its switched-on parts stand in for
 * (`switchedOn`): the increases, the granted feat, the skills or the tools.
 */
export function replacedByParts(line: PcAcquireLine, parts: PcOriginCustom): boolean {
  return (parts.abilities !== undefined && line.kind === "abilityIncrease")
    || (parts.feat !== undefined && PART_LINES.feat(line))
    || (parts.skills !== undefined && line.apply?.kind === "skill")
    || (parts.tools !== undefined && line.apply?.kind === "training" && line.apply.list === "tools");
}

/** The part a custom row answers, by its key (`custom:skills`), so it takes the place of the standard rows it replaces. */
export const partOfRow = (key: string): BackgroundPart | undefined =>
  key === "custom:abilities" ? "abilities" : key === "custom:feat" ? "feat" : key === "custom:skills" || key === "custom:tools" ? "proficiencies" : undefined;

/** The part a background's own choice belongs to, when a switch replaces it; a package's question, the part that replaces its alternatives (14b-R6). */
export function partOfChoice(choice: PcCatalogChoice, option?: PcCatalogOptionDetail): BackgroundPart | undefined {
  if (option && isPcBranchChoice(choice.key)) {
    if (pcChoiceReplacedByCustom(option, choice, { feat: "" as PcFeatureId })) return "feat";
    if (pcChoiceReplacedByCustom(option, choice, { skills: [], tools: [] })) return "proficiencies";
    return pcChoiceReplacedByCustom(option, choice, { abilities: [] }) ? "abilities" : undefined;
  }
  if (choice.kind === "weightedAbility" || (choice.kind === "ability" && choice.context !== "spellcasting")) return "abilities";
  if (choice.kind === "feat") return "feat";
  return pcReplacedByCustom(choice, { skills: [], tools: [] }) ? "proficiencies" : undefined;
}

/**
 * Reset to standard for parts of a Compendium background (O6, p4e-R5): the standard lines those parts held
 * back, read from the background's plan over `base`, the build as the save leaves it once the parts are
 * gone (`applyPcBackgroundCustom`). The granted feat and the fixed skills and tools are acquired again in
 * the same save; the increases and any standard choice are open again at Origin. Custom choices' Reset to
 * standard and a switch turned off at Origin both save this.
 */
export function useStandardParts(base: AcquirePreviewBase, optionId: number | undefined, parts: readonly BackgroundPart[]) {
  const catalog = usePcCatalogAdapter();
  const items = optionId === undefined || parts.length === 0 ? [] : [{ optionId }];
  const { preview } = useAcquirePreview(catalog, base, items, NO_ANSWERS);
  const lines = items.length === 0 ? [] : preview.nodes.find(node => node.depth === 0)?.lines
    .filter(view => view.state === "add" && parts.some(part => PART_LINES[part](view.line))) ?? [];
  const keys = lines.filter(view => view.ticked).map(view => view.line.key);
  const request: PcAcquireRequest | undefined = optionId !== undefined && keys.length > 0 ? { optionId, keys } : undefined;
  return { lines, request, loading: items.length > 0 && preview.loading };
}

/** The draft of stored custom parts. */
export function customDraftOf(custom: PcOriginCustom | undefined, build: PcBuild): CustomDraft {
  const draft: CustomDraft = {};
  if (!custom) return draft;
  if (custom.abilities) {
    const ordered = [...custom.abilities].sort((a, b) => b.amount - a.amount);
    const distribution = ANY_ABILITY.distributions.findIndex(weights => weights.join() === ordered.map(entry => entry.amount).join());
    draft.abilities = ordered.length === 0 ? { picks: [] } : { picks: [], distribution: Math.max(0, distribution), weighted: ordered.map(entry => entry.ability) };
  }
  if (custom.feat !== undefined) {
    const feature = build.features.find(entry => entry.id === custom.feat);
    draft.feat = feature?.source.catalogId !== undefined ? { feature, optionId: feature.source.catalogId } : null;
    if (feature && !draft.feat) draft.unreadFeat = feature.name;
  }
  if (custom.skills || custom.tools) {
    draft.skills = [...custom.skills ?? []];
    draft.tools = [...custom.tools ?? []];
  }
  return draft;
}

/** The increases placed in a draft, and how many its distribution asks. */
function placedIncreases(abilities: ChoiceDraft): { placed: NonNullable<PcOriginCustom["abilities"]>; wanted: number } {
  const weights = ANY_ABILITY.distributions[abilities.distribution ?? 0] ?? [];
  const placed = weights.flatMap((amount, index) => {
    const ability = ABILITY_KEYS.find(key => key === abilities.weighted?.[index]);
    return ability ? [{ ability, amount: amount === 2 ? 2 as const : 1 as const }] : [];
  });
  return { placed, wanted: weights.length };
}

/**
 * What a Compendium background's switched-on part still lacks, by part, in words for its row; a complete part
 * is absent. Such a part is not saved: the standard part stays as it was until it is complete (p4e-R2). An owed part has
 * no standard one.
 */
function missingParts(draft: CustomDraft, counts: { skills: number; tools: number }, owed: OwedParts): Partial<Record<BackgroundPart, string>> {
  const missing: Partial<Record<BackgroundPart, string>> = {};
  const stays = "until then the background's own stay";
  if (draft.abilities && placedIncreases(draft.abilities).placed.length < placedIncreases(draft.abilities).wanted) {
    missing.abilities = isOwed(owed, "abilities") ? "Place the increases" : `Place the increases; ${stays}`;
  }
  if (draft.feat === null && draft.unreadFeat === undefined) missing.feat = isOwed(owed, "feat") ? "Choose a feat" : "Choose a feat; until then the background's own stays";
  if (draft.skills !== undefined || draft.tools !== undefined) {
    const lacks = [
      ...(counts.skills > (draft.skills?.length ?? 0) ? [`${counts.skills} ${counts.skills === 1 ? "skill" : "skills"}`] : []),
      ...(counts.tools > (draft.tools?.length ?? 0) ? [`${counts.tools} ${counts.tools === 1 ? "tool" : "tools"}`] : []),
    ];
    if (lacks.length > 0) missing.proficiencies = `Choose ${lacks.join(" and ")}; ${stays}`;
  }
  return missing;
}

/**
 * The parts to store, and what keeps them from being saved (an increase placed without the others). For a
 * Compendium background a part switched on but not complete keeps its stored state (`stored`): a blank part
 * is open, and the standard part it would replace is never taken away by it (p4e-R2). A cleared answer to an owed part
 * goes: its question is open again. A typed background's parts are its own, saved as far as they are answered.
 */
export function customOf(
  draft: CustomDraft, typed: boolean, counts = pcBackgroundGrantCounts(undefined), stored?: PcOriginCustom, owed = NONE_OWED,
): { custom?: PcOriginCustom; problem?: string } {
  const custom: PcOriginCustom = {};
  const problems: string[] = [];
  const missing = typed ? {} : missingParts(draft, counts, owed);
  const keep = (key: keyof PcOriginCustom) => {
    if (stored?.[key] !== undefined) Object.assign(custom, { [key]: stored[key] });
  };
  if (draft.abilities) {
    const { placed, wanted } = placedIncreases(draft.abilities);
    if (placed.length > 0 && placed.length < wanted) problems.push("Place every ability score increase, or clear them.");
    if (missing.abilities && !isOwed(owed, "abilities")) keep("abilities");
    else if (placed.length > 0 && (typed || placed.length === wanted)) custom.abilities = placed;
  }
  if (draft.feat) custom.feat = draft.feat.feature.id;
  else if (draft.unreadFeat !== undefined || (missing.feat && !isOwed(owed, "feat"))) keep("feat");
  if (missing.proficiencies) {
    keep("skills");
    keep("tools");
  } else {
    // A list the background grants none of stays out, so Other proficiencies on Acolyte replaces its skills only.
    if (draft.skills && (draft.skills.length > 0 || (!typed && counts.skills > 0))) custom.skills = draft.skills as PcSkill[];
    if (draft.tools && (draft.tools.length > 0 || (!typed && counts.tools > 0))) custom.tools = draft.tools;
  }
  return { custom: Object.keys(custom).length > 0 ? custom : undefined, problem: problems[0] };
}

/**
 * The parts switched on in a draft, as keys of a custom block (`pcReplacedByCustom` reads only which keys are
 * present): the standard rows they stand in for are not drawn while the switch is on, even before the part
 * is complete and saved.
 */
export const switchedOn = (draft: CustomDraft): PcOriginCustom => ({
  ...(draft.abilities ? { abilities: [] } : {}),
  ...(draft.feat !== undefined ? { feat: "" as PcFeatureId } : {}),
  ...(draft.skills !== undefined ? { skills: [] } : {}),
  ...(draft.tools !== undefined ? { tools: [] } : {}),
});

/**
 * The background's own increases as Any ability's first answer (p4-U6): switching it on keeps what was placed,
 * from this stop's answer to the background's split or, for a held background, the abilities its marks name.
 */
export function keptIncreases(option: PcCatalogOptionDetail | undefined, applied: readonly string[], drafts: Record<string, ChoiceDraft> | undefined): ChoiceDraft | undefined {
  const choice = option?.choices.find((entry): entry is Extract<PcCatalogChoice, { kind: "weightedAbility" }> => entry.kind === "weightedAbility");
  if (!choice) return undefined;
  const draft = drafts?.[choice.key];
  const marked = applied.filter(mark => mark.startsWith(`choice.${choice.key}.`)).map(mark => mark.slice(`choice.${choice.key}.`.length));
  const weights = draft?.weighted?.length ? choice.distributions[Math.min(draft.distribution ?? 0, choice.distributions.length - 1)]
    : choice.distributions.find(entry => entry.length === marked.length);
  const abilities = draft?.weighted?.length ? draft.weighted : marked;
  const distribution = ANY_ABILITY.distributions.findIndex(entry => entry.join() === weights?.join());
  if (!weights || distribution < 0 || abilities.length !== weights.length || !abilities.every(ability => ABILITY_KEYS.some(key => key === ability))) return undefined;
  return { picks: [], distribution, weighted: [...abilities] };
}

/** Whether the draft holds a part, as its switch shows it. */
export const draftHas = (draft: CustomDraft, part: BackgroundPart) =>
  part === "proficiencies" ? draft.skills !== undefined || draft.tools !== undefined : draft[part] !== undefined;

/** The draft with a part switched on (blank) or off. */
function switched(draft: CustomDraft, part: BackgroundPart, on: boolean): CustomDraft {
  const next = { ...draft };
  if (part === "abilities") {
    if (on) next.abilities = { picks: [] };
    else delete next.abilities;
  } else if (part === "feat") {
    delete next.unreadFeat;
    if (on) next.feat = null;
    else delete next.feat;
  } else if (on) {
    next.skills = [];
    next.tools = [];
  } else {
    delete next.skills;
    delete next.tools;
  }
  return next;
}



/** Which switches a Compendium background offers: for a part it has, and for an owed one Origin does not ask. */
export function partsOf(option: PcCatalogOptionDetail | undefined, owed: OwedParts): BackgroundPart[] {
  if (!option) return [];
  const extra = (part: PcOwedPart) => isOwed(owed, part) && !isAsked(owed, part);
  const { metadata, choices, references } = option;
  const parts: BackgroundPart[] = [];
  if (extra("abilities") || (metadata.abilityIncreases?.length ?? 0) > 0 || choices.some(choice => choice.kind === "weightedAbility" || (choice.kind === "ability" && choice.context !== "spellcasting"))) parts.push("abilities");
  if (extra("feat") || references.some(reference => reference.option.kind === "feat" && reference.relation !== "variant") || choices.some(choice => choice.kind === "feat")) parts.push("feat");
  if (metadata.proficiencies?.some(entry => entry.kind === "skill" || entry.kind === "tool") || choices.some(choice => choice.kind === "skill" || isPcToolChoice(choice))) {
    parts.push("proficiencies");
  }
  return parts;
}

/** A tool choice's values as chips, with the Compendium items they name. */
const choiceToolChips = (option: PcCatalogOptionDetail) => option.choices.flatMap(choice => choice.kind === "proficiency" && !choice.substituteFor && isPcToolChoice(choice)
  ? choice.values.map((value): Chip => ({ pick: { key: value.label, label: value.label }, ...(value.item ? { item: value.item } : {}) })) : []);

/**
 * The tool chips (O6, O7): the background's own tools first, then the Compendium's tools: its tool items (R8),
 * and the tool values the loaded options carry (the import's lists, whose values name their items). The rules'
 * English list is offered only when neither has any; a typed name stays the last resort (`TypedTool`).
 */
export function toolChips(
  option: PcCatalogOptionDetail | undefined, picks: readonly string[], loaded: Iterable<PcCatalogOptionDetail> = [], items: readonly PcToolItem[] = [],
): Chip[] {
  const own = option ? choiceToolChips(option) : [];
  const fixed = (option?.metadata.proficiencies ?? []).filter(entry => entry.kind === "tool").map((entry): Chip => ({ pick: { key: entry.label, label: entry.label } }));
  const compendium = [
    ...[...loaded].filter(entry => entry.id !== option?.id).flatMap(choiceToolChips),
    ...items.map((item): Chip => ({ pick: { key: item.name, label: item.name }, item })),
  ];
  const named = [...own, ...compendium].some(chip => chip.item);
  const rest = named ? compendium : RULE_TOOLS.map((name): Chip => ({ pick: { key: name, label: name } }));
  const chips: Chip[] = [];
  const seen = new Set<string>();
  for (const chip of [...own, ...fixed, ...rest, ...picks.map((name): Chip => ({ pick: { key: name, label: name } }))]) {
    const key = chip.pick.label.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    chips.push(chip);
  }
  return chips;
}

const SWITCHES: Record<BackgroundPart, { label: string; hint: string }> = {
  abilities: { label: "Any ability", hint: "The increases may go to any of the six abilities." },
  feat: { label: "Another feat", hint: "A feat of your choice in place of the background's." },
  proficiencies: { label: "Other proficiencies", hint: "Skills and tools of your choice in place of the background's." },
};

/** The switch of a part the background prints none of. */
const OWED_SWITCHES: Record<PcOwedPart, { label: string; hint: string }> = {
  abilities: { label: "Any ability", hint: "This background's own increases, on any of the six abilities, in place of the species'." },
  feat: { label: "A feat", hint: "A feat of your choice. This background gives none." },
};
const switchOf = (part: BackgroundPart, owed: OwedParts) => part !== "proficiencies" && isOwed(owed, part) ? OWED_SWITCHES[part] : SWITCHES[part];

/**
 * What Confirm leaves out of the save (R8): a switched-on part that is not complete keeps the background's own
 * part, in words for after the save, or undefined when every part switched on is complete.
 */
export function leftOutNote(draft: CustomDraft, counts: { skills: number; tools: number }, owed: OwedParts): string | undefined {
  // An asked part is an open row of the stop, not a switch.
  const parts = (Object.keys(missingParts(draft, counts, owed)) as BackgroundPart[]).filter(part => part === "proficiencies" || !isAsked(owed, part));
  if (parts.length === 0) return undefined;
  const one = parts.length === 1;
  const stay = parts.some(part => !isOwed(owed, part)) ? ": the background's own stay" : "";
  return `${parts.map(part => switchOf(part, owed).label).join(" and ")} ${one ? "is" : "are"} not complete, so ${one ? "it is" : "they are"} not saved${stay}.`;
}

/** The HTML `switch` attribute, which React's types do not list yet. */
const SWITCH_ATTRIBUTE = { switch: "" } as Record<string, string>;

/** "Customize…": the switches of a Compendium background, each off by default; one that is on is a custom choice. */
export function CustomizeSwitches({ parts, owed, draft, onChange, disabled }: {
  parts: readonly BackgroundPart[]; owed: OwedParts; draft: CustomDraft; onChange: (draft: CustomDraft) => void; disabled?: boolean;
}) {
  const anyOn = parts.some(part => draftHas(draft, part));
  const [open, setOpen] = useState(anyOn);
  const id = useId();
  if (parts.length === 0) return null;
  return (
    <div className={styles.customize}>
      <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>Customize…</Button>
      <div id={id} hidden={!open} role="group" aria-label="Customize the background" className={styles.switches}>
        {parts.map(part => (
          <label key={part} className={styles.switch}>
            {/* `switch` draws a native switch where the browser has one; elsewhere it stays a checkbox. */}
            <input type="checkbox" role="switch" {...SWITCH_ATTRIBUTE} checked={draftHas(draft, part)} disabled={disabled}
              onChange={event => onChange(switched(draft, part, event.target.checked))} />
            <span className={styles.switchText}>
              <span>{switchOf(part, owed).label}</span>
              <span className={styles.muted}>{switchOf(part, owed).hint}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

const skillChips: Chip[] = SKILLS.map(skill => ({ pick: { key: skill, label: titleCase(skill) }, hint: skillAbility(skill, skill) }));
const asPicks = (values: readonly string[], label: (value: string) => string = value => value): Pick[] => values.map(value => ({ key: value, label: label(value) }));
const countWords = (picked: number, count: number) => count > 1 ? ` · ${picked} of ${count}` : "";

/** A typed tool, when neither list has it. */
function TypedTool({ onAdd, disabled }: { onAdd: (name: string) => void; disabled?: boolean }) {
  const [text, setText] = useState("");
  const id = useId();
  const add = () => {
    if (!text.trim()) return;
    onAdd(text.trim());
    setText("");
  };
  return (
    <div className={styles.inlineGroup}>
      <label htmlFor={id} className={styles.subLabel}>Not listed</label>
      <input id={id} className={styles.text} placeholder="Type a tool" value={text} disabled={disabled}
        onChange={event => setText(event.target.value)} onKeyDown={event => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add();
        }} />
      <Button size="sm" variant="secondary" disabled={disabled || !text.trim()} onClick={add}>Add</Button>
    </div>
  );
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The skills and tools the character holds besides the background's own (its standard ones and its custom
 * ones): another source gave them, or the player did in Details. A custom part does not offer them, so the
 * part never claims one and taking it away later never takes another source's (p4e-R3).
 */
export function heldBesides(build: PcBuild, option: PcCatalogOptionDetail | undefined): { skills: PcSkill[]; tools: string[]; build: PcBuild } {
  const custom = build.background?.custom;
  const ownSkills = new Set<string>(custom?.skills ?? []);
  const ownTools = [...custom?.tools ?? []];
  // Only the package the background selects is its own: another house's tools held are the character's (14b-R5).
  const answers = option && build.background?.catalogId === option.id ? build.background.choices ?? [] : [];
  const held = option ? pcInSelectedBranch(option, answers) : () => true;
  for (const { kind, value, label } of (option?.metadata.proficiencies ?? []).filter(held)) {
    if (kind === "skill") ownSkills.add(value.trim().toLowerCase());
    else if (kind === "tool") ownTools.push(label);
  }
  for (const choice of (option?.choices ?? []).filter(held)) {
    // A substitute's list is what may be taken in place of a held grant: only its answer is the background's.
    if (choice.kind === "proficiency" && choice.substituteFor) {
      const picked = new Set(answers.find(answer => answer.key === choice.key)?.selections.map(pick => pick.key));
      for (const value of choice.values.filter(entry => picked.has(entry.value))) {
        const skill = skillOf(value.value);
        if (skill) ownSkills.add(skill);
        else ownTools.push(value.label);
      }
      continue;
    }
    if (choice.kind === "skill") (choice.values.length > 0 ? choice.values.map(value => value.value) : SKILLS).forEach(value => ownSkills.add(value.trim().toLowerCase()));
    else if (choice.kind === "proficiency" && isPcToolChoice(choice)) ownTools.push(...choice.values.map(value => value.label));
  }
  return {
    build,
    skills: SKILLS.filter(skill => ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? "") && !ownSkills.has(skill)),
    tools: build.training.tools.filter(tool => !ownTools.some(own => same(own, tool))),
  };
}

type CustomRowsOptions = {
  draft: CustomDraft;
  onChange: (draft: CustomDraft) => void;
  /** The background's details (a typed background has none). */
  option?: PcCatalogOptionDetail;
  /** The scores before the increases, for the tiles. */
  scores?: Partial<Record<PcAbility, number>>;
  /** A typed background asks every part; a Compendium one only those switched on. */
  typed: boolean;
  /** The options read for the stop, whose tool choices offer the Compendium's tools (`toolChips`). */
  loaded?: Iterable<PcCatalogOptionDetail>;
  /** The Compendium's tool items (`useToolItems`), offered beside them. */
  toolItems?: readonly PcToolItem[];
  /** The skills and tools held besides the background's own (`heldBesides`): not offered. */
  held?: { skills: readonly PcSkill[]; tools: readonly string[]; build?: PcBuild };
  /** The id a newly chosen feat is held under. */
  newFeatId: () => PcFeatureId;
  disabled?: boolean;
  /** The held background's answers: its selected package sets the quotas (14b-R5). */
  answers?: readonly PcFeatureChoice[];
  owed?: OwedParts;
};

type CustomPartKey = "custom:abilities" | "custom:feat" | "custom:skills" | "custom:tools";

/**
 * The rows a background's custom parts ask, and whether each is answered: every part of a typed background, the
 * switched-on parts of a Compendium one and the owed ones asked now. One rule for the rows and for the build's open
 * count (D17).
 */
export function customPartStates(draft: CustomDraft, typed: boolean, counts: { skills: number; tools: number }, owed: OwedParts): { key: CustomPartKey; label: string; done: boolean }[] {
  const parts: { key: CustomPartKey; label: string; done: boolean }[] = [];
  if (typed || draft.abilities || isAsked(owed, "abilities")) parts.push({ key: "custom:abilities", label: ANY_ABILITY.label, done: describeAnswer(ANY_ABILITY, draft.abilities ?? { picks: [] }).done });
  if (typed || draft.feat !== undefined || isAsked(owed, "feat")) {
    parts.push({ key: "custom:feat", label: isAsked(owed, "feat") ? "Origin feat" : "Feat", done: Boolean(draft.feat ?? draft.unreadFeat) });
  }
  const proficiencies = typed || draft.skills !== undefined || draft.tools !== undefined;
  if (proficiencies && counts.skills > 0) parts.push({ key: "custom:skills", label: "Skill proficiencies", done: (draft.skills ?? []).length >= counts.skills });
  if (proficiencies && counts.tools > 0) {
    parts.push({ key: "custom:tools", label: counts.tools > 1 ? "Tool proficiencies" : "Tool proficiency", done: (draft.tools ?? []).length >= counts.tools });
  }
  return parts;
}

/** One row per custom part: its chooser in the panel and nothing else (O9). */
export function customDecisions({ draft, onChange, option, scores, typed, loaded, toolItems, held = { skills: [], tools: [] }, newFeatId, disabled, answers, owed = NONE_OWED }: CustomRowsOptions): StopDecision[] {
  const rows: StopDecision[] = [];
  const counts = pcBackgroundGrantCounts(option, answers);
  const parts = customPartStates(draft, typed, counts, owed);
  const stateOf = (key: CustomPartKey) => parts.some(part => part.key === key && part.done) ? "done" as const : "open" as const;
  const missing = typed ? {} : missingParts(draft, counts, owed);
  const note = (part: BackgroundPart) => typed ? undefined
    : !isOwed(owed, part) ? missing[part] ?? "Custom" : missing[part] ?? (draftHas(draft, part) ? undefined : "This background gives none of its own");
  const featRow = parts.find(part => part.key === "custom:feat");
  if (typed || draft.abilities || isAsked(owed, "abilities")) {
    const abilities = draft.abilities ?? { picks: [] };
    const answer = describeAnswer(ANY_ABILITY, abilities);
    rows.push({
      key: "custom:abilities", label: ANY_ABILITY.label, note: note("abilities"), answer: answer.text, state: stateOf("custom:abilities"),
      workspace: <AbilityChooser definition={ANY_ABILITY} draft={abilities} anyAbility scores={scores} disabled={disabled}
        onChange={next => onChange({ ...draft, abilities: next })} />,
    });
  }
  if (featRow) {
    // The custom feat held or drafted is this row's own answer: it does not mark itself.
    const replacing = [held.build?.background?.custom?.feat, draft.feat?.feature.id].filter(id => id !== undefined);
    const eligibility = held.build && eligibilityDraft(held.build, undefined, replacing);
    const picks: Pick[] = draft.feat ? [{ key: `new-${draft.feat.optionId}`, label: draft.feat.feature.name, catalogId: draft.feat.optionId }] : [];
    rows.push({
      key: "custom:feat", label: featRow.label, note: note("feat"), answer: draft.feat ? <>{draft.feat.feature.name}{eligibility && <PendingOptionTag eligibility={eligibility} picks={picks} />}</> : draft.unreadFeat ?? "Not chosen", state: stateOf("custom:feat"),
      workspace: <OptionChooser definition={ANY_FEAT} eligibility={eligibility} picks={picks} firstGroup="O" disabled={disabled} onChange={next => {
        const pick = next.at(-1);
        if (!pick?.catalogId) {
          onChange({ ...draft, feat: typed ? undefined : null });
          return;
        }
        const feature: PcFeature = {
          id: newFeatId(), name: pick.label, source: { name: pick.label, catalogId: pick.catalogId }, category: "feat", choices: [], paragraphs: [],
        };
        onChange({ ...draft, feat: { feature, optionId: pick.catalogId } });
      }} />,
    });
  }
  const proficiencies = typed || draft.skills !== undefined || draft.tools !== undefined;
  if (proficiencies && counts.skills > 0) {
    const skills = draft.skills ?? [];
    rows.push({
      key: "custom:skills", label: "Skill proficiencies", note: note("proficiencies"), state: stateOf("custom:skills"),
      answer: skills.length > 0 ? `${skills.map(titleCase).join(", ")}${countWords(skills.length, counts.skills)}` : "Not chosen",
      workspace: (
        <>
          <ChipChooser label="Skill proficiencies" count={counts.skills} picks={asPicks(skills, titleCase)} noun="skills" disabled={disabled}
            chips={skillChips.filter(chip => !held.skills.includes(chip.pick.key as PcSkill) || skills.includes(chip.pick.key))}
            onChange={next => onChange({ ...draft, skills: next.map(pick => pick.key), tools: draft.tools ?? [] })} />
          {held.skills.length > 0 && <p className={styles.muted}>{`Not offered, as you have them already: ${held.skills.map(titleCase).join(", ")}.`}</p>}
        </>
      ),
    });
  }
  if (proficiencies && counts.tools > 0) {
    const tools = draft.tools ?? [];
    const label = counts.tools > 1 ? "Tool proficiencies" : "Tool proficiency";
    rows.push({
      key: "custom:tools", label, note: note("proficiencies"), state: stateOf("custom:tools"),
      answer: tools.length > 0 ? `${tools.join(", ")}${countWords(tools.length, counts.tools)}` : "Not chosen",
      workspace: (
        <>
          <ChipChooser label={label} count={counts.tools} picks={asPicks(tools)} noun="tools" disabled={disabled}
            chips={toolChips(option, tools, loaded, toolItems).filter(chip => !held.tools.some(tool => same(tool, chip.pick.label)) || tools.some(tool => same(tool, chip.pick.label)))}
            onChange={next => onChange({ ...draft, tools: next.map(pick => pick.label), skills: draft.skills ?? [] })} />
          {held.tools.length > 0 && <p className={styles.muted}>{`Not offered, as you have them already: ${held.tools.join(", ")}.`}</p>}
          <TypedTool disabled={disabled || tools.length >= counts.tools}
            onAdd={name => {
              if (held.tools.some(tool => same(tool, name))) return;
              onChange({ ...draft, tools: [...tools.filter(tool => !same(tool, name)), name].slice(-counts.tools), skills: draft.skills ?? [] });
            }} />
        </>
      ),
    });
  }
  return rows;
}
