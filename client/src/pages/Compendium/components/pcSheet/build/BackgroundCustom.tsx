import { useId, useState } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcFeature, PcFeatureId, PcOriginCustom, PcSkill } from "shared/DTO/pcSheets/types.js";
import { isPcToolChoice } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { Button } from "src/components/Button/Button.js";
import { AbilityChooser } from "../features/choosers/AbilityChooser.js";
import { ChipChooser, skillAbility, type Chip } from "../features/choosers/ChipChooser.js";
import type { ChoiceDraft, Pick } from "../features/choosers/draft.js";
import { OptionChooser } from "../features/choosers/OptionChooser.js";
import type { FamilyChoice } from "../features/choosers/fits.js";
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
const titleCase = (value: string) => value.replace(/\b\w/g, letter => letter.toUpperCase());

/** The increases any background takes when they are its own: +2/+1 or +1/+1/+1 on any of the six. */
export const ANY_ABILITY: Extract<PcCatalogChoice, { kind: "weightedAbility" }> = {
  kind: "weightedAbility", key: "custom-abilities", label: "Ability score increases",
  values: ABILITY_KEYS.map(ability => ({ value: ability, label: ABILITY_NAMES[ability] })), distributions: [[2, 1], [1, 1, 1]],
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
  skills?: string[];
  tools?: string[];
};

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
  }
  if (custom.skills || custom.tools) {
    draft.skills = [...custom.skills ?? []];
    draft.tools = [...custom.tools ?? []];
  }
  return draft;
}

/** The parts to store, and what keeps them from being saved (an increase placed without the other, a feat switched on and not chosen). */
export function customOf(draft: CustomDraft, typed: boolean, counts = grantCounts(undefined)): { custom?: PcOriginCustom; problem?: string } {
  const custom: PcOriginCustom = {};
  const problems: string[] = [];
  if (draft.abilities) {
    const weights = ANY_ABILITY.distributions[draft.abilities.distribution ?? 0] ?? [];
    const placed = weights.flatMap((amount, index) => {
      const ability = ABILITY_KEYS.find(key => key === draft.abilities?.weighted?.[index]);
      return ability ? [{ ability, amount: amount === 2 ? 2 as const : 1 as const }] : [];
    });
    // Half placed, the part stays (empty) so the background's own increases do not come back; Confirm waits.
    if (placed.length > 0 && placed.length < weights.length) {
      problems.push("Place every ability score increase, or clear them.");
      custom.abilities = [];
    } else if (placed.length > 0 || !typed) custom.abilities = placed;
  }
  if (draft.feat) custom.feat = draft.feat.feature.id;
  else if (draft.feat === null && !typed) problems.push("Choose the feat, or turn Another feat off.");
  // A list the background grants none of stays out, so Other proficiencies on Acolyte replaces its skills only.
  if (draft.skills && (draft.skills.length > 0 || (!typed && counts.skills > 0))) custom.skills = draft.skills as PcSkill[];
  if (draft.tools && (draft.tools.length > 0 || (!typed && counts.tools > 0))) custom.tools = draft.tools;
  return { custom: Object.keys(custom).length > 0 ? custom : undefined, problem: problems[0] };
}

/** Whether the draft holds a part, as its switch shows it. */
export const draftHas = (draft: CustomDraft, part: BackgroundPart) =>
  part === "proficiencies" ? draft.skills !== undefined || draft.tools !== undefined : draft[part] !== undefined;

