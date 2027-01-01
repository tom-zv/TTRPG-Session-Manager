import { isTextSuggestion, type PcCatalogSuggestion, type PcCatalogTextSuggestion } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { sourceOptions } from "../../../api/query/libraryVocabulary.js";
import { AddToList } from "../../sheetEditor/AddToList.js";
import { LiveInput, LiveSelect, LiveSpecField, LiveTokenList, LiveToggle, RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import { SpellSearch } from "../../sheetEditor/SpellSearch.js";
import type { OptionDraft, OptionModes } from "./model/optionDraft.js";
import {
  ABILITY_INCREASES, addRow, distanceField, HIT_DIE_COUNT, numberField, PROFICIENCY_KINDS, proficiencyTokens, removeRow, ruleFields, SENSES,
  sizeTokens, SPEEDS, SUPERIORITY_DICE, SUBCLASS_ENTRY_LEVEL, suggestionLens, textField, withField, type ProficiencyList, type RuleField,
} from "./model/optionFields.js";
import { AbilityToggles, Group, Line } from "./EditorParts.js";
import { ChangesFields } from "./ChangesFields.js";
import { useOptionEdit } from "./OptionEditContext.js";
import { FeatureDiceFields } from "./FeatureDiceFields.js";
import { ResourceFields } from "./ResourceFields.js";
import { SpellcastingFields } from "./SpellcastingFields.js";
import { UsesFields } from "./UsesFields.js";
import styles from "./OptionEditor.module.css";

/** The rules this kind of option has, and any other rule the option already holds. */
export function RulesFields() {
  const { draft } = useOptionEdit();
  const shown = ruleFields(draft);
  const has = (...fields: RuleField[]) => fields.some(field => shown.includes(field));
  return (
    <>
      {has("consumes", "hitDie", "primaryAbilities", "savingThrows", "subclassEntryLevel", "abilityIncreases", "sizes", "speeds", "senses") && (
        <Group legend="Rules">
          {has("consumes") && <ManeuverCost />}
          {has("hitDie") && <HitDie />}
          {has("primaryAbilities") && <AbilityList field="primaryAbilities" label="Primary abilities" noun="primary ability" />}
          {has("savingThrows") && <AbilityList field="savingThrows" label="Saving throws" noun="saving throw" />}
          {has("subclassEntryLevel") && <Line label="Subclass at level"><LiveSpecField spec={SUBCLASS_ENTRY_LEVEL} /></Line>}
          {has("abilityIncreases") && <Line label="Ability increases"><LiveTokenList spec={ABILITY_INCREASES} /></Line>}
          {has("sizes") && <Line label="Sizes"><LiveTokenList spec={sizeTokens()} /><AddToList kind="creatureSize" listName="creature sizes" codes={draft.sizes ?? []} /></Line>}
          {has("speeds") && <Distances map="speeds" label="Speeds (ft.)" modes={SPEEDS} />}
          {has("senses") && <Distances map="senses" label="Senses (ft.)" modes={SENSES} />}
        </Group>
      )}
      {has("startingProficiencies") && <Proficiencies list="startingProficiencies" legend="Proficiencies as a first class" prefix="starting " />}
      {has("multiclassProficiencies") && <Proficiencies list="multiclassProficiencies" legend="Proficiencies when multiclassing" prefix="multiclass " />}
      {has("proficiencies") && <Proficiencies list="proficiencies" legend="Proficiencies" />}
      {has("equipmentSuggestions") && <Suggestions list="equipmentSuggestions" legend="Suggested equipment" noun="Equipment" />}
      {has("spellcasting") && <SpellcastingFields />}
      {has("spellSuggestions") && <Suggestions list="spellSuggestions" legend="Spells it gives" noun="Spell" />}
      {has("changes") && <ChangesFields />}
      {has("featureDice") && <FeatureDiceFields />}
      {has("resources") && <ResourceFields />}
      {has("uses") && <UsesFields />}
    </>
  );
}

function ManeuverCost() {
  const { draft: { consumes = [] }, commit } = useOptionEdit();
  const single = consumes.length === 1 && consumes[0].resourceKey === SUPERIORITY_DICE && consumes[0].amount === 1;
  const label = "Costs one Superiority Die";
  return (
    <Line label="Cost">
      {consumes.length > 0 && !single ? (
        <><button type="button" disabled>{label}</button> Already costs {consumes.map(cost => `${cost.amount} ${cost.resourceKey}`).join(", ")}.</>
      ) : (
        <LiveToggle id="consumes" label={label} text={label} pressed={single}
          onToggle={on => commit({ consumes: on ? [{ resourceKey: SUPERIORITY_DICE, amount: 1 }] : undefined })} />
      )}
    </Line>
  );
}

function HitDie() {
  const { draft, commit } = useOptionEdit();
  return (
    <Line label="Hit die">
      {draft.hitDie && draft.hitDie.count !== 1 && <LiveSpecField spec={HIT_DIE_COUNT} />}
      <LiveSelect
        id="hitDie"
        label="Hit die"
        value={draft.hitDie ? String(draft.hitDie.faces) : ""}
        options={[{ value: "", label: "none" }, ...PC_HIT_DICE.map(faces => ({ value: String(faces), label: `d${faces}` }))]}
        onChange={value => {
          const faces = PC_HIT_DICE.find(die => String(die) === value);
          return commit({ hitDie: faces && { count: draft.hitDie?.count ?? 1, faces } });
        }}
      />
    </Line>
  );
}

function AbilityList({ field, label, noun }: { field: "primaryAbilities" | "savingThrows"; label: string; noun: string }) {
  const { draft, commit } = useOptionEdit();
  const chosen: readonly string[] = draft[field] ?? [];
  return (
    <Line label={label}>
      <AbilityToggles id={field} noun={noun} pressed={ability => chosen.includes(ability)} onToggle={(ability, on) => {
        const next = on ? [...chosen, ability] : chosen.filter(entry => entry !== ability);
        return commit({ [field]: next.length > 0 ? next as PcAbility[] : undefined });
      }} />
    </Line>
  );
}

function Distances({ map, label, modes }: { map: "speeds" | "senses"; label: string; modes: readonly string[] }) {
  return (
    <Line label={label}>
      {modes.map(mode => <span key={mode} className={styles.pair}>{mode} <LiveSpecField spec={distanceField(map, mode)} /></span>)}
    </Line>
  );
}

function Proficiencies({ list, legend, prefix }: { list: ProficiencyList; legend: string; /** Tells two lists' fields apart by name. */ prefix?: string }) {
  const { draft } = useOptionEdit();
  return (
    <Group legend={legend}>
      {PROFICIENCY_KINDS
        // A class has its own saving throws field.
        .filter(({ kind }) => kind !== "save" || list === "proficiencies" || draft[list]?.some(entry => entry.kind === kind))
        .map(({ kind, label }) => <Line key={kind} label={label}><LiveTokenList spec={proficiencyTokens(list, kind, prefix)} /></Line>)}
    </Group>
  );
}

const SPELL_MODES = [
  { value: "", label: "prepared (default)" }, { value: "prepared", label: "always prepared" }, { value: "known", label: "known" },
  { value: "innate", label: "innate" }, { value: "expanded", label: "added to the list only" },
];

/** Spells or equipment named by the option, one row each. */
function Suggestions({ list, legend, noun }: { list: "spellSuggestions" | "equipmentSuggestions"; legend: string; noun: "Spell" | "Equipment" }) {
  const edit = useOptionEdit();
  const spells = list === "spellSuggestions";
  const rows = edit.draft[list] ?? [];
  const sources = sourceOptions();
  const add = (row: PcCatalogSuggestion) => {
    const { patch, modes } = addRow(list, row, edit.draft, edit.modes);
    return edit.commit(patch, modes);
  };
  return (
    <Group legend={legend}>
      {rows.map((row, index) => {
        const key = edit.modes[list][index];
        const id = `${list}[${key}]`;
        const place = `${noun} ${index + 1}`;
        const remove = (
          <RemoveLiveEntry label={`Remove ${("name" in row ? row.name : row.label) || place}`} focusId={list} onRemove={() => {
            const { patch, modes } = removeRow(list, key, edit.draft, edit.modes);
            return edit.commit(patch, modes);
          }} />
        );
        if (isTextSuggestion(row)) {
          // Equipment that names no item ("Musical instrument", "11 GP"): it keeps its text and has no source.
          const lens = suggestionLens<PcCatalogTextSuggestion>(list, key);
          return (
            <div key={key} className={styles.suggestion} role="group" aria-label={place}>
              <strong><LiveSpecField spec={textField(lens, "label", { id: `${id}.label`, label: `${place} text` }, { required: true })} alsoTargets={[id]} /></strong>
              <span className={styles.pair}>× <LiveSpecField spec={numberField(lens, "quantity", { id: `${id}.quantity`, label: `${place} quantity`, placeholder: "1" }, { min: 1, max: 999 })} /></span>
              <span className={styles.pair}>package <LiveSpecField spec={textField(lens, "group", { id: `${id}.group`, label: `${place} package`, placeholder: "none" })} /></span>
              {remove}
            </div>
          );
        }
        const lens = suggestionLens<PcCatalogSuggestion>(list, key);
        return (
          <div key={key} className={styles.suggestion} role="group" aria-label={place}>
            <strong><LiveSpecField spec={textField(lens, "name", { id: `${id}.name`, label: `${place} name` }, { required: true })} alsoTargets={[id]} /></strong>
            <span className={styles.pair}>source <LiveSpecField spec={textField(lens, "source", { id: `${id}.source`, label: `${place} source`, suggestions: sources }, { required: true, max: PC_CATALOG_LIMITS.source })} /></span>
            {(spells || row.level !== undefined) && (
              <span className={styles.pair}>from level <LiveSpecField spec={numberField(lens, "level", { id: `${id}.level`, label: `${place} level`, placeholder: "any" }, { min: 0, max: 20 })} /></span>
            )}
            {(spells || row.mode !== undefined) && (
              <LiveSelect id={`${id}.mode`} label={`${place} use`} value={row.mode ?? ""} options={SPELL_MODES}
                onChange={mode => edit.commit(lens.set(withField(row, "mode", (mode || undefined) as PcCatalogSuggestion["mode"]), edit.draft, edit.modes))} />
            )}
            {(!spells || row.quantity !== undefined) && (
              <span className={styles.pair}>× <LiveSpecField spec={numberField(lens, "quantity", { id: `${id}.quantity`, label: `${place} quantity`, placeholder: "1" }, { min: 1, max: 999 })} /></span>
            )}
            <span className={styles.pair}>package <LiveSpecField spec={textField(lens, "group", { id: `${id}.group`, label: `${place} package`, placeholder: "none" })} /></span>
            <span className={styles.pair}>note <LiveSpecField spec={textField(lens, "label", { id: `${id}.label`, label: `${place} note`, placeholder: "none" })} /></span>
            {remove}
          </div>
        );
      })}
      {spells ? (
        <SpellSearch label="Add a spell" placeholder="+ Add a spell" allowUnknown onPick={spell => {
          if (edit.claim()) add({ name: spell.name, source: spell.source ?? edit.draft.source });
        }} />
      ) : (
        <LiveInput<OptionDraft, OptionModes>
          id={list}
          label="Add equipment"
          placeholder="+ Add equipment"
          add
          read={() => ""}
          parse={(text, draft, modes) => text.trim()
            ? { ok: true, ...addRow(list, { name: text.trim().slice(0, PC_CATALOG_LIMITS.name), source: draft.source }, draft, modes) }
            : { ok: true, patch: {} }}
        />
      )}
    </Group>
  );
}
