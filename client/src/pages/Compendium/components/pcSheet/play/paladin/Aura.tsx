import { useState } from "react";
import { PALADIN_ELEMENTS, type PaladinElement } from "shared/DTO/pcSheets/paladin.js";
import { auraActive, auraElement, auraRadius } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import { Commit, type Controls } from "./controls.js";
import styles from "./Paladin.module.css";

export function Aura({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const current = auraElement(paladin, state);
  const [element, setElement] = useState<PaladinElement>(current ?? "acid");
  const bonus = sheet.calculated.rolls.flatMap(reason => reason.rows).find(row => row.rule === "aura-of-protection")?.amount;
  const active = auraActive(paladin, sheet) && typeof bonus === "number";
  return <>
    <div className={styles.line}><strong>Aura of Protection · {auraRadius(paladin)} ft.</strong><span>{active ? "Active" : "Inactive"}</span></div>
    <p>{active ? `You and allies inside add +${bonus} to saving throws. Your own saves include it.`
      : "Incapacitated suspends the aura."}</p>
    {paladin.traits.shielding && <div className={styles.group}>
      <label className={styles.field}>Elemental Shielding · {current ?? "Choose an element"}
        <select value={element} onChange={event => setElement(event.target.value as PaladinElement)}>
          {PALADIN_ELEMENTS.map(option => <option value={option} key={option}>{option}</option>)}
        </select>
      </label>
      {current !== element && <Commit controls={controls} action={{ kind: "element", element }}>Switch at turn start · No action</Commit>}
    </div>}
  </>;
}
