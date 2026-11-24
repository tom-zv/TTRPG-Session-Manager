import { createContext, useSyncExternalStore } from "react";
import type { PcAbility, PcBuild, PcClass, PcClassId, PcSheet, PcSheetCommand, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { PcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcSpellSearch } from "../catalogAdapter.js";
import { newLocalId } from "../features/buildChanges.js";
import type { Pick } from "../features/choosers/draft.js";
import { SpellChooser } from "../features/choosers/SpellChooser.js";

// Class spells at a Level stop (pass 4, O11): what the level lets the character pick from its class's
// list, the picks written into the class's spell source in the stop's one build save, and the picks
// of a class that prepares prepared afterwards with the Spells tab's own command.

/** A spell picked at the stop, with what the build needs of it beyond the pick. */
export type ClassSpellPick = Pick & { spell?: { level: number; source: string; ritual?: boolean } };
export type ClassSpellPicks = { cantrips: ClassSpellPick[]; spells: ClassSpellPick[] };
export const NO_CLASS_SPELLS: ClassSpellPicks = { cantrips: [], spells: [] };

/** What one class's level lets the character pick. */
export type ClassSpellAsk = {
  classId: PcClassId;
  className: string;
  /** The class (or the subclass that casts) whose spell list is offered. */
  listOptionId: number;
  /** How many of each may be picked now. */
  cantrips: number;
  spells: number;
  /** The highest spell level the class can cast after the level. */
  maxLevel: number;
  /** A class that knows its spells keeps them learned; one that prepares gets them preparable, then prepared. */
  knows: boolean;
  /** Compendium spells the character holds already, from any source, not offered again (N9). */
  held: number[];
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The source holding a class's own spells, as the acquire finds it (`classSources` in pcAcquire): the one
 * linked to the class, else one from before class links named after the class or its subclass.
 */
export function classSpellSource(build: PcBuild, entry: PcClass): PcSpellSource | undefined {
  return build.spellSources.find(source => source.classId === entry.id)
    ?? build.spellSources.find(({ classId, featureId, origin }) => classId === undefined && featureId === undefined
      && [entry.origin, entry.subclass].some(link => link && (origin.catalogId !== undefined
        ? origin.catalogId === link.catalogId : same(origin.name, link.name))));
}

/**
 * What the level lets the class pick (O11, context map Q3): cantrips up to the class's cantrip count, and
 * spells up to its known or prepared count, less what its source holds before the level. `entry` is the
 * class after the level, with its rules; `before` the build the stop started from. A class without a
 * rules block has no counts, so it asks nothing; neither does a class whose counts are already met.
 */
export function classSpellAsk(entry: PcClass, before: PcBuild, modifiers: Record<PcAbility, number>): ClassSpellAsk | undefined {
  const { spellcasting, subclassSpellcasting } = entry.rules ?? {};
  if (!spellcasting && !subclassSpellcasting) return undefined;
  const ownList = spellcasting !== undefined && spellcasting.progression !== "none";
  const listOptionId = ownList || !subclassSpellcasting ? entry.origin.catalogId : entry.subclass?.catalogId;
  if (listOptionId === undefined) return undefined;
  const casting = classCasting(entry);
  const held = classSpellSource(before, entry)?.spells ?? [];
  const cantrips = Math.max(0, (casting.cantripLimit ?? 0) - held.filter(spell => spell.level === 0).length);
  const limit = casting.maxSpellLevel >= 1 ? casting.preparedLimit(modifiers) ?? 0 : 0;
  const spells = Math.max(0, limit - held.filter(spell => spell.level > 0 && spell.availability !== "alwaysPrepared").length);
  if (cantrips === 0 && spells === 0) return undefined;
  return {
    classId: entry.id, className: entry.origin.name, listOptionId, cantrips, spells,
    maxLevel: casting.maxSpellLevel, knows: casting.knowsSpells === true,
    held: before.spellSources.flatMap(source => source.spells.flatMap(spell => spell.spellId ?? [])),
  };
}

/** The picks in words, for the row. */
export function classSpellsAnswer(ask: ClassSpellAsk, picks: ClassSpellPicks): { text: string; done: boolean } {
  const chosen = [...picks.cantrips, ...picks.spells];
  const done = picks.cantrips.length >= ask.cantrips && picks.spells.length >= ask.spells;
  if (chosen.length === 0) return { text: "Not chosen", done };
  return { text: `${chosen.map(pick => pick.label).join(", ")} · ${chosen.length} of ${ask.cantrips + ask.spells}`, done };
}

/**
 * The build with the picks in the class's spell source, made for the class when it has none yet (the class
 * may be acquired in the same save: the acquire then finds this source and adds none). A cantrip is
 * learned; a levelled spell is learned for a class that knows spells, and preparable for one that prepares.
 * A source that keeps a spellbook (the Spells tab's own rule) gets the levelled ones in its book.
 */
export function withClassSpells(build: PcBuild, ask: ClassSpellAsk, picks: ClassSpellPicks): PcBuild {
  const chosen = [...picks.cantrips, ...picks.spells].filter(pick => pick.spellId !== undefined && pick.spell);
  const entry = build.classes.find(candidate => candidate.id === ask.classId);
  if (chosen.length === 0 || !entry) return build;
  const existing = classSpellSource(build, entry);
  const book = existing !== undefined && (existing.ritualFromSpellbook === true || existing.spells.some(spell => spell.inSpellbook));
  const spells = chosen.map((pick): PcSpell => {
    const { level, source, ritual } = pick.spell!;
    const learned = level === 0 || ask.knows;
    return {
      id: newLocalId("spell") as PcSpellId, name: pick.label, source, spellId: pick.spellId, level,
      availability: learned ? "learned" : "preparable", ...(ritual ? { ritual: true } : {}), ...(book && !learned ? { inSpellbook: true } : {}),
    };
  });
  if (existing) {
    return {
      ...build,
      spellSources: build.spellSources.map(source => source !== existing ? source
        : { ...source, classId: entry.id, spells: [...source.spells, ...spells] }),
    };
  }
  // The class's marks and answers stay on the class (10cut-A2).
  const { applied: _applied, choices: _choices, ...origin } = entry.origin;
  return {
    ...build,
    spellSources: [...build.spellSources, { id: newLocalId("source") as PcSpellSourceId, origin, classId: entry.id, spells }],
  };
}

/** The picks a class that prepares has to prepare after the save: its levelled spells. */
export function spellsToPrepare(ask: ClassSpellAsk | undefined, picks: ClassSpellPicks): number[] {
  if (!ask || ask.knows) return [];
  return picks.spells.flatMap(pick => pick.spellId ?? []);
}

/**
 * Prepares the class's new spells on the saved sheet, one `setPrepared` each (the Spells tab's command), each
 * sent against the sheet the one before left. A refused spell is skipped and the rest are still prepared; a
 * conflict or a failure stops. Returns why one was not prepared, or nothing when every one is.
 */
export async function prepareClassSpells(adapter: PcSheetAdapter, saved: PcSheet, classId: PcClassId, spellIds: readonly number[]): Promise<string | undefined> {
  let sheet = saved;
  let refused: string | undefined;
  for (const spellId of spellIds) {
    const source = sheet.build.spellSources.find(entry => entry.classId === classId && entry.spells.some(spell => spell.spellId === spellId));
    const spell = source?.spells.find(entry => entry.spellId === spellId);
    if (!source || !spell) return "The new spells were not found on the saved sheet.";
    if (sheet.play.preparedSpellIds.includes(spell.id)) continue;
    const command: PcSheetCommand = {
      kind: "setPrepared", sourceId: source.id, spellId: spell.id, prepared: true,
      expected: { build: sheet.revisions.build, play: sheet.revisions.play },
    };
    const outcome = await adapter.run(command);
    if (outcome.kind === "ok") sheet = outcome.sheet;
    else if (outcome.kind === "invalid") refused ??= outcome.issues.map(issue => issue.message).join(" ");
    else return outcome.kind === "conflict" ? outcome.reason : outcome.kind === "failed" ? outcome.message : "The sheet is not available.";
  }
  return refused;
}

/** The new spells of a class that were left unprepared after a Level stop, and why (none: not run here). */
export type Unprepared = { classId: PcClassId; spellIds: readonly number[]; reason?: string };

// The last Level stop's unprepared spells, by character: the loose ends say it in one quiet line while any
// of them is still unprepared, since the stop that confirmed may be gone by then.
const unprepared = new Map<number, Unprepared>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());

export function setUnprepared(entityId: number, value: Unprepared | undefined) {
  if (value === undefined ? !unprepared.delete(entityId) : unprepared.get(entityId) === value) return;
  if (value !== undefined) unprepared.set(entityId, value);
  changed();
}

export function useUnprepared(entityId: number): Unprepared | undefined {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => unprepared.get(entityId),
  );
}

