import React from "react";
import type { SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import { lyingRules } from "shared/domain/dnd5e/useRules.js";
import { Button } from "src/components/Button/Button.js";
import { FiTrash2 } from "react-icons/fi";
import { replaceAt } from "../effects/effectDraft.js";
import { findIssue } from "../effects/effectIssue.js";
import { DurationFields, type RuleIssue } from "../effects/RuleFields.js";
import { VariantRules } from "../effects/VariantRules.js";
import { PopoverForm } from "../sheetEditor/PopoverForm.js";
import { useEditorState } from "../sheetEditor/SheetEditContext.js";
import { useRulesEdit, type EditedEffect } from "./RulesEdit.js";
import { effectDuration, placeEffect } from "./rulesForm.js";
import browser from "../browser/Browser.module.css";
import effectStyles from "../effects/EffectEditor.module.css";

type Bands = NonNullable<SpellEffect["bySlot"]>;

/** How a higher slot changes the clock, from its level up to the next line. */
const SlotBands: React.FC<{ effect: SpellEffect; level: number; error?: string; change: (bands?: Bands) => void }> = ({ effect, level, error, change }) => {
  const { bySlot: bands = [] } = effect;
  const last = Math.max(level, bands.at(-1)?.from ?? 1);
  const set = (index: number, patch: Partial<Bands[number]>) => change(replaceAt(bands, index, { ...bands[index], ...patch }));
  return (
    <section className={effectStyles.rule}>
      <header><h4>Higher slots</h4><p>When a higher slot makes it last longer</p></header>
      {error && <p role="alert" className={effectStyles.error}>{error}</p>}
      {bands.length > 0 && (
        <ul className={effectStyles.entries}>
          {bands.map((band, index) => (
            <li key={index} className={effectStyles.entry}>
              <div className={effectStyles.entryFields}>
                <label className={effectStyles.sentence}>
                  From slot level
                  <span className={effectStyles.slot}>
                    <input type="number" min="2" max="9" required className={effectStyles.number} value={band.from || ""} onChange={event => set(index, { from: Number(event.target.value) })} />
                  </span>
                </label>
                <DurationFields rules={band} base={effect} change={({ duration }) => set(index, { duration })} />
                <label className={browser.toggle}>
                  <input type="checkbox" checked={band.concentration === false}
                    onChange={event => set(index, { concentration: event.target.checked ? false : undefined })} />
                  Needs no concentration
                </label>
              </div>
              <Button iconOnly size="sm" variant="danger-ghost" aria-label="Remove slot level" icon={<FiTrash2 aria-hidden="true" />}
                onClick={() => change(bands.length > 1 ? bands.toSpliced(index, 1) : undefined)} />
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" disabled={last >= 9} onClick={() => change([...bands, { from: last + 1 }])}>Add slot level</Button>
    </section>
  );
};

/** A number of the card that the effect carries, as the die that a Bard gives away. */
const ShownField: React.FC<{ effect: EditedEffect; change: (patch: Partial<EditedEffect>) => void }> = ({ effect, change }) => (
  <section className={effectStyles.rule}>
    <header><h4>Name</h4><p>What stands beside it on the board</p></header>
    <label className={browser.toggle}>
      <input type="checkbox" checked={effect.shows === "printed"} onChange={event => change({ shows: event.target.checked ? "printed" : undefined })} />
      The dice of the feature’s card
    </label>
  </section>
);

/** What follows once it has ended. The board then tells the table. */
const EndFields: React.FC<{ effect: EditedEffect; error?: string; change: (patch: Partial<EditedEffect>) => void }> = ({ effect, error, change }) => (
  <section className={effectStyles.rule}>
    <header><h4>End</h4><p>What the table is told when it ends</p></header>
    {error && <p role="alert" className={effectStyles.error}>{error}</p>}
    <label className={browser.toggle}>
      <input type="checkbox" checked={!!effect.endsWithoutTempHp} onChange={event => change({ endsWithoutTempHp: event.target.checked || undefined })} />
      Ends when its temporary HP are used up
    </label>
    <label className={browser.toggle}>
      <input type="checkbox" checked={!!effect.losesTempHp} onChange={event => change({ losesTempHp: event.target.checked || undefined })} />
      Temporary HP that are left go when it ends
    </label>
    <label className={effectStyles.field}>
      What to do then
      <textarea rows={2} maxLength={300} value={effect.afterwards ?? ""} onChange={event => change({ afterwards: event.target.value || undefined })} />
    </label>
  </section>
);

/**
 * What a use leaves, in the rule fields of the Effect editor. A new one lasts as long as the spell's Duration
 * says. Nothing reaches the draft until the shared validator passes it.
 */
export const LeftEffectEditor: React.FC = () => {
  const { owner, changes, rules: edited, level, duration, validate, commit } = useRulesEdit();
  const [effect, setEffect] = useEditorState<EditedEffect>("rules.effect", () => edited.effect ?? { duration: effectDuration(duration) });
  const [shownKey, setShownKey] = useEditorState("rules.effect.variant", "");
  const [issue, setIssue] = useEditorState<RuleIssue | null>("rules.effect.issue", null);
  const change = (patch: Partial<EditedEffect>) => {
    setEffect(current => ({ ...current, ...patch }));
    setIssue(null);
  };
  const apply = () => {
    const { bySlot, afterwards, ...rest } = effect, text = afterwards?.trim();
    const rules = { ...rest, ...(text && { afterwards: text }) };
    const found = findIssue({ name: "Effect", ...lyingRules(rules) });
    if (found) {
      setShownKey(found.key);
      setIssue(found);
      return false;
    }
    const placed = placeEffect(edited, bySlot?.length ? { ...rules, bySlot } : rules, validate);
    if (placed.ok) return commit(() => placed.rules) === undefined;
    // Only the slot levels and the text for its end are left to refuse, and they are beside the base's rules.
    const [{ path, message }] = placed.issues;
    setShownKey("");
    setIssue({ field: path.split(".")[0], message: path.endsWith(".duration") ? "Higher slots: enter how long it lasts, as a whole number." : message });
    return false;
  };
  return (
    <PopoverForm onApply={apply} error={issue?.message}>
      <div className={effectStyles.editor}>
        <section className={effectStyles.card}>
          <VariantRules owner={owner} host={changes} rules={effect} change={patch => change(patch as Partial<EditedEffect>)} shownKey={shownKey} show={setShownKey} issue={issue ?? undefined} />
          {shownKey === "" && owner === "spell" && (level > 0 || effect.bySlot) && (
            <SlotBands effect={effect} level={level} error={issue?.field === "bySlot" ? issue.message : undefined}
              change={bySlot => change({ bySlot })} />
          )}
          {shownKey === "" && owner === "feature" && <ShownField effect={effect} change={change} />}
          {shownKey === "" && <EndFields effect={effect} error={issue?.field === "afterwards" ? issue.message : undefined} change={change} />}
        </section>
      </div>
    </PopoverForm>
  );
};
