import { useState } from "react";
import type { PcInventoryRow, PcSkill } from "shared/DTO/pcSheets/types.js";
import { ARTISAN_TOOLS } from "shared/domain/encounters/dnd5e/pcTools.js";
import { planName, signed, transformedTool } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { activeMagicTool, toolUse } from "shared/domain/encounters/dnd5e/artificer/tools.js";
import { checkTerms, trainedTools } from "shared/domain/encounters/dnd5e/artificer/toolChecks.js";
import { Act, Entry, fits, FlashUse, namedChoice, NumberField, Pick, poolOf, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

function Borrow({ desk, row }: { desk: Desk; row: PcInventoryRow }) {
  const [picked, setPicked] = useState<number>();
  const [filter, setFilter] = useState("");
  const [elapsed, setElapsed] = useState<number>(1);
  const use = toolUse(desk.state, row);
  const grant = use?.grant;
  if (grant) return (
    <>
      <p>{grant.spell.name} · {grant.hours} h left. Cast as an Artificer cantrip in Spells.</p>
      <div className={styles.fields}>
        <Pick label="Time passed outside rests" choices={Array.from({ length: grant.hours }, (_, i) => [i + 1, `${i + 1} h`] as const)}
          value={elapsed} change={setElapsed} />
        <Act desk={desk} action={elapsed <= grant.hours && { type: "toolTime", rowId: row.rowId, hours: elapsed }}>
          {elapsed === grant.hours ? "End borrowed cantrip" : "Advance time"}
        </Act>
      </div>
    </>
  );
  if (use) return <p className={styles.hint}>Cantrip spent until dawn.</p>;
  const known = new Set(desk.sheet.calculated.spells.filter(spell => !spell.level).map(spell => planName(spell.name)));
  const choices = (desk.options?.toolCantrips ?? []).filter(spell =>
    !known.has(planName(spell.name)) && planName(spell.name).includes(planName(filter)))
    .sort((a, b) => a.name.localeCompare(b.name) || Number(b.source === "XPHB") - Number(a.source === "XPHB"))
    .map(spell => [spell.id, `${spell.name} · ${spell.source}`] as const);
  const selected = choices.find(([id]) => id === picked);
  return (
    <div className={styles.fields}>
      <label>Find a cantrip
        <input type="search" value={filter} onChange={event => setFilter(event.target.value)} />
      </label>
      <Pick label="Unknown cantrip · any class" choices={choices} value={picked} change={setPicked} />
      <Act desk={desk} action={selected && { type: "borrowCantrip", rowId: row.rowId, spellId: selected[0] }}
        confirm={`Borrow ${selected?.[1]} as an Artificer cantrip for 8 hours? The tool can’t grant another until dawn.`}>
        Borrow for 8 h · Action
      </Act>
    </div>
  );
}

function ToolForm({ desk, row }: { desk: Desk; row: PcInventoryRow }) {
  const tool = activeMagicTool(row);
  const form = transformedTool(row, desk.state);
  const [change, setChange] = useState<string>();
  if (!tool) return null;
  return (
    <Entry title={row.name} meta={form ?? "Attuned"}>
      <div className={styles.fields}>
        <Pick label="Artisan’s tools" choices={ARTISAN_TOOLS.map(namedChoice)} value={change ?? form} change={setChange} />
        <Act desk={desk} action={!!change && change !== form && { type: "shapeTool", rowId: row.rowId, form: change }}>
          {tool === "Manifold Tool" ? "Transform · Magic action" : "Transform · Action"}
        </Act>
      </div>
      {form && <p className={styles.hint}>Proficient with this copy. Use it for checks, crafting or as your focus.</p>}
      {tool === "All-Purpose Tool" && <Borrow desk={desk} row={row} />}
    </Entry>
  );
}

function Utilize({ desk }: { desk: Desk }) {
  const [name, setName] = useState<string>();
  const [action, setAction] = useState<string>();
  const [skill, setSkill] = useState<PcSkill | "">("");
  const [first, setFirst] = useState<number>();
  const [second, setSecond] = useState<number>();
  const { sheet } = desk;
  const list = trainedTools(sheet, desk.owner);
  const tool = list.find(item => item.name === name) ?? list[0];
  if (!tool) return null;
  const options = (Object.keys(sheet.calculated.skills) as PcSkill[]).filter(key => {
    const rank = sheet.calculated.skills[key].rank;
    return rank === "proficient" || rank === "expertise";
  });
  const terms = checkTerms(sheet, tool, skill && options.includes(skill) ? skill : undefined);
  const [task, dc] = tool.uses.find(([key]) => key === action) ?? tool.uses[0];
  const total = fits(first, 1, 20) && (!terms.advantage || fits(second, 1, 20))
    ? Math.max(first, terms.advantage ? second! : first) + terms.bonus : undefined;
  const success = total !== undefined && total >= dc;
  const flash = poolOf(desk, "flash-of-genius");
  return (
    <Entry title="Tool check" meta="Utilize action">
      <div className={styles.fields}>
        <Pick label="Proficient tool" choices={list.map(row => namedChoice(row.name))} value={tool.name}
          change={value => { setName(value); setAction(undefined); setFirst(undefined); setSecond(undefined); }} />
        <Pick label="Task" choices={tool.uses.map(([name, dc]) => [name, `${name} · DC ${dc}`] as const)} value={task} change={setAction} />
        <Pick label="Also using a proficient skill" choices={[["", "None"], ...options.map(name => [name, name.charAt(0).toUpperCase() + name.slice(1)] as const)]} value={skill} change={setSkill} />
      </div>
      <p>{tool.ability.toUpperCase()} {signed(terms.modifier)} · {terms.expert ? "Expertise" : "Proficiency"} +{terms.proficiency}
        {terms.other ? ` · Other ${signed(terms.other)}` : ""}{terms.advantage && " · Advantage"}</p>
      <div className={styles.fields}>
        <NumberField label="d20" min={1} max={20} value={first} change={setFirst} />
        {terms.advantage && <NumberField label="Second d20" min={1} max={20} value={second} change={setSecond} />}
      </div>
      <p role="status">{total === undefined ? `Roll ${terms.advantage ? "twice and take the higher" : "once"} · ${signed(terms.bonus)} vs DC ${dc}`
        : `${total} vs DC ${dc} · ${success ? "Success" : "Failure"}`}</p>
      {total !== undefined && !success && flash && flash.current > 0 &&
        <FlashUse desk={desk} action={{ type: "flash", roll: total, target: tool.name }}>
          {`Flash of Genius · Reaction for ${total + desk.casting.bonus}`}
        </FlashUse>}
    </Entry>
  );
}

export function Tools({ desk }: { desk: Desk }) {
  return (
    <>
      {desk.sheet.inventory.items.map(row => activeMagicTool(row) && <ToolForm key={row.rowId} desk={desk} row={row} />)}
      <Utilize desk={desk} />
    </>
  );
}
