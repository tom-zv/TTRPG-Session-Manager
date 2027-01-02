import { useState } from "react";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { formatSpellComponents } from "shared/domain/dnd5e/spell.js";
import { pcStartingSpell } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { capitalize } from "src/utils/text.js";
import { SpellCard } from "../../../spells/SpellCard.js";
import { usePcCatalogAdapter, type PcSpellSearch } from "../../catalogAdapter.js";
import { bySpellName, spellPrintingName } from "../../spellPrintings.js";
import { linkedOptions, type Pick } from "./draft.js";
import { TAKEN_WORDS } from "./fits.js";
import { ToggleChips } from "./ChipChooser.js";
import { PickList, type PickRow } from "./PickList.js";
import styles from "./Choosers.module.css";

/** Every match is read in one request: the lookup filters the cached spell index, so the size costs nothing. */
const ALL_SPELLS = 2_000;

const levelName = (level: number) => (level === 0 ? "Cantrips" : `Level ${level}`);

function SpellDetail({ summary }: { summary: SpellSummary }) {
  const catalog = usePcCatalogAdapter();
  const read = catalog?.useSpellDetail(summary.id);
  return (
    <SpellCard
      summary={summary}
      spell={read?.data}
      error={read?.status === "error" ? read.error ?? "Could not load the spell." : undefined}
      variant="compact"
    />
  );
}

function facts(spell: SpellSummary) {
  return (
    <>
      <span>{capitalize(spell.school)}</span>
      <span>{spell.castingTime}</span>
      {spell.concentration && <span className={styles.mark} title="Concentration">Concentration</span>}
      {spell.ritual && <span className={styles.mark} title="Ritual">Ritual</span>}
      <span title="Components">{formatSpellComponents(spell.components) || "No components"}</span>
    </>
  );
}

type SpellChooserProps = {
  /** Names the list ("Cantrips", "Choose spells"). */
  label: string;
  named?: boolean;
  count: number;
  /** Which spells are offered, as the spell lookup takes them (levels, classes, sources, damage types, a class's list). */
  query: Omit<PcSpellSearch, "q" | "limit">;
  /** The save's own predicate, when it is narrower than the lookup. */
  fits?: (spell: SpellSummary, isStarting?: boolean) => boolean;
  /** The spell choice whose `startsAs` spell is offered alongside filter matches by the server's rule. */
  starting?: Extract<PcCatalogChoice, { kind: "spell" }>;
  picks: Pick[];
  onChange: (picks: Pick[]) => void;
  /** Spells the character already holds, by ID: not offered again. */
  exclude?: readonly number[];
  /** Spells already occupying this same allowance, including earlier levels. */
  occupied?: readonly number[];
  /** Spells another take of this option is on, by ID: marked, and still selectable (D2). */
  taken?: ReadonlySet<number | string>;
  /** Shown when nothing is offered. */
  none?: string;
  disabled?: boolean;
};

/**
 * Spells to choose from, all in view without typing: grouped by level (or by school when one level is
 * offered), each with what tells spells apart, each openable to its full text in place. Narrowed by
 * pressing school, Ritual and Concentration; the name filter comes last. A pick the character already
 * holds stays listed, and is sent back as stored.
 */
