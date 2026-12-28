import { useContext, useState } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { isArmor, planName } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Button } from "src/components/Button/Button.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../catalogAdapter.js";
import styles from "./Workshop.module.css";

export function PlanPicker({ question, value, change, disabled }: {
  question: string;
  value: string;
  change: (value: string) => void;
  disabled?: boolean;
}) {
  const adapter = useContext(PcSheetAdapterContext);
  const catalog = usePcCatalogAdapter();
  const parts = /^item-plan-(armor|\d+)-((?:common|uncommon|rare)-item)$/.exec(question);
  if (!parts || !adapter || !catalog?.useArtificer) {
    return <p>Open the character sheet to choose a published item for this plan.</p>;
  }
  return <Printings sheet={adapter.sheet} useOptions={catalog.useArtificer} armor={parts[1] === "armor"} alternative={parts[2]}
    value={value} change={change} disabled={disabled} />;
}

function Printings({ sheet, useOptions, armor, alternative, value, change, disabled }: {
  sheet: PcSheet;
  useOptions: NonNullable<PcCatalogAdapter["useArtificer"]>;
  armor: boolean;
  alternative: string;
  value: string;
  change: (value: string) => void;
  disabled?: boolean;
}) {
  const [search, setSearch] = useState("");
  const { status, data, error, retry } = useOptions(sheet);
  if (status === "error") return <p role="alert">{error} <Button variant="ghost" size="sm" onClick={retry}>Retry</Button></p>;
  if (!data) return <p role="status">Checking available plans…</p>;
  const names = new Map<string, Set<string>>();
  for (const item of data.items) {
    if (!item.plans.includes(alternative) || (armor && !isArmor(item.category))) continue;
    // A plan for a family still asks which particular base item to make at each rest.
    const name = item.family ?? item.name;
    const books = names.get(name) ?? new Set<string>();
    books.add(item.source);
    names.set(name, books);
  }
  const matches = [...names].filter(([name]) => name === value || planName(name).includes(planName(search)))
    .sort(([left], [right]) => left.localeCompare(right));
  const label = armor ? "Armor plan" : "Magic item plan";
  return (
    <div className={styles.fields}>
      {names.size > 12 && <label>Filter plans<input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>}
      <label>{label}
        <select value={value} onChange={event => change(event.target.value)} disabled={disabled || !matches.length}>
          <option value="">{matches.length ? "Choose one" : "No matching items"}</option>
          {value && !names.has(value) && <option value={value}>{value} · saved</option>}
          {matches.map(([name, books]) => <option key={name} value={name}>{name} · {[...books].join(", ")}</option>)}
        </select>
      </label>
      <span className={styles.hint}>Each different item is a separate plan. Make it after a Long Rest in the Artificer workshop.</span>
    </div>
  );
}
