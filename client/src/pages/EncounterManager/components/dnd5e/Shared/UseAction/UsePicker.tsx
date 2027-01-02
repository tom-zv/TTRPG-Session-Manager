import { useState } from "react";
import type { EffectSuggestion } from "shared/DTO/effects/library.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { pcTrainingOwners } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { markCopy } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { castable } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { slotText } from "shared/domain/dnd5e/featureUse.js";
import { counterOf, offeredUses, usableRows, type HeldUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { spendSeen } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { Board } from "../Effects/useEffectPicker.js";
import { listedCounter, listedSpell, listedSpells, listLabel, sourceNames } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import { termsOfItemUse } from "shared/domain/dnd5e/itemUse.js";
import { carriedUses, itemCastOf } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import { titleCase } from "../Effects/effectText.js";
import type { UsePick } from "./useDraft.js";
import s from "./UseAction.module.css";

interface Entry { pick: UsePick | EffectSuggestion; name: string; detail: string; viaCast?: boolean }

/** What a use without a time of its own takes: "1 Superiority Die". Nothing where it is free or no counter pays. */
function costOf(sheet: PcSheet, held: HeldUse): string | undefined {
  const label = counterOf(sheet, held)?.label, { cost, slot } = held.use;
  const counter = label && cost?.amount ? priced(label, cost.amount) : label;
  return slot ? [counter, slotText(slot)].filter(Boolean).join(slot.either ? " or " : " and ") : counter;
}
const priced = (label: string, amount: number) => `${amount} ${amount === 1 ? label.replace(/\bDice$/, "Die").replace(/\bPoints$/, "Point") : label}`;

/** What pays for a copy of a spell that takes no slots, and the feature that gives it: the same spell often stands beside it. */
function ownPayerOf({ build, calculated }: PcSheet, { id, level, binding, rights, withSlot, freeUsePoolId, atWill }: PcSpellView): (string | undefined)[] {
  if (!level || (rights?.withSlot ?? withSlot) !== false || binding?.kind === "pactSlot") return [];
  const pool = binding?.kind === "resource" && calculated.pools.find(row => row.id === rights?.poolId);
  const paid = pool && binding.kind === "resource" ? priced(pool.label, binding.amount) : binding?.kind === "atWill" || atWill ? "At will" : binding?.kind === "limited" || freeUsePoolId ? "Free use" : undefined;
  return paid ? [paid, pcTrainingOwners(build).find(({ origin }) => pcSpellMarks(origin).some(mark => mark.id === id))?.origin?.name] : [];
}

export function entriesOf(actor: DnD5eEntity, board: Board, sheet?: PcSheet): Entry[] {
  if (!sheet) {
    const rows = usableRows(actor);
    const spells = listedSpells(actor);
    return [...rows.filter(row => rows.filter(other => other.name === row.name && other.section === row.section).length === 1)
      .map(({ name, section }) => ({ pick: { kind: "creatureAction", section, name }, name, detail: titleCase(section.replaceAll("_", " ")) } as const)),
      // One that stands twice in the same list cannot be told apart.
      ...spells.filter(row => listedSpell(actor, sourceNames(row))).map(row => {
        const counter = listedCounter(row);
        const left = counter && Math.max(0, counter.capacity - spendSeen(board, actor, counter.kind).count);
        return { pick: { kind: "creatureSpell", ...sourceNames(row) } as const, name: titleCase(row.entry.name),
          detail: [row.blockName, listLabel(row), left !== undefined && `${left} left`].filter(Boolean).join(" · ") };
      })];
  }
  const origin = (id: string) => sheet.build.spellSources.find(source => source.id === id)?.origin.name;
  return [
    ...offeredUses(sheet).map(held => { const { feature, use: { key, name, timing } } = held; return { pick: { kind: "feature", featureId: feature.id, use: key } as const, name,
      detail: [timing ? titleCase(timing) : costOf(sheet, held), feature.name !== name && feature.name].filter(Boolean).join(" · ") }; }),
    ...sheet.calculated.spells.filter(castable).toSorted((a, b) => a.level - b.level || a.name.localeCompare(b.name)).map(spell => { const { sourceId, id, name, level } = spell; return {
      pick: { kind: "spell", sourceId, entryId: id } as const, viaCast: !!markCopy(sheet.huntersMarks, { sourceId, spellId: id }), name: titleCase(name),
      detail: [...new Set([level ? `Level ${level}` : "Cantrip", origin(sourceId), ...ownPayerOf(sheet, spell)])].filter(Boolean).join(" · ") }; }),
    ...carriedUses(sheet).map(({ row, title, use }) => ({ pick: { kind: "item", rowId: row.rowId, use: use.key } as const, name: title,
      detail: [use.timing ? titleCase(use.timing) : "Item", title === row.name ? use.name : title === use.name && row.name, ...termsOfItemUse(use)].filter(Boolean).join(" · ") })),
    ...sheet.calculated.itemSpells.flatMap(source => source.spells.flatMap(spell => {
      const pick = itemCastOf(source, spell);
      return pick ? [{ pick, name: titleCase(spell.name), detail: [spell.level ? `Level ${spell.level}` : "Item", source.item].join(" · ") }] : [];
    })),
  ];
}

export function UsePicker({ entries, choose }: { entries: Entry[]; choose: (pick: Entry["pick"]) => void }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const found = entries.filter(({ name }) => name.toLowerCase().includes(query));
  return <>
    {entries.length > 6 && <div className={s.line}><input type="search" aria-label="Search actions" placeholder="Search" value={search} onChange={event => setSearch(event.target.value)} /></div>}
    {found.map(({ pick, name, detail, viaCast }) => viaCast
      ? <p className={s.line} key={JSON.stringify(pick)}><strong>{name} · {detail}</strong> Open the encounter sheet → Play → Cast. Choose a quarry or “Not on the board”. Paid before this fight, with no mark on the board? Return what you spent first.</p>
      : <button key={"effect" in pick ? `effect-${pick.effect.id}` : JSON.stringify(pick)} type="button" className={s.choice} onClick={() => choose(pick)}>
      <span className={s.identity}><strong>{name}</strong>{detail && <span>{detail}</span>}</span></button>)}
    {!found.length && <p className={s.line}>{entries.length ? "No match." : "Nothing here can be used. Record it with Damage, Heal or Effect."}</p>}
  </>;
}

/** The spells that a feature can cast. Of two printings each says its book. */
export function SpellPicker({ spells, choose }: { spells: SpellSummary[]; choose: (id: number) => void }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase(), found = spells.filter(({ name, aliases }) => [name, ...aliases].some(text => text.toLowerCase().includes(query)));
  return <>
    <div className={s.line}><input type="search" aria-label="Search spells" placeholder="Search" value={search} onChange={event => setSearch(event.target.value)} /></div>
    {found.map(({ id, name, level, castingTime, concentration, source }) => <button key={id} type="button" className={s.choice} onClick={() => choose(id)}>
      <span className={s.identity}><strong>{titleCase(name)}</strong><span>{[level ? `Level ${level}` : "Cantrip", /^1 action$/i.test(castingTime) ? undefined : castingTime, concentration && "Concentration",
        spells.some(other => other.id !== id && other.name.toLowerCase() === name.toLowerCase()) && source].filter(Boolean).join(" · ")}</span></span></button>)}
    {!found.length && <p role="status" className={s.line}>No spell matches.</p>}
  </>;
}
