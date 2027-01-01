import { createContext, useContext } from "react";
import type { PcAbility, PcBuild, PcClass, PcClassId, PcSheet, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { PcSpellListOwner } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { pcOccupiedSpellPlaces, pcOpenSpellAwards, pcSpellPlaces } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { pcOffSchoolExcess, pcSchoolRule } from "shared/domain/encounters/dnd5e/pcSchoolRules.js";
import { exchangeOnly, volumePage, wizardVolumeBuild } from "shared/domain/encounters/dnd5e/pcWizard/volumes.js";
import { isWizard } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { pcCoveredPreparations, pcPreparationGrant } from "shared/domain/encounters/dnd5e/pcClassPreparations.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { mysticPreparations } from "shared/domain/encounters/dnd5e/pcMonk/mysticSpells.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { pcCastingOptionId, pcClassSpellSources } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import styles from "../spells/SpellsTab.module.css";
import { bySpellName, spellPrintingName } from "../spellPrintings.js";
import { PickList } from "../features/choosers/PickList.js";
import { classSpellList, usePcCatalogAdapter } from "../catalogAdapter.js";
import { newLocalId } from "../features/buildChanges.js";
import type { Pick } from "../features/choosers/draft.js";
import { SpellChooser } from "../features/choosers/SpellChooser.js";
import { StopSpellPicksContext } from "../features/choosers/ChoiceChooser.js";

// Class spells at a Level stop (pass 4, O11): what the level lets the character pick from its class's
// list. New spells and preparations are saved together. Selecting an old row never acquires it again.

/** A spell picked at the stop, with what the build needs of it beyond the pick. */
export type ClassSpellPick = Pick & { spell?: { level: number; source: string; ritual?: boolean; reuse?: true } };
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
  book?: { prepare: number; available: Pick[]; printings?: Map<number, string>; preparedPages?: Set<string>; allowLowerLevels: boolean };
  fixed?: { spellLevel: number; count: number }[];
  /** The highest spell level the class can cast after the level. */
  maxLevel: number;
  /** A class that knows its spells keeps them learned; one that prepares gets them preparable, then prepared. */
  knows: boolean;
  /** Mystic Arts acquires prepared spells with the level itself, even on the first pick. */
  mysticArts?: true;
  /** IDs excluded from the ordinary chooser (N9). Book and fixed grants are source-specific. */
  held: number[];
  classHeld?: number[];
  /** Ordinary, currently unprepared rows on this class's own list. Reuse their saved IDs. */
  reusable?: ReadonlySet<number>;
  /** Names of the class's fixed grants. One gained at this stop has no ID until the save. */
  always?: ReadonlySet<string>;
};

/** The source holding a class's own spells, the first of those the acquire finds. */
const classSpellSource = (build: PcBuild, entry: PcClass): PcSpellSource | undefined => pcClassSpellSources(build, entry)[0];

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
  const held = pcClassSpellSources(build, entry).flatMap(source => source.spells).filter(spell => spell.level > 0
    && spell.availability !== "alwaysPrepared" && spell.withSlot !== false && place(spell) === "spell");
  const spells = [...held, ...added].flatMap(spell => spell.spellId ?? []);
  const excess = pcOffSchoolExcess(rule, entry.level, spells.map(id => schools.get(id)));
  return excess && `${rule.subclass}: ${excess.off} leveled spells are not ${rule.schools.map(capitalized).join(" or ")}, but ${rule.parent} level ${entry.level} allows ${excess.free}.`;
}

