import { PC_CATALOG_KINDS, type PcCatalogChoiceInput, type PcCatalogSpellFilter, type PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { sourceOptions, termOptions } from "../../../api/query/libraryVocabulary.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../../pcSheet/catalogAdapter.js";
import { PARENT_KINDS } from "../../pcSheet/features/OptionAuthoringForm.js";
import { ABILITY_NAMES } from "../../pcSheet/play/AbilitiesAndSkills.js";
import { AddToList } from "../../sheetEditor/AddToList.js";
import { LiveSelect, LiveSpecField, LiveToggle, LiveTokenList, RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import { LiveSourceText } from "../../sheetEditor/live/LiveSourceText.js";
import {
  allSkills, CHOICE_KIND_LABELS, formatDistributions, LINKED_KINDS, NEW_CHOICES, newChoice, parseDistributions, withoutDroppedOffers, type FamilyChoice, type FiniteChoice,
  type LinkedChoice, type SpellChoice, type WeightedChoice,
} from "./model/choices.js";
import type { OptionDraft, OptionModes } from "./model/optionDraft.js";
import { entryLens, familyTokenOptions, lensField, numberField, skillTokenOptions, textField, textTokens, tokenField, withField, type Lens, type OptionTokens } from "./model/optionFields.js";
import { AbilityToggles, Group, Line, LinkedOptionList } from "./EditorParts.js";
import { useOptionEdit, useOptionLinks } from "./OptionEditContext.js";
import styles from "./OptionEditor.module.css";

const lensOf = <C extends PcCatalogChoiceInput>(key: string) => entryLens("choices", key) as unknown as Lens<C>;
const idOf = ({ key }: PcCatalogChoiceInput) => `choices[${key}]`;

const CONTEXTS = [
  { value: "", label: "always" }, { value: "starting", label: "only as a first class" }, { value: "multiclass", label: "only when multiclassing" },
  { value: "spellcasting", label: "sets the spellcasting ability" }, { value: "lineage", label: "only when the lineage leaves it open" },
];

function AbilityValues({ choice }: { choice: FiniteChoice | WeightedChoice }) {
  const edit = useOptionEdit();
  return (
    <Line label="Abilities">
      <AbilityToggles id={`${idOf(choice)}.values`} noun={`in ${choice.label}`} pressed={ability => choice.values.some(({ value }) => value === ability)} onToggle={(ability, on) => {
        const values = on ? [...choice.values, { value: ability, label: ABILITY_NAMES[ability] }] : choice.values.filter(({ value }) => value !== ability);
        return edit.commit(lensOf<FiniteChoice | WeightedChoice>(choice.key).set({ ...choice, values }, edit.draft, edit.modes));
      }} />
    </Line>
  );
}

function WeightedFields({ choice }: { choice: WeightedChoice }) {
  return (
    <>
      <AbilityValues choice={choice} />
      <Line label="Increases">
        <LiveSpecField spec={lensField(lensOf<WeightedChoice>(choice.key), { id: `${idOf(choice)}.distributions`, label: `${choice.label} splits` }, value => formatDistributions(value.distributions), (text, value) => {
          const distributions = parseDistributions(text);
          return distributions ? { ...value, distributions } : { error: "Write the splits, such as 2/1, 1/1/1." };
        })} />
      </Line>
    </>
  );
}

/** Skills or other proficiencies as tokens. A value whose label is unchanged keeps the value characters store. */
function ProficiencyValues({ choice }: { choice: FiniteChoice }) {
  const edit = useOptionEdit();
  const lens = lensOf<FiniteChoice>(choice.key);
  const spec: OptionTokens = tokenField<PcCatalogValue>({
    id: `${idOf(choice)}.values`, label: "Values", noun: `value for ${choice.label}`, ...(choice.kind === "skill" || choice.kind === "expertise" ? skillTokenOptions : {}),
  }, {
    read: draft => lens.get(draft, edit.modes)?.values ?? [],
    write: (values, draft) => {
      const stored = lens.get(draft, edit.modes);
      return stored ? lens.set({ ...stored, values }, draft, edit.modes) : {};
    },
    format: value => value.label,
    parse: label => ({ value: choice.mastery ? `weapon:${pcTrainingKey(label)}` : label.toLowerCase(), label }),
  });
  const missing = choice.kind === "skill" || choice.kind === "expertise" ? allSkills().filter(skill => !choice.values.some(({ value }) => value === skill.value)) : [];
  return (
    <Line label="From">
      <LiveTokenList spec={spec} />
      {missing.length > 0 && (
        <LiveToggle id={`${idOf(choice)}.all`} label={`${choice.label}: any skill`} text="any skill" pressed={false}
          onToggle={() => edit.commit(lens.set({ ...choice, values: [...choice.values, ...missing] }, edit.draft, edit.modes))} />
      )}
    </Line>
  );
}

function FiniteFields({ choice }: { choice: FiniteChoice }) {
  const edit = useOptionEdit();
  const lens = lensOf<FiniteChoice>(choice.key);
  const id = idOf(choice);
  if (choice.mastery) return <ProficiencyValues choice={choice} />;
  return (
    <>
      {choice.kind === "ability" ? <AbilityValues choice={choice} /> : <ProficiencyValues choice={choice} />}
      {(choice.amount !== undefined || (choice.kind === "ability" && choice.context !== "spellcasting")) && (
        <Line label="Increase each by"><LiveSpecField spec={numberField(lens, "amount", { id: `${id}.amount`, label: `${choice.label} amount`, placeholder: "1" }, { min: 1, max: 30 })} /></Line>
      )}
      <Line label="Asked">
        <LiveSelect id={`${id}.context`} label={`${choice.label}: when it is asked`} value={choice.context ?? ""} options={CONTEXTS}
          onChange={context => edit.commit(lens.set(withField(choice, "context", (context || undefined) as FiniteChoice["context"]), edit.draft, edit.modes))} />
      </Line>
    </>
  );
}

function LinkedFields({ choice }: { choice: LinkedChoice }) {
  const edit = useOptionEdit();
  const { storedChoices } = useOptionLinks();
  const kinds = choice.kind === "variant"
    ? PC_CATALOG_KINDS.filter(kind => PARENT_KINDS[kind]?.includes(edit.draft.kind))
    : LINKED_KINDS[choice.kind];
  return (
    <Line label="From">
      <LinkedOptionList label={`Options in ${choice.label}`} noun={`option for ${choice.label}`} kinds={kinds} ids={choice.optionIds}
        onChange={optionIds => {
          const choices = edit.draft.choices.map(entry => entry.key === choice.key ? { ...choice, optionIds } : entry);
          return edit.commit({ choices, references: withoutDroppedOffers(edit.draft.references, edit.draft.choices, choices, storedChoices) });
        }} />
      {choice.pendingKeys && <span className={styles.hint}>{choice.pendingKeys.length} more not imported yet (kept).</span>}
    </Line>
  );
}

/** The filter inside a choice, as its own value, so its lists are edited like any other. */
const filterLens = <F extends object>(key: string): Lens<F> => {
  const lens = entryLens("choices", key) as unknown as Lens<{ filter: F }>;
  return {
    get: (draft, modes) => lens.get(draft, modes)?.filter,
    set: (filter, draft, modes) => {
      const choice = lens.get(draft, modes);
      return choice ? lens.set({ ...choice, filter }, draft, modes) : {};
    },
  };
};

const sourceTokenOptions = () => ({ noun: "source", label: "Sources", max: PC_CATALOG_LIMITS.source, suggestions: sourceOptions() });

function FamilyFields({ choice }: { choice: FamilyChoice }) {
  const { modes } = useOptionEdit();
  const lens = filterLens<FamilyChoice["filter"]>(choice.key);
  const id = `${idOf(choice)}.filter`;
  return (
    <>
      <Line label="Families">
        <LiveTokenList spec={textTokens(lens, modes, "families", { id: `${id}.families`, label: "Families", ...familyTokenOptions(), noun: `family for ${choice.label}` }, true)} />
        <AddToList kind="featureFamily" listName="option families" codes={choice.filter.families} />
      </Line>
      <Line label="Sources"><LiveTokenList spec={textTokens(lens, modes, "sources", { ...sourceTokenOptions(), id: `${id}.sources`, noun: `source for ${choice.label}` })} /></Line>
    </>
  );
}

const SPELL_LEVELS = Array.from({ length: 10 }, (_, level) => level);

function SpellFields({ choice, catalog }: { choice: SpellChoice; catalog: PcCatalogAdapter }) {
  const edit = useOptionEdit();
  const lens = filterLens<PcCatalogSpellFilter>(choice.key);
  const { filter, label } = choice;
  const id = `${idOf(choice)}.filter`;
  const levels = filter.levels ?? [];
  // The adapter searches the visible index but has no school filter. Limit only after matching schools.
  const { schools } = filter;
  const matches = catalog.useSpellSearch({
    q: "", levels: filter.levels, classes: filter.classes, sources: filter.sources, damageTypes: filter.damageTypes, limit: schools?.length ? Infinity : 6,
  });
  const change = (next: PcCatalogSpellFilter) => edit.commit(lens.set(next, edit.draft, edit.modes));
  const found = schools?.length ? matches.data?.filter(spell => schools.some(school => school === spell.school)) ?? [] : matches.data ?? [];
  return (
    <>
      <Line label="Spell levels">
        <span className={styles.toggles}>
          {SPELL_LEVELS.map(level => (
            <LiveToggle key={level} id={`${id}.levels.${level}`} alsoTargets={level === 0 ? [`${id}.levels`] : []} label={`${label}: ${level === 0 ? "cantrips" : `level ${level} spells`}`} text={level === 0 ? "cantrip" : String(level)}
              pressed={levels.includes(level)} onToggle={on => {
                const next = on ? [...levels, level].sort((a, b) => a - b) : levels.filter(entry => entry !== level);
                return change(withField(filter, "levels", next.length > 0 ? next : undefined));
              }} />
          ))}
        </span>
        {levels.length === 0 && <span className={styles.hint}>any level</span>}
      </Line>
      <Line label="Class lists"><LiveTokenList spec={textTokens(lens, edit.modes, "classes", { id: `${id}.classes`, label: "Class lists", noun: `class list for ${label}` })} /></Line>
      <Line label="Damage types">
        <LiveTokenList spec={textTokens(lens, edit.modes, "damageTypes", { id: `${id}.damageTypes`, label: "Damage types", noun: `damage type for ${label}`, suggestions: termOptions("damageType") })} />
        <AddToList kind="damageType" listName="damage types" codes={filter.damageTypes ?? []} />
      </Line>
      <Line label="Sources"><LiveTokenList spec={textTokens(lens, edit.modes, "sources", { ...sourceTokenOptions(), id: `${id}.sources`, noun: `source for ${label}` })} /></Line>
      <Line label="Limit to">
        <LiveToggle id={`${id}.known`} label={`${label}: only spells the character knows`} text="spells the character knows" pressed={filter.known === true} onToggle={on => change(withField(filter, "known", on || undefined))} />
      </Line>
      <p className={styles.hint} role="status">
        {matches.status === "error" ? "Could not read the spells."
          : matches.status === "loading" ? "Finding spells…"
          : found.length === 0 ? "No visible spell matches."
          : `Matches ${found.slice(0, 5).map(spell => spell.name).join(", ")}${found.length > 5 ? " and more" : ""}.`}
      </p>
    </>
  );
}

function ManualFields({ choice }: { choice: Extract<PcCatalogChoiceInput, { kind: "manual" }> }) {
  const lens = lensOf<typeof choice>(choice.key);
  return (
    <LiveSourceText<OptionDraft, OptionModes>
      id={`${idOf(choice)}.text`}
      label={`${choice.label} instructions`}
      placeholder="What to choose"
      read={(draft, modes) => lens.get(draft, modes)?.text}
      parse={(text, draft, modes) => {
        const value = lens.get(draft, modes);
        if (!value) return { ok: false, message: "This choice was removed." };
        return text.length > PC_CATALOG_LIMITS.text
          ? { ok: false, message: `Use at most ${PC_CATALOG_LIMITS.text} characters.` }
          : { ok: true, patch: lens.set({ ...value, text }, draft, modes) };
      }}
    />
  );
}

function ChoiceFields({ choice, catalog }: { choice: PcCatalogChoiceInput; catalog: PcCatalogAdapter }) {
  switch (choice.kind) {
    case "ability":
    case "skill":
    case "expertise":
    case "proficiency": return <FiniteFields choice={choice} />;
    case "weightedAbility": return <WeightedFields choice={choice} />;
    case "lineage":
    case "variant":
    case "catalog": return <LinkedFields choice={choice} />;
    case "feat":
    case "optionalFeature": return <FamilyFields choice={choice} />;
    case "spell": return <SpellFields choice={choice} catalog={catalog} />;
    case "manual": return <ManualFields choice={choice} />;
  }
}

/**
 * What a player picks when a character gains the option. A choice keeps its key and kind for good:
 * characters store their answers under the key.
 */
export function ChoiceListEditor() {
  const edit = useOptionEdit();
  const { storedChoices } = useOptionLinks();
  const catalog = usePcCatalogAdapter();
  const { choices, kind } = edit.draft;
  const options = kind === "class" || kind === "subclass" || kind === "feat" ? NEW_CHOICES : NEW_CHOICES.filter(entry => entry.value !== "mastery");
  return (
    <Group legend="Choices">
      {choices.map(choice => {
        const lens = entryLens("choices", choice.key);
        const id = idOf(choice);
        return (
          <div key={choice.key} className={styles.entry} role="group" aria-label={choice.label}>
            <div className={styles.entryHead}>
              <span>
                <strong><LiveSpecField spec={textField(lens, "label", { id: `${id}.label`, label: "Choice name" }, { required: true })} alsoTargets={[id]} /></strong>{" "}
                <span className={styles.hint}>{choice.kind === "proficiency" && choice.mastery ? "Weapon mastery" : CHOICE_KIND_LABELS[choice.kind]}</span>
              </span>
              <RemoveLiveEntry label={`Remove choice ${choice.label}`} focusId="choices" onRemove={() => {
                const remaining = choices.filter(entry => entry.key !== choice.key);
                return edit.commit({ choices: remaining, references: withoutDroppedOffers(edit.draft.references, choices, remaining, storedChoices) });
              }} />
            </div>
            <Line label="Picks">
              {"count" in choice && <LiveSpecField spec={numberField(lensOf<typeof choice>(choice.key), "count", { id: `${id}.count`, label: `${choice.label} picks` }, { min: 1, max: PC_CATALOG_LIMITS.entries, required: true })} />}
              <span className={styles.pair}>from level <LiveSpecField spec={numberField(lens, "level", { id: `${id}.level`, label: `${choice.label} level`, placeholder: "any" }, { min: 1, max: PC_CATALOG_LIMITS.level })} /></span>
            </Line>
            {catalog && <ChoiceFields choice={choice} catalog={catalog} />}
          </div>
        );
      })}
      <LiveSelect id="choices" label="Add a choice" value="" prompt="+ Add a choice" options={options} onChange={value => {
        const added = newChoice(value, choices);
        const problem = added && edit.commit({ choices: [...choices, added] });
        if (added && !problem) edit.requestLiveFocus(`choices[${added.key}].label`);
        return problem;
      }} />
    </Group>
  );
}
