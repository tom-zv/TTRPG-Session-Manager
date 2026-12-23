import { createContext, useContext, useSyncExternalStore } from "react";
import type { PcAbility, PcBuild, PcClass, PcClassId, PcSheet, PcSheetCommand, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { PcSpellListOwner } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import { pcOpenSpellAwards, pcSpellPlaces } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { pcOffSchoolExcess, pcSchoolRule } from "shared/domain/encounters/dnd5e/pcSchoolRules.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcCastingOptionId } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import styles from "../spells/SpellsTab.module.css";
import { PickList } from "../features/choosers/PickList.js";
import type { PcSheetAdapter } from "../adapter.js";
import { classSpellList, usePcCatalogAdapter } from "../catalogAdapter.js";
import { newLocalId } from "../features/buildChanges.js";
import type { Pick } from "../features/choosers/draft.js";
import { SpellChooser } from "../features/choosers/SpellChooser.js";
import { StopSpellPicksContext } from "../features/choosers/ChoiceChooser.js";

// Class spells at a Level stop (pass 4, O11): what the level lets the character pick from its class's
// list, the picks written into the class's spell source in the stop's one build save, and the picks
// of a class that prepares prepared afterwards with the Spells tab's own command.

/** A spell picked at the stop, with what the build needs of it beyond the pick. */
export type ClassSpellPick = Pick & { spell?: { level: number; source: string; ritual?: boolean } };
export type ClassSpellPicks = {
  cantrips: ClassSpellPick[];
  spells: ClassSpellPick[];
  prepare?: Pick[];
  fixed?: Record<number, ClassSpellPick[]>;
};
export const NO_CLASS_SPELLS: ClassSpellPicks = { cantrips: [], spells: [] };

/** What one class's level lets the character pick. */
export type ClassSpellAsk = {
  classId: PcClassId;
  className: string;
  /** The class (or the subclass that casts) whose spell list is offered. */
  listOptionId: number;
  listOwners?: PcSpellListOwner[];
  /** How many of each may be picked now. */
  cantrips: number;
  spells: number;
  book?: { prepare: number; available: Pick[]; allowLowerLevels: boolean };
  fixed?: { spellLevel: number; count: number }[];
  /** The highest spell level the class can cast after the level. */
  maxLevel: number;
  /** A class that knows its spells keeps them learned; one that prepares gets them preparable, then prepared. */
  knows: boolean;
  /** IDs excluded from the ordinary chooser (N9). Book and fixed grants are source-specific. */
  held: number[];
  classHeld?: number[];
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The source holding a class's own spells, as the acquire finds it (`classSources` in pcAcquire): the one
 * linked to the class, else one from before class links named after the class or its subclass.
 */
function classSpellSource(build: PcBuild, entry: PcClass): PcSpellSource | undefined {
  return build.spellSources.find(source => source.classId === entry.id && !source.featureId)
    ?? build.spellSources.find(({ classId, featureId, origin }) => classId === undefined && featureId === undefined
      && [entry.origin, entry.subclass].some(link => link && (origin.catalogId !== undefined
        ? origin.catalogId === link.catalogId : same(origin.name, link.name))));
}

/** The sources holding a class's own spells: every one linked to it, else the one from before class links. */
function classSpellSources(build: PcBuild, entry: PcClass): PcSpellSource[] {
  const linked = build.spellSources.filter(source => source.classId === entry.id && !source.featureId);
  if (linked.length) return linked;
  const legacy = classSpellSource(build, entry);
  return legacy ? [legacy] : [];
}

const ALL_SPELLS = 100_000;
const capitalized = (name: string) => name[0].toUpperCase() + name.slice(1);

/**
 * What is wrong with the schools of a 2014 Arcane Trickster's or Eldritch Knight's leveled spells, in words: those
 * its class's sources hold and `added`, the picks not yet saved. Cantrips and spells another option gave do not count.
 */
export function useSchoolMark(build: PcBuild, entry: PcClass | undefined, added: readonly Pick[] = []): string | undefined {
  const catalog = usePcCatalogAdapter();
  const detail = catalog?.useDetail(entry?.subclass?.catalogId ?? null);
  const rule = detail?.data && entry?.subclass?.catalogId === detail.data.id ? pcSchoolRule(detail.data) : undefined;
  const index = catalog?.useSpellSearch({ q: "", limit: ALL_SPELLS }, { enabled: !!rule });
  if (!entry || !rule || !index?.data) return undefined;
  const schools = new Map(index.data.map(spell => [spell.id, spell.school]));
  const place = pcSpellPlaces(build, entry);
  const held = classSpellSources(build, entry).flatMap(source => source.spells).filter(spell => spell.level > 0
    && spell.availability !== "alwaysPrepared" && spell.withSlot !== false && place(spell) === "spell");
  const spells = [...held, ...added].flatMap(spell => spell.spellId ?? []);
  const excess = pcOffSchoolExcess(rule, entry.level, spells.map(id => schools.get(id)));
  return excess && `${rule.subclass}: ${excess.off} leveled spells are not ${rule.schools.map(capitalized).join(" or ")}, but ${rule.parent} level ${entry.level} allows ${excess.free}.`;
}

/** The school mark under the source holding a class's spells, announced when it appears. */
export function SchoolMark({ id, build, source, className }: { id: string; build: PcBuild; source: PcSpellSource; className: string }) {
  const entry = build.classes.find(candidate => classSpellSources(build, candidate)[0]?.id === source.id);
  const mark = useSchoolMark(build, entry);
  return entry?.subclass ? <p id={id} className={className} role="status">{mark}</p> : null;
}

/**
 * What the class may replace and when, from its catalog record as the viewer reads it (C9-1): the lines its level has
 * reached. Nothing is counted or refused.
 */
export function useSpellChanges(entry: PcClass | undefined): string | undefined {
  const catalog = usePcCatalogAdapter();
  // A class saved without rules reads its own record.
  const id = entry && (entry.rules ? pcCastingOptionId(entry) : entry.origin.catalogId);
  const detail = catalog?.useDetail(id ?? null);
  if (!entry || !detail?.data || detail.data.id !== id) return undefined;
  return detail.data.metadata.spellChanges?.filter(line => (line.level ?? 1) <= entry.level).map(line => line.text).join(" ") || undefined;
}

/**
 * The owning class after levelling, against its source and preparations before this stop. What the stop already
 * grants (`preview`) takes no ordinary pick, and `option`'s open awards keep their places. `fromBook`: the rows that picks
 * from the spellbook added (`pcBookPickRows`), which leave their spell open to be written in the book.
 */
export function classSpellAsk(
  entry: PcClass, preview: PcBuild, before: PcBuild, modifiers: Record<PcAbility, number>, prepared: readonly PcSpellId[],
  option?: { choices: PcCatalogChoice[] }, fromBook: ReadonlySet<PcSpellId> = new Set(),
): ClassSpellAsk | undefined {
  const list = classSpellList(preview, entry);
  if (!list) return undefined;
  const casting = classCasting(entry);
  const held = classSpellSource(before, entry)?.spells ?? [];
  // The source with what this stop grants and what its answered choices picked.
  const granted = classSpellSource(preview, entry)?.spells ?? held;
  const place = pcSpellPlaces(preview, entry);
  const cantrips = Math.max(0, (casting.cantripLimit ?? 0) - granted.filter(spell => place(spell) === "cantrip").length);
  const limit = casting.maxSpellLevel >= 1 ? casting.preparedLimit(modifiers) ?? 0 : 0;
  const preparable = held.filter(spell => spell.availability === "preparable" && spell.level <= casting.maxSpellLevel);
  const book = casting.book && {
    prepare: Math.max(0, limit - preparable.filter(spell => prepared.includes(spell.id)).length),
    available: preparable.flatMap(spell => !spell.inSpellbook || spell.spellId === undefined || prepared.includes(spell.id) ? []
      : [{ key: spell.id, spellId: spell.spellId, label: spell.name }]),
    allowLowerLevels: casting.book.allowLowerLevels,
  };
  // Copied entries never spend this level's additions. Earlier awards stay on their own records.
  const spells = casting.book ? casting.book.additions
    : Math.max(0, limit - pcOpenSpellAwards(entry, option)
      - granted.filter(spell => place(spell) === "spell" && spell.availability !== "alwaysPrepared" && spell.withSlot !== false).length);
  const fixed = casting.fixed?.unlocks.filter(row => row.level === entry.level);
  if (!cantrips && !spells && !book?.prepare && !casting.fixed?.additions) return undefined;
  const ids = (rows: PcSpell[]) => rows.flatMap(spell => spell.spellId === undefined || fromBook.has(spell.id) ? [] : [spell.spellId]);
  return {
    classId: entry.id, className: entry.origin.name, ...list, cantrips, spells, book, fixed,
    maxLevel: casting.maxSpellLevel, knows: casting.knowsSpells === true,
    held: [before, preview].flatMap(build => build.spellSources.flatMap(source => ids(source.spells))),
    classHeld: ids([...held, ...granted]),
  };
}

/** Preparation can reference an older book entry and is never a new acquisition for Undo. */
export function classSpellAdditions(picks: ClassSpellPicks) {
  return [...picks.cantrips, ...picks.spells, ...Object.values(picks.fixed ?? {}).flat()];
}

export function classSpellsAnswer(ask: ClassSpellAsk, picks: ClassSpellPicks): { text: string; done: boolean } {
  const chosen = classSpellAdditions(picks);
  const total = ask.cantrips + ask.spells + (ask.fixed ?? []).reduce((sum, row) => sum + row.count, 0);
  const prepared = picks.prepare ?? [];
  const done = chosen.length === total && chosen.every(pick => pick.spell) && prepared.length === (ask.book?.prepare ?? 0);
  if (!chosen.length && !prepared.length) return { text: "Not chosen", done };
  const parts = [
    ...(total ? [`${chosen.map(pick => pick.label).join(", ") || "None"} · ${chosen.length} of ${total}`] : []),
    ...(ask.book?.prepare ? [`Prepare ${prepared.length} of ${ask.book.prepare}`] : []),
  ];
  return { text: parts.join(" · "), done };
}

/**
 * The build with the picks in the class's spell source, made for the class when it has none yet (the class
 * may be acquired in the same save: the acquire then finds this source and adds none). A cantrip is
 * learned; a levelled spell is learned for a class that knows spells, and preparable for one that prepares.
 * A source that keeps a spellbook (the Spells tab's own rule) gets the levelled ones in its book.
 */
export function withClassSpells(build: PcBuild, ask: ClassSpellAsk, picks: ClassSpellPicks): PcBuild {
  const chosen = classSpellAdditions(picks).filter(pick => pick.spellId !== undefined && pick.spell);
  const entry = build.classes.find(candidate => candidate.id === ask.classId);
  if ((!chosen.length && !ask.book) || !entry) return build;
  const existing = classSpellSource(build, entry);
  const book = !!ask.book || existing?.ritualFromSpellbook || existing?.spells.some(spell => spell.inSpellbook);
  const ritualBook = ask.book ? { ritualFromSpellbook: true } : {};
  const fixed = new Set(Object.values(picks.fixed ?? {}).flat());
  const spells = chosen.map((pick): PcSpell => {
    const { level, source, ritual } = pick.spell!;
    const learned = level === 0 || (ask.knows && !ask.book);
    return {
      id: newLocalId("spell") as PcSpellId, name: pick.label, source, spellId: pick.spellId, level,
      ...(ritual ? { ritual: true } : {}),
      ...(fixed.has(pick) ? { availability: "alwaysPrepared", withSlot: false }
        : { availability: learned ? "learned" : "preparable", ...(book && !learned ? { inSpellbook: true } : {}) }),
    };
  });
  if (existing) {
    return {
      ...build,
      spellSources: build.spellSources.map(source => source !== existing ? source
        : { ...source, classId: entry.id, ...ritualBook, spells: [...source.spells, ...spells] }),
    };
  }
  // The class's marks and answers stay on the class (10cut-A2).
  const { applied: _applied, choices: _choices, ...origin } = entry.origin;
  return {
    ...build,
    spellSources: [...build.spellSources, { id: newLocalId("source") as PcSpellSourceId, origin, classId: entry.id, ...ritualBook, spells }],
  };
}

/** The picks a class that prepares has to prepare after the save: its levelled spells. */
export function spellsToPrepare(ask: ClassSpellAsk | undefined, picks: ClassSpellPicks): number[] {
  if (!ask || (ask.knows && !ask.book)) return [];
  return (ask.book ? picks.prepare ?? [] : picks.spells).flatMap(pick => pick.spellId ?? []);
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
    // A granted row beside the book entry (Spell Mastery) is never the one prepared.
    const own = (spell: PcSpell) => spell.spellId === spellId && !spell.binding;
    const source = sheet.build.spellSources.find(entry => entry.classId === classId && !entry.featureId && entry.spells.some(own));
    const spell = source?.spells.find(own);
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
  const names = sheet.build.spellSources.filter(source => source.classId === left.classId && !source.featureId).flatMap(source => source.spells
    .filter(spell => !spell.binding && spell.spellId !== undefined && left.spellIds.includes(spell.spellId) && !sheet.play.preparedSpellIds.includes(spell.id))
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
const spellLevels = (ask: ClassSpellAsk) => ask.book && !ask.book.allowLowerLevels ? [ask.maxLevel] : levelsUpTo(ask.maxLevel);

/** Re-read even a previously resolved pick against the current visible list, including after a class change. */
export function useClassSpellData(ask: ClassSpellAsk | undefined, picks: ClassSpellPicks) {
  const catalog = usePcCatalogAdapter();
  const query = { listOptionId: ask?.listOptionId, q: "", limit: 2_000 };
  const ordinary = !!ask && (picks.cantrips.length > 0 || picks.spells.length > 0);
  const hasFixed = !!ask && Object.values(picks.fixed ?? {}).some(rows => rows.length > 0);
  const list = catalog?.useSpellSearch({ ...query, listOwners: ask?.listOwners }, { enabled: ordinary });
  const plain = catalog?.useSpellSearch(query, { enabled: hasFixed });
  const reading = (ordinary && list?.status === "loading") || (hasFixed && plain?.status === "loading");
  const missing: string[] = [];
  if (!ask) return { picks: NO_CLASS_SPELLS, reading, missing };

  function resolve(result: typeof list, selected: Pick[], levels: number[], exclude: number[] = []): ClassSpellPick[] {
    return selected.map(({ key, label, spellId }) => {
      const row = result?.data?.find(entry => entry.id === spellId && levels.includes(entry.level) && !exclude.includes(entry.id));
      if (!row) {
        if (!reading) missing.push(label);
        return { key, label, spellId };
      }
      return { key, label: row.name, spellId, spell: { level: row.level, source: row.source, ritual: row.ritual } };
    });
  }
  const spells = resolve(list, picks.spells.slice(0, ask.spells), spellLevels(ask), ask.book ? ask.classHeld : ask.held);
  const fixed: Record<number, ClassSpellPick[]> = {};
  for (const { spellLevel, count } of ask.fixed ?? []) {
    fixed[spellLevel] = resolve(plain, (picks.fixed?.[spellLevel] ?? []).slice(0, count), [spellLevel], ask.classHeld);
  }
  const available = [...(ask.book?.available ?? []), ...spells];
  const prepare = picks.prepare?.filter(pick => available.some(row => row.key === pick.key)).slice(0, ask.book?.prepare ?? 0);
  return { picks: { cantrips: resolve(list, picks.cantrips.slice(0, ask.cantrips), [0], ask.held), spells, fixed, prepare }, reading, missing };
}

export function ClassSpellsPanel({ ask, picks, onPicks, disabled, mark, changes }: {
  ask: ClassSpellAsk;
  picks: ClassSpellPicks;
  onPicks: (picks: ClassSpellPicks) => void;
  disabled?: boolean;
  /** A rule the spells do not meet (the school limit). */
  mark?: string;
  /** What may be replaced now, as the class's catalog record says it. */
  changes?: string;
}) {
  const { listOptionId, listOwners, book } = ask;
  const available = [...(book?.available ?? []), ...picks.spells];
  // A school's free book picks of this stop are not offered as ordinary ones (design §6).
  const { free } = useContext(StopSpellPicksContext);
  const classHeld = [...ask.classHeld ?? [], ...free];
  return (
    <>
      <p className={styles.schoolMark} role="status">{mark}</p>
      {changes && <p className={styles.changes}>{changes}</p>}
      {ask.cantrips > 0 && (
        <SpellChooser label="Cantrips" named count={ask.cantrips} query={{ listOptionId, listOwners, levels: [0] }}
          picks={picks.cantrips} onChange={cantrips => onPicks({ ...picks, cantrips })} exclude={ask.held} disabled={disabled} />
      )}
      {ask.spells > 0 && (
        <SpellChooser
          label={book ? "Add to spellbook" : ask.maxLevel > 1 ? `Level 1–${ask.maxLevel} spells` : "Level 1 spells"}
          named count={ask.spells} query={{ listOptionId, listOwners, levels: spellLevels(ask) }}
          picks={picks.spells} exclude={book ? classHeld : [...ask.held, ...free]} disabled={disabled}
          onChange={spells => onPicks({ ...picks, spells })}
        />
      )}
      {book && book.prepare > 0 && (
        <PickList label="Prepare from spellbook" noun="spells" named count={book.prepare}
          rows={available.map(pick => ({ pick, name: pick.label, group: "Spellbook", groupOrder: 0 }))}
          picks={picks.prepare ?? []} onChange={prepare => onPicks({ ...picks, prepare })}
          empty="Choose spells for your book first." disabled={disabled} />
      )}
      {ask.fixed?.map(({ spellLevel, count }) => (
        <SpellChooser key={spellLevel} label={`Level ${spellLevel} spells · once per long rest`} named count={count}
          query={{ listOptionId, levels: [spellLevel] }} exclude={ask.classHeld} disabled={disabled}
          picks={picks.fixed?.[spellLevel] ?? []}
          onChange={next => onPicks({ ...picks, fixed: { ...picks.fixed, [spellLevel]: next } })} />
      ))}
    </>
  );
}
