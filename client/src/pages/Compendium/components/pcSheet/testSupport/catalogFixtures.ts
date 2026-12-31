// Synthetic PC options catalog and a fake `PcCatalogAdapter` that records calls. Shapes follow step
// 04's DTOs; nothing here reaches the network. Step 09 uses it; 10 and 11 may reuse it in harnesses.
import { useSyncExternalStore } from "react";
import type {
  PcCatalogChoice, PcCatalogCreateInput, PcCatalogLinkedOption, PcCatalogOptionDetail, PcCatalogOptionIdentity, PcCatalogReplaceInput, PcCatalogPage,
  PcCatalogQuery,
} from "shared/DTO/pcCatalog/types.js";
import type { Spell, SpellSummary } from "shared/domain/dnd5e/spell.js";
import { catalogDetailsFrom, type PcCatalogAdapter, type PcCatalogLoad, type PcCatalogWriteOutcome, type PcSpellSearch } from "../catalogAdapter.js";

const identity = (detail: PcCatalogOptionDetail): PcCatalogOptionIdentity => {
  const { id, kind, name, source, origin, edition, level, families } = detail;
  return { id, kind, name, source, origin, ...(detail.demonHunter && { demonHunter: detail.demonHunter }),
    ...(edition ? { edition } : {}), ...(level !== undefined ? { level } : {}), ...(families ? { families } : {}) };
};

export const catalogOption = (detail: Omit<PcCatalogOptionDetail, "metadata" | "choices" | "references" | "sections"> & Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail => ({
  metadata: {}, choices: [], references: [], sections: [], ...detail,
});
const option = catalogOption;

export const CATALOG_IDS = {
  fighter: 1, wizard: 2, evoker: 3, champion: 4,
  acolyte: 12,
  magicInitiate: 21, initiateCleric: 22, initiateDruid: 23, initiateWizard: 24,
  agonizingBlast: 31,
  cinderWard: 41,
  sealedRite: 51,
  arcaneStudies: 61,
} as const;
const C = CATALOG_IDS;

const fighter = option({ id: C.fighter, kind: "class", name: "Fighter", source: "XPHB", origin: "imported", edition: "2024", sections: [{ text: "A master of martial combat." }] });
const wizard = option({ id: C.wizard, kind: "class", name: "Wizard", source: "XPHB", origin: "imported", edition: "2024", sections: [{ text: "A scholarly magic-user." }] });
const initiateVariant = (id: number, name: string) =>
  option({ id, kind: "feat", name, source: "XPHB", origin: "imported", edition: "2024", families: ["O"], sections: [{ text: `${name}: two cantrips and one level 1 spell from that list.` }] });
const initiateCleric = initiateVariant(C.initiateCleric, "Magic Initiate (Cleric)");
const initiateDruid = initiateVariant(C.initiateDruid, "Magic Initiate (Druid)");
const initiateWizard = initiateVariant(C.initiateWizard, "Magic Initiate (Wizard)");

/** The synthetic catalog, as a GM sees it (hidden rows and placement included). */
export function catalogOptions(): PcCatalogOptionDetail[] {
  return [
    fighter,
    wizard,
    option({ id: C.evoker, kind: "subclass", name: "Evoker", source: "XPHB", origin: "imported", edition: "2024", level: 3, parent: identity(wizard), sections: [{ text: "Sculpt evocation spells." }] }),
    option({ id: C.champion, kind: "subclass", name: "Champion", source: "XPHB", origin: "imported", edition: "2024", level: 3, parent: identity(fighter), sections: [{ text: "Raw physical power." }] }),
    option({
      id: C.acolyte, kind: "background", name: "Acolyte", source: "XPHB", page: 178, origin: "imported", edition: "2024",
      sections: [{ text: "You devoted yourself to service in a temple." }],
      metadata: { proficiencies: [{ kind: "skill", value: "insight", label: "Insight" }, { kind: "skill", value: "religion", label: "Religion" }] },
      choices: [{
        kind: "weightedAbility", key: "abilities", label: "Ability Scores",
        values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }],
        distributions: [[2, 1], [1, 1, 1]],
      }],
      references: [{ relation: "grant", option: identity(initiateCleric) }],
    }),
    option({
      id: C.magicInitiate, kind: "feat", name: "Magic Initiate", source: "XPHB", origin: "imported", edition: "2024", families: ["O"],
      sections: [{ text: "You learn two cantrips and a level 1 spell from the chosen list." }],
      choices: [
        { kind: "variant", key: "list", label: "Spell list", count: 1, options: [identity(initiateCleric), identity(initiateDruid), identity(initiateWizard)] },
        { kind: "spell", key: "spell", label: "Level 1 spell", count: 1, filter: { levels: [1], classes: ["Wizard"] } },
      ],
      references: [
        { relation: "variant", option: identity(initiateCleric) },
        { relation: "variant", option: identity(initiateDruid) },
        { relation: "variant", option: identity(initiateWizard) },
      ],
    }),
    initiateCleric,
    initiateDruid,
    initiateWizard,
    option({
      id: C.agonizingBlast, kind: "optionalFeature", name: "Agonizing Blast", source: "XPHB", origin: "imported", edition: "2024", families: ["EI"],
      prerequisiteText: "Level 2+ Warlock, a Warlock cantrip that deals damage",
      sections: [{ text: "Choose one of your known Warlock cantrips that deals damage. Add your Charisma modifier to its damage rolls." }],
      choices: [{ kind: "spell", key: "cantrip", label: "Damaging Warlock cantrip", count: 1, filter: { levels: [0], classes: ["Warlock"] } }],
    }),
    option({
      id: C.cinderWard, kind: "feat", name: "Cinder Ward", source: "homebrew", origin: "homebrew",
      placement: { campaignId: 1, hidden: false },
      sections: [{ text: "As a reaction when you take damage, wreathe yourself in a ward. You have two uses per long rest." }],
      choices: [{ kind: "proficiency", key: "effect", label: "Ward effect", count: 1, values: [{ value: "ember", label: "Ember shell" }, { value: "frost", label: "Frost shell" }] }],
      authoring: {
        kind: "feat", name: "Cinder Ward", source: "homebrew", metadata: {},
        sections: [{ text: "As a reaction when you take damage, wreathe yourself in a ward. You have two uses per long rest." }],
        choices: [{ kind: "proficiency", key: "effect", label: "Ward effect", count: 1, values: [{ value: "ember", label: "Ember shell" }, { value: "frost", label: "Frost shell" }] }],
        references: [],
      },
    }),
    option({
      id: C.sealedRite, kind: "feat", name: "Sealed Rite", source: "homebrew", origin: "homebrew",
      placement: { campaignId: 1, hidden: true },
      sections: [{ text: "A secret the GM has not revealed yet." }],
      authoring: { kind: "feat", name: "Sealed Rite", source: "homebrew", metadata: {}, sections: [{ text: "A secret the GM has not revealed yet." }], choices: [], references: [] },
    }),
  ];
}

