import { createContext, useContext } from "react";
import { isTextSuggestion, type PcCatalogEquipmentSuggestion } from "shared/DTO/pcCatalog/types.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter, type PcSheetTab } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { ClassSpellsAskedContext, unpreparedText, useUnprepared } from "./classSpells.js";
import styles from "./BuildShell.module.css";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * The class the open Level 1 stop takes before it is confirmed: its starting gear is said beside the background's
 * from the start, not only after Confirm (P5-U10).
 */
export const StartingClassContext = createContext<{ name: string; catalogId: number } | undefined>(undefined);

/**
 * Words ending in f or fe whose plural is -ves. Only these: most such words take -s ("Chiefs", "Roofs",
 * "Cliffs"), so the rule is not applied to the ending as a whole (P5c-R2).
 */
const VES_PLURALS: Record<string, string> = {
  calf: "calves", elf: "elves", half: "halves", knife: "knives", leaf: "leaves", life: "lives", loaf: "loaves",
  scarf: "scarves", sheaf: "sheaves", shelf: "shelves", thief: "thieves", wife: "wives", wolf: "wolves",
};

/** A word in the plural, from its last word: "Knife" → "Knives", "Torch" → "Torches", "Costume" → "Costumes". */
function pluralOf(head: string): string {
  const [, start, last] = /^(.*?)(\w+)$/.exec(head) ?? [head, "", head];
  const ves = VES_PLURALS[last.toLowerCase()];
  if (ves) return `${start}${last.charAt(0)}${ves.slice(1)}`;
  return /s$/i.test(head) ? head : /(ch|sh|x|z)$/i.test(head) ? `${head}es` : /[^aeiou]y$/i.test(head) ? `${head.slice(0, -1)}ies` : `${head}s`;
}

/** An item's name for a count of it: "2 Costumes", "3 Flasks of oil"; a name that is plural already stays. */
function countedName(name: string, quantity: number | undefined): string {
  const named = name.charAt(0).toUpperCase() + name.slice(1);
  if (!quantity || quantity <= 1) return named;
  const [, head, tail] = /^(.*?)((?: of | \().*)?$/.exec(named) ?? [named, named, ""];
  return `${quantity} ${pluralOf(head)}${tail ?? ""}`;
}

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

/** A suggestion list as one line per option: "A: Maul, 4 Javelins", "B: 75 GP". Text entries read as written. */
function equipmentLines(suggestions: readonly PcCatalogEquipmentSuggestion[]): string[] {
  const groups = new Map<string, string[]>();
  for (const suggestion of suggestions) {
    const { quantity, group } = suggestion;
    const text = isTextSuggestion(suggestion) ? `${quantity && quantity > 1 ? `${quantity} ` : ""}${suggestion.label}`
      : countedName(suggestion.label ?? suggestion.name, quantity);
    groups.set(group ?? "", [...groups.get(group ?? "") ?? [], text]);
  }
  return [...groups].map(([group, names]) => `${group ? `${group}: ` : ""}${names.join(", ")}`);
}

/**
 * The loose ends after the stops (D8, the mock's "Next, in its own tab"): spells left to pick under the
 * sheet's limits, and while the character carries nothing, the starting equipment its class and
 * background suggest. Each links to its tab; nothing is picked here. Under a Level stop whose Spells row
 * asks for a class's spells, that class's are left to the row (one place per concern); after Confirm this
 * is the reminder, with why the new spells were not prepared when that failed.
 */
export function LooseEnds({ gear: showGear = true, onOpenTab }: { gear?: boolean; onOpenTab?: (tab: Extract<PcSheetTab, "spells" | "gear">) => void }) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const asked = useContext(ClassSpellsAskedContext);
  const taking = useContext(StartingClassContext);
  const { build } = sheet;
  // Said while any of the new spells is still unprepared, also under a later stop for the same class (L1).
  const unprepared = unpreparedText(sheet, useUnprepared(sheet.entity.templateId));
  const starting = build.classes.find(entry => entry.id === (build.startingClassId ?? build.classes[0]?.id));
  const origins = [starting?.origin ?? taking, build.background].flatMap(origin => origin?.catalogId !== undefined ? [{ id: origin.catalogId, name: origin.name }] : []);
  const details = (catalog?.useDetails ?? noDetails)(origins.map(origin => origin.id));
  const askedSources = new Set<string>(asked === undefined ? [] : build.spellSources.filter(source => source.classId === asked).map(source => source.id));
  const spells = spellsToPick({
    ...sheet.calculated,
    spellPreparation: sheet.calculated.spellPreparation.filter(entry => !askedSources.has(entry.sourceId)),
  });
  const gear = !showGear || sheet.inventory.items.length > 0 ? [] : origins.flatMap(({ id, name }) => {
    const suggestions = details.options.get(id)?.metadata.equipmentSuggestions ?? [];
    return suggestions.length > 0 ? [{ name, lines: equipmentLines(suggestions) }] : [];
  });
  if (!spells && !unprepared && gear.length === 0) return null;
  const many = Boolean(spells || unprepared) && gear.length > 0;
  return (
    <section className={styles.looseEnds} aria-label="Loose ends">
      <h4 className={styles.subheading}>{many ? "Next, in their own tabs" : "Next, in its own tab"}</h4>
      {(spells || unprepared) && (
        <div className={styles.looseEnd}>
          <span className={styles.looseEndText}>
            <strong>Spells</strong>{spells && ` · ${spells}`}
            {unprepared && <span className={styles.looseEndGear}>{unprepared}</span>}
          </span>
          {onOpenTab && <Button size="sm" variant="ghost" onClick={() => onOpenTab("spells")}>Open Spells</Button>}
        </div>
      )}
      {gear.length > 0 && (
        <div className={styles.looseEnd}>
          <span className={styles.looseEndText}>
            <strong>Starting gear</strong>
            {gear.map(entry => (
              <span key={entry.name} className={styles.looseEndGear}>
                {entry.name}
                {entry.lines.map(line => <span key={line} className={styles.looseEndGear}>{line}</span>)}
              </span>
            ))}
          </span>
          {onOpenTab && <Button size="sm" variant="ghost" onClick={() => onOpenTab("gear")}>Open Gear</Button>}
        </div>
      )}
    </section>
  );
}
