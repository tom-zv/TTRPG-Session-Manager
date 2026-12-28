import { useState } from "react";
import type { ArmorAbility, ArmorModel, ArmorTargetSize } from "shared/DTO/pcSheets/artificer.js";
import { hitEffect, modelWeapon, smallerTargets } from "shared/domain/encounters/dnd5e/artificer/armor.js";
import { signed } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Check, Entry, fits, NumberField, OwnerReaction, Pick, poolOf, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

function Demolisher({ desk, target }: { desk: Desk; target: string }) {
  const [size, setSize] = useState<ArmorTargetSize>();
  const [direction, setDirection] = useState<"push" | "pull">("push");
  const [distance, setDistance] = useState<number | undefined>(10);
  const choices = smallerTargets(desk.sheet.calculated.size);
  return (
    <>
      <div className={styles.fields}>
        <Pick label="Smaller creature" choices={choices.map(value => [value, value[0].toUpperCase() + value.slice(1)])}
          value={size} change={setSize} />
        <Pick label="Direction" choices={[["push", "Straight away"], ["pull", "Toward you"]]} value={direction} change={setDirection} />
        <NumberField label="Distance in feet" value={distance} min={1} max={10} change={setDistance} />
      </div>
      <Act desk={desk} action={!!target && size && choices.includes(size) && fits(distance, 1, 10) && {
        type: "demolish", target, size, direction, distance,
      }}>{direction === "push" ? "Push on hit" : "Pull on hit"}</Act>
    </>
  );
}

export function ArmorWeapon({ desk, model }: { desk: Desk; model: ArmorModel }) {
  const { state, sheet } = desk;
  const [ability, setAbility] = useState<ArmorAbility>(state.armorAbility ?? "best");
  const [target, setTarget] = useState("");
  const weapon = sheet.calculated.attacks.find(attack => attack.id === modelWeapon[model]);
  if (!weapon || weapon.roll.kind !== "attack") return null;
  const usual = model === "Infiltrator" ? "dex" : "str";
  const scores = sheet.calculated.abilities;
  const name = target.trim();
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
      {(model !== "Infiltrator" || desk.owner.has("Perfected Armor")) && <>
        <label className={styles.input}>{model === "Infiltrator" ? "Creature that took Lightning damage" : "Creature hit"}
          <input value={target} maxLength={80} onChange={event => setTarget(event.target.value)} />
        </label>
        {model === "Dreadnaught" ? <Demolisher desk={desk} target={name} /> :
          <Act desk={desk} action={!!name && !state.struck?.targets.includes(name) && { type: "armorHit", model, target: name }}>
            {model === "Guardian" ? "Apply Thunder Pulse" : "Mark glimmering creature"}
          </Act>}
      </>}
    </Entry>
  );
}

export function ArmorHits({ desk }: { desk: Desk }) {
  const effect = desk.state.struck;
  if (!effect) return null;
  return (
    <Entry title={effect.targets.join(", ")} meta="Until the start of your next turn">
      <p>{hitEffect(effect.model)}.</p>
      <Act desk={desk} action={{ type: "newTurn", own: true }}>Start my next turn</Act>
    </Entry>
  );
}

export function GuardianPull({ desk }: { desk: Desk }) {
  const [target, setTarget] = useState("");
  const [save, setSave] = useState<number>();
  const [distance, setDistance] = useState<number | undefined>(25);
  const [within5, setWithin5] = useState(false);
  const failed = save !== undefined && save < desk.casting.dc;
  const ready = !!poolOf(desk, "guardian")?.current && !!target.trim() && (save === undefined || fits(save, -100, 1000));
  return (
    <>
      <p>Reaction · A Huge or smaller creature you can see ends its turn within 30 ft. Pull it on a failed save.</p>
      <div className={styles.fields}>
        <label className={styles.input}>Creature in range
          <input value={target} maxLength={80} onChange={event => setTarget(event.target.value)} />
        </label>
        <NumberField label={`Strength save · DC ${desk.casting.dc} (optional)`} min={-100} max={1000} value={save} change={setSave} />
        {failed && <>
          <NumberField label="Pull toward you in feet" max={25} value={distance} change={setDistance} />
          {fits(distance, 1, 25) && <Check checked={within5} change={setWithin5}>Unoccupied space within 5 ft. of me</Check>}
        </>}
      </div>
      <OwnerReaction desk={desk} action={ready && (!failed || fits(distance, 0, 25)) && {
        type: "guardianPull", target: target.trim(), inRange: true, save,
        ...(failed && { distance, ...(fits(distance, 1, 25) && within5 && { within5: true }) }),
      }}>Use pull reaction</OwnerReaction>
    </>
  );
}
