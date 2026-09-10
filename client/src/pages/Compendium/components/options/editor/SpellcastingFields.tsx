import type { PcCatalogSpellcasting, PcPactSlots, PcProgressionTable } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcClass } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { Button } from "src/components/Button/Button.js";
import { LiveSelect, LiveSpecField, LiveToggle } from "../../sheetEditor/live/LiveField.js";
import { FACTOR_SUGGESTIONS, formatFactor, parseFactor, WEIGHT_SUGGESTIONS } from "./model/fractions.js";
import { ABILITY_OPTIONS, lensField, spellcastingLens, withField, type Lens } from "./model/optionFields.js";
import { NUMBER_CELL, PACT_CELL, SLOTS_CELL, TABLE_LEVELS } from "./model/progressionTable.js";
import { Group, Line } from "./EditorParts.js";
import { useOptionEdit } from "./OptionEditContext.js";
import { FormulaFill, ProgressionTableInput } from "./ProgressionTableInput.js";
import styles from "./OptionEditor.module.css";

type Progression = PcCatalogSpellcasting["progression"];
const PROGRESSIONS: Array<{ value: Progression | ""; label: string }> = [
  { value: "", label: "no spellcasting" },
  { value: "full", label: "full caster" },
  { value: "half", label: "half caster" },
  { value: "third", label: "third caster" },
  { value: "pact", label: "Pact Magic" },
  { value: "custom", label: "custom slot table" },
  { value: "none", label: "casts without slots" },
];
const PREPARATIONS = [
  { value: "prepared", label: "prepares spells" }, { value: "known", label: "knows spells" }, { value: "none", label: "neither" },
];
const LEVELS = Array.from({ length: TABLE_LEVELS }, (_, index) => index + 1);

/** The rules' own answer at each level, so a filled table always matches the built-in progression. */
const castingAt = (level: number, progression: Progression) =>
  classCasting({ level, rules: { spellcasting: { progression, preparation: "none" } } } as PcClass);
const slotsLike = (progression: "full" | "half" | "third") => LEVELS.map(level => [...castingAt(level, progression).ownSlots]);
const warlockSlots = () => LEVELS.map(level => castingAt(level, "pact").pact ?? PACT_CELL.empty);

type TableKey = "cantripsByLevel" | "countByLevel" | "slotsByLevel" | "pactByLevel";
const tableLens = <T,>(key: TableKey): Lens<{ table: T[] | undefined }> => ({
  get: (draft, modes) => {
    const value = spellcastingLens.get(draft, modes);
    return value && { table: value[key] as T[] | undefined };
  },
  set: ({ table }, draft, modes) => {
    const value = spellcastingLens.get(draft, modes);
    return value ? spellcastingLens.set(withField(value, key, table as PcCatalogSpellcasting[TableKey]), draft, modes) : {};
  },
});
const CANTRIPS = tableLens<PcProgressionTable[number]>("cantripsByLevel");
const COUNTS = tableLens<PcProgressionTable[number]>("countByLevel");
const SLOTS = tableLens<number[]>("slotsByLevel");
const PACT = tableLens<PcPactSlots>("pactByLevel");

const WEIGHT = lensField(spellcastingLens, { id: "spellcasting.multiclassWeight", label: "Multiclass weight", placeholder: "0", suggestions: WEIGHT_SUGGESTIONS },
  value => value.multiclassWeight === undefined ? "" : formatFactor(value.multiclassWeight),
  (text, value) => {
    const weight = text ? parseFactor(text) : undefined;
    return text && (weight === undefined || weight > 1) ? { error: "Enter a fraction from 0 to 1, such as ⅓." } : withField(value, "multiclassWeight", weight);
  });
const COUNT_FACTOR = lensField(spellcastingLens, { id: "spellcasting.countFormula.levelFactor", label: "Spell count level factor", suggestions: FACTOR_SUGGESTIONS },
  value => value.countFormula ? formatFactor(value.countFormula.levelFactor) : "",
  (text, value) => {
    const levelFactor = parseFactor(text);
    if (levelFactor === undefined || levelFactor > 100) return { error: "Enter a factor such as ½ or 1." };
    return value.countFormula ? { ...value, countFormula: { ...value.countFormula, levelFactor } } : value;
  });

/** What another progression does not use is dropped with the switch; Undo brings it back. */
const switchProgression = (value: PcCatalogSpellcasting, progression: Progression): PcCatalogSpellcasting => {
  let next: PcCatalogSpellcasting = { ...value, progression };
  if (progression !== "custom") next = withField(withField(next, "slotsByLevel", undefined), "multiclassWeight", undefined);
  else if (!next.slotsByLevel) next.slotsByLevel = slotsLike(value.progression === "half" || value.progression === "third" ? value.progression : "full");
  if (progression !== "pact") next = withField(next, "pactByLevel", undefined);
  if (progression !== "half" && progression !== "third" && progression !== "custom") next = withField(next, "roundUp", undefined);
  return next;
};

