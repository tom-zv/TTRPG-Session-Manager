import { createContext, useContext } from "react";
import { isTextSuggestion, type PcCatalogEquipmentSuggestion } from "shared/DTO/pcCatalog/types.js";
import { startingParts } from "shared/domain/encounters/dnd5e/startingGear/packages.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcFixedSpell, pcOpenSpellAwards, pcSpellMarks, pcSpellPlaces } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import type { PcBuild, PcBuildOrigin, PcCalculatedSheet, PcClassId } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter, type PcSheetTab } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { equipmentPreview, StartingGear } from "../gear/StartingGear.js";
import { ClassSpellsAskedContext, unpreparedText, useUnprepared } from "./classSpells.js";
import styles from "./BuildShell.module.css";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * The class the open Level 1 stop takes before it is confirmed: its starting gear is said beside the background's
 * from the start, not only after Confirm (P5-U10).
 */
export const StartingClassContext = createContext<PcBuildOrigin | undefined>(undefined);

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

/**
 * What the sheet's spell limits leave to pick: cantrips, and spells to prepare or learn. A known caster's unanswered
 * class choices keep their places, as at a Level stop; `options` without its class leaves the sheet's own count.
 */
function spellsToPick(build: PcBuild, asked: PcClassId | undefined, { spellPreparation, spells }: PcCalculatedSheet,
  options: PcCatalogDetails["options"]) {
  let cantrips = 0;
  let prepared = 0;
  let known = 0;
  const askedSources = new Set(build.spellSources.filter(source => asked !== undefined && source.classId === asked && !source.featureId).map(source => source.id));
  for (const entry of spellPreparation) {
    if (askedSources.has(entry.sourceId)) continue;
    const { classId, featureId } = build.spellSources.find(source => source.id === entry.sourceId) ?? {};
    if (entry.cantripLimit !== undefined) {
      const owner = build.classes.find(candidate => candidate.id === classId);
      const place = owner && pcSpellPlaces(build, owner);
      cantrips += Math.max(0, entry.cantripLimit - spells.filter(spell => spell.sourceId === entry.sourceId
        && (place ? place(spell) === "cantrip" : spell.level === 0)).length);
    }
    if (entry.limit === undefined) continue;
    const owner = entry.known && !featureId ? build.classes.find(candidate => candidate.id === classId) : undefined;
    const open = owner ? pcOpenSpellAwards(owner, options.get(owner.origin.catalogId ?? -1)) : 0;
    const left = Math.max(0, entry.limit - entry.count - open);
    if (entry.known) known += left;
    else prepared += left;
  }
  let books = 0;
  let fixed = 0;
  for (const entry of build.classes) {
    if (entry.id === asked) continue;
    const casting = classCasting(entry);
    if (!casting.book && !casting.fixed) continue;
    const held = build.spellSources.find(source => source.classId === entry.id && !source.featureId)?.spells ?? [];
    // Only the awards this class gave count (11-R1, R2): a book entry its level records name, a fixed spell its own
    // mark and unlock row name (`pcFixedSpell`). A copied spell, a manual one or any slotless one is the player's own.
    const recorded = new Set(build.levels?.filter(record => record.classId === entry.id).flatMap(record => record.spells));
    // A second local copy of an awarded printing has no level mark of its own, so only the awarded copy counts (12-R6).
    const awarded = new Set(pcSpellMarks(entry.origin).filter(mark => mark.line === "level").map(mark => mark.id));
    books += Math.max(0, (casting.book?.total ?? 0) - held.filter(spell => spell.inSpellbook && spell.spellId !== undefined && recorded.has(spell.spellId) && awarded.has(spell.id)).length);
    fixed += Math.max(0, (casting.fixed?.total ?? 0) - held.filter(spell => pcFixedSpell(entry, spell)).length);
  }
  const parts = [
    ...(cantrips > 0 ? [plural(cantrips, "cantrip")] : []),
    ...(books > 0 ? [plural(books, "spellbook entry", "spellbook entries")] : []),
    ...(fixed > 0 ? [plural(fixed, "fixed-level spell")] : []),
    ...(prepared > 0 ? [`${prepared} prepared`] : []),
    ...(known > 0 ? [`${known} known`] : []),
  ];
  if (parts.length === 0) return undefined;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${list} to pick`;
}

/** One equipment suggestion as displayed text, preserving authored displayName and rollLabel. */
function equipmentText(suggestion: PcCatalogEquipmentSuggestion): string {
  const { quantity, displayName, rollLabel } = suggestion;
  let base: string;
  if (isTextSuggestion(suggestion)) {
    const label = displayName ?? suggestion.label;
    base = quantity && quantity > 1 ? `${quantity} ${label}` : label;
  } else if (displayName) {
    base = quantity && quantity > 1 && !new RegExp(`\\b${quantity}\\b`).test(displayName)
      ? `${quantity} ${displayName}` : displayName;
  } else {
    base = countedName(suggestion.label ?? suggestion.name, quantity);
  }
  return rollLabel && !base.includes(rollLabel) ? `${base} (${rollLabel})` : base;
}

/**
 * A suggestion list as readable lines. A single pack keeps one line per package ("A: Maul, 4 Javelins",
 * "B: 75 GP"). Multiple packs stay separate in authored order, keeping common rows between choices and
 * joining one pack's alternatives with "; or " ("a: Spear; or b: Mace"). Text entries read as written.
 */
function equipmentLines(suggestions: readonly PcCatalogEquipmentSuggestion[]): string[] {
  const packs = new Map<number | undefined, Map<string, string[]>>();
  for (const suggestion of suggestions) {
    let groups = packs.get(suggestion.pack);
    if (!groups) {
      groups = new Map();
      packs.set(suggestion.pack, groups);
    }
    const key = suggestion.group ?? "";
    groups.set(key, [...groups.get(key) ?? [], equipmentText(suggestion)]);
  }
  if (packs.size <= 1) {
    const [only] = packs.values();
    return [...(only ?? [])].map(([group, names]) => `${group ? `${group}: ` : ""}${names.join(", ")}`);
  }
  const lines: string[] = [];
  for (const groups of packs.values()) {
    const choices: string[] = [];
    const flush = () => {
      if (choices.length > 0) {
        lines.push(choices.join("; or "));
        choices.length = 0;
      }
    };
    for (const [group, names] of groups) {
      if (!group) {
        flush();
        lines.push(names.join(", "));
      } else {
        choices.push(`${group}: ${names.join(", ")}`);
      }
    }
    flush();
  }
  return lines;
}

/**
 * The loose ends after the stops (D8, the mock's "Next, in its own tab"): spells left to pick under the
 * sheet's limits, and each starting package still awaiting a decision. A class being considered
 * appears as a preview only until saved. Under a Level stop whose Spells row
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
  const origins = startingParts.flatMap(part => {
    if (!showGear || sheet.play.startingGear?.[part]) return [];
    const origin = part === "firstClass" ? starting?.origin ?? taking : build.background;
    return origin?.catalogId === undefined ? [] : [{ part, origin, id: origin.catalogId }];
  });
  const knownCasters = build.classes.flatMap(entry => entry.id !== asked && classCasting(entry).knowsSpells ? entry.origin.catalogId ?? [] : []);
  const details = (catalog?.useDetails ?? noDetails)([...new Set([...origins.map(origin => origin.id), ...knownCasters])]);
  const spells = spellsToPick(build, asked, sheet.calculated, details.options);
  const gear = sheet.calculated.level > 1 && sheet.inventory.items.length > 0 ? [] : origins.flatMap(({ id, origin, part }) => {
    const option = details.options.get(id);
    if (!option?.metadata.equipmentSuggestions?.length) return [];
    const lines = equipmentPreview({ part, origin, option }) ?? equipmentLines(option.metadata.equipmentSuggestions);
    return [{ name: origin.name, lines }];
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
                {entry.lines.map((line, index) => <span key={`${index}-${line}`} className={styles.looseEndGear}>{line}</span>)}
              </span>
            ))}
          </span>
          <StartingGear />
          {onOpenTab && <Button size="sm" variant="ghost" onClick={() => onOpenTab("gear")}>Open Gear</Button>}
        </div>
      )}
    </section>
  );
}
