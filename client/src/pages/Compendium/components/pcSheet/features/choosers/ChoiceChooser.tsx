import { useId } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { pcProgressionGrantIds } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { RichText } from "../../../RichText/RichText.js";
import { AbilityChooser } from "./AbilityChooser.js";
import { ChipChooser, skillAbility, type Chip } from "./ChipChooser.js";
import { proficiencyKindOf, valueLabel } from "./valueLabels.js";
import { OptionChooser } from "./OptionChooser.js";
import { SpellChooser } from "./SpellChooser.js";
import { spellFitsFilter } from "./fits.js";
import { linkedOptions, type ChoiceDraft, type Pick } from "./draft.js";
import styles from "./Choosers.module.css";

const HELD_WORDS = "Already proficient";

export type ChoiceChooserProps = {
  definition: PcCatalogChoice;
  draft: ChoiceDraft;
  /** The new draft, already marked as changed. */
  onChange: (draft: ChoiceDraft) => void;
  error?: string;
  /** The character's scores before the choice, so ability tiles show what they become. */
  scores?: Partial<Record<PcAbility, number>>;
  /** Ability choices offer all six abilities, not only the listed ones. */
  anyAbility?: boolean;
  /** Spells the character already holds, by ID, not offered again by a spell choice. */
  heldSpells?: readonly number[];
  /**
   * What the character has already, besides this choice's own picks (N9): a skill or proficiency chip reads
   * "Already proficient" and cannot be pressed. Values are compared without case.
   */
  held?: { skills: ReadonlySet<string>; proficiencies: ReadonlySet<string> };
  disabled?: boolean;
  /** The option the choice is on: a progression pick never offers what it grants outright (`pcProgressionGrantIds`). */
  owner?: { references: PcCatalogOptionDetail["references"] };
};

/**
 * One choice's answer, drawn as the control that fits its kind: ability tiles, chips, a spell or
 * option list, or a text box for what the import cannot express. It presents only; the save's
 * validators and the server decide what is accepted.
 */
export function ChoiceChooser({ definition, draft, onChange, error, scores, anyAbility, heldSpells, held, disabled, owner }: ChoiceChooserProps) {
  const textId = useId();
  const setPicks = (picks: Pick[]) => onChange({ ...draft, picks, dirty: true });
  let body;
  switch (definition.kind) {
    case "weightedAbility":
    case "ability":
      body = <AbilityChooser definition={definition} draft={draft} onChange={onChange} scores={scores} anyAbility={anyAbility} disabled={disabled} />;
      break;
    case "skill":
    case "expertise":
    case "proficiency": {
      const skills = definition.kind !== "proficiency";
      // An Expertise choice raises a skill held already: only a skill or proficiency choice can be wasted on one.
      const has = definition.kind === "skill" ? held?.skills : definition.kind === "proficiency" ? held?.proficiencies : undefined;
      const chips: Chip[] = definition.values.map(value => ({
        pick: { key: value.value, label: valueLabel(value.label, proficiencyKindOf(definition.label)) },
        hint: skills ? skillAbility(value.value, value.label) : undefined,
        item: value.item,
        ...(has && [value.value, value.label].some(name => has.has(name.trim().toLowerCase())) ? { held: HELD_WORDS } : {}),
      }));
      body = <ChipChooser label={definition.label} count={definition.count} picks={draft.picks} chips={chips} onChange={setPicks} disabled={disabled} noun={skills ? "skills" : "proficiencies"} />;
      break;
    }
    case "lineage":
    case "variant":
    case "catalog": {
      // A target players cannot see is not offered (the save would refuse it), but a pick already held stays.
      const offered = definition.options.filter(option => !option.hidden);
      const options = linkedOptions(offered.map(option => ({ key: `new-${option.id}`, label: option.name, catalogId: option.id })), draft.picks);
      body = <ChipChooser label={definition.label} count={definition.count} picks={draft.picks} chips={options.map(pick => ({ pick }))} onChange={setPicks} disabled={disabled} noun="options" />;
      break;
    }
    case "feat":
    case "optionalFeature":
      body = <OptionChooser definition={definition} picks={draft.picks} onChange={setPicks} disabled={disabled} exclude={owner && pcProgressionGrantIds(owner, definition)} />;
      break;
    case "spell":
      body = (
        <SpellChooser
          label={definition.label}
          count={definition.count}
          query={{ levels: definition.filter.levels, classes: definition.filter.classes, sources: definition.filter.sources, damageTypes: definition.filter.damageTypes }}
          fits={spell => spellFitsFilter(definition.filter, spell)}
          picks={draft.picks}
          onChange={setPicks}
          exclude={heldSpells}
          disabled={disabled}
        />
      );
      break;
    case "manual":
      body = (
        <>
          <label htmlFor={textId} className={styles.muted}><RichText inline text={definition.text} /></label>
          <textarea
            id={textId}
            rows={2}
            value={draft.text ?? ""}
            disabled={disabled}
            onChange={event => onChange({ ...draft, text: event.target.value, dirty: true })}
          />
        </>
      );
      break;
  }
  return (
    <div className={styles.chooser}>
      {body}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  );
}
