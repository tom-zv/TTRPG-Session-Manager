import type { PcBrew, PcBrewChoice } from "shared/DTO/pcSheets/monk.js";
import type { PcMonkRest, PcRestKind } from "shared/DTO/pcSheets/types.js";
import { activeBrew, brewFlavors } from "shared/domain/encounters/dnd5e/pcMonk/brewing.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { monkState } from "shared/domain/encounters/dnd5e/pcMonk/state.js";
import { usePcSheetAdapter } from "../adapter.js";
import rest from "../rest/RestDialog.module.css";
import styles from "./MysticSlotChoice.module.css";

const summaries: Record<PcBrew, string> = {
  "Cinnamon Dragon": "Exhale a 30 ft cone of fire and poison.",
  "Heavenly Spirit": "Choose two resistances when drinking.",
  "Refreshing Dip": "Spend a die for extra HP each time you heal.",
  "Blue Lightning": "Add an unarmed strike to a reaction other than an opportunity attack or a spell.",
  "Drunkard's Luck": "Gain Heroic Inspiration now and when making checks or saves without it.",
  "Stumbling Monk": "Use Patient Defense immediately after a different bonus action.",
};

export function BrewChoice({ kind, value = {}, onChange }: {
  kind: PcRestKind; value?: PcMonkRest; onChange: (next: PcMonkRest) => void;
}) {
  const { sheet } = usePcSheetAdapter();
  const monk = pcMonk(sheet.build);
  const { brew, brewHours } = value;
  if (!monk?.has("brew")) return null;
  const flavors = brewFlavors(monk);
  const state = monkState(monk, sheet.play);
  const active = activeBrew(state);
  const set = (choice?: PcBrewChoice) => onChange({ ...value, brew: choice });
  const flavor = (second: boolean) => (
    <label className={styles.choice}>
      {second ? "Second flavor" : "Make one pint"}
      <select value={brew?.flavors[Number(second)] ?? ""} onChange={event => {
        const name = flavors.find(row => row === event.target.value);
        if (second && brew) set({ ...brew, flavors: name ? [brew.flavors[0], name] : [brew.flavors[0]] });
        else if (name) set({ supplies: false, vessel: "bottle", ...brew, flavors: [name] });
        else set();
      }}>
        <option value="">{second ? "One flavor only" : "Skip brewing"}</option>
        {flavors.filter(row => !second || row !== brew?.flavors[0]).map(row => <option key={row}>{row}</option>)}
      </select>
    </label>
  );
  return (
    <fieldset className={rest.fieldset}>
      <legend>Mystic Brew</legend>
      {state.bottle && <p>The undrunk {state.bottle.flavors.join(" + ")} will vanish.</p>}
      {active && (
        <label className={styles.choice}>Hours resting · {active.label}
          <select value={brewHours ?? (kind === "short" ? 1 : 8)} onChange={event => onChange({ ...value, brewHours: Number(event.target.value) })}>
            {Array.from({ length: 8 }, (_, i) => <option key={i} value={i + 1}>{i + 1}{i + 1 >= (active.amount ?? 0) && " · drink ends"}</option>)}
          </select>
        </label>
      )}
      {flavor(false)}
      {brew && (
        <>
          {monk.has("masterBrewer") && flavor(true)}
          {brew.flavors.map(name => <p className={rest.muted} key={name}>{summaries[name]}</p>)}
          <label className={styles.choice}>Container
            <select value={brew.vessel} onChange={event => set({ ...brew, vessel: event.target.value === "flask" ? "flask" : "bottle" })}>
              <option value="bottle">Bottle</option><option value="flask">Flask</option>
            </select>
          </label>
          <label className={rest.checkRow}>
            <input type="checkbox" checked={brew.supplies} onChange={event => set({ ...brew, supplies: event.target.checked })} />
            I’m holding Brewer’s Supplies and have the container
          </label>
          <label className={rest.checkRow}>
            <input type="checkbox" checked={!!brew.enhance} onChange={event => {
              const { flavors, supplies, vessel } = brew;
              set({ flavors, supplies, vessel, ...(event.target.checked ? { enhance: true } : {}) });
            }} />
            Spend 1 Focus after recovery for 8 hours instead of 1
          </label>
          <p className={rest.muted}>Drink it later in Monk actions. The benefits start after you drink the full pint.</p>
        </>
      )}
    </fieldset>
  );
}