/**
 * A feat with two multi-pick linked choices (two Magic Initiate variants, two level 0–1 spells). Not
 * part of `catalogOptions()`; tests that edit held picks add it.
 */
export const arcaneStudies: PcCatalogOptionDetail = option({
  id: C.arcaneStudies, kind: "feat", name: "Arcane Studies", source: "XPHB", origin: "imported", edition: "2024",
  sections: [{ text: "Study two traditions and two spells." }],
  choices: [
    { kind: "catalog", key: "traditions", label: "Traditions", count: 2, options: [identity(initiateCleric), identity(initiateDruid), identity(initiateWizard)] },
    { kind: "spell", key: "spells", label: "Studied spells", count: 2, filter: { levels: [0, 1] } },
  ],
});

export const spellSummary = (id: number, name: string, level: number, classes: string[], extra: Partial<SpellSummary> = {}): SpellSummary => ({
  id, name, source: "XPHB", level, school: "evocation", ritual: false, concentration: false, castingTime: "1 action",
  castingUnit: "action", components: { v: true, s: true, m: false }, classes, damageTypes: [], saves: [], aliases: [], ...extra,
});

export const CATALOG_SPELLS: SpellSummary[] = [
  spellSummary(101, "Eldritch Blast", 0, ["Warlock"], { damageTypes: ["force"] }),
  spellSummary(102, "Fire Bolt", 0, ["Sorcerer", "Wizard"], { damageTypes: ["fire"] }),
  spellSummary(103, "Magic Missile", 1, ["Sorcerer", "Wizard"], { damageTypes: ["force"] }),
  spellSummary(104, "Shield", 1, ["Sorcerer", "Wizard"], { school: "abjuration", castingTime: "1 reaction", castingUnit: "reaction" }),
  spellSummary(105, "Misty Step", 2, ["Sorcerer", "Warlock", "Wizard"], { school: "conjuration", castingTime: "1 bonus action", castingUnit: "bonus action" }),
  spellSummary(106, "Chromatic Orb", 1, ["Sorcerer", "Wizard"], { damageTypes: ["acid", "fire"] }),
];

