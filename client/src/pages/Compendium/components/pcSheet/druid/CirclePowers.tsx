import { useState } from "react";
import { druidTerrain } from "shared/domain/encounters/dnd5e/pcDruid/land.js";
import { druidSummonHp, druidTempHp, druidUnableToAct, wildfireHp } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { BeastDetails, SummonChoices } from "./BeastChoices.js";
import { CompanionHealth, Pool, SlotChoice, Use, useDruid } from "./DruidControls.js";
import { bonus, Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

function Land() {
  const { druid, sheet, dc } = useDruid();
  const terrain = druidTerrain(druid);
  const { level } = druid;
  const spells = sheet.calculated.spells.filter(spell => spell.druidGrant === "circle" && spell.eligible);
  return <>
    <section className={styles.stack}>
      <h3>{terrain ? `${terrain.name} Land` : "Choose land"}</h3>
      <p>{spells.map(spell => spell.name).join(" · ")}</p>
      <p className={styles.note}>Change terrain in Long rest to replace these spells{level >= 10 && " and your resistance"}.</p>
      {level >= 10 && <p>Nature’s Ward · immune to Poisoned{terrain && ` · ${terrain.resistance} resistance`}</p>}
    </section>
    <p>Land’s Aid · 1 Wild Shape · {level >= 14 ? 4 : level >= 10 ? 3 : 2}d6 Necrotic, CON {dc} for half, and the same dice of healing for one creature.</p>
    {level >= 6 && <section className={styles.stack}>
      <h3>Natural Recovery</h3>
      <p>Cast one circle spell for free from Spells · <Pool name="natural-recovery-free-cast" /></p>
      <p>Short Rest · recover up to {Math.ceil(level / 2)} slot levels · <Pool name="natural-recovery" /></p>
    </section>}
    {level >= 14 && <p>Nature’s Sanctuary · 1 Wild Shape · Half Cover and {terrain?.resistance ?? "your Ward’s"} resistance for allies inside.</p>}
  </>;
}

function Moon() {
  const { druid, sheet } = useDruid();
  const steps = sheet.calculated.pools.find(pool => pool.id === druid.pool("moonlight-step"));
  const { level } = druid;
  return <>
    <p>Wild Shape · through CR {Math.floor(level / 3)} · AC at least {13 + sheet.calculated.abilities.wis.modifier} · {druidTempHp(druid)} temporary HP.</p>
    <p>Cast in your form · {sheet.calculated.spells.filter(spell => spell.druidGrant === "circle" && spell.prepared).map(spell => spell.name).join(" · ") || "Add your circle spells in Build"}</p>
    {level >= 6 && <p>Wild Shape offers Radiant damage per hit and includes your positive WIS modifier on CON saves.</p>}
    {level >= 10 && <section className={styles.stack}>
      <h3>Moonlight Step <Pool name="moonlight-step" /></h3>
      <p>Teleport up to 30 ft.{level >= 14 && " A willing creature within 10 ft. can come along."}</p>
      {!!steps?.spent && <SlotChoice label="Restore a use" min={2}>{slot =>
        <Use action={{ kind: "restoreStep", slot: slot.id }}>{`Trade level ${slot.slotLevel} slot`}</Use>}
      </SlotChoice>}
    </section>}
    {level >= 14 && <p>Improved Lunar Radiance · +2d10 Radiant once per turn on a form’s hit.</p>}
  </>;
}

function Sea() {
  const { druid: { level }, wisdom, dc } = useDruid();
  return <>
    <p>Wrath of the Sea · 1 Wild Shape · {level >= 6 ? 10 : 5} ft. · {Math.max(1, wisdom)}d6 Cold on a failed CON {dc} save.</p>
    {level >= 10 && <p>While it lasts · Fly Speed equal to your Speed and resistance to Cold, Lightning and Thunder.</p>}
    {level >= 14 && <p>Oceanic Gift · give it to a willing creature within 60 ft., or to both of you for 2 Wild Shape uses.</p>}
  </>;
}

function Stars() {
  const { druid: { level }, state, attack, wisdom } = useDruid();
  const [map, setMap] = useState(state.starMap?.form ?? 1);
  const held = state.starMap?.held !== false;
  const dice = `${level >= 10 ? 2 : 1}d8${bonus(wisdom)}`;
  return <>
    <section className={styles.stack}>
      <h3>Star Map · {held ? "held" : "not held"}</h3>
      <p>Hold the map as a Druid focus for Guidance and Guiding Bolt. A replacement takes a one-hour ceremony and destroys the previous map.</p>
      <div className={styles.row}>
        <label className={styles.field}>Map form
          <select value={map} onChange={event => setMap(Number(event.target.value))}>
            {["Scroll", "Pierced stone", "Owlbear hide", "Ebony atlas", "Crystal", "Glass disk"].map((name, i) => <option key={name} value={i + 1}>{i + 1} · {name}</option>)}
          </select>
        </label>
        <Use action={{ kind: "starMap", held: true, form: map }}>{state.starMap?.form === map ? "Hold map" : "Choose and hold"}</Use>
        {held && <Use action={{ kind: "starMap", held: false, form: state.starMap?.form ?? map }}>Put away</Use>}
      </div>
    </section>
    <section className={styles.stack}>
      <h3>Starry Form · 1 Wild Shape</h3>
      <p>Archer · spell attack {bonus(attack) || 0} for {dice} Radiant.</p>
      <p>Chalice · {dice} extra healing when a slotted spell heals.</p>
      <p>Dragon · a d20 below 10 counts as 10 on INT and WIS checks and concentration saves.{level >= 10 && " Fly Speed 20 ft."}</p>
      {level >= 14 && <p>In any constellation · resistance to Bludgeoning, Piercing and Slashing.</p>}
    </section>
    {level >= 6 && <p>Cosmic Omen <Pool name="cosmic-omen" /> · {state.omen ? `${state.omen === "weal" ? "Weal, +" : "Woe, −"}1d6 to a D20 Test within 30 ft.`
      : "consult your map in the Long Rest dialog."}</p>}
  </>;
}

function Dreams() {
  const { druid: { level } } = useDruid();
  return <>
    <p>Balm of the Summer Court <Pool name="balm-of-the-summer-court" /> · spend up to {Math.floor(level / 2)}d6 at once to heal within 120 ft. · 1 temporary HP per die.</p>
    {level >= 6 && <p>Hearth of Moonlight and Shadow · during rests, allies in your sheltered area gain +5 to Stealth and Perception.</p>}
    {level >= 10 && <p>Hidden Paths <Pool name="hidden-paths" /> · teleport yourself 60 ft. or a willing creature 30 ft.</p>}
    {level >= 14 && <p>Walker in Dreams · choose a free spell at the end of a Short Rest.</p>}
  </>;
}

function Shepherd() {
  const { druid, state, sheet } = useDruid();
  const { level } = druid;
  return <>
    <p>Speech of the Woods · Sylvan and limited two-way communication with Beasts.</p>
    <section className={styles.stack}>
      <h3>Spirit Totem <Pool name="spirit-totem" /></h3>
      <p>30 ft. aura within 60 ft.</p>
      <p>Bear · {level + 5} temporary HP. Hawk · Advantage on Perception checks. Unicorn · {level} HP to creatures inside when a slotted spell heals.</p>
      {level >= 10 && <p>Guardian Spirit · Beast and Fey allies from your spells regain {Math.floor(level / 2)} HP when ending their turn inside.</p>}
    </section>
    {level >= 6 && <p>Mighty Summoner · your spells’ Beasts and Fey gain 2 HP per Hit Die. Their natural weapons count as magical. Companion HP includes this bonus.</p>}
    {level >= 14 && <section className={styles.stack}>
      <h3>Faithful Summons <Pool name="faithful-summons" /></h3>
      <p>Immediately on dropping to 0 HP or involuntary incapacitation · within 20 ft. · 1 hour, no concentration.</p>
      {state.summons ? <>
        {state.summons.map(({ beast, hp }, index) => <details key={index}>
          <summary>{index + 1} · {beast.name} · {hp} HP</summary>
          {hp > 0 && <>
            <CompanionHealth name={beast.name} hp={hp} max={druidSummonHp(druid, beast)} update={value => ({ kind: "summonHp", index, hp: value })} />
            <BeastDetails beast={beast} summon={index} />
          </>}
        </details>)}
        <Use action={{ kind: "endSummons" }}>End summons</Use>
      </> : druidUnableToAct(sheet) && <SummonChoices />}
    </section>}
  </>;
}

function Spores() {
  const { druid: { level }, dc } = useDruid();
  const die = level >= 14 ? 10 : level >= 10 ? 8 : level >= 6 ? 6 : 4;
  return <>
    <p>Halo of Spores · Reaction · 1d{die} Necrotic within 10 ft., CON {dc} negates.</p>
    <p>Symbiotic Entity · 1 Wild Shape · {level * 4} temporary HP. While they last, the Halo deals 2d{die} and melee weapon hits +1d6 Necrotic.</p>
    {level >= 6 && <p>Fungal Infestation <Pool name="fungal-infestation" /> · raise a Small or Medium Beast or Humanoid as a Zombie with 1 HP for 1 hour.</p>}
    {level >= 10 && <p>Spreading Spores · the Halo’s damage in a 10 ft. cube within 30 ft. for 1 minute.</p>}
    {level >= 14 && <p>Fungal Body · while capable, a Critical Hit against you becomes a normal hit. Immune to Blinded, Deafened, Frightened and Poisoned.</p>}
  </>;
}

function Wildfire() {
  const { druid: { level }, state, sheet, attack, wisdom, dc } = useDruid();
  const damage = `1d6${bonus(sheet.calculated.proficiency)}`;
  return <>
    <section className={styles.stack}>
      <h3>Wildfire Spirit</h3>
      <p>Summon within 30 ft. Others within 10 ft. take 2d6 Fire on a failed DEX {dc} save. Lasts 1 hour.</p>
      <Use action={{ kind: "wildfire" }}>{state.spiritHp ? "Resummon · 1 Wild Shape" : "Summon · 1 Wild Shape"}</Use>
      {state.spiritHp !== undefined && <section className={styles.active}>
        <CompanionHealth name="Spirit" hp={state.spiritHp} max={wildfireHp(level)} update={hp => ({ kind: "spiritHp", hp })} />
        <p>Small Elemental · AC 13 · walk and hover 30 ft. · Darkvision 60 ft. · passive Perception 12</p>
        <p>STR 10 · DEX 14 · CON 14 · INT 13 · WIS 15 · CHA 11</p>
        <p>Immune to Fire, Charmed, Frightened, Grappled, Prone and Restrained. Understands your languages.</p>
        <Roll name="Flame Seed · 60 ft." dice={`1d20${bonus(attack)}`} />
        <Roll name="Fire" dice={damage} critical />
        <p>Fiery Teleportation · 15 ft. with willing creatures within 5 ft. · {damage} Fire around the space it left, DEX {dc} negates.</p>
        {level >= 6 && <p>Enhanced Bond · +1d8 to one Fire or healing roll per spell.</p>}
        <Use action={{ kind: "endWildfire" }}>End summon</Use>
      </section>}
    </section>
    {level >= 10 && <p>Cauterizing Flames <Pool name="cauterizing-flames" /> · Reaction · 2d10{bonus(wisdom)} healing or Fire damage.</p>}
    {level >= 14 && <p>Blazing Revival <Pool name="blazing-revival" /> · at 0 HP, sacrifice the spirit within 120 ft. and stand at {Math.floor(sheet.vitals.fullHp / 2)} HP.</p>}
  </>;
}

export function CirclePowers() {
  const { druid } = useDruid();
  switch (druid.circle) {
    case "land": return <Land />;
    case "moon": return <Moon />;
    case "sea": return <Sea />;
    case "stars": return <Stars />;
    case "dreams": return <Dreams />;
    case "shepherd": return <Shepherd />;
    case "spores": return <Spores />;
    case "wildfire": return <Wildfire />;
  }
}
