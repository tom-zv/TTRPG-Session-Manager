import { useState } from "react";
import type { ArmorAbility, ArmorModel } from "shared/DTO/pcSheets/artificer.js";
import { modelWeapon } from "shared/domain/encounters/dnd5e/artificer/armor.js";
import { signed } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Entry, OwnerReaction, Pick, poolOf, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

export function ArmorWeapon({ desk, model }: { desk: Desk; model: ArmorModel }) {
  const { state, sheet } = desk;
  const [ability, setAbility] = useState<ArmorAbility>(state.armorAbility ?? "best");
  const weapon = sheet.calculated.attacks.find(attack => attack.id === modelWeapon[model]);
  if (!weapon || weapon.roll.kind !== "attack") return null;
  const usual = model === "Infiltrator" ? "dex" : "str";
  const scores = sheet.calculated.abilities;
  return (
    <Entry title={weapon.name} meta={`${weapon.roll.ability.toUpperCase()} · ${weapon.range ?? "5 ft."}`}>
      <p>{typeof weapon.rollValue === "number" && `${signed(weapon.rollValue)} to hit · `}
        {weapon.damageValues.map(row => `${row.expression} ${row.type}`).join(" + ")}</p>
      <p>{weapon.notes}</p>
      <details>
        <summary>Attack and damage ability</summary>
        <div className={styles.fields}>
          <Pick<ArmorAbility> label="Use for both rolls" value={ability} change={setAbility} choices={[
            ["best", "Higher modifier"], ["int", `Intelligence ${signed(scores.int.modifier)}`],
            ["usual", `${usual === "str" ? "Strength" : "Dexterity"} ${signed(scores[usual].modifier)}`],
          ]} />
          <Act desk={desk} action={ability !== (state.armorAbility ?? "best") && { type: "armorAbility", ability }}>Apply ability</Act>
        </div>
      </details>
    </Entry>
  );
}

export function GuardianPull({ desk }: { desk: Desk }) {
  return (
    <>
      <p>Reaction · A Huge or smaller creature you can see ends its turn within 30 ft. On a failed DC {desk.casting.dc} Strength save, pull it up
        to 25 ft. toward you. If it ends within 5 ft., you may make a melee weapon attack against it.</p>
      <OwnerReaction desk={desk} action={!!poolOf(desk, "guardian")?.current && { type: "guardianPull" }}>Use pull reaction</OwnerReaction>
    </>
  );
}
