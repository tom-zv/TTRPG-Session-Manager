import type { PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter, type PcSheetTab } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import styles from "./BuildShell.module.css";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What the sheet's spell limits leave to pick: cantrips, and spells to prepare or learn. */
function spellsToPick({ spellPreparation, spells }: { spellPreparation: { sourceId: string; limit?: number; count: number; cantripLimit?: number; known?: true }[]; spells: { sourceId: string; level: number }[] }) {
  let cantrips = 0;
  let prepared = 0;
  let known = 0;
  for (const entry of spellPreparation) {
    if (entry.cantripLimit !== undefined) {
      cantrips += Math.max(0, entry.cantripLimit - spells.filter(spell => spell.sourceId === entry.sourceId && spell.level === 0).length);
    }
    if (entry.limit === undefined) continue;
    const left = Math.max(0, entry.limit - entry.count);
    if (entry.known) known += left;
    else prepared += left;
  }
  const parts = [
    ...(cantrips > 0 ? [plural(cantrips, "cantrip")] : []),
    ...(prepared > 0 ? [`${prepared} prepared`] : []),
    ...(known > 0 ? [`${known} known`] : []),
  ];
  if (parts.length === 0) return undefined;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${list} to pick`;
}

/** A suggestion list as text: "A: Maul, 4 Javelins; B: 75 GP". */
function equipmentText(suggestions: readonly PcCatalogSuggestion[]): string {
  const groups = new Map<string, string[]>();
  for (const { label, name, quantity, group } of suggestions) {
    const text = `${quantity && quantity > 1 ? `${quantity} ` : ""}${label ?? name}`;
    groups.set(group ?? "", [...groups.get(group ?? "") ?? [], text]);
  }
  return [...groups].map(([group, names]) => `${group ? `${group}: ` : ""}${names.join(", ")}`).join("; ");
}

/**
 * The loose ends after the stops (D8, the mock's "Next, in its own tab"): spells left to pick under the
 * sheet's limits, and while the character carries nothing, the starting equipment its class and
 * background suggest. Each links to its tab; nothing is picked here.
 */
export function LooseEnds({ onOpenTab }: { onOpenTab?: (tab: Extract<PcSheetTab, "spells" | "gear">) => void }) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const { build } = sheet;
  const starting = build.classes.find(entry => entry.id === (build.startingClassId ?? build.classes[0]?.id));
  const origins = [starting?.origin, build.background].flatMap(origin => origin?.catalogId !== undefined ? [{ id: origin.catalogId, name: origin.name }] : []);
  const details = (catalog?.useDetails ?? noDetails)(origins.map(origin => origin.id));
  const spells = spellsToPick(sheet.calculated);
  const gear = sheet.inventory.items.length > 0 ? [] : origins.flatMap(({ id, name }) => {
    const suggestions = details.options.get(id)?.metadata.equipmentSuggestions ?? [];
    return suggestions.length > 0 ? [{ name, text: equipmentText(suggestions) }] : [];
  });
  if (!spells && gear.length === 0) return null;
  const many = Boolean(spells) && gear.length > 0;
  return (
    <section className={styles.looseEnds} aria-label="Loose ends">
      <h4 className={styles.subheading}>{many ? "Next, in their own tabs" : "Next, in its own tab"}</h4>
      {spells && (
        <div className={styles.looseEnd}>
          <span className={styles.looseEndText}><strong>Spells</strong> · {spells}</span>
          {onOpenTab && <Button size="sm" variant="ghost" onClick={() => onOpenTab("spells")}>Open Spells</Button>}
        </div>
      )}
      {gear.length > 0 && (
        <div className={styles.looseEnd}>
          <span className={styles.looseEndText}>
            <strong>Starting gear</strong>
            {gear.map(entry => <span key={entry.name} className={styles.looseEndGear}>{entry.name}: {entry.text}</span>)}
          </span>
          {onOpenTab && <Button size="sm" variant="ghost" onClick={() => onOpenTab("gear")}>Open Gear</Button>}
        </div>
      )}
    </section>
  );
}
