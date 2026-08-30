import { useState, type ReactNode } from "react";
import { PC_CATALOG_KINDS, type PcCatalogKind } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { ABILITY_NAMES, ABILITY_ORDER } from "../../pcSheet/play/AbilitiesAndSkills.js";
import { OptionPicker } from "../../pcSheet/features/OptionAuthoringForm.js";
import { LiveToggle } from "../../sheetEditor/live/LiveField.js";
import { linkName, useOptionEdit, useOptionLinks } from "./OptionEditContext.js";
import styles from "./OptionEditor.module.css";

/** A titled group of fields. */
export function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return <fieldset className={styles.group}><legend>{legend}</legend>{children}</fieldset>;
}

/** One field, or a few that belong together, after a visible label. The controls carry their own accessible names. */
export function Line({ label, children }: { label: string; children: ReactNode }) {
  return <div className={styles.line}><span className={styles.lineLabel}>{label}</span><span className={styles.lineValue}>{children}</span></div>;
}

/** The six abilities as on/off marks. */
export function AbilityToggles({ id, noun, pressed, onToggle }: {
  id: string;
  /** What a pressed ability means, e.g. "saving throw". */
  noun: string;
  pressed: (ability: PcAbility) => boolean; onToggle: (ability: PcAbility, on: boolean) => string | undefined;
}) {
  return (
    <span className={styles.toggles}>
      {ABILITY_ORDER.map((ability, index) => (
        <LiveToggle
          key={ability}
          id={`${id}.${ability}`}
          alsoTargets={index === 0 ? [id] : []}
          label={`${ABILITY_NAMES[ability]} ${noun}`}
          text={ability.toUpperCase()}
          pressed={pressed(ability)}
          onToggle={on => onToggle(ability, on)}
        />
      ))}
    </span>
  );
}

/** A list of linked options by id: removable, with a picker that opens on request. */
export function LinkedOptionList({ label, noun, ids, kinds = PC_CATALOG_KINDS, onChange }: {
  /** The list's accessible name. */
  label: string;
  /** One entry, for the buttons, e.g. "feature". */
  noun: string;
  ids: readonly number[]; kinds?: readonly PcCatalogKind[]; onChange: (ids: number[]) => string | undefined;
}) {
  const { links, remember, globalOnly } = useOptionLinks();
  const { claim } = useOptionEdit();
  const [adding, setAdding] = useState(false);
  return (
    <>
      {ids.length > 0 && (
        <ul className={styles.links} aria-label={label}>
          {ids.map(id => (
            <li key={id}>
              {linkName(links, id)}{" "}
              <Button size="sm" variant="danger-ghost" aria-label={`Remove ${noun} ${linkName(links, id)}`} onClick={() => { if (claim()) onChange(ids.filter(entry => entry !== id)); }}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <div className={styles.picker}>
          <OptionPicker
            label={`${noun.charAt(0).toUpperCase()}${noun.slice(1)}`}
            kinds={kinds}
            value={undefined}
            globalOnly={globalOnly}
            onChange={option => {
              if (!option || !claim()) return;
              remember(option);
              if (!ids.includes(option.id)) onChange([...ids, option.id]);
            }}
          />
          <Button size="sm" onClick={() => setAdding(false)}>Done</Button>
        </div>
      ) : <Button size="sm" onClick={() => setAdding(true)}>Add {noun}</Button>}
    </>
  );
}
