import { useId, useMemo, useState } from "react";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { Button } from "src/components/Button/Button.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { useChangeSpellList, useSpellIndex, useSpellList } from "../../../api/query/useSpellQueries.js";
import { useMountedViewerScope } from "../../../hooks/useMountedViewerScope.js";
import { SpellSearch } from "../../sheetEditor/SpellSearch.js";
import styles from "./ClassTable.module.css";

const levelName = (level: number) => level === 0 ? "Cantrips" : `Level ${level}`;
const byLevelThenName = (a: SpellSummary, b: SpellSummary) => a.level - b.level || a.name.localeCompare(b.name) || a.source.localeCompare(b.source);

/**
 * A class's or subclass's spell list. Unlike the option's fields, each add and remove is saved at
 * once: the list belongs to the spells, not to the option's draft.
 */
export function SpellListTab({ optionId, name, viewer }: { optionId: number; name: string; viewer: ItemViewer }) {
  const scope = useMountedViewerScope(viewer);
  const list = useSpellList(optionId);
  const index = useSpellIndex();
  const change = useChangeSpellList();
  const [filter, setFilter] = useState("all");
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const filterId = useId();
  const spells = useMemo(() => [...list.data ?? []].sort(byLevelThenName), [list.data]);
  const counts = useMemo(() => {
    const byLevel = new Map<number, number>();
    for (const spell of spells) byLevel.set(spell.level, (byLevel.get(spell.level) ?? 0) + 1);
    return [...byLevel].sort(([a], [b]) => a - b);
  }, [spells]);
  const shown = filter === "all" ? spells : spells.filter(spell => spell.level === Number(filter));

  // Awaited rather than given callbacks: those run only for the latest of several changes under way.
  const run = async (spell: SpellSummary, kind: "add" | "remove") => {
    setNotice(undefined);
    setBusy(current => new Set(current).add(spell.id));
    try {
      await change.mutateAsync({ spell, optionId, change: kind, scope });
    } catch (error) {
      setNotice(`${spell.name} was not ${kind === "add" ? "added" : "removed"}: ${error instanceof Error ? error.message : "try again"}`);
    } finally {
      setBusy(current => {
        const next = new Set(current);
        next.delete(spell.id);
        return next;
      });
    }
  };
  const add = ({ name: spellName, source }: { name: string; source?: string }) => {
    const spell = index.data?.find(entry => entry.name === spellName && entry.source === source);
    if (!spell) setNotice(`${spellName} is not in the spell index.`);
    else if (spells.some(entry => entry.id === spell.id)) setNotice(`${spell.name} is already on the list.`);
    else void run(spell, "add");
  };

  if (list.isPending) return <p className={styles.hint} role="status">Reading the spell list…</p>;
  if (list.isError) {
    return (
      <div role="alert">
        {notice && <p className={styles.error}>{notice}</p>}
        <p>{list.error.message}</p>
        <Button size="sm" onClick={() => void list.refetch()}>Retry</Button>
      </div>
    );
  }
  return (
    <section className={styles.spellList} aria-label={`${name} spell list`}>
      <p className={styles.hint}>
        Characters with {name || "this option"} choose their spells from this list. Each change is saved at once.
      </p>
      <div className={styles.spellTools}>
        <SpellSearch label={`Add a spell to ${name || "the"} list`} placeholder="Add a spell" onPick={add} />
        <label htmlFor={filterId}>Show</label>
        <select id={filterId} value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">all levels ({spells.length})</option>
          {counts.map(([level, count]) => <option key={level} value={level}>{levelName(level).toLowerCase()} ({count})</option>)}
        </select>
      </div>
      <ul className={styles.counts} aria-label="Spells per level">
        <li>{spells.length} {spells.length === 1 ? "spell" : "spells"}</li>
        {counts.map(([level, count]) => <li key={level}>{levelName(level)}: {count}</li>)}
      </ul>
      {notice && <p className={styles.error} role="alert">{notice}</p>}
      {shown.length === 0
        ? <p className={styles.hint}>{spells.length === 0 ? "No spells on this list yet." : "No spells of this level."}</p>
        : (
          <ul className={styles.spells} aria-label="Spells on the list">
            {shown.map(spell => (
              <li key={spell.id} className={styles.spell}>
                <span>{spell.name}</span>
                <span className={styles.spellMeta}>{levelName(spell.level)} · {spell.source}</span>
                <Button size="sm" variant="danger-ghost" aria-label={`Remove ${spell.name} from the list`} loading={busy.has(spell.id)} onClick={() => void run(spell, "remove")}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
