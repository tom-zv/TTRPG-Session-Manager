import { useState } from "react";
import type { PaladinStrike, SmiteRider } from "shared/DTO/pcSheets/paladin.js";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { paladinSpells, revisedSpell } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { smiteDice, smiteOf } from "shared/domain/encounters/dnd5e/pcPaladin/strike.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { Commit, Name, Roll, Toggle, type Controls } from "./controls.js";
import { OathRider } from "./SmiteRider.js";
import { usePayment } from "./payment.js";
import styles from "./Paladin.module.css";

function Favor({ controls, spell }: { controls: Controls; spell: PcSpellView }) {
  const { picker, cast } = usePayment(controls, spell);
  return <>
    {picker}
    <p>Weapon hits deal an extra 1d4 radiant for 1 minute.</p>
    {cast && <Commit controls={controls} action={{ kind: "favor", cast }}>Cast Divine Favor · Bonus action</Commit>}
  </>;
}

function StrikeForm({ controls, spell }: { controls: Controls; spell?: PcSpellView }) {
  const { sheet, paladin, state } = controls;
  const { cast, picker, rank } = usePayment(controls, spell);
  const prior = spell && state.hit?.hit !== "ranged" ? state.hit : undefined;
  const [hit, setHit] = useState<PaladinStrike["hit"] | "">(prior?.hit ?? "");
  const [foe, setFoe] = useState<PaladinStrike["foe"]>(prior?.foe ?? "creature");
  const [target, setTarget] = useState(prior?.target ?? "");
  const [critical, setCritical] = useState(prior?.critical ?? false);
  const [rider, setRider] = useState<SmiteRider>();
  const [radiant, setRadiant] = useState("");
  const name = spell && smiteOf(spell);
  const dice = name && rank && smiteDice(name, rank, foe, critical);
  const infuse = !!(paladin.traits.infusion && dice && dice.damage === "radiant" && paladinPool(sheet, paladin, "hands")?.spent);
  const linked = prior && prior.hit === hit && prior.target === target.trim() && prior.critical === critical && (prior.foe === "object") === (foe === "object");
  const extra = !linked && !!paladin.traits.radiant && hit !== "ranged";
  const favor = !linked && hit !== "unarmed" && state.spells?.some(entry => entry.name === "Divine Favor");
  const mantle = !linked && state.spells?.some(entry => entry.focus && entry.name === "Crusader's Mantle");
  const action: PaladinStrike = {
    kind: "strike", hit: hit || "melee", foe, target: target.trim() || "Current target", critical,
    ...(linked && { fromAttack: true }),
    ...(cast && { cast }), ...(rider && { rider }), ...(infuse && { radiant: Number(radiant) }),
  };
  const issue = !hit ? "Choose the attack that just hit." : infuse && !radiant ? "Enter the spell’s radiant damage for Infusion of Light."
    : rider?.kind === "inspiring" && !rider.rolled ? "Roll 2d8 for Inspiring Smite." : undefined;
  return <>
    {linked && <p>Using the recorded hit against {target}. Its weapon and class damage were already counted.</p>}
    <div className={styles.row}>
      <label className={styles.field}>I just hit with
        <select value={hit} onChange={event => setHit(event.target.value as typeof hit)}>
          <option value="">Choose a hit</option>
          <option value="melee">Melee weapon</option>
          <option value="thrown">Melee weapon thrown</option>
          <option value="unarmed">Unarmed Strike</option>
          <option value="ranged">Ranged weapon</option>
        </select>
      </label>
      <label className={styles.field}>Target type
        <select value={foe} onChange={event => { setFoe(event.target.value as typeof foe); setRadiant(""); }}>
          <option value="creature">Other creature</option><option value="fiend">Fiend</option><option value="undead">Undead</option>
          <option value="object">Object</option>
        </select>
      </label>
    </div>
    <div className={styles.row}>
      <Name label="Target name (optional)" value={target} change={setTarget} />
      <Toggle checked={critical} change={value => { setCritical(value); setRadiant(""); }}>Critical hit</Toggle>
    </div>
    {spell && picker}
    {hit && <div className={styles.result} aria-live="polite">
      {dice && hit !== "ranged" && <strong>{name} · {dice.text}</strong>}
      {extra && <p>Radiant Strikes · {critical ? 2 : 1}d8 radiant</p>}
      {favor && <p>Divine Favor · {critical ? 2 : 1}d4 radiant</p>}
      {mantle && <p>Crusader’s Mantle · {critical ? 2 : 1}d4 radiant</p>}
      {name === "Divine Smite" && paladin.traits.smiteProtection && <p>Half cover in your aura until your next turn</p>}
    </div>}
    {infuse && dice && <Roll label="Radiant spell dice only" count={dice.count} sides={dice.die} value={radiant} change={setRadiant} />}
    {name === "Divine Smite" && <OathRider controls={controls} rider={rider} change={setRider} />}
    {(!spell || cast) && <Commit controls={controls} action={action} issue={issue}
      onDone={() => { setHit(""); setCritical(false); setRider(undefined); setRadiant(""); }}>
      {name ? `Cast ${name} · Bonus action${rider ? " + 1 Channel" : ""}` : "Record hit"}
    </Commit>}
  </>;
}

export function Strike({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const offered = paladinSpells(sheet, paladin).filter(spell => smiteOf(spell) || revisedSpell(spell, "Divine Favor", 1));
  const [chosen, setChosen] = useState<string>();
  const spell = controls.spell ?? (chosen === undefined ? offered.find(entry => smiteOf(entry) === "Divine Smite") ?? offered[0]
    : offered.find(entry => entry.id === chosen));
  const ordinary = paladin.traits.radiant || state.spells?.some(entry => entry.name === "Divine Favor" || entry.name === "Crusader's Mantle");
  return <>
    {!controls.spell && <label className={styles.field}>Strike or spell
      <select value={spell?.id ?? ""} onChange={event => setChosen(event.target.value)}>
        {ordinary && <option value="">Hit only · No Smite</option>}
        {offered.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>
    </label>}
    {spell && revisedSpell(spell, "Divine Favor", 1) ? <Favor key={spell.id} controls={controls} spell={spell} />
      : spell || ordinary ? <StrikeForm key={spell?.id ?? "hit"} controls={controls} spell={spell} />
      : <p>Prepare a Smite spell or Divine Favor first.</p>}
  </>;
}