export function catalogSpell(summary: SpellSummary): Spell {
  const rest: Omit<SpellSummary, "gm"> = { ...summary };
  delete (rest as SpellSummary).gm;
  return {
    ...rest, range: "120 feet", materialConsumed: false, duration: "Instantaneous",
    description: `${summary.name}: the catalog's rules text.`, conditions: [], cast: { steps: [] }, revision: 1, locallyEdited: false,
  };
}

export type FakeCatalogCalls = {
  searches: Omit<PcCatalogQuery, "campaignId">[];
  details: number[];
  spellSearches: PcSpellSearch[];
  spellDetails: number[];
  creates: PcCatalogCreateInput[];
  updates: { id: number; input: PcCatalogReplaceInput }[];
  visibility: { id: number; hidden: boolean }[];
};

export type FakeCatalogOptions = {
  /** GM adapter: hidden rows, placement, authoring and `canAuthor`. Default false (a player). */
  gm?: boolean;
  campaignId?: number | null;
  options?: PcCatalogOptionDetail[];
  /** Spell IDs on each class's or subclass's list, by option ID. */
  spellLists?: Record<number, number[]>;
  expandedSpells?: (query: PcSpellSearch) => number[];
  /** The visible spells; the six of `CATALOG_SPELLS` by default. */
  spells?: SpellSummary[];
  /** Answers the next write instead of applying it. */
  answer?: (call: { kind: "create" | "update" | "visibility"; id?: number }) => PcCatalogWriteOutcome | undefined;
};

const ready = <T,>(data: T | undefined, missing = "This option is not available."): PcCatalogLoad<T> => ({
  data, status: data === undefined ? "error" : "ready", error: data === undefined ? missing : undefined, retry: () => {},
});

const matchesText = (detail: PcCatalogOptionDetail, q: string) => {
  const needle = q.toLowerCase();
  return detail.name.toLowerCase().includes(needle)
    || detail.sections.some(section => `${section.title ?? ""} ${section.text}`.toLowerCase().includes(needle))
    || (detail.prerequisiteText ?? "").toLowerCase().includes(needle);
};

/**
 * A synchronous in-memory catalog behind the `PcCatalogAdapter` seam. A player sees only visible
 * rows without placement or authoring. Writes change the store, and every mounted hook re-reads
 * it, the way a host invalidates its catalog queries after a write.
 */
