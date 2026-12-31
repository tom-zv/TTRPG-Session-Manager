import { useState } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { castable } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { offeredUses, payerOf, type HeldUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { listedSpell, listedSpells, listLabel, sourceNames } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import { termsOfItemUse } from "shared/domain/dnd5e/itemUse.js";
import { carriedUses, itemCastOf } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import { titleCase } from "../Effects/effectText.js";
import type { UsePick } from "./useDraft.js";
import s from "./UseAction.module.css";

interface Entry { pick: UsePick; name: string; detail: string }

/** What a use without a time of its own takes: "1 Superiority Die". Nothing where it is free or no counter pays. */
function costOf(sheet: PcSheet, held: HeldUse): string | undefined {
  const label = payerOf(sheet, held)?.label, amount = held.use.cost?.amount;
  return label && amount ? `${amount} ${amount === 1 ? label.replace(/\bDice$/, "Die").replace(/\bPoints$/, "Point") : label}` : label;
}

export function entriesOf(actor: DnD5eEntity, sheet?: PcSheet): Entry[] {
  if (!sheet) {
    const actions = actor.actions ?? [];
    const spells = listedSpells(actor);
    return [...actions.filter(row => actions.filter(other => other.name === row.name && other.actionType === row.actionType).length === 1)
      .map(({ name, actionType }) => ({ pick: { kind: "creatureAction", section: actionType, name }, name, detail: titleCase(actionType.replaceAll("_", " ")) } as const)),
      // One that stands twice in the same list cannot be told apart.
      ...spells.filter(row => listedSpell(actor, sourceNames(row))).map(row => ({ pick: { kind: "creatureSpell", ...sourceNames(row) } as const, name: row.entry.name,
        detail: [row.blockName, listLabel(row)].join(" · ") }))];
  }
  const origin = (id: string) => sheet.build.spellSources.find(source => source.id === id)?.origin.name;
  return [
    ...offeredUses(sheet).map(held => { const { feature, use: { key, name, timing } } = held; return { pick: { kind: "feature", featureId: feature.id, use: key } as const, name,
      detail: [timing ? titleCase(timing) : costOf(sheet, held), feature.name !== name && feature.name].filter(Boolean).join(" · ") }; }),
    ...sheet.calculated.spells.filter(castable).toSorted((a, b) => a.level - b.level || a.name.localeCompare(b.name)).map(({ sourceId, id, name, level }) => ({
      pick: { kind: "spell", sourceId, entryId: id } as const, name, detail: [level ? `Level ${level}` : "Cantrip", origin(sourceId)].filter(Boolean).join(" · ") })),
    ...carriedUses(sheet).map(({ row, title, use }) => ({ pick: { kind: "item", rowId: row.rowId, use: use.key } as const, name: title,
      detail: [use.timing ? titleCase(use.timing) : "Item", title === row.name ? use.name : title === use.name && row.name, ...termsOfItemUse(use)].filter(Boolean).join(" · ") })),
    ...sheet.calculated.itemSpells.flatMap(source => source.spells.flatMap(spell => {
      const pick = itemCastOf(source, spell);
      return pick ? [{ pick, name: titleCase(spell.name), detail: [spell.level ? `Level ${spell.level}` : "Item", source.item].join(" · ") }] : [];
    })),
  ];
}

export function UsePicker({ entries, choose }: { entries: Entry[]; choose: (pick: UsePick) => void }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const found = entries.filter(({ name }) => name.toLowerCase().includes(query));
  return <>
    {entries.length > 6 && <div className={s.line}><input type="search" aria-label="Search actions" placeholder="Search" value={search} onChange={event => setSearch(event.target.value)} /></div>}
    {found.map(({ pick, name, detail }) => <button key={JSON.stringify(pick)} type="button" className={s.choice} onClick={() => choose(pick)}>
      <span className={s.identity}><strong>{name}</strong>{detail && <span>{detail}</span>}</span></button>)}
    {!found.length && <p className={s.line}>{entries.length ? "No match." : "Nothing here can be used. Record it with Damage, Heal or Effect."}</p>}
  </>;
}
