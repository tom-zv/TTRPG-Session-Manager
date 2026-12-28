import { useState } from "react";
import { payForWriting } from "shared/domain/encounters/dnd5e/pcWizard/writing.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { arcanaPrice, kirinArcana, rarities, spellServicePrice } from "shared/domain/encounters/dnd5e/pcWarcraft/arcana.js";
import { Button } from "src/components/Button/Button.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import { Check, Group, NumberField } from "../wizard/controls.js";
import type { FactionPanel } from "./Training.js";
import styles from "../wizard/Wizard.module.css";

function HalfPrice({ panel, kind }: { panel: FactionPanel; kind: "item" | "spell" }) {
  const { locked, run, standing } = panel;
  const [purse, pay] = useState(false);
  const [item, choose] = useState("");
  const [query, filter] = useState("");
  const [rank, select] = useState(1);
  const [override, price] = useState<number>();
  const spell = kind === "spell";
  const choices = spell ? [] : kirinArcana(standing.tier).filter(name => name.toLowerCase().includes(query.toLowerCase().trim()));
  const selected = choices.includes(item) && arcanaPrice(item);
  const amount = override ?? (spell ? spellServicePrice[rank] : selected ? selected.gp : 0);
  const valid = Number.isInteger(amount) && amount > 0 && amount <= PC_LIMITS.amount
    && (spell ? !!query.trim() && rank <= standing.spellLevel : !!selected);
  const payment = purse ? "purse" : "paid";
  const short = valid && purse && !payForWriting(panel.sheet.play, amount / 2, payment);
  return <details className={styles.disclosure}>
    <summary>{spell ? "Spellcasting · up to level " + standing.spellLevel : "Arcana item · up to " + rarities[standing.tier]}</summary>
    <div className={styles.stack}>
      {spell ? <>
        <label className={styles.stack}>Spell the archmage casts
          <input type="text" value={query} maxLength={PC_LIMITS.label} onChange={event => filter(event.target.value)} />
        </label>
        <label className={styles.stack}>Spell level
          <select value={rank} onChange={event => { select(Number(event.target.value)); price(undefined); }}>
            {spellServicePrice.slice(0, standing.spellLevel + 1).map((_, level) =>
              <option key={level} value={level}>{level ? "Level " + level : "Cantrip"}</option>)}
          </select>
        </label>
      </> : <>
        <input aria-label="Filter Arcana items" type="search" placeholder="Search Arcana items" value={query}
          onChange={event => { filter(event.target.value); choose(""); price(undefined); }} />
        <label className={styles.stack}>Arcana item
          <select value={selected ? item : ""} onChange={event => { choose(event.target.value); price(undefined); }}>
            <option disabled value="">{choices.length ? "Choose an item" : "No matching items"}</option>
            {choices.map(name => <option key={name} value={name}>{name} · {arcanaPrice(name)?.rarity}</option>)}
          </select>
        </label>
        <p>Record the favor here. Add the exact item in Gear when the archmage delivers it.</p>
      </>}
      {(spell || selected) && <>
        <p>Confirm the usual cost with the GM, including {spell ? "expensive components" : "any base equipment"}.</p>
        <div className={styles.row}><NumberField label="Usual cost (GP)" min={1} max={PC_LIMITS.amount} value={amount} onChange={price} /></div>
        <Check checked={purse} onChange={pay}>Pay {valid ? amount / 2 : "half"} GP from my coins</Check>
        {short && <p role="status">You need {amount / 2} GP. Add coins in Gear or arrange separate payment.</p>}
        <Button disabled={locked || !valid || short} onKeyDown={ignoreHeldEnter} onClick={async () => {
          const sent = await run(spell ? { kind, name: query, rank, payment, price: amount } : { kind, item, payment, price: amount }, "Favor recorded.");
          if (sent) { filter(""); choose(""); price(undefined); pay(false); }
        }}>Use 1 favor{valid ? " · " + (amount / 2) + " GP" : ""}{!purse ? " · paid separately" : ""}</Button>
      </>}
    </div>
  </details>;
}

export function KirinTor({ panel }: { panel: FactionPanel }) {
  const { sheet, standing, locked, run } = panel;
  const { score, used, tier, lifestyle, remaining, services } = standing;
  const { dalaran, recentFavors } = sheet.play.warcraftRenown ?? {};
  return <>
    <Group title="Dalaran">
      {tier > 0 && <p>{lifestyle} lifestyle at no cost.</p>}
      <Check checked={!!dalaran} disabled={locked} onChange={value => void run({ kind: value ? "establish" : "move" }, "Bastion location saved.")}>
        My Bastion is in Dalaran · +1 Renown
      </Check>
      {dalaran && tier >= 2 && <p>Maintain order · the GM rolls two Bastion Events. Choose one.</p>}
    </Group>
    <Group title={"Kirin Tor favors · " + remaining + " left"}>
      <p>{used} requested · {score} Renown</p>
      {used > score && <p role="status">You may owe the Kirin Tor a mission. Previous requests still count when your score recovers.</p>}
      {remaining > 0 && <>
        <HalfPrice panel={panel} kind="spell" />
        <HalfPrice panel={panel} kind="item" />
        {services.map(({ service, title }) => <Button key={service} disabled={locked} onKeyDown={ignoreHeldEnter}
          onClick={() => void run({ kind: "service", service }, "Favor recorded.")}>{title} · 1 favor</Button>)}
      </>}
      {recentFavors?.length && <details className={styles.disclosure}>
        <summary>Recent requests</summary>
        {recentFavors.map((row, index) => <p key={used - index}>{used - index}. {row}</p>)}
      </details>}
    </Group>
  </>;
}