/** How the option casts: its slots, ability, cantrips and prepared or known spells. */
export function SpellcastingFields() {
  const edit = useOptionEdit();
  const { draft, commit } = edit;
  const casting = draft.spellcasting;
  const change = (value: PcCatalogSpellcasting) => commit(spellcastingLens.set(value, draft, edit.modes));
  const setProgression = (text: string): string | undefined => {
    if (!text) return commit({ spellcasting: undefined });
    const progression = text as Progression;
    return change(switchProgression(casting ?? { progression, preparation: progression === "none" ? "none" : "prepared" }, progression));
  };
  const { preparation = "none" } = casting ?? {};
  const spells = preparation === "known" ? "Known spells" : "Prepared spells";
  return (
    <Group legend="Spellcasting">
      <Line label="Progression">
        <LiveSelect id="spellcasting.progression" alsoTargets={["spellcasting"]} label="Spellcasting progression" value={casting?.progression ?? ""} options={PROGRESSIONS} onChange={setProgression} />
      </Line>
      {(casting || draft.spellcastingAbility !== undefined) && (
        <Line label="Ability">
          <LiveSelect
            id="spellcasting.ability"
            alsoTargets={["spellcastingAbility"]}
            label="Spellcasting ability"
            value={casting?.ability ?? draft.spellcastingAbility ?? ""}
            options={[{ value: "", label: "none" }, ...ABILITY_OPTIONS]}
            // Without a block the option keeps its older field: a new block would replace the class's built-in rules.
            onChange={ability => casting
              ? commit({ spellcasting: withField(casting, "ability", (ability || undefined) as PcAbility | undefined), spellcastingAbility: undefined })
              : commit({ spellcastingAbility: ability || undefined })}
          />
        </Line>
      )}
      {casting && (
        <>
          {(["half", "third", "custom"].includes(casting.progression) || casting.roundUp !== undefined) && (
            <Line label="Multiclass">
              {/* Only a half or third progression reads its own slots from this; a custom one has its slot table. */}
              {casting.progression === "half" || casting.progression === "third" ? (
                <>
                  <LiveToggle id="spellcasting.roundUp" label="Slots from level 1 (2024 half casters)" text="slots from level 1" pressed={casting.roundUp === true}
                    onToggle={on => change(withField(casting, "roundUp", on || undefined))} />
                  <span className={styles.hint}>Rounds the caster level up instead of down, so slots start at level 1.</span>
                </>
              ) : (
                <LiveToggle id="spellcasting.roundUp" label="Round the caster level up" text="round up" pressed={casting.roundUp === true}
                  onToggle={on => change(withField(casting, "roundUp", on || undefined))} />
              )}
              {(casting.progression === "custom" || casting.multiclassWeight !== undefined) && (
                <span className={styles.pair}>each level counts as <LiveSpecField spec={WEIGHT} /> of a full caster level</span>
              )}
            </Line>
          )}
          {(casting.progression === "custom" || casting.slotsByLevel) && (
            <ProgressionTableInput id="spellcasting.slotsByLevel" label="Spell slots" lens={SLOTS} codec={SLOTS_CELL} required={casting.progression === "custom"} fill={apply => (
              <>
                {(["full", "half", "third"] as const).map(kind => <Button key={kind} size="sm" onClick={() => apply(slotsLike(kind))}>Fill like a {kind} caster</Button>)}
                <span className={styles.hint}>Slots by spell level, such as 4/3/2.</span>
              </>
            )} />
          )}
          {(casting.progression === "pact" || casting.pactByLevel) && (
            <ProgressionTableInput id="spellcasting.pactByLevel" label="Pact slots" lens={PACT} codec={PACT_CELL} fill={apply => (
              <>
                <Button size="sm" onClick={() => apply(warlockSlots())}>Fill like a Warlock</Button>
                <span className={styles.hint}>Slots@slot level, such as 2@3. Empty uses the Warlock table.</span>
              </>
            )} />
          )}
          <ProgressionTableInput id="spellcasting.cantripsByLevel" label="Cantrips" lens={CANTRIPS} codec={NUMBER_CELL} fill={apply => <FormulaFill label="Cantrips" onFill={apply} />} />
          <Line label="Spells">
            <LiveSelect id="spellcasting.preparation" label="Spell preparation" value={casting.preparation} options={PREPARATIONS}
              onChange={value => change({ ...casting, preparation: value as PcCatalogSpellcasting["preparation"] })} />
            <LiveToggle id="spellcasting.ritualCasting" label="Ritual casting" text="ritual casting" pressed={casting.ritualCasting === true}
              onToggle={on => change(withField(casting, "ritualCasting", on || undefined))} />
          </Line>
          {(preparation !== "none" || casting.countByLevel) && (
            <ProgressionTableInput id="spellcasting.countByLevel" label={spells} lens={COUNTS} codec={NUMBER_CELL} fill={apply => <FormulaFill label={spells} onFill={apply} />} />
          )}
          {(preparation !== "none" || casting.countFormula) && (
            <Line label="Or a formula">
              <LiveSelect
                id="spellcasting.countFormula"
                label="Spell count ability"
                value={casting.countFormula?.ability ?? ""}
                options={[{ value: "", label: "none" }, ...ABILITY_OPTIONS]}
                onChange={ability => change(withField(casting, "countFormula", ability
                  ? { ability: ability as PcAbility, levelFactor: casting.countFormula?.levelFactor ?? 1 } : undefined))}
              />
              {casting.countFormula && <span className={styles.pair}>modifier + level × <LiveSpecField spec={COUNT_FACTOR} />{casting.countByLevel && " (the table above is used instead)"}</span>}
            </Line>
          )}
        </>
      )}
    </Group>
  );
}