/** The line for what is still unprepared on `sheet`, or nothing once the player prepared them (or they are gone). */
export function unpreparedText(sheet: { build: PcBuild; play: PcSheet["play"] }, left: Unprepared | undefined): string | undefined {
  if (!left) return undefined;
  const names = sheet.build.spellSources.filter(source => source.classId === left.classId).flatMap(source => source.spells
    .filter(spell => spell.spellId !== undefined && left.spellIds.includes(spell.spellId) && !sheet.play.preparedSpellIds.includes(spell.id))
    .map(spell => spell.name));
  if (names.length === 0) return undefined;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const later = "They are ready to prepare on the Spells tab.";
  return left.reason !== undefined ? `${list} could not be prepared: ${left.reason} ${later}`
    : `${list} ${names.length === 1 ? "was" : "were"} not prepared here. ${later}`;
}

/** The class whose spells a stop's Spells row asks for, so the loose ends do not ask for them again under it. */
export const ClassSpellsAskedContext = createContext<PcClassId | undefined>(undefined);

const levelsUpTo = (max: number) => Array.from({ length: Math.max(0, max) }, (_, index) => index + 1);

const queriesOf = (ask: { listOptionId: number; maxLevel: number }) => ({
  cantrips: { listOptionId: ask.listOptionId, levels: [0] } satisfies Omit<PcSpellSearch, "q" | "limit">,
  spells: { listOptionId: ask.listOptionId, levels: levelsUpTo(ask.maxLevel) } satisfies Omit<PcSpellSearch, "q" | "limit">,
});
const withSpell = (rows: readonly SpellSummary[] | undefined, picks: readonly ClassSpellPick[]): ClassSpellPick[] => picks.map(pick => {
  if (pick.spell) return pick;
  const summary = rows?.find(row => row.id === pick.spellId);
  return summary ? { ...pick, spell: { level: summary.level, source: summary.source, ...(summary.ritual ? { ritual: true } : {}) } } : pick;
});

