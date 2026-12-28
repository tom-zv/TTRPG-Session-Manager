import { useState } from "react";
import { Use, useDruid } from "./DruidControls.js";
import { bonus, Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

function RadiantSave({ dice, dc }: { dice: number; dc: number }) {
  const [rolled, setRoll] = useState<number>();
  return <>
    <b>Dexterity save DC {dc} · half on success</b>
    <Roll name="Radiant" dice={`${dice}d8`} onRoll={setRoll} />
    {rolled !== undefined && <output>Failed {rolled} · saved {Math.floor(rolled / 2)}</output>}
  </>;
}

export function WarcraftRolls() {
  const { state } = useDruid();
  if (!state.strikes) return <p>All spell rolls resolved.</p>;
  const { wrath, moonfire, starfall } = state.strikes;
  return <>
    {wrath && <section className={styles.stack}>
      <h3>Wrath · {wrath.range} ft.</h3>
      <Roll name="Ranged spell attack" dice={`1d20${bonus(wrath.attack)}`} advantage={wrath.advantage} />
      <Roll name="Lightning" dice={`${wrath.dice}d8${bonus(wrath.damage)}`} critical />
      <p>On a hit, reduce Speed by 10 ft. until the end of {wrath.lastTurn ? "this" : "your next"} turn.</p>
      <Use action={{ kind: "finishStrike", spell: "wrath" }}>Resolve Wrath</Use>
    </section>}
    {moonfire && <section className={styles.stack}>
      <h3>Moonfire · level {moonfire.rank} · 60 ft.</h3>
      <RadiantSave key={moonfire.rank} dice={moonfire.rank + 1} dc={moonfire.dc} />
      <p>On a failure the target sheds Dim Light for 10 ft. and loses the benefits of Invisible
        through its next turn. Roll extra damage at that turn’s end.</p>
      <Roll name="Extra Radiant on failure" dice={`${moonfire.rank}d8`} />
      <Use action={{ kind: "finishStrike", spell: "moonfire" }}>Resolve Moonfire</Use>
    </section>}
    {starfall && <section className={styles.stack}>
      <h3>Starfall · 120 ft.</h3>
      <p>Each creature in a 30 ft. radius, 40 ft. high Cylinder saves.</p>
      <RadiantSave dice={7} dc={starfall.dc} />
      <p>Until your next turn starts, deal {starfall.level} Radiant damage once per turn to each
        creature that enters for the first time on a turn or ends its turn there.</p>
      <Use action={{ kind: "finishStrike", spell: "starfall" }}>Resolve Starfall</Use>
    </section>}
  </>;
}
