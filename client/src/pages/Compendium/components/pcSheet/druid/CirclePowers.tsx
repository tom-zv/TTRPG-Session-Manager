import { useState } from "react";
import type { PcDruidConstellation, PcDruidEmanation } from "shared/DTO/pcSheets/druid.js";
import { druidTerrain } from "shared/domain/encounters/dnd5e/pcDruid/land.js";
import { druidTempHp } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { Pool, SlotChoice, Use, useDruid } from "./DruidControls.js";
import { bonus, DruidAttack, Roll } from "./DruidRoll.js";
import { Dreams, Shepherd, Spores, Wildfire } from "./LegacyCircles.js";
import styles from "./Druid.module.css";

function Land() {
  const { druid, state, sheet, dc } = useDruid();
  const terrain = druidTerrain(druid);
  const { level } = druid;
  const dice = `${level >= 14 ? 4 : level >= 10 ? 3 : 2}d6`;
  const spells = sheet.calculated.spells.filter(spell => spell.druidGrant === "circle" && spell.eligible);
  const [self, setSelf] = useState(false);
  const [healing, setHealing] = useState("");
  return <>
    <section className={styles.stack}>
      <h3>{terrain ? `${terrain.name} Land` : "Choose land"}</h3>
      <p>{spells.map(spell => spell.name).join(" · ")}</p>
      <p className={styles.note}>Change terrain in Long rest to replace these spells{level >= 10 && " and your resistance"}.</p>
      {level >= 10 && <p>Nature’s Ward · immune to Poisoned{terrain && ` · ${terrain.resistance} resistance`}</p>}
    </section>
    <section className={styles.stack}>
      <h3>Land’s Aid</h3>
      <p>Magic action · 10 ft. sphere within 60 ft. Chosen creatures save CON {dc} for half damage. Heal one creature in the sphere.</p>
      <Roll name="Necrotic" dice={dice} /><Roll name="Healing" dice={dice} onRoll={n => setHealing(String(n))} />
      <label className={styles.check}><input type="checkbox" checked={self} onChange={event => setSelf(event.target.checked)} />Heal me</label>
      {self && <label className={styles.field}>Healing rolled
        <input type="number" value={healing} min={Number(dice[0])} max={6 * Number(dice[0])} onChange={event => setHealing(event.target.value)} />
      </label>}
      <Use action={{ kind: "landAid", ...self && { healing: Number(healing) } }}>Use Land’s Aid · 1 Wild Shape</Use>
    </section>
    {level >= 6 && <section className={styles.stack}>
      <h3>Natural Recovery</h3>
      <p>Cast one circle spell for free from Spells · <Pool name="natural-recovery-free-cast" /></p>
      <p>Short Rest · recover up to {Math.ceil(level / 2)} slot levels · <Pool name="natural-recovery" /></p>
    </section>}
    {level >= 14 && <section className={styles.stack}>
      <h3>Nature’s Sanctuary</h3>
      <p>Magic action · 15 ft. cube on ground within 120 ft. Lasts 1 minute or until incapacitated.</p>
      {state.sanctuary && <p>Half Cover for your party inside. Allies gain {terrain?.resistance ?? "your Ward’s"} resistance. Move it up to 60 ft. within range as a Bonus Action.</p>}
      <div className={styles.row}>
        <Use action={{ kind: "sanctuary" }}>Create sanctuary · 1 Wild Shape</Use>
        {state.sanctuary && <Use action={{ kind: "endSanctuary" }}>End sanctuary</Use>}
      </div>
    </section>}
  </>;
}

function Moon() {
  const { druid, state, sheet } = useDruid();
  const { level } = druid;
  const [other, setOther] = useState(false);
  return <>
    <p>Wild Shape · through CR {Math.floor(level / 3)} · AC at least {13 + sheet.calculated.abilities.wis.modifier} · {druidTempHp(druid)} temporary HP.</p>
    <p>Cast in your form · {sheet.calculated.spells.filter(spell => spell.druidGrant === "circle" && spell.prepared).map(spell => spell.name).join(" · ") || "Add your circle spells in Build"}</p>
    {level >= 6 && <p>Wild Shape offers Radiant damage per hit and includes your positive WIS modifier on CON saves.</p>}
    {level >= 10 && <section className={styles.stack}>
      <h3>Moonlight Step <Pool name="moonlight-step" /></h3>
      <p>Bonus Action · teleport up to 30 ft. to a visible vacant space. Advantage on your next attack this turn.</p>
      {level >= 14 && <label className={styles.check}><input type="checkbox" checked={other} onChange={event => setOther(event.target.checked)} />
        Take a willing creature within 10 ft. to a visible vacant space within 10 ft. of your destination
      </label>}
      <div className={styles.row}>
        <Use action={{ kind: "step" }}>{other ? "Share Moonlight Step" : "Use Moonlight Step"}</Use>
        {state.step && <Use action={{ kind: "stepAttack" }}>Used Advantage</Use>}
      </div>
      <SlotChoice label="Restore a use" min={2}>{slot =>
        <Use action={{ kind: "restoreStep", slot: slot.id }}>{`Trade level ${slot.slotLevel} slot`}</Use>}
      </SlotChoice>
    </section>}
    {level >= 14 && <section className={styles.stack}>
      <h3>Improved Lunar Radiance</h3>
      <p>Once per turn, on a hit with a form’s attack.</p>
      {state.lunar ? <Roll name="Extra Radiant" dice="2d10" critical /> : <Use action={{ kind: "lunar" }}>Add 2d10 Radiant</Use>}
    </section>}
  </>;
}

