import { useState } from "react";
import type { PcDruidClock } from "shared/DTO/pcSheets/druid.js";
import { Use, useDruid } from "./DruidControls.js";
import styles from "./Druid.module.css";

const labels: Record<PcDruidClock["effect"], string> = {
  shape: "Shape", guardian: "Polymorph", prowl: "Feral Prowl", tree: "Tree of Life", sanctuary: "Sanctuary",
  sea: "Wrath of the Sea", stars: "Starry Form", totem: "Totem", spores: "Symbiotic Entity", cube: "Spreading Spores",
  zombie: "Zombie", wildfire: "Wildfire Spirit", summons: "Faithful Summons", call: "Concentration",
};

export function remainingDruidTime(rounds: number): string {
  if (rounds >= 600) return `${Math.floor(rounds / 600)} h${rounds % 600 ? ` ${remainingDruidTime(rounds % 600)}` : ""}`;
  if (rounds < 10) return `${rounds} round${rounds === 1 ? "" : "s"}`;
  const rest = rounds % 10;
  return `${Math.floor(rounds / 10)} min${rest ? ` ${rest * 6} s` : ""}`;
}

export function DruidTime() {
  const { state, sheet } = useDruid();
  const [interval, setRounds] = useState<10 | 100 | 600>(10);
  const next = state.resurgenceUsed || state.primalStrike || state.lunar || state.step || state.shape?.spell === "roar"
    || state.strikes?.starfall || state.strikes?.wrath;
  if (!next && !state.clocks?.length) return null;
  return <>
    {state.clocks?.length && <small>{state.clocks.map(({ effect, rounds }) => `${labels[effect]} ${remainingDruidTime(rounds)}`).join(" · ")} left</small>}
    {sheet.context.authority.kind === "persistent" && <div className={styles.row}>
      <Use action={{ kind: "newTurn" }}>Start next turn</Use>
      {!!state.clocks?.length && <>
        <label className={styles.field}>
          <select aria-label="Elapsed time for these effects" value={interval} onChange={event => {
            const value = Number(event.target.value);
            if (value === 10 || value === 100 || value === 600) setRounds(value);
          }}>
            <option value="10">1 minute</option>
            <option value="100">10 minutes</option>
            <option value="600">1 hour</option>
          </select>
        </label>
        <Use action={{ kind: "passTime", rounds: interval }} result={`Advanced these effects by ${remainingDruidTime(interval)}.`}>Advance effects</Use>
      </>}
    </div>}
  </>;
}
