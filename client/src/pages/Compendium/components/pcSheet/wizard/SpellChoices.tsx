import { useState } from "react";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { volumePage } from "shared/domain/encounters/dnd5e/pcWizard/volumes.js";
import { inBook } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import type { PcSpellId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { SPELL_SCHOOLS, type SpellSummary } from "shared/domain/dnd5e/spell.js";
import { capitalize } from "src/utils/text.js";
import { Button } from "src/components/Button/Button.js";
import { classSpellList, usePcCatalogAdapter } from "../catalogAdapter.js";
import { bySpellName, spellBookName, spellPrintingName } from "../spellPrintings.js";
import { Check, type WizardPanel } from "./controls.js";
import styles from "./Wizard.module.css";

export const spellRank = (level: number) => level ? "Level " + level : "Cantrip";
export const bySpell = (a: Pick<PcSpellView, "name" | "level">, b: Pick<PcSpellView, "name" | "level">) =>
  a.level - b.level || bySpellName(a, b);
export const toggleSpell = (chosen: PcSpellId[], id: PcSpellId) => chosen.includes(id) ? chosen.filter(value => value !== id) : [...chosen, id];

export function SpellSelection({ label, spells, value, choose }: {
  label: string; spells: PcSpellView[]; value: string; choose: (id: PcSpellId) => void;
}) {
  const displayName = spellPrintingName(spells);
  return <label className={styles.field}>{label}
    <select value={value} onChange={event => choose(event.target.value as PcSpellId)}>
      <option disabled value="">Choose a spell</option>
      {spells.toSorted(bySpell).map(spell => <option key={spell.id} value={spell.id}>{spellRank(spell.level)} · {displayName(spell)}</option>)}
    </select>
  </label>;
}

export function SpellChecks({ spells, selected, setSelected, blocked, label }: {
  spells: PcSpellView[]; selected: PcSpellId[]; setSelected: (ids: PcSpellId[]) => void; blocked?: (spell: PcSpellView) => boolean; label: string;
}) {
  const [query, setQuery] = useState("");
  const displayName = spellPrintingName(spells);
  const filtered = spells.filter(spell => spell.name.toLowerCase().includes(query.trim().toLowerCase())).sort(bySpell);
  return <>
    {spells.length > 8 && <input type="search" aria-label={"Filter " + label} placeholder="Find a spell" value={query} onChange={event => setQuery(event.target.value)} />}
    {filtered.length ? <ul className={styles.list} aria-label={label}>
      {filtered.map(spell => <li key={spell.id}>
        <Check checked={selected.includes(spell.id)} disabled={blocked?.(spell)} onChange={() => setSelected(toggleSpell(selected, spell.id))}>
          {displayName(spell)}{spell.ritual && " · Ritual"}
        </Check>
        <span className={styles.meta}>{spellRank(spell.level)}</span>
      </li>)}
    </ul> : <p>No spells match.</p>}
  </>;
}

/** Ask the catalog for this caster’s actual list. Supplement and setting expansions stay with that list. */
export function LearnSpell({ panel, cantrip = false, handbook = false, volume = false, selected, onPick }: {
  panel: WizardPanel; cantrip?: boolean; handbook?: boolean; volume?: boolean; selected?: SpellSummary; onPick: (value: SpellSummary | undefined) => void;
}) {
  const catalog = usePcCatalogAdapter();
  const list = classSpellList(panel.sheet.build, panel.entry);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const [school, setSchool] = useState("");
  const ranks = cantrip ? [0] : Array.from({ length: classCasting(panel.entry).maxSpellLevel }, (_, index) => index + 1);
  const results = catalog?.useSpellSearch({
    ...list, q: query.trim(), levels: level ? [Number(level)] : ranks, ...(handbook && { sources: ["XPHB"] }), limit: Number.MAX_SAFE_INTEGER,
  }, { enabled: !!list });
  if (!catalog || !list) return <p>Open the full sheet with the class’s spell list available to choose a spell.</p>;
  if (results?.status === "error") return <Button onClick={results.retry}>Retry spell search</Button>;
  const held = panel.spells.filter(row => !volumePage(row.id) && (cantrip ? !row.level
    : (inBook(panel.state, row) && !panel.state.missing?.includes(row.id)) || panel.state.lost?.some(group => group.spells.includes(row.id))));
  const pages = new Set(panel.spells.filter(row => row.inVolume && inBook(panel.state, row)).map(row => row.spellId));
  const taken = new Set(held.map(row => row.spellId));
  const names = new Set(held.filter(row => row.spellId && row.magic).map(row => row.name.trim().toLowerCase()));
  const available = results?.data?.filter(row => row.origin === "imported" && !taken.has(row.id)
    && (!volume || pages.has(row.id)) && !names.has(row.name.trim().toLowerCase()) && (!school || row.school === school)).sort(bySpell);
  const shown = available?.slice(0, 50);
  const update = (set: (value: string) => void, value: string) => {
    set(value);
    onPick(undefined);
  };
  return <>
    <input type="search" placeholder={cantrip ? "Find a cantrip" : "Find a spell to copy"} aria-label={cantrip ? "Find a cantrip" : "Find a spell to copy"}
      value={query} onChange={event => update(setQuery, event.target.value)} />
    <div className={styles.row}>
      {!cantrip && <label className={styles.field}>Spell level
        <select value={level} onChange={event => update(setLevel, event.target.value)}>
          <option value="">All levels</option>
          {ranks.map(rank => <option key={rank} value={rank}>{rank}</option>)}
        </select>
      </label>}
      <label className={styles.field}>School
        <select value={school} onChange={event => update(setSchool, event.target.value)}>
          <option value="">All schools</option>
          {SPELL_SCHOOLS.map(value => <option key={value} value={value}>{capitalize(value)}</option>)}
        </select>
      </label>
    </div>
    {results?.status === "loading" ? <p role="status">Loading spells…</p>
      : !shown?.length ? <p>No new spells match this list.</p>
      : <label className={styles.field}>{cantrip ? "New cantrip" : "New book spell"}
        <select value={selected?.id ?? ""} onChange={event => onPick(shown.find(row => row.id === Number(event.target.value)))}>
          <option value="">Choose from {shown.length}{available && shown.length < available.length ? " of " + available.length + " · narrow the search" : ""}</option>
          {shown.map(row => <option key={row.id} value={row.id}>{cantrip ? "" : row.level + " · "}{row.name} ({spellBookName(row.source)})</option>)}
        </select>
      </label>}
    {selected && <p className={styles.meta}>{capitalize(selected.school)} · {selected.castingTime}{selected.ritual && " · Ritual"}
      {selected.concentration && " · Concentration"}</p>}
  </>;
}