/** The school mark under the source holding a class's spells, announced when it appears. */
export function SchoolMark({ id, build, source, className }: { id: string; build: PcBuild; source: PcSpellSource; className: string }) {
  const entry = build.classes.find(candidate => pcClassSpellSources(build, candidate)[0]?.id === source.id);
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
 * The compendium ids of the official spells among the linked copies this stop grants. A copy gets its facts (`magic`)
 * at the save, so the draft asks the Compendium's list, and only when the stop grants one.
 */
export function useOfficialGrants(preview: PcBuild, before: PcBuild): ReadonlySet<number> {
  const catalog = usePcCatalogAdapter();
  const held = new Set(before.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  const granted = new Set(preview.spellSources.flatMap(source => source.spells.flatMap(spell =>
    !held.has(spell.id) && spell.spellId !== undefined && !spell.magic && pcPreparationGrant(spell) ? [spell.spellId] : [])));
  const index = catalog?.useSpellSearch({ q: "", limit: ALL_SPELLS }, { enabled: granted.size > 0 });
  return new Set(index?.data?.flatMap(spell => granted.has(spell.id) && spell.origin === "imported" ? [spell.id] : []));
}

/**
 * The owning class after levelling, against its source and preparations before this stop. What the stop already
 * grants (`preview`) takes no ordinary pick, and `option`'s open awards keep their places. `fromBook`: the rows that picks
 * from the spellbook added (`pcBookPickRows`), which leave their spell open to be written in the book.
 */
export function classSpellAsk(
  entry: PcClass, preview: PcBuild, before: PcBuild, modifiers: Record<PcAbility, number>, prepared: readonly PcSpellId[],
  option?: { choices: PcCatalogChoice[] }, fromBook: ReadonlySet<PcSpellId> = new Set(), sheet?: PcSheet,
  official: ReadonlySet<number> = new Set(),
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
  // The school can add book pages on this very stop. A new always-prepared copy releases a place, even
  // when it is a grant for a spell already on the player's ordinary list.
  const wizard = isWizard(entry);
  const pages = wizard && sheet ? classSpellSource(wizardVolumeBuild(preview, sheet.inventory.items), entry)?.spells ?? granted : granted;
  const extra = pcCoveredPreparations(pages, true, official);
  const state = wizard && sheet?.play.wizards?.find(row => row.classId === entry.id);
  const preparable = (wizard ? pages : held).filter(spell =>
    spell.availability === "preparable" && spell.level <= casting.maxSpellLevel && !extra.has(spell.id)
    && !(state && state.grimoire?.spells.includes(spell.id)));
  const book = casting.book && {
    prepare: Math.max(0, limit - preparable.filter(spell => prepared.includes(spell.id)).length),
    preparedPages: new Set(pages.filter(row => volumePage(row.id)
      && (prepared.includes(row.id) || (state && state.grimoire?.spells.includes(row.id)))).map(row => row.name.trim().toLowerCase())),
    available: preparable.flatMap(spell => !spell.inSpellbook || spell.spellId === undefined || prepared.includes(spell.id)
      || exchangeOnly(spell) || (state && (state.missing?.includes(spell.id) || state.lost?.some(group => group.spells.includes(spell.id)))) ? []
      : [{ key: wizard && !volumePage(spell.id) && !held.some(row => row.id === spell.id) ? "school-" + spell.spellId : spell.id, spellId: spell.spellId, label: spell.name }]),
    printings: new Map(preparable.flatMap(row => row.spellId !== undefined && row.source ? [[row.spellId, row.source] as const] : [])),
    allowLowerLevels: casting.book.allowLowerLevels,
  };
  const monk = pcMonk(preview);
  const mysticArts = monk?.entry.id === entry.id && monk.has("casting");
  const occupied = mysticArts ? mysticPreparations(preview, prepared) : prepared;
  // Copied entries never spend this level's additions. Earlier awards stay on their own records.
  const spells = casting.book ? casting.book.additions
    : Math.max(0, limit - pcOpenSpellAwards(entry, option)
      - pcOccupiedSpellPlaces(casting, granted, place, new Set(occupied), extra));
  const fixed = casting.fixed?.unlocks.filter(row => row.level === entry.level);
  if (!cantrips && !spells && !book?.prepare && !casting.fixed?.additions) return undefined;
  const names = (rows: PcSpell[]) => rows.map(spell => spell.name.trim().toLowerCase());
  const gained = granted.filter(spell => spell.spellId === undefined && !held.some(row => row.id === spell.id));
  const preparer = !mysticArts && !casting.knowsSpells && !casting.book;
  const ids = (rows: PcSpell[]) => rows.flatMap(spell => spell.spellId === undefined || fromBook.has(spell.id) ? [] : [spell.spellId]);
  return {
    classId: entry.id, className: entry.origin.name, ...list, cantrips, spells, book, fixed,
    maxLevel: casting.maxSpellLevel, knows: casting.knowsSpells === true,
    ...(mysticArts ? { mysticArts: true } : {}),
    held: wizard ? ids([...held, ...granted]) : [before, preview].flatMap(build => build.spellSources.flatMap(source => ids(source.spells))),
    classHeld: ids([...held, ...granted]),
    always: new Set(names([...gained, ...preparer
      ? granted.filter(spell => pcPreparationGrant(spell) && (spell.magic || spell.spellId === undefined || official.has(spell.spellId))) : []])),
    ...(preparer && {
      reusable: new Set(ids(granted.filter(spell => spell.level > 0 && spell.level <= casting.maxSpellLevel
        && spell.availability === "preparable" && !spell.binding && !extra.has(spell.id) && !prepared.includes(spell.id)))),
    }),
  };
}

/** For list preparers an open place can be filled from the class's existing unprepared rows.
 * The same catalog spell on an independent source is a separate choice. */
function unavailableSpells(ask: ClassSpellAsk): number[] {
  if (ask.book || ask.mysticArts) return ask.classHeld ?? [];
  const { reusable } = ask;
  if (!reusable) return ask.held;
  return (ask.classHeld ?? []).filter(id => !reusable.has(id));
}

export function classSpellSelections(picks: ClassSpellPicks) {
  return [...picks.cantrips, ...picks.spells, ...Object.values(picks.fixed ?? {}).flat()];
}

/** Neither an earlier book entry nor a reused list spell is a new acquisition for Undo. */
export function classSpellAdditions(picks: ClassSpellPicks) {
  return classSpellSelections(picks).filter(pick => !pick.spell?.reuse);
}

export function classSpellsAnswer(ask: ClassSpellAsk, picks: ClassSpellPicks): { text: string; done: boolean } {
  const chosen = classSpellSelections(picks);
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

/** Catalog IDs the server resolves to ordinary class rows after it applies this level's grants. */
export function spellsToPrepare(ask: ClassSpellAsk | undefined, picks: ClassSpellPicks): number[] {
  if (!ask || ask.mysticArts || (ask.knows && !ask.book)) return [];
  return (ask.book ? picks.prepare ?? [] : picks.spells).flatMap(pick => pick.spellId ?? []);
}

/** The class whose spells a stop's Spells row asks for, so the loose ends do not ask for them again under it. */
export const ClassSpellsAskedContext = createContext<PcClassId | undefined>(undefined);

const levelsUpTo = (max: number) => Array.from({ length: Math.max(0, max) }, (_, index) => index + 1);
const spellLevels = (ask: ClassSpellAsk) => ask.book && !ask.book.allowLowerLevels ? [ask.maxLevel] : levelsUpTo(ask.maxLevel);

/** A page supplied by equipment can also be learned permanently at this level.
 * Offer the new permanent record once, unless its temporary copy is already prepared. */
function bookPreparations(book: ClassSpellAsk["book"], additions: ClassSpellPick[]): ClassSpellPick[] {
  const name = (pick: Pick) => pick.label.trim().toLowerCase();
  const pages = book?.available.filter(row => !volumePage(row.key) || !additions.some(pick => name(pick) === name(row))) ?? [];
  return [...pages, ...additions.filter(row => !book?.preparedPages?.has(name(row)))];
}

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

  function resolve(result: typeof list, selected: Pick[], levels: number[], exclude: number[] = [], always?: ReadonlySet<string>): ClassSpellPick[] {
    return selected.map(({ key, label, spellId }) => {
      const row = result?.data?.find(entry => entry.id === spellId && levels.includes(entry.level) && !exclude.includes(entry.id)
        && !(entry.origin === "imported" && always?.has(entry.name.trim().toLowerCase())));
      if (!row) {
        if (!reading) missing.push(label);
        return { key, label, spellId };
      }
      return { key, label: row.name, spellId, spell: { level: row.level, source: row.source, ritual: row.ritual } };
    });
  }
  const spells = resolve(list, picks.spells.slice(0, ask.spells), spellLevels(ask), unavailableSpells(ask), ask.always).map(pick =>
    pick.spell && pick.spellId !== undefined && ask.reusable?.has(pick.spellId)
      ? { ...pick, spell: { ...pick.spell, reuse: true as const } }
      : pick);
  const fixed: Record<number, ClassSpellPick[]> = {};
  for (const { spellLevel, count } of ask.fixed ?? []) {
    fixed[spellLevel] = resolve(plain, (picks.fixed?.[spellLevel] ?? []).slice(0, count), [spellLevel], ask.classHeld);
  }
  const available = bookPreparations(ask.book, spells);
  const prepare = picks.prepare?.filter(pick => available.some(row => row.key === pick.key)).slice(0, ask.book?.prepare ?? 0);
  return { picks: { cantrips: resolve(list, picks.cantrips.slice(0, ask.cantrips), [0], ask.held, ask.always), spells, fixed, prepare }, reading, missing };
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
  const available = bookPreparations(book, picks.spells).map((pick: ClassSpellPick) => ({
    pick, name: pick.label, source: pick.spell?.source ?? (pick.spellId !== undefined ? book?.printings?.get(pick.spellId) : undefined),
    group: "Spellbook", groupOrder: 0,
  })).sort(bySpellName);
  const displayName = spellPrintingName(available);
  // A school's free book picks of this stop are not offered as ordinary ones (design §6).
  const { free } = useContext(StopSpellPicksContext);
  const excluded = [...unavailableSpells(ask), ...free];
  const open = (row: SpellSummary) => row.origin !== "imported" || !ask.always?.has(row.name.trim().toLowerCase());
  return (
    <>
      <p className={styles.schoolMark} role="status">{mark}</p>
      {changes && <p className={styles.changes}>{changes}</p>}
      {ask.cantrips > 0 && (
        <SpellChooser label="Cantrips" named count={ask.cantrips} query={{ listOptionId, listOwners, levels: [0] }} fits={open}
          picks={picks.cantrips} onChange={cantrips => onPicks({ ...picks, cantrips })} exclude={ask.held} occupied={ask.classHeld} disabled={disabled} />
      )}
      {ask.spells > 0 && (
        <SpellChooser
          label={book ? "Add to spellbook" : ask.maxLevel > 1 ? `Level 1–${ask.maxLevel} spells` : "Level 1 spells"}
          named count={ask.spells} query={{ listOptionId, listOwners, levels: spellLevels(ask) }}
          fits={open}
          picks={picks.spells} exclude={excluded} occupied={[...(ask.book || ask.knows ? ask.classHeld ?? [] : unavailableSpells(ask)), ...free]} disabled={disabled}
          onChange={spells => onPicks({ ...picks, spells })}
        />
      )}
      {book && book.prepare > 0 && (
        <PickList label="Prepare from spellbook" noun="spells" named count={book.prepare}
          rows={available} names={new Map(available.map(row => [row.pick.key, displayName(row)]))}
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