/** The draft with a part switched on (blank) or off. */
export function switched(draft: CustomDraft, part: BackgroundPart, on: boolean): CustomDraft {
  const next = { ...draft };
  if (part === "abilities") {
    if (on) next.abilities = { picks: [] };
    else delete next.abilities;
  } else if (part === "feat") {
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



/** Which switches a Compendium background offers: only for a part it has. */
export function partsOf(option: PcCatalogOptionDetail | undefined): BackgroundPart[] {
  if (!option) return [];
  const { metadata, choices, references } = option;
  const parts: BackgroundPart[] = [];
  if ((metadata.abilityIncreases?.length ?? 0) > 0 || choices.some(choice => choice.kind === "weightedAbility" || (choice.kind === "ability" && choice.context !== "spellcasting"))) parts.push("abilities");
  if (references.some(reference => reference.option.kind === "feat" && reference.relation !== "variant") || choices.some(choice => choice.kind === "feat")) parts.push("feat");
  if (metadata.proficiencies?.some(entry => entry.kind === "skill" || entry.kind === "tool") || choices.some(choice => choice.kind === "skill" || isPcToolChoice(choice))) {
    parts.push("proficiencies");
  }
  return parts;
}

/** As many skills and tools as the background grants (two skills and one tool for a typed one). */
export function grantCounts(option: PcCatalogOptionDetail | undefined): { skills: number; tools: number } {
  if (!option) return { skills: 2, tools: 1 };
  const fixed = (kind: "skill" | "tool") => (option.metadata.proficiencies ?? []).filter(entry => entry.kind === kind).length;
  const chosen = (test: (choice: PcCatalogChoice) => boolean) => option.choices.filter(test)
    .reduce((sum, choice) => sum + ("count" in choice ? choice.count : 1), 0);
  return { skills: fixed("skill") + chosen(choice => choice.kind === "skill"), tools: fixed("tool") + chosen(isPcToolChoice) };
}

/** The tool chips: the background's own list first (with its Compendium items), then the rules' tools. */
export function toolChips(option: PcCatalogOptionDetail | undefined, picks: readonly string[]): Chip[] {
  const own = (option?.choices ?? []).flatMap(choice => choice.kind === "proficiency" && isPcToolChoice(choice)
    ? choice.values.map((value): Chip => ({ pick: { key: value.label, label: value.label }, ...(value.item ? { item: value.item } : {}) })) : []);
  const fixed = (option?.metadata.proficiencies ?? []).filter(entry => entry.kind === "tool").map((entry): Chip => ({ pick: { key: entry.label, label: entry.label } }));
  const chips: Chip[] = [];
  const seen = new Set<string>();
  for (const chip of [...own, ...fixed, ...RULE_TOOLS.map((name): Chip => ({ pick: { key: name, label: name } })), ...picks.map((name): Chip => ({ pick: { key: name, label: name } }))]) {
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

/** The HTML `switch` attribute, which React's types do not list yet. */
const SWITCH_ATTRIBUTE = { switch: "" } as Record<string, string>;

/** "Customize…": the switches of a Compendium background, each off by default; one that is on is a custom choice. */
export function CustomizeSwitches({ parts, draft, onChange, disabled }: {
  parts: readonly BackgroundPart[]; draft: CustomDraft; onChange: (draft: CustomDraft) => void; disabled?: boolean;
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
              <span>{SWITCHES[part].label}</span>
              <span className={styles.muted}>{SWITCHES[part].hint}</span>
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

type CustomRowsOptions = {
  draft: CustomDraft;
  onChange: (draft: CustomDraft) => void;
  /** The background's details (a typed background has none). */
  option?: PcCatalogOptionDetail;
  /** The scores before the increases, for the tiles. */
  scores?: Partial<Record<PcAbility, number>>;
  /** A typed background asks every part; a Compendium one only those switched on. */
  typed: boolean;
  /** The id a newly chosen feat is held under. */
  newFeatId: () => PcFeatureId;
  disabled?: boolean;
};

/** One row per custom part: its chooser in the panel and nothing else (O9). */
export function customDecisions({ draft, onChange, option, scores, typed, newFeatId, disabled }: CustomRowsOptions): StopDecision[] {
  const rows: StopDecision[] = [];
  const counts = grantCounts(option);
  const note = typed ? undefined : "Custom";
  if (typed || draft.abilities) {
    const abilities = draft.abilities ?? { picks: [] };
    const answer = describeAnswer(ANY_ABILITY, abilities);
    rows.push({
      key: "custom:abilities", label: "Ability score increases", note, answer: answer.text, state: answer.done ? "done" : "open",
      workspace: <AbilityChooser definition={ANY_ABILITY} draft={abilities} anyAbility scores={scores} disabled={disabled}
        onChange={next => onChange({ ...draft, abilities: next })} />,
    });
  }
  if (typed || draft.feat !== undefined) {
    const picks: Pick[] = draft.feat ? [{ key: `new-${draft.feat.optionId}`, label: draft.feat.feature.name, catalogId: draft.feat.optionId }] : [];
    rows.push({
      key: "custom:feat", label: "Feat", note, answer: draft.feat?.feature.name ?? "Not chosen", state: draft.feat ? "done" : "open",
      workspace: <OptionChooser definition={ANY_FEAT} picks={picks} firstGroup="O" disabled={disabled} onChange={next => {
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
      key: "custom:skills", label: "Skill proficiencies", note, state: skills.length >= counts.skills ? "done" : "open",
      answer: skills.length > 0 ? `${skills.map(titleCase).join(", ")}${countWords(skills.length, counts.skills)}` : "Not chosen",
      workspace: <ChipChooser label="Skill proficiencies" count={counts.skills} chips={skillChips} picks={asPicks(skills, titleCase)} noun="skills" disabled={disabled}
        onChange={next => onChange({ ...draft, skills: next.map(pick => pick.key), tools: draft.tools ?? [] })} />,
    });
  }
  if (proficiencies && counts.tools > 0) {
    const tools = draft.tools ?? [];
    const label = counts.tools > 1 ? "Tool proficiencies" : "Tool proficiency";
    rows.push({
      key: "custom:tools", label, note, state: tools.length >= counts.tools ? "done" : "open",
      answer: tools.length > 0 ? `${tools.join(", ")}${countWords(tools.length, counts.tools)}` : "Not chosen",
      workspace: (
        <>
          <ChipChooser label={label} count={counts.tools} chips={toolChips(option, tools)} picks={asPicks(tools)} noun="tools" disabled={disabled}
            onChange={next => onChange({ ...draft, tools: next.map(pick => pick.label), skills: draft.skills ?? [] })} />
          <TypedTool disabled={disabled || tools.length >= counts.tools}
            onAdd={name => onChange({ ...draft, tools: [...tools.filter(tool => tool.toLowerCase() !== name.toLowerCase()), name].slice(-counts.tools), skills: draft.skills ?? [] })} />
        </>
      ),
    });
  }
  return rows;
}
