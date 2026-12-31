import { useMemo } from "react";
import { FEATURE_USE_LIMITS as LIMITS, printedNeeds, validateFeatureUses, type FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { LiveInput, LiveSelect, LiveSpecField, LiveToggle, RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import { RulesEditContext, type RulesEdit } from "../../useRules/RulesEdit.js";
import { UseRulesFields } from "../../useRules/UseRulesFields.js";
import { Group, Line } from "./EditorParts.js";
import { entryLens, lensField, newEntryKey, parseWhole, ruleFields, textField, withField } from "./model/optionFields.js";
import type { OptionDraft, OptionModes } from "./model/optionDraft.js";
import { useOptionEdit } from "./OptionEditContext.js";
import styles from "./OptionEditor.module.css";

const TIMINGS = [{ value: "", label: "none of its own" }, { value: "action", label: "action" }, { value: "bonus action", label: "bonus action" }, { value: "reaction", label: "reaction" }];

/** The numbers a use rests on that no card of this option can show, whoever holds it. */
function missingNumbers(draft: OptionDraft, use: FeatureUse): string[] {
  const needs = printedNeeds(use), prints = (kind: "dice" | "dc" | "attack") => draft.featureValues?.some(value => value.kind === kind);
  return [
    ...(needs.dice && !draft.featureDice?.length && !prints("dice")
      ? [`The card prints no dice. ${ruleFields(draft).includes("featureDice") ? "Enter them under Feature dice" : "Write the amount in the step instead"}.`] : []),
    ...(needs.dc && !prints("dc") ? ["The feature prints no DC."] : []),
    ...(needs.attack && !prints("attack") ? ["The feature prints no attack bonus."] : []),
  ];
}

/** What the feature lets its holder do. Each use is edited with the parts of a spell's cast. */
export function UsesFields() {
  const { draft: { uses = [] } } = useOptionEdit();
  return (
    <Group legend="Uses in a fight">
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
      owner: "feature", id, name, before: `${id}.name`, level: 0, duration: "",
      rules: { steps: use.steps, ...(effect && { effect }), ...(note !== undefined && { note }) },
      validate: next => {
        const checked = validateFeatureUses([place(use, next)]);
        return checked.ok ? { ok: true, value: next } : { ok: false, issues: checked.issues.map(issue => ({ ...issue, path: issue.path.replace(/^0\./, "") })) };
      },
      commit: change => commit(latest => ({ uses: latest.uses?.map(entry => entry.key === key ? place(entry, change(entry)) : entry) })),
    };
  }, [use, id, key, name, commit]);
  const missing = missingNumbers(draft, use);
  const pools = draft.resources?.map(resource => ({ value: resource.key, label: resource.label }));
  return (
    <div className={styles.entry} role="group" aria-label={name}>
      <div className={styles.entryHead}>
        <strong><LiveSpecField spec={textField(lens, "name", { id: `${id}.name`, label: "Use name" }, { required: true, max: LIMITS.name })} alsoTargets={[id]} /></strong>
        <RemoveLiveEntry label={`Remove use ${name}`} focusId="uses" onRemove={() => commit(({ uses: stored }) => {
          const rest = stored?.filter(entry => entry.key !== key);
          return { uses: rest?.length ? rest : undefined };
        })} />
      </div>
      <Line label="Takes">
        <LiveSelect id={`${id}.timing`} label={`${name} takes`} value={timing ?? ""} options={TIMINGS}
          onChange={value => change(withField(use, "timing", (value || undefined) as FeatureUse["timing"]))} />
      </Line>
      <Line label="Costs">
        <LiveSpecField spec={lensField(lens, { id: `${id}.cost.pool`, label: `${name} counter`, placeholder: "nothing", suggestions: pools },
          value => value.cost?.pool ?? "", (text, value) => text.length > LIMITS.key ? { error: `Use at most ${LIMITS.key} characters.` }
            : withField(value, "cost", text ? { pool: text, amount: value.cost?.amount ?? 1 } : undefined))} alsoTargets={[`${id}.cost`]} />
        {cost && (
          <span className={styles.pair}>× <LiveSpecField spec={lensField(lens, { id: `${id}.cost.amount`, label: `${name} price`, inputMode: "numeric" },
            value => String(value.cost?.amount ?? ""), (text, value) => {
              const amount = parseWhole(text, 1, LIMITS.amount);
              return typeof amount === "number" ? { ...value, cost: value.cost && { ...value.cost, amount } } : amount;
            })} /></span>
        )}
      </Line>
      <Line label="Concentration">
        <LiveToggle id={`${id}.endsConcentration`} label={`${name} ends the user’s concentration`} text="ends the user’s concentration" pressed={use.endsConcentration === true}
          onToggle={on => change(withField(use, "endsConcentration", on || undefined))} />
      </Line>
      <RulesEditContext value={rules}><UseRulesFields /></RulesEditContext>
      {missing.length > 0 && <span className={styles.hint} role="note">{missing.join(" ")} Without that nobody can make this use.</span>}
    </div>
  );
}
