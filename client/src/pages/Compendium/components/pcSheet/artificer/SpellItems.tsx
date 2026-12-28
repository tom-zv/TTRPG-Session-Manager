import { useState } from "react";
import type { PcInventoryRowId, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { ordinaryCantrips, ordinaryPreparations } from "shared/domain/encounters/dnd5e/artificer/spellcraft.js";
import { focusEligible, planName, signed, storageEligible } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { RichText } from "../../RichText/RichText.js";
import { Act, Entry, Pick, poolOf, rowChoice, uses, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

function Cantrips({ desk }: { desk: Desk }) {
  const { owner, sheet, state, options } = desk;
  const from = ordinaryCantrips(sheet.build, owner);
  const [old, setOld] = useState<PcSpellId>();
  const [chosen, setChosen] = useState<number>();
  const known = new Set(sheet.build.spellSources.filter(source => source.classId === owner.id)
    .flatMap(source => source.spells.map(spell => planName(spell.name))));
  const list = options?.spells.filter(spell => !spell.level && !known.has(planName(spell.name)) && planName(spell.name) !== "mending") ?? [];
  const next = list.find(spell => spell.id === chosen);
  return (
    <Entry title="Change a cantrip" meta="Once per Long Rest">
      {from.length ? <p>{from.map(spell => spell.name).join(" · ")} · Mending stays.</p> : <p>Choose your cantrips under Spells.</p>}
      {state.cantripChanged ? <p>Already changed this rest.</p> : state.rest !== "long" || desk.quick ?
        <p>Finish a Long Rest in the full sheet to replace one Artificer cantrip.</p> : !!from.length && <>
          <div className={styles.fields}>
            <Pick label="Forget" value={old} change={setOld} choices={from.map(spell => [spell.id, spell.name])} />
            <Pick label="Learn" value={chosen} change={setChosen} choices={list.map(spell => [spell.id, `${spell.name} · ${spell.source}`])} />
          </div>
          <Act desk={desk} confirm="Replace this cantrip until you change it at another Long Rest?"
            action={old && next ? { type: "swapCantrip", from: old, spellId: next.id } : undefined}>Change cantrip</Act>
        </>}
    </Entry>
  );
}

function Preparations({ desk }: { desk: Desk }) {
  const { sheet, owner, options } = desk;
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const held = ordinaryPreparations(sheet, owner);
  const learned = new Set(sheet.build.spellSources.filter(source => source.classId === owner.id)
    .flatMap(source => source.spells.filter(spell => spell.withSlot !== false).map(spell => planName(spell.name))));
  const available = options?.preparations?.filter(spell => !learned.has(planName(spell.name))) ?? [];
  const changes = held.flatMap(spell => chosen[spell.id] ? [{ from: spell.id, spellId: chosen[spell.id] }] : []);
  const replacing = new Set(changes.map(row => planName(available.find(spell => spell.id === row.spellId)?.name ?? "")));
  return (
    <Entry title="Change prepared spells" meta={`${held.length} ordinary preparations`}>
      <p>Replace any number at the end of a Long Rest. Always-prepared spells stay. Use Spells for choices already on your sheet.</p>
      {desk.state.rest === "long" && !desk.quick && !!held.length && <details>
        <summary>Choose replacements{changes.length ? ` · ${changes.length} selected` : ""}</summary>
        <div className={styles.panel}>
          <label className={styles.input}>Filter replacements<input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
          <div className={styles.fields}>
            {held.map(current => {
              const value = chosen[current.id] ?? 0;
              const matches = available.filter(spell => spell.id === value ||
                (!replacing.has(planName(spell.name)) && planName(spell.name).includes(planName(search))));
              return <Pick key={current.id} label={`Instead of ${current.name}`} value={value}
                choices={[[0, "Keep"], ...matches.map(spell => [spell.id, `L${spell.level} · ${spell.name} · ${spell.source}`] as const)]}
                change={spellId => setChosen({ ...chosen, [current.id]: spellId })} />;
            })}
          </div>
          <Act desk={desk} action={!!changes.length && !replacing.has("") && { type: "prepare", changes }}>
            {`Replace ${changes.length} prepared spell${changes.length === 1 ? "" : "s"}`}
          </Act>
        </div>
      </details>}
    </Entry>
  );
}

function Storage({ desk }: { desk: Desk }) {
  const { owner, sheet, state, options, casting } = desk;
  const [rowId, setRow] = useState<PcInventoryRowId>();
  const [chosen, setChosen] = useState<number>();
  const [search, setSearch] = useState("");
  const pool = poolOf(desk, "spell-storing-item");
  const eligible = sheet.inventory.items.filter(row => storageEligible(row, sheet.build, owner, state));
  const spells = options?.spells.filter(spell => spell.level > 0 && planName(spell.name).includes(planName(search))) ?? [];
  const next = spells.find(spell => spell.id === chosen);
  const stored = state.stored;
  const spell = stored?.spell;
  return (
    <Entry title="Spell-Storing Item" meta={stored ? uses(desk, "spell-storing-item") : "Empty"}>
      {stored && spell && <div className={styles.panel}>
        <h4>{sheet.inventory.items.find(row => row.rowId === stored.rowId)?.name} · {spell.name}</h4>
        <p>Magic action · Level {spell.level} · {spell.source} · INT {signed(casting.int)}
          {spell.concentration && " · The holder concentrates"}</p>
        {spell.details && <details>
          <summary>{spell.details.range} · {spell.details.duration}</summary>
          {spell.details.paragraphs.map((text, i) => <RichText key={i} text={text} />)}
        </details>}
        {stored.usedThisTurn ?
          <Act desk={desk} action={{ type: "nextTurn" }}>Start holder’s next turn</Act> :
          <Act desk={desk} action={!!pool?.current && { type: "useStored" }}>Use stored spell</Act>}
      </div>}
      <p className={styles.hint}>The spell lasts until its uses run out or you store a new one. Using it costs no spell slot.</p>
      {!desk.quick && state.rest === "long" && !state.storedToday ? <>
        <p>Store an Artificer spell in a weapon or focus. It can be unprepared. Only level 1–3 spells with an action casting time and no consumed material qualify.</p>
        <div className={styles.fields}>
          <Pick label="Item to touch" value={rowId} change={setRow} choices={eligible.map(rowChoice)} />
          <label>Filter spells<input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
        </div>
        <Pick label="Spell to store" value={chosen} change={setChosen}
          choices={spells.map(spell => [spell.id, `L${spell.level} · ${spell.name} · ${spell.source}${spell.concentration ? " · Concentration" : ""}`])} />
        <Act desk={desk} action={rowId && next && eligible.some(row => row.rowId === rowId) ? { type: "store", rowId, spellId: next.id } : undefined}
          confirm={stored && `Replace the remaining uses of ${stored.spell.name}?`}>
          {`Store spell · ${pool?.capacity ?? 0} uses`}
        </Act>
      </> : <p>Store a spell after your next Long Rest in the full sheet.</p>}
    </Entry>
  );
}

export function SpellItems({ desk }: { desk: Desk }) {
  const { sheet, owner, state, casting } = desk;
  const focuses = sheet.inventory.items.filter(row => focusEligible(row, sheet.build, owner, state));
  return (
    <>
      <Entry title="Artificer spellcasting" meta={`Attack ${signed(casting.attack)} · DC ${casting.dc}`}>
        <p>Hold Thieves’ Tools, Tinker’s Tools or an Artisan’s Tool you’re proficient with. Your spells always have a Material component.</p>
        <p className={styles.hint}>Carried focuses · {focuses.map(row => row.name).join(", ") || "None in Gear"}</p>
        {owner.level >= 5 && <p className={styles.hint}>Cast Homunculus Servant with a gem worth 100 GP or more. Manage it in Actions.</p>}
      </Entry>
      {owner.has("Spell-Storing Item") && <Storage desk={desk} />}
      <Preparations key={sheet.revisions.build} desk={desk} />
      <Cantrips desk={desk} />
    </>
  );
}
