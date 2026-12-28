import { useState } from "react";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { paladinSpells } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { spellAura } from "shared/domain/encounters/dnd5e/pcPaladin/spellAuras.js";
import { Commit, Toggle, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import styles from "./Paladin.module.css";

function CastAura({ controls, spell }: { controls: Controls; spell: PcSpellView }) {
  const [swift, setSwift] = useState(!!controls.swift);
  const [replace, setReplace] = useState<string>();
  const { cast, picker } = usePayment(controls, spell);
  const rule = spellAura(spell);
  if (!rule) return null;
  const focus = controls.state.spells?.find(effect => effect.focus);
  return <div className={styles.group}>
    <strong>Self · 30 ft. · Concentration · {rule.rounds / 10} min</strong>
    <p>{rule.detail}</p>
    {picker}
    {controls.state.effects?.elder && <Toggle checked={swift} change={setSwift}>Swift Spells · Bonus action</Toggle>}
    {focus && <Toggle checked={replace === focus.name} change={on => setReplace(on ? focus.name : undefined)}>
      {focus.name === rule.name ? "Restart this spell" : `End Concentration on ${focus.name}`}
    </Toggle>}
    {cast && <Commit controls={controls} action={{ kind: "spellAura", cast, swift }}
      issue={focus && replace !== focus.name ? "Confirm the change of Concentration." : undefined}
      onDone={() => setReplace(undefined)}>
      Cast {rule.name} · {swift ? "Bonus action" : "Action"}
    </Commit>}
  </div>;
}

/** Spell list, Swift Spells and the range checker all share the same choice of payment and confirmation. */
export function SpellAuras({ controls }: { controls: Controls }) {
  const { sheet, paladin, spell } = controls;
  const [selected, setSelected] = useState("");
  if (spell) return <CastAura controls={controls} spell={spell} key={spell.id} />;
  const choices = paladinSpells(sheet, paladin).filter(row => spellAura(row));
  const chosen = choices.find(row => row.id === selected) ?? choices[0];
  if (!chosen) return null;
  return <details className={styles.details}>
    <summary>Cast a spell aura</summary>
    <label className={styles.field}>Spell
      <select value={chosen.id} onChange={event => setSelected(event.target.value)}>
        {choices.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select>
    </label>
    <CastAura controls={controls} spell={chosen} key={chosen.id} />
  </details>;
}
