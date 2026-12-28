import { useState } from "react";
import type { PcInventoryRowId, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { recipe, scribingSpells } from "shared/domain/encounters/dnd5e/artificer/crafting.js";
import { Button } from "src/components/Button/Button.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { Act, Check, Entry, fits, namedChoice, NumberField, Pick, rowChoice, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

const duration = (hours: number) => `${Number(hours.toFixed(2))} h`;
const price = (cost: number) => `${cost / 100} GP`;

function StartProject({ desk }: { desk: Desk }) {
  const { owner, sheet } = desk;
  const catalog = usePcCatalogAdapter();
  const [scroll, setScroll] = useState<PcSpellId>();
  const [scribe, setScribe] = useState(false);
  const [term, setTerm] = useState("");
  const [itemId, setItem] = useState<number>();
  const [supplied, setSupplied] = useState(false);
  const [base, setBase] = useState<PcInventoryRowId>();
  const [chosenTool, setTool] = useState<string>();
  const [help, setHelp] = useState<number | undefined>(0);
  const [ready, setReady] = useState(false);
  const search = useDebouncedValue(term.trim(), 250);
  const request = catalog?.useArtificer?.(sheet, search);
  const items = term.trim() === search ? request?.data?.items : undefined;
  const item = scribe ? undefined : items?.find(row => row.id === itemId);
  const spells = scribingSpells(sheet);
  const spell = scribe ? spells.find(row => row.id === scroll) : undefined;
  const assistants = scribe ? 0 : help;
  const held = item?.baseId ? sheet.inventory.items.filter(row => !row.copy && !row.equipped && row.itemId === item.baseId) : [];
  const useBase = supplied && held.find(row => row.rowId === base)?.rowId || undefined;
  const details = fits(assistants, 0, 20) ? recipe(sheet, owner, item, spell?.id, assistants, !!useBase) : undefined;
  const tool = details?.tools.length === 1 ? details.tools[0] : details?.tools.find(name => name === chosenTool);
  const enough = details && details.costCp <= sheet.calculated.copperValue;
  const reset = () => { setReady(false); setSupplied(false); setTool(undefined); setBase(undefined); };
  return (
    <Entry title="New project" meta={`Purse · ${price(sheet.calculated.copperValue)}`}>
      <div className={styles.line} role="group" aria-label="Crafting project">
        <Button size="sm" variant={scribe ? "ghost" : "primary"} aria-pressed={!scribe} onClick={() => { reset(); setScribe(false); }}>Item</Button>
        <Button size="sm" variant={scribe ? "primary" : "ghost"} aria-pressed={scribe} onClick={() => { reset(); setScribe(true); }}>Spell Scroll</Button>
      </div>
      {scribe ? <>
        <Pick label="Prepared spell" value={scroll} change={id => { reset(); setScroll(id); }}
          choices={spells.map(row => [row.id, `L${row.level} · ${row.name} · ${row.source}`])} />
        <p>Keep the spell prepared each day and supply its components. Consume any the spell would consume when the scroll is finished.</p>
      </> : <>
        <label className={styles.input}>Find a published item
          <input type="search" value={term} onChange={event => { reset(); setItem(undefined); setTerm(event.target.value); }} placeholder="Search by name" />
        </label>
        {request?.status === "error" && <p role="alert">{request.error} <Button size="sm" onClick={request.retry}>Retry</Button></p>}
        {request?.status === "loading" && <p role="status">Looking up items…</p>}
        <Pick label="Item" choices={(items ?? []).map(row => [row.id, `${row.name} · ${row.source} · ${row.rarity}`])}
          value={itemId} change={id => { reset(); setItem(id); }} />
        {items?.length === 100 && <p className={styles.hint}>Showing the first 100 results. Narrow your search to see more.</p>}
        {!!held.length && <>
          <Check checked={supplied} change={value => { setReady(false); setSupplied(value); }}>Supply an item from Gear instead of buying the base</Check>
          {supplied && <Pick label="Consume this base item" value={base} change={setBase} choices={held.map(rowChoice)} />}
        </>}
        <NumberField label="Qualified assistants agreed with GM" value={help} max={20} change={number => { setReady(false); setHelp(number); }} />
      </>}
      {details ? <>
        <div className={styles.panel}>
          <h4>{details.name}</h4>
          <p>{price(details.costCp)} materials · {duration(details.hours)}{details.accelerated && ` · ${owner.specialist} half time`}</p>
          {details.tools.length > 1 ? <Pick label={details.assigned ? "Tool agreed with GM" : "Proficiency"} value={tool} change={setTool}
            choices={details.tools.map(namedChoice)} /> : <p>{tool ?? "Required tool proficiency missing."}</p>}
          {details.missing && <p>{details.missing}</p>}
          {!enough && <p>Your purse can’t cover these materials.</p>}
        </div>
        <Check checked={ready} change={setReady}>Required tools, materials and any GM permissions are in place.</Check>
        <Act desk={desk} confirm={`Pay ${price(details.costCp)} from your purse${useBase ? " and use up the selected item" : ""} to begin ${details.name}?`}
          action={ready && enough && !details.missing && tool && assistants !== undefined && (!supplied || !!useBase)
            ? { type: "craft", itemId: item?.id, scroll: spell?.id, assistants, tool, tools: true, materials: true, useBase }
            : undefined}>Pay and start</Act>
      </> : (item || spell) && <p>Check the item’s published cost and rarity. Scribe Spell Scrolls separately. A Potion of Healing takes a day without assistants.</p>}
    </Entry>
  );
}

export function Projects({ desk }: { desk: Desk }) {
  const { project } = desk.state;
  const [hours, setHours] = useState<number | undefined>(() => project ? Math.min(8, Math.ceil(project.hours - project.worked)) : 8);
  if (!project) return <StartProject desk={desk} />;
  const remaining = project.hours - project.worked;
  return (
    <Entry title={project.name} meta={`${price(project.costCp)} paid`}>
      <p>{project.tool} · {duration(project.worked)} of {duration(project.hours)} worked · {duration(remaining)} left</p>
      <progress aria-label="Project hours worked" value={project.worked} max={project.hours} />
      <p className={styles.hint}>Record time worked with the same proficiencies, assistants, materials and spells. At completion, the item goes to Gear.</p>
      <NumberField label="Hours worked" min={1} max={10000} value={hours} change={setHours} />
      <div className={styles.line}>
        <Act desk={desk} action={fits(hours, 1, 10000) && { type: "work", hours, materials: true }}>
          {hours && hours >= remaining ? "Finish project" : "Record work"}
        </Act>
        <Act desk={desk} action={{ type: "abandon" }} confirm="Abandon the project? Paid materials will be lost." danger>Abandon</Act>
      </div>
    </Entry>
  );
}
