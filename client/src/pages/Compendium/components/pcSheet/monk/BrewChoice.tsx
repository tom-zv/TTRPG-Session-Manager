import type { PcBrew, PcBrewChoice } from "shared/DTO/pcSheets/monk.js";
import type { PcMonkRest } from "shared/DTO/pcSheets/types.js";
import { brewFlavors } from "shared/domain/encounters/dnd5e/pcMonk/brewing.js";
import { monkPool, pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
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

export function BrewChoice({ value = {}, onChange }: {
  value?: PcMonkRest; onChange: (next: PcMonkRest) => void;
}) {
  const { sheet } = usePcSheetAdapter();
  const monk = pcMonk(sheet.build);
  const { brew } = value;
  if (!monk?.has("brew")) return null;
  const flavors = brewFlavors(monk);
  const { bottle } = monkState(monk, sheet.play);
  const set = (choice?: PcBrewChoice) => onChange({ ...value, brew: choice });
  const flavor = (second: boolean) => (
    <label className={styles.choice}>
      {second ? "Second flavor" : "Make one pint"}
      <select value={brew?.flavors[Number(second)] ?? ""} onChange={event => {
        const name = flavors.find(row => row === event.target.value);
        if (second && brew) set({ ...brew, flavors: name ? [brew.flavors[0], name] : [brew.flavors[0]] });
        else if (name) set({ supplies: false, ...brew, flavors: [name] });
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
      {bottle && !!monkPool(monk, sheet, "mystic-brew")?.current && <p>The undrunk {bottle.flavors.join(" + ")} will vanish.</p>}
      {flavor(false)}
      {brew && (
        <>
          {monk.has("masterBrewer") && flavor(true)}
          {brew.flavors.map(name => <p className={rest.muted} key={name}>{summaries[name]}</p>)}
          <label className={rest.checkRow}>
            <input type="checkbox" checked={brew.supplies} onChange={event => set({ ...brew, supplies: event.target.checked })} />
            I’m holding Brewer’s Supplies and have a bottle or flask
          </label>
          <label className={rest.checkRow}>
            <input type="checkbox" checked={!!brew.enhance} onChange={event => {
              const { flavors, supplies } = brew;
              set({ flavors, supplies, ...(event.target.checked ? { enhance: true } : {}) });
            }} />
            Spend 1 Focus after recovery for 8 hours instead of 1
          </label>
          <p className={rest.muted}>Spend the Mystic Brew counter when you drink the full pint. The benefits start then.</p>
        </>
      )}
    </fieldset>
  );
}