function Sea() {
  const { druid: { level }, state, wisdom, dc } = useDruid();
  const [target, setTarget] = useState<PcDruidEmanation>("self");
  const radius = level >= 6 ? 10 : 5;
  return <section className={styles.stack}>
    <h3>Wrath of the Sea</h3>
    <p>Bonus Action · {radius} ft. emanation · 10 minutes.</p>
    {level >= 14 && <label className={styles.field}>Oceanic Gift
      <select value={target} onChange={event => setTarget(event.target.value as PcDruidEmanation)}>
        <option value="self">Me</option>
        <option value="ally">A willing creature within 60 ft.</option>
        <option value="both">Both of us</option>
      </select>
    </label>}
    <Use action={{ kind: "sea", target }}>{`Manifest · ${target === "both" ? "2 Wild Shape uses" : "1 Wild Shape use"}`}</Use>
    {state.sea && <section className={styles.active}>
      <h3>Active · {state.sea === "ally" ? "ally" : state.sea === "both" ? "both of you" : "you"}</h3>
      <p>On activation and as a Bonus Action on later turns, choose one other visible creature in the spray. On a failed CON {dc} save it takes Cold damage. Push Large or smaller targets up to 15 ft.</p>
      <Roll name="Cold" dice={`${Math.max(1, wisdom)}d6`} />
      {level >= 10 && <p>Flight equal to Speed and resistance to Cold, Lightning and Thunder for each carrier.</p>}
      <Use action={{ kind: "endSea" }}>Dismiss emanation</Use>
    </section>}
  </section>;
}

function Stars() {
  const { druid: { level }, state, sheet, attack, wisdom } = useDruid();
  const [pick, setPick] = useState<PcDruidConstellation>("archer");
  const [map, setMap] = useState(state.starMap?.form ?? 1);
  const held = state.starMap?.held !== false;
  const dice = `${level >= 10 ? 2 : 1}d8${bonus(wisdom)}`;
  const save = sheet.calculated.saves.con;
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
      <h3>Starry Form</h3>
      <p>Bonus Action · 10 minutes · bright light 10 ft., dim light another 10 ft.</p>
      <div className={styles.row}>
        <label className={styles.field}>Constellation
          <select value={pick} onChange={event => setPick(event.target.value as PcDruidConstellation)}>
            <option value="archer">Archer · ranged attack</option>
            <option value="chalice">Chalice · extra healing</option>
            <option value="dragon">Dragon · checks and concentration</option>
          </select>
        </label>
        {level >= 10 && state.constellation && state.constellation !== pick &&
          <Use action={{ kind: "switchStars", constellation: pick }}>Switch at turn start</Use>}
        <Use action={{ kind: "stars", constellation: pick }}>Activate · 1 Wild Shape</Use>
      </div>
      {state.constellation && <section className={styles.active}>
        <h3>{state.constellation}</h3>
        {state.constellation === "archer" && <>
          <p>When you activate this form and as a Bonus Action on later turns, attack a target within 60 ft.</p>
          <DruidAttack name="Arrow" modifier={attack} /><Roll name="Radiant" dice={dice} critical />
        </>}
        {state.constellation === "chalice" && <>
          <p>When a slotted spell heals, restore extra HP to yourself or a creature within 30 ft.</p>
          <Roll name="Healing" dice={dice} />
        </>}
        {state.constellation === "dragon" && <>
          <p>Raise d20 results below 10 to 10 for INT and WIS checks or CON saves for concentration.{level >= 10 && " Hover at 20 ft."}</p>
          <Roll name="Concentration" dice={`1d20${bonus((typeof save.total === "number" ? save.total : save.derived) - 2 * sheet.vitals.exhaustion)}`} floor={10} />
          <Roll name="Check before modifiers" dice="1d20" floor={10} />
        </>}
        {level >= 14 && <p>Resistant to Bludgeoning, Piercing and Slashing.</p>}
        <Use action={{ kind: "endStars" }}>Dismiss Starry Form</Use>
      </section>}
    </section>
    {level >= 6 && <section className={styles.stack}>
      <h3>Cosmic Omen <Pool name="cosmic-omen" /></h3>
      {state.omen ? <>
        <p>React before a visible creature within 30 ft. makes a D20 Test.</p>
        <div className={styles.row}>
          <Use action={{ kind: "omen" }}>{state.omen === "weal" ? "Use Weal" : "Use Woe"}</Use>
          <Roll name={state.omen === "weal" ? "Add" : "Subtract"} dice="1d6" />
        </div>
      </> : <p>Consult your map in the Long Rest dialog.</p>}
    </section>}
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
