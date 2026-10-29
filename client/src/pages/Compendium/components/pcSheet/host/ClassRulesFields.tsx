import { useId } from "react";
import type { PcCatalogSpellcasting } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcClass } from "shared/DTO/pcSheets/types.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import styles from "./PcBuildEditor.module.css";

type Progression = Exclude<PcCatalogSpellcasting["progression"], "custom">;
const PROGRESSIONS: { value: Progression; label: string }[] = [
  { value: "none", label: "No spellcasting" },
  { value: "full", label: "Full caster" },
  { value: "half", label: "Half caster" },
  { value: "third", label: "Third caster" },
  { value: "pact", label: "Pact Magic" },
];

type ClassRulesFieldsProps = {
  className: string;
  rules: PcClass["rules"];
  onChange: (rules: NonNullable<PcClass["rules"]>) => void;
  disabled?: boolean;
};

/**
 * The spellcasting block of a custom class (design §6 "Custom entries"): a class typed by the player
 * has no catalog option to copy rules from, so they set them here. With a block, the class name decides
 * nothing; "No spellcasting" keeps an empty block, so a custom class named like an official one does not
 * cast by its name.
 */
export function ClassRulesFields({ className, rules = {}, onChange, disabled }: ClassRulesFieldsProps) {
  const id = useId();
  const casting = rules.spellcasting;
  const progression: Progression = casting && casting.progression !== "custom" ? casting.progression : "none";
  const update = (next: Partial<PcCatalogSpellcasting>) => {
    const merged: PcCatalogSpellcasting = { progression: "full", preparation: "prepared", ...casting, ...next };
    const kept = { ...rules };
    if (merged.progression === "none") delete kept.spellcasting;
    else kept.spellcasting = merged;
    onChange(kept);
  };
  return (
    <fieldset className={styles.subgroup} disabled={disabled}>
      <legend className={styles.subheading}>{className} rules</legend>
      <div className={styles.form}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Spellcasting</span>
          <select id={`${id}-progression`} className={styles.control} value={progression}
            onChange={event => update({ progression: event.target.value as Progression })}>
            {PROGRESSIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </label>
        {casting && progression !== "none" && (
          <>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Ability</span>
              <select className={styles.control} value={casting.ability ?? ""}
                onChange={event => update({ ability: (event.target.value || undefined) as PcAbility | undefined })}>
                <option value="">Choose…</option>
                {ABILITY_KEYS.map(key => <option key={key} value={key}>{key.toUpperCase()}</option>)}
              </select>
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Spells</span>
              <select className={styles.control} value={casting.preparation}
                onChange={event => update({ preparation: event.target.value as PcCatalogSpellcasting["preparation"] })}>
                <option value="prepared">Prepares</option>
                <option value="known">Knows</option>
                <option value="none">No list</option>
              </select>
            </label>
          </>
        )}
      </div>
    </fieldset>
  );
}
