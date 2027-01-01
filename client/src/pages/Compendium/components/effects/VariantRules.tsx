import { FiPlus } from "react-icons/fi";
import type { EffectPreset, EffectRules } from "shared/DTO/effects/types.js";
import type { ChangeHost } from "shared/domain/dnd5e/changeForm.js";
import type { RulesOwner } from "shared/domain/dnd5e/useRulesText.js";
import { Button } from "src/components/Button/Button.js";
import { replaceAt } from "./effectDraft.js";
import { RuleFields, type RuleIssue } from "./RuleFields.js";
import browser from "../browser/Browser.module.css";
import styles from "./EffectEditor.module.css";

type Rules = EffectRules & Pick<EffectPreset, "variants">;

/** An effect's rules, and those of its variants, one set at a time. `shownKey` is a variant's, or "" for the base. */
export function VariantRules({ rules, change, shownKey, show, owner, host, issue }: {
  rules: Rules; change: (patch: Rules) => void; shownKey: string; show: (key: string) => void; owner?: RulesOwner; host?: ChangeHost; issue?: RuleIssue;
}) {
  const { variants = [] } = rules;
  const shown = variants.findIndex(variant => variant.key === shownKey);
  const variant = shown < 0 ? undefined : variants[shown];
  const editVariant = (patch: Partial<NonNullable<typeof variant>>) =>
    variant && change({ variants: replaceAt(variants, shown, { ...variant, ...patch }) });
  const addVariant = () => {
    const key = crypto.randomUUID?.() ?? `variant-${Date.now()}`;
    change({ variants: [...variants, { key, name: "", rules: {} }] });
    show(key);
  };
  const removeVariant = (key: string) => {
    const left = variants.filter(entry => entry.key !== key);
    change({ variants: left.length > 0 ? left : undefined });
  };

  return <>
    <header>
      <h3>Rules</h3>
      <div className={browser.chips} role="group" aria-label="Rules shown">
        {variants.length > 0 && [{ key: "", name: "Base" }, ...variants].map(entry => {
          const active = entry.key === (variant?.key ?? "");
          return <button key={entry.key} type="button" aria-pressed={active} className={`${browser.chip} ${active ? browser.chipActive : ""}`}
            onClick={() => show(entry.key)}>{entry.name.trim() || "Unnamed"}</button>;
        })}
        <Button size="sm" variant="ghost" icon={<FiPlus aria-hidden="true" />} onClick={addVariant}>Add variant</Button>
      </div>
    </header>
    {variant ? <fieldset key={variant.key} className={styles.variant}>
      <legend className="visually-hidden">Variant {shown + 1}</legend>
      <div className={styles.variantHead}>
        <label className={styles.field}>Variant name<input required value={variant.name} onChange={e => editVariant({ name: e.target.value })} /></label>
        <Button variant="danger-ghost" onClick={() => removeVariant(variant.key)}>Remove variant</Button>
      </div>
      <RuleFields rules={variant.rules} base={rules} owner={owner} host={host} issue={issue} change={patch => editVariant({ rules: { ...variant.rules, ...patch } })} />
    </fieldset> : <RuleFields rules={rules} change={change} owner={owner} host={host} issue={issue} />}
  </>;
}
