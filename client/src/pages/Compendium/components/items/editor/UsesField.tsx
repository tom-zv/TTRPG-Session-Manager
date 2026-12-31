import { useMemo } from "react";
import { ITEM_USE_LIMITS as LIMITS, validateItemUses, type ItemUse } from "shared/domain/dnd5e/itemUse.js";
import { USE_ABILITIES } from "shared/domain/dnd5e/useRules.js";
import { printedNeeds } from "shared/domain/dnd5e/featureUse.js";
import { fail, type FieldSpec } from "../../sheetEditor/fieldSpec.js";
import { LiveInput, LiveSelect, LiveSpecField, LiveToggle, RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import { Line } from "../../options/editor/EditorParts.js";
import { newEntryKey, parseWhole, withField } from "../../options/editor/model/optionFields.js";
import { RulesEditContext, type RulesEdit } from "../../useRules/RulesEdit.js";
import { UseRulesFields } from "../../useRules/UseRulesFields.js";
import { useActiveItemEdit } from "./ItemEditContext.js";
import type { ItemDraft } from "./model/itemDraft.js";
import type { ItemModes } from "./model/fields.js";
import parts from "../../options/editor/OptionEditor.module.css";
import styles from "../Items.module.css";

const TIMINGS = [{ value: "", label: "none of its own" }, { value: "action", label: "action" }, { value: "bonus action", label: "bonus action" }, { value: "reaction", label: "reaction" }];
const COSTS = [{ value: "", label: "nothing" }, { value: "charges", label: "charges of the item" }, { value: "one", label: "one of the item" }];
type NumberKey = "dc" | "attack";

/** What the item lets whoever carries it do. Each use is edited with the parts of a spell's cast. */
export function ItemUsesField() {
  const { draft: { uses = [] }, record } = useActiveItemEdit();
  return (
    <section className={styles.section} aria-label="Uses in a fight">
      <h3>Uses in a fight</h3>
      {!uses.length && record.family && <p className={styles.hint}>Without uses of its own it has those of {record.family.name}.</p>}
      <div className={parts.editor}>
        {uses.map((use, index) => <UseFields key={use.key} use={use} index={index} />)}
        <LiveInput<ItemDraft, ItemModes>
          id="uses"
          label="Add a use"
          placeholder="+ use by name"
          add
          read={() => ""}
          parse={(text, { uses: stored = [] }) => {
            const name = text.trim();
            if (!name) return { ok: true, patch: {} };
            if (name.length > LIMITS.name) return fail("That name is too long.");
            if (stored.length >= LIMITS.uses) return fail(`At most ${LIMITS.uses} uses.`);
            return { ok: true, patch: { uses: [...stored, { key: newEntryKey(name.slice(0, 50), stored, "use"), name, steps: [] }] } };
          }}
        />
      </div>
    </section>
  );
}

function UseFields({ use, index }: { use: ItemUse; index: number }) {
  const { draft, commit } = useActiveItemEdit();
  const { key, name, timing, cost, dc, attack } = use;
  const id = `uses.${index}`;
  const placed = (change: (latest: ItemUse) => ItemUse) => (latest: ItemDraft) => ({ uses: latest.uses?.map(entry => entry.key === key ? change(entry) : entry) });
  const change = (next: ItemUse) => commit(placed(() => next));
  /** One value of the use, read and written by its key, so that text typed before another use went still finds it. */
  const field = (extra: Pick<FieldSpec<ItemDraft>, "id" | "label" | "placeholder" | "inputMode">, read: (use: ItemUse) => string, parse: (text: string, use: ItemUse) => ItemUse | { error: string }): FieldSpec<ItemDraft, ItemModes> => {
    const find = (from: ItemDraft) => from.uses?.find(entry => entry.key === key);
    return { ...extra, read: from => { const now = find(from); return now ? read(now) : ""; }, parse: (text, from) => {
      const now = find(from), next = now ? parse(text.trim(), now) : { error: "This use was removed." };
      return "error" in next ? fail(next.error) : { ok: true, patch: placed(() => next)(from) };
    } };
  };
  const numberOf = (kind: NumberKey, label: string, min: number) => field({ id: `${id}.${kind}`, label: `${name} ${label}`, placeholder: "none, a number, or Dex" },
    value => String(value[kind] ?? ""), (text, value) => {
      const ability = USE_ABILITIES.find(known => known === text.toLowerCase());
      if (ability) return withField(value, kind, ability);
      const parsed = text ? parseWhole(text, min, LIMITS[kind]) : undefined;
      return typeof parsed === "object" ? parsed : withField(value, kind, parsed);
    });
  const rules = useMemo((): RulesEdit => {
    const { effect, note } = use;
    const place = ({ effect: _effect, note: _note, ...rest }: ItemUse, { steps, effect: left, note: said }: RulesEdit["rules"]): ItemUse =>
      ({ ...rest, steps, ...(left && { effect: left }), ...(said !== undefined && { note: said }) });
    return {
      owner: "item", id, name, before: `${id}.name`, level: 0, duration: "",
      rules: { steps: use.steps, ...(effect && { effect }), ...(note !== undefined && { note }) },
      validate: next => {
        const checked = validateItemUses([place(use, next)]);
        return checked.ok ? { ok: true, value: next } : { ok: false, issues: checked.issues.map(issue => ({ ...issue, path: issue.path.replace(/^0\./, "") })) };
      },
      commit: edit => commit(latest => ({ uses: latest.uses?.map(entry => entry.key === key ? place(entry, edit(entry)) : entry) })),
    };
  }, [use, id, key, name, commit]);
  const needs = printedNeeds(use);
  const missing = [...needs.dc && dc === undefined ? ["Enter the DC of its save."] : [], ...needs.attack && attack === undefined ? ["Enter its attack bonus."] : [],
    ...cost?.charges && !draft.charges ? ["Give the item charges with “+ stat”."] : []];
  return (
    <div className={parts.entry} role="group" aria-label={name}>
      <div className={parts.entryHead}>
        <strong><LiveSpecField alsoTargets={[id]} spec={field({ id: `${id}.name`, label: "Use name" }, value => value.name,
          (text, value) => !text ? { error: "Enter a name." } : text.length > LIMITS.name ? { error: "That name is too long." } : { ...value, name: text })} /></strong>
        <RemoveLiveEntry label={`Remove use ${name}`} focusId="uses" onRemove={() => commit(latest => ({ uses: latest.uses?.filter(entry => entry.key !== key) }))} />
      </div>
      <Line label="Takes">
        <LiveSelect id={`${id}.timing`} label={`${name} takes`} value={timing ?? ""} options={TIMINGS}
          onChange={value => change(withField(use, "timing", (value || undefined) as ItemUse["timing"]))} />
      </Line>
      <Line label="Costs">
        <LiveSelect id={`${id}.cost`} label={`${name} costs`} value={cost ? cost.one ? "one" : "charges" : ""} options={COSTS}
          onChange={value => change(withField(use, "cost", value === "one" ? { one: true } : value ? { charges: 1 } : undefined))} />
        {cost?.charges && <span className={parts.pair}>× <LiveSpecField spec={field({ id: `${id}.cost.charges`, label: `${name} charges`, inputMode: "numeric" },
          value => String(value.cost?.charges ?? ""), (text, value) => {
            const charges = parseWhole(text, 1, LIMITS.charges);
            return typeof charges === "number" ? { ...value, cost: { charges } } : charges;
          })} /></span>}
      </Line>
      <Line label="Save DC"><LiveSpecField spec={numberOf("dc", "save DC", 1)} /></Line>
      <Line label="Attack bonus"><LiveSpecField spec={numberOf("attack", "attack bonus", -LIMITS.attack)} /></Line>
      <Line label="Concentration">
        <LiveToggle id={`${id}.concentration`} label={`${name} takes concentration`} text="takes concentration" pressed={use.concentration === true}
          onToggle={on => change(withField(use, "concentration", on || undefined))} />
      </Line>
      <Line label="Per turn">
        <LiveToggle id={`${id}.limit`} label={`${name} can be used once per turn`} text="once" pressed={use.limit === "turn"}
          onToggle={on => change(withField(use, "limit", on ? "turn" : undefined))} />
      </Line>
      <RulesEditContext value={rules}><UseRulesFields /></RulesEditContext>
      {missing.length > 0 && <span className={parts.hint} role="note">{missing.join(" ")} Without that nobody can make this use.</span>}
    </div>
  );
}
