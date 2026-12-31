import { useState } from "react";
import { EBON_RUNES, type EbonRune } from "shared/DTO/pcSheets/paladin.js";
import { runeWeapons } from "shared/domain/encounters/dnd5e/pcPaladin/deathKnight.js";
import { Commit, type Controls } from "./controls.js";
import styles from "./Paladin.module.css";

const description = (rune: EbonRune, hp: number) => ({
  Blood: `Gain ${hp} temporary HP on inscription, at the end of a Long Rest and when you reduce an enemy to 0 HP while wielding it.`,
  Frost: "While wielding, ignore cold resistance with weapon attacks, Paladin spells and Paladin features. Extra Light hits add 1d4 cold.",
  Unholy: "While wielding, ignore necrotic resistance with weapon attacks, Paladin spells and Paladin features. A Heavy inscription adds necrotic damage on its first hit against a creature each turn.",
})[rune];

export function Runeforging({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const { transfer, replaceAt, inscribed } = state.forging ?? {};
  const weapons = runeWeapons(sheet);
  const [selected, select] = useState<EbonRune>();
  const [id, setId] = useState("");
  const current = weapons.find(row => row.id === inscribed?.weapon);
  const canReplace = !inscribed || !!replaceAt;
  const runes = transfer ? EBON_RUNES : EBON_RUNES.filter(value => value !== inscribed?.rune);
  const requested = canReplace && selected || inscribed?.rune;
  const rune = requested && runes.includes(requested) ? requested : runes[0];
  const weapon = transfer && id || current?.id || weapons[0]?.id || "";
  const hp = Math.max(0, paladin.entry.level + sheet.calculated.abilities.cha.modifier);
  return <div className={styles.group}>
    <strong>{inscribed ? `${inscribed.rune} · ${current?.name ?? "Inscribed weapon"}` : "Runeforging"}</strong>
    {inscribed && <p>{description(inscribed.rune, hp)}</p>}
    {transfer || replaceAt ? <>
      {replaceAt && !transfer && <p>Level up · Replace the rune on this weapon. Transfer it after a Long Rest.</p>}
      <div className={styles.row}>
        {canReplace && <label className={styles.field}>Rune
          <select value={rune} onChange={e => select(e.target.value as EbonRune)}>
            {runes.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>}
        {transfer && <label className={styles.field}>Melee weapon
          <select value={weapon} onChange={e => setId(e.target.value)}>
            {weapons.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>}
      </div>
      {rune !== inscribed?.rune && <p>{description(rune, hp)}</p>}
      <Commit controls={controls} action={{ kind: "inscribe", weapon, rune }} onDone={() => { select(undefined); setId(""); }}>
        {!inscribed ? "Inscribe" : inscribed.rune === rune ? "Transfer" : "Replace with"} {rune}
      </Commit>
    </> : <p>{inscribed ? "Transfer at the end of a Long Rest or replace on gaining a level." : "Finish a Long Rest to inscribe your first rune."}</p>}
  </div>;
}