/**
 * The picks with the spell data the build needs (level, book), read from the class's list when a pick was
 * made before it loaded (L3). `reading`: a pick waits for that read. `missing`: picks the list no longer has.
 */
export function useClassSpellData(ask: ClassSpellAsk | undefined, picks: ClassSpellPicks): { picks: ClassSpellPicks; reading: boolean; missing: string[] } {
  const catalog = usePcCatalogAdapter();
  const queries = queriesOf(ask ?? { listOptionId: 0, maxLevel: 0 });
  const lacking = (list: readonly ClassSpellPick[]) => ask !== undefined && list.some(pick => !pick.spell);
  const cantripRows = catalog?.useSpellSearch({ ...queries.cantrips, q: "", limit: 2_000 }, { enabled: lacking(picks.cantrips) });
  const spellRows = catalog?.useSpellSearch({ ...queries.spells, q: "", limit: 2_000 }, { enabled: lacking(picks.spells) });
  const filled = { cantrips: withSpell(cantripRows?.data, picks.cantrips), spells: withSpell(spellRows?.data, picks.spells) };
  const reading = (lacking(filled.cantrips) && cantripRows?.status === "loading") || (lacking(filled.spells) && spellRows?.status === "loading");
  const missing = reading ? [] : [...filled.cantrips, ...filled.spells].filter(pick => !pick.spell).map(pick => pick.label);
  return { picks: filled, reading, missing };
}

/**
 * The Spells row's panel: the class's list, once for cantrips and once for levelled spells, each with its
 * own count, without what the class holds. Picks carry the spell's level and book for the build.
 */
export function ClassSpellsPanel({ ask, picks, onPicks, disabled }: {
  ask: ClassSpellAsk;
  picks: ClassSpellPicks;
  onPicks: (picks: ClassSpellPicks) => void;
  disabled?: boolean;
}) {
  const catalog = usePcCatalogAdapter();
  const { cantrips: cantripQuery, spells: spellQuery } = queriesOf(ask);
  // The same lookups the choosers make (one cached index), so each pick can carry its level and book.
  const cantripRows = catalog?.useSpellSearch({ ...cantripQuery, q: "", limit: 2_000 }, { enabled: ask.cantrips > 0 });
  const spellRows = catalog?.useSpellSearch({ ...spellQuery, q: "", limit: 2_000 }, { enabled: ask.spells > 0 });
  return (
    <>
      {ask.cantrips > 0 && (
        <SpellChooser
          label="Cantrips"
          named
          count={ask.cantrips}
          query={cantripQuery}
          picks={picks.cantrips}
          onChange={next => onPicks({ ...picks, cantrips: withSpell(cantripRows?.data, next) })}
          exclude={ask.held}
          disabled={disabled}
        />
      )}
      {ask.spells > 0 && (
        <SpellChooser
          label={ask.maxLevel > 1 ? `Level 1–${ask.maxLevel} spells` : "Level 1 spells"}
          named
          count={ask.spells}
          query={spellQuery}
          picks={picks.spells}
          onChange={next => onPicks({ ...picks, spells: withSpell(spellRows?.data, next) })}
          exclude={ask.held}
          disabled={disabled}
        />
      )}
    </>
  );
}