export function SpellChooser({ label, named, count, query, fits, starting, picks, onChange, exclude = [], occupied = [], taken, none = "No spells match.", disabled = false }: SpellChooserProps) {
  const catalog = usePcCatalogAdapter();
  const [schools, setSchools] = useState<ReadonlySet<string>>(new Set());
  const [flags, setFlags] = useState<ReadonlySet<string>>(new Set());
  const result = catalog?.useSpellSearch({ ...query, q: "", limit: ALL_SPELLS }, { enabled: !!catalog });
  const startingResult = catalog?.useSpellSearch(
    { q: starting?.startsAs?.name ?? "", levels: starting?.filter.levels, limit: 25 },
    { enabled: !!catalog && !!starting?.startsAs },
  );
  if (!catalog || !result) return <p className={styles.muted}>Spell lookup is not available here.</p>;

  const held = new Set(exclude);
  const baseSpells = result.data ?? [];
  const startingSpell = starting ? pcStartingSpell(starting, startingResult?.data ?? []) : undefined;
  const allSpells = startingSpell && !baseSpells.some(row => row.id === startingSpell.id) ? [startingSpell, ...baseSpells] : baseSpells;
  // Either printing may be chosen. On a multi-pick list only one can occupy a place. At one, pressing
  // the other printing replaces the selection. A saved pair remains visible and removable.
  const reserved = new Set([...occupied, ...count > 1 ? picks.flatMap(pick => pick.spellId ?? []) : []]);
  const already = new Set(allSpells.filter(row => row.origin === "imported" && reserved.has(row.id))
    .map(row => row.name.trim().toLowerCase()));
  const found = allSpells.filter(spell => !held.has(spell.id) && (fits?.(spell, startingSpell?.id === spell.id) ?? true));
  const displayName = spellPrintingName(allSpells);
  const names = new Map<string, string>();
  const levels = new Set(found.map(spell => spell.level));
  const bySchool = levels.size <= 1;
  const present = [...new Set(found.map(spell => spell.school))].sort();
  const narrowed = found.filter(spell =>
    (schools.size === 0 || schools.has(spell.school))
    && (!flags.has("ritual") || spell.ritual)
    && (!flags.has("concentration") || spell.concentration)).sort(bySpellName);
  const summaries = new Map(found.map(spell => [spell.id, spell]));
  const candidates: Pick[] = narrowed.map(spell => ({ key: `new-spell-${spell.id}`, label: spell.name, spellId: spell.id }));
  const rows: PickRow[] = linkedOptions(candidates, picks).map(pick => {
    const summary = pick.spellId === undefined ? undefined : summaries.get(pick.spellId);
    if (!summary) return { pick, name: pick.label, group: "Chosen", groupOrder: -1 };
    names.set(pick.key, displayName(summary));
    const unavailable = summary.origin === "imported" && already.has(summary.name.trim().toLowerCase())
      && !picks.some(selected => selected.spellId === summary.id);
    return {
      pick,
      name: summary.name,
      group: bySchool ? capitalize(summary.school) : levelName(summary.level),
      groupOrder: bySchool ? summary.school : summary.level,
      unavailable,
      facts: <>{unavailable && <span>Other printing selected</span>}{taken && (taken.has(summary.id) || taken.has(summary.name.toLowerCase())) && <span>{TAKEN_WORDS}</span>}{facts(summary)}</>,
      detail: () => <SpellDetail summary={summary} />,
    };
  });
  const flagOptions = [
    ...(found.some(spell => spell.ritual) ? [{ key: "ritual", label: "Ritual" }] : []),
    ...(found.some(spell => spell.concentration) ? [{ key: "concentration", label: "Concentration" }] : []),
  ];
  const toolbar = (present.length > 1 || flagOptions.length > 0) && (
    <div className={styles.toolbar}>
      {present.length > 1 && <ToggleChips label="School" options={present.map(school => ({ key: school, label: capitalize(school) }))} value={schools} onChange={setSchools} />}
      {flagOptions.length > 0 && <ToggleChips label="Show only" options={flagOptions} value={flags} onChange={setFlags} />}
    </div>
  );
  return (
    <>
      {result.status === "error" && <p className={styles.error}>Could not load spells. <button type="button" className={styles.linkButton} onClick={result.retry}>Retry</button></p>}
      <PickList
        label={label}
        named={named}
        noun="spells"
        count={count}
        picks={picks}
        onChange={onChange}
        rows={rows}
        names={names}
        toolbar={toolbar || undefined}
        empty={result.status === "loading" ? "Reading the spells…" : result.status === "error" ? "" : none}
        disabled={disabled}
      />
    </>
  );
}