export function createFakeCatalog({ gm = false, campaignId = 1, options = catalogOptions(), answer, spellLists = {}, expandedSpells, spells = CATALOG_SPELLS }: FakeCatalogOptions = {}) {
  let rows = options.map(entry => ({ ...entry }));
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version += 1;
    listeners.forEach(listener => listener());
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useVersion = () => useSyncExternalStore(subscribe, () => version);
  const calls: FakeCatalogCalls = { searches: [], details: [], spellSearches: [], spellDetails: [], creates: [], updates: [], visibility: [] };

  // Hidden from players: a hidden row, or one below a hidden parent (the server's inherited rule).
  const hiddenIds = () => {
    const byId = new Map(rows.map(row => [row.id, row]));
    const hidden = (row: PcCatalogOptionDetail | undefined, seen = new Set<number>()): boolean => {
      if (!row || seen.has(row.id)) return false;
      if (row.placement?.hidden) return true;
      return row.parent !== undefined && hidden(byId.get(row.parent.id), seen.add(row.id));
    };
    return new Set(rows.filter(row => hidden(row)).map(row => row.id));
  };
  const visible = () => {
    const hidden = hiddenIds();
    // Like the server's read: a GM's marks each link players cannot see; a player's leaves them out,
    // with any linked choice that keeps fewer targets than its count.
    const linked = (option: PcCatalogLinkedOption): PcCatalogLinkedOption[] =>
      !hidden.has(option.id) ? [option] : gm ? [{ ...option, hidden: true }] : [];
    return rows.filter(row => gm || !hidden.has(row.id)).map(row => {
      const shown = {
        ...row,
        references: row.references.flatMap(reference => linked(reference.option).map(option => ({ ...reference, option }))),
        choices: row.choices.flatMap<PcCatalogChoice>(choice => {
          if (!("options" in choice)) return [choice];
          const options = choice.options.flatMap(linked);
          return options.length >= choice.count ? [{ ...choice, options }] : [];
        }),
      };
      if (gm) return shown;
      // Players never receive placement or the GM authoring input (step 04).
      delete shown.placement;
      delete shown.authoring;
      return shown;
    });
  };
  const summary = (row: PcCatalogOptionDetail) => ({
    ...identity(row), ...(row.parent ? { parent: row.parent } : {}), ...(row.placement ? { placement: row.placement } : {}),
  });

  const adapter: PcCatalogAdapter = {
    campaignId,
    canAuthor: gm,
    useSearch: (query, settings = {}) => {
      useVersion();
      if (settings.enabled === false) return { data: undefined, status: "loading", retry: () => {} };
      calls.searches.push(query);
      const matches = visible().filter(row =>
        (!query.q || matchesText(row, query.q))
        && (!query.kind || row.kind === query.kind)
        // The source column's default MySQL collation ignores case (step 04's SQL equality).
        && (!query.source || row.source.toLowerCase() === query.source.toLowerCase())
        && (query.level === undefined || row.level === query.level)
        && (!query.origin || row.origin === query.origin)
        && (!query.family || row.families?.includes(query.family))
        && (query.parentId === undefined || row.parent?.id === query.parentId),
      ).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
      const offset = query.offset ?? 0;
      const limit = query.limit ?? 25;
      const page: PcCatalogPage = { rows: matches.slice(offset, offset + limit).map(summary), total: matches.length, offset, limit };
      return ready(page);
    },
    useDetail: id => {
      useVersion();
      if (id === null) return { data: undefined, status: "loading", retry: () => {} };
      calls.details.push(id);
      return ready(visible().find(row => row.id === id));
    },
    useDetails: ids => {
      useVersion();
      calls.details.push(...ids);
      const shown = visible();
      // Like the host's read: a hidden or removed option settles as null (401/403/404), not as an error.
      const reads = ids.map(id => ({ data: shown.find(row => row.id === id) ?? null, status: "success" as const, isFetching: false }));
      return catalogDetailsFrom(ids, reads, () => {});
    },
    useSpellSearch: (query, settings = {}) => {
      if (settings.enabled === false) return { data: undefined, status: "loading", retry: () => {} };
      calls.spellSearches.push(query);
      const needle = query.q.toLowerCase();
      const extra = expandedSpells?.(query) ?? [];
      const found = spells.filter(spell =>
        spell.name.toLowerCase().includes(needle)
        && (!query.levels?.length || query.levels.includes(spell.level))
        && (!query.classes?.length || query.classes.some(entry => spell.classes.some(name => name.toLowerCase() === entry.toLowerCase())))
        && (!query.sources?.length || query.sources.includes(spell.source))
        && (!query.damageTypes?.length || query.damageTypes.some(entry => spell.damageTypes.includes(entry.toLowerCase())))
        && (query.listOptionId === undefined || extra.includes(spell.id) || (spellLists[query.listOptionId] ?? []).includes(spell.id)));
      return ready(found.slice(0, query.limit ?? 25));
    },
    useSpellDetail: id => {
      if (id === null) return { data: undefined, status: "loading", retry: () => {} };
      calls.spellDetails.push(id);
      const found = spells.find(spell => spell.id === id);
      return ready(found ? catalogSpell(found) : undefined, "Spell not found.");
    },
    create: async input => {
      calls.creates.push(input);
      const answered = answer?.({ kind: "create" });
      if (answered) return answered;
      const id = Math.max(...rows.map(row => row.id)) + 1;
      const created = option({
        id, kind: input.kind, name: input.name, source: input.source ?? "homebrew", origin: "homebrew",
        sections: input.sections ?? (input.description ? [{ text: input.description }] : []),
        placement: { campaignId: input.placement === "global" ? null : campaignId, hidden: false },
      });
      rows = [...rows, created];
      changed();
      return { kind: "ok", detail: created };
    },
    update: async (id, input) => {
      calls.updates.push({ id, input });
      const answered = answer?.({ kind: "update", id });
      if (answered) return answered;
      rows = rows.map(row => (row.id === id ? { ...row, name: input.name, kind: input.kind, sections: input.sections ?? row.sections } : row));
      changed();
      return { kind: "ok", detail: rows.find(row => row.id === id) };
    },
    setVisibility: async (id, hidden) => {
      calls.visibility.push({ id, hidden });
      const answered = answer?.({ kind: "visibility", id });
      if (answered) return answered;
      rows = rows.map(row => (row.id === id ? { ...row, placement: { campaignId: row.placement?.campaignId ?? null, hidden } } : row));
      changed();
      return { kind: "ok", detail: rows.find(row => row.id === id) };
    },
  };

  return {
    adapter,
    calls,
    /** Replaces rows as if the catalog changed elsewhere (e.g. the GM hid an option). */
    update: (next: (current: PcCatalogOptionDetail[]) => PcCatalogOptionDetail[]) => {
      rows = next(rows);
      changed();
    },
  };
}
