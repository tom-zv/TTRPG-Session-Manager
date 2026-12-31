import { useState } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { castable } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { offeredUses } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { titleCase } from "../Effects/effectText.js";
import type { UsePick } from "./useDraft.js";
import s from "./UseAction.module.css";

interface Entry { pick: UsePick; name: string; detail: string }

export function entriesOf(actor: DnD5eEntity, sheet?: PcSheet): Entry[] {
  if (!sheet) {
    const actions = actor.actions ?? [];
    return actions.filter(row => actions.filter(other => other.name === row.name && other.actionType === row.actionType).length === 1)
      .map(({ name, actionType }) => ({ pick: { kind: "creatureAction", section: actionType, name }, name, detail: titleCase(actionType.replaceAll("_", " ")) }));
  }
  const origin = (id: string) => sheet.build.spellSources.find(source => source.id === id)?.origin.name;
  return [
    ...offeredUses(sheet).map(({ feature, use: { key, name, timing } }) => ({ pick: { kind: "feature", featureId: feature.id, use: key } as const, name,
      detail: [timing ? titleCase(timing) : "Feature", feature.name !== name && feature.name].filter(Boolean).join(" · ") })),
    ...sheet.calculated.spells.filter(castable).toSorted((a, b) => a.level - b.level || a.name.localeCompare(b.name)).map(({ sourceId, id, name, level }) => ({
      pick: { kind: "spell", sourceId, entryId: id } as const, name, detail: [level ? `Level ${level}` : "Cantrip", origin(sourceId)].filter(Boolean).join(" · ") })),
  ];
}

export function UsePicker({ entries, choose }: { entries: Entry[]; choose: (pick: UsePick) => void }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const found = entries.filter(({ name }) => name.toLowerCase().includes(query));
  return <>
    {entries.length > 6 && <div className={s.line}><input type="search" aria-label="Search actions" placeholder="Search" value={search} onChange={event => setSearch(event.target.value)} /></div>}
    {found.map(({ pick, name, detail }) => <button key={JSON.stringify(pick)} type="button" className={s.choice} onClick={() => choose(pick)}>
      <span className={s.identity}><strong>{name}</strong><span>{detail}</span></span></button>)}
    {!found.length && <p className={s.line}>{entries.length ? "No match." : "Nothing here can be used. Record it with Damage, Heal or Effect."}</p>}
  </>;
}
