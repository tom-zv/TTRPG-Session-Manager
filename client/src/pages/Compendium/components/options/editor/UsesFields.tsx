import { useMemo } from "react";
import type { PcCatalogFeatureValue } from "shared/DTO/pcCatalog/types.js";
import { FEATURE_USE_LIMITS as LIMITS, printedNeeds, resultsAtOnce, validateFeatureUses, slotText, type FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { LiveInput, LiveSelect, LiveSpecField, LiveToggle, RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import { RulesEditContext, type RulesEdit } from "../../useRules/RulesEdit.js";
import { UseRulesFields } from "../../useRules/UseRulesFields.js";
import { AbilityToggles, Group, Line } from "./EditorParts.js";
import { optionHost } from "./model/changeHosts.js";
import { entryLens, lensField, newEntryKey, parseWhole, ruleFields, textField, withField } from "./model/optionFields.js";
import { isFilledValue, type OptionDraft, type OptionModes } from "./model/optionDraft.js";
import { useOptionEdit } from "./OptionEditContext.js";
import { requirementsForUse } from "../answerText.js";
import styles from "./OptionEditor.module.css";

const TIMINGS = [{ value: "", label: "none of its own" }, { value: "action", label: "action" }, { value: "bonus action", label: "bonus action" }, { value: "reaction", label: "reaction" }];

const PRICES = [{ value: "each", label: "for each use" }, { value: "per", label: "by what it does" }];
const PER = { hp: "Hit Point", condition: "condition ended" };
/** A price for whatever the use has that can be paid for. */
const priced = (use: FeatureUse) => {
  const results = resultsAtOnce(use), ends = results.some(result => result.kind === "end" && result.conditions);
  const heals = results.some(result => result.kind === "heal" && result.amount !== "full");
  return { ...((heals || !ends) && { hp: 1 }), ...(ends && { condition: 1 }) };
};

/** The numbers a use rests on that no card of this option can show, whoever holds it. */
function missingNumbers(draft: OptionDraft, use: FeatureUse): string[] {
  const needs = printedNeeds(use), prints = (kind: "dice" | "number" | "dc" | "attack") => draft.featureValues?.some(value => value.kind === kind && isFilledValue(value));
  return [
    ...(needs.dice && !draft.featureDice?.length && !prints("dice") && !prints("number")
      ? [`The card prints no dice. ${ruleFields(draft).includes("featureDice") ? "Enter them under Feature dice" : "Write the amount in the step instead"}.`] : []),
    ...(needs.dc && !prints("dc") ? ["The card prints no DC. Choose its ability under Save DC."] : []),
    ...(needs.attack && !prints("attack") ? ["The card prints no attack bonus. Choose its ability under Attack bonus."] : []),
  ];
}

type Bonus = Extract<PcCatalogFeatureValue, { kind: "dc" | "attack" }>;
const BONUS = { dc: { label: "Save DC", sum: "8 + Proficiency +" }, attack: { label: "Attack bonus", sum: "Proficiency +" } };

/** The save DC or the attack bonus that the feature's card prints and its uses rest on. Without an ability it is left out on save, and until then keeps what no field here shows. */
function CardNumber({ kind }: { kind: Bonus["kind"] }) {
  const { draft: { uses, featureValues = [] }, commit } = useOptionEdit();
  const { label, sum } = BONUS[kind];
  const stored = featureValues.filter((value): value is Bonus => value.kind === kind);
  if (!stored.length && !uses?.length) return null;
  const rows: Bonus[] = stored.length ? stored : [{ kind, abilities: [] }];
  return rows.map((row, index) => {
    const id = `featureValues.${kind}.${index}`, name = row.label ? `${row.label} ${label}` : label;
    const change = (next: Bonus) =>
      commit({ featureValues: stored.length ? featureValues.map(value => value === row ? next : value) : [...featureValues, next] });
    return (
      <Line key={id} label={name}>
        <span className={styles.pair}>{sum}</span>
        <AbilityToggles id={id} noun={name} pressed={ability => row.abilities.includes(ability)}
          onToggle={(ability, on) => change({ ...row, abilities: on ? [...row.abilities, ability] : row.abilities.filter(entry => entry !== ability) })} />
        {row.kind === "dc" && row.abilities.length > 0 && (
          <LiveToggle id={`${id}.spell`} label={`${name} is the class’s spell save DC`} text="the class’s spell save DC" pressed={row.spell === true}
            onToggle={on => change(withField(row, "spell", on || undefined))} />
        )}
        {row.abilities.length > 1 && <span className={styles.hint}>The highest counts.</span>}
      </Line>
    );
  });
}

/** What the feature lets its holder do. Each use is edited with the parts of a spell's cast. */
export function UsesFields() {
  const { draft: { uses = [] } } = useOptionEdit();
  return (
    <Group legend="Uses in a fight">
      <CardNumber kind="dc" />
      <CardNumber kind="attack" />
      {uses.map(use => <UseFields key={use.key} use={use} />)}
      <LiveInput<OptionDraft, OptionModes>
        id="uses"
        label="Add a use"
        placeholder="+ Add a use by name"
        add
        read={() => ""}
        parse={(text, { uses: stored = [] }) => {
          const name = text.trim();
          if (!name) return { ok: true, patch: {} };
          if (name.length > LIMITS.name) return { ok: false, message: "That name is too long." };
          if (stored.length >= LIMITS.uses) return { ok: false, message: `At most ${LIMITS.uses} uses.` };
          return { ok: true, patch: { uses: [...stored, { key: newEntryKey(name.slice(0, 50), stored, "use"), name, steps: [] }] } };
        }}
      />
    </Group>
  );
}

function UseFields({ use }: { use: FeatureUse }) {
  const { draft, commit } = useOptionEdit();
  const { key, name, timing, cost } = use;
  const id = `uses[${key}]`;
  const lens = useMemo(() => entryLens("uses", key), [key]);
  const change = (next: FeatureUse) => commit(latest => ({ uses: latest.uses?.map(entry => entry.key === key ? next : entry) }));
  const rules = useMemo((): RulesEdit => {
    const { effect, note } = use;
    const place = ({ effect: _effect, note: _note, ...rest }: FeatureUse, { steps, effect: left, note: said }: RulesEdit["rules"]): FeatureUse =>
      ({ ...rest, steps, ...(left && { effect: left }), ...(said !== undefined && { note: said }) });
    return {
      owner: "feature", changes: optionHost("feature", draft.kind), id, name, extra: use.with !== undefined, before: `${id}.name`, level: 0, duration: "",
      rules: { steps: use.steps, ...(effect && { effect }), ...(note !== undefined && { note }) },
      validate: next => {
        const checked = validateFeatureUses([place(use, next)]);
        return checked.ok ? { ok: true, value: next } : { ok: false, issues: checked.issues.map(issue => ({ ...issue, path: issue.path.replace(/^0\./, "") })) };
      },
      commit: change => commit(latest => ({ uses: latest.uses?.map(entry => entry.key === key ? place(entry, change(entry)) : entry) })),
    };
  }, [use, id, key, name, draft.kind, commit]);
  const missing = missingNumbers(draft, use);
  const pools = draft.resources?.map(resource => ({ value: resource.key, label: resource.label }));
  const others = draft.uses?.filter(entry => entry.key !== key).map(entry => ({ value: entry.key, label: entry.name }));
  return (
    <div className={styles.entry} role="group" aria-label={name}>
      <div className={styles.entryHead}>
        <strong><LiveSpecField spec={textField(lens, "name", { id: `${id}.name`, label: "Use name" }, { required: true, max: LIMITS.name })} alsoTargets={[id]} /></strong>
        {requirementsForUse(use, draft).map(text => <span key={text} className={styles.hint}>{text}</span>)}
        <RemoveLiveEntry label={`Remove use ${name}`} focusId="uses" onRemove={() => commit(({ uses: stored }) => {
          const rest = stored?.filter(entry => entry.key !== key);
          return { uses: rest?.length ? rest : undefined };
        })} />
      </div>
      <Line label="Takes">
        <LiveSelect id={`${id}.timing`} label={`${name} takes`} value={timing ?? ""} options={TIMINGS}
          onChange={value => change(withField(use, "timing", (value || undefined) as FeatureUse["timing"]))} />
      </Line>
      {/* An extra is free. One that still has a price keeps the line, to take it off. */}
      {(use.with === undefined || cost) && <Line label="Costs">
        <LiveSpecField spec={lensField(lens, { id: `${id}.cost.pool`, label: `${name} counter`, placeholder: "nothing", suggestions: pools },
          value => value.cost?.pool ?? "", (text, value) => text.length > LIMITS.key ? { error: `Use at most ${LIMITS.key} characters.` }
            : withField(value, "cost", text ? { ...value.cost ?? { amount: 1 }, pool: text } : undefined))} alsoTargets={[`${id}.cost`]} />
        {cost && (
          <span className={styles.pair}>× {!cost.per && <LiveSpecField spec={lensField(lens, { id: `${id}.cost.amount`, label: `${name} price`, inputMode: "numeric" },
            value => String(value.cost?.amount ?? ""), (text, value) => {
              const amount = parseWhole(text, 1, LIMITS.amount);
              return typeof amount === "number" ? { ...value, cost: value.cost && { pool: value.cost.pool, amount } } : amount;
            })} />}
            <LiveSelect id={`${id}.cost.per`} label={`${name} is priced`} value={cost.per ? "per" : "each"} options={PRICES}
              onChange={value => change({ ...use, cost: { pool: cost.pool, ...value === "per" ? { per: priced(use) } : { amount: 1 } } })} />
          </span>
        )}
        {cost?.per && (["hp", "condition"] as const).map(kind => (
          <span key={kind} className={styles.pair}><LiveSpecField spec={lensField(lens, { id: `${id}.cost.per.${kind}`, label: `${name} price for each ${PER[kind]}`, inputMode: "numeric", placeholder: "nothing" },
            value => String(value.cost?.per?.[kind] ?? ""), (text, value) => {
              const each = text ? parseWhole(text, 1, LIMITS.amount) : undefined;
              return typeof each === "object" ? each : { ...value, cost: value.cost?.per && { pool: value.cost.pool, per: withField(value.cost.per, kind, each) } };
            })} /> for each {PER[kind]}</span>
        ))}
        {use.slot && <span className={styles.hint}>{use.slot.either ? "Or" : cost ? "And" : "Takes"} {slotText(use.slot)}.</span>}
      </Line>}
      <Line label="Concentration">
        <LiveToggle id={`${id}.concentration`} label={`${name} takes concentration`} text="takes concentration" pressed={use.concentration === true}
          onToggle={on => change(withField(use, "concentration", on || undefined))} />
        <LiveToggle id={`${id}.endsConcentration`} label={`${name} ends the user’s concentration`} text="ends the user’s concentration" pressed={use.endsConcentration === true}
          onToggle={on => change(withField(use, "endsConcentration", on || undefined))} />
      </Line>
      <Line label="Per turn">
        <LiveToggle id={`${id}.limit`} label={`${name} can be used once per turn`} text="once" pressed={use.limit === "turn"}
          onToggle={on => change(withField(use, "limit", on ? "turn" : undefined))} />
      </Line>
      <Line label="One at a time">
        <LiveSpecField spec={textField(lens, "single", { id: `${id}.single`, label: `${name} is one at a time as`, placeholder: "none" }, { max: LIMITS.key })} />
        <span className={styles.hint}>A name in lower-case words joined by hyphens. Its effect ends the user’s earlier one of the same name.</span>
      </Line>
      <Line label="Requires feature">
        <LiveSpecField spec={textField(lens, "requiresFeature", { id: `${id}.requiresFeature`, label: `${name} requires feature`,
          placeholder: "none" }, { max: LIMITS.name })} />
        <LiveSpecField spec={textField(lens, "requiresBook", { id: `${id}.requiresBook`, label: `${name} requires book`,
          placeholder: "any book" }, { max: LIMITS.name })} />
        <span className={styles.hint}>Catalog name of another feature in the same class.</span>
      </Line>
      <Line label="Other uses">
        {(["replaces", "with"] as const).map(field => (
          <span key={field} className={styles.pair}>{field === "with" ? "goes with" : field} <LiveSpecField spec={textField(lens, field, { id: `${id}.${field}`, label: `${name} ${field === "with" ? "goes with" : field}`,
            placeholder: "none", suggestions: others }, { max: LIMITS.key })} /></span>
        ))}
        {(use.with !== undefined || use.always) && <LiveToggle id={`${id}.always`} label={`${name} always comes with it`} text="always" pressed={use.always === true}
          onToggle={on => change(withField(use, "always", on || undefined))} />}
        <span className={styles.hint}>By its key, in this feature or another of the same class. The key of this use is {key}.{use.with !== undefined && " What goes with another use costs nothing of its own."}</span>
      </Line>
      <RulesEditContext value={rules}><UseRulesFields /></RulesEditContext>
      {missing.length > 0 && <span className={styles.hint} role="note">{missing.join(" ")} Without that nobody can make this use.</span>}
    </div>
  );
}
