import type { PcBuild, PcClass, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcSpellListOwners, type PcSpellListQuery } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import { pcBuildOrigins } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { pcCastingListIds } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import type { PcEligibilityRequest, PcEligibilityPage } from "shared/DTO/pcCatalog/eligibility.js";
import type { CauldronPotion } from "shared/DTO/pcSheets/bubblingCauldron.js";
import type { ArtificerOptions } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { createContext, useContext } from "react";
import type {
  PcCatalogCreateInput, PcCatalogDuplicateInput, PcCatalogOptionAuthoring, PcCatalogOptionDetail, PcCatalogReplaceInput,
  PcCatalogPage, PcCatalogQuery, PcCatalogRevisionConflict, PcCatalogWriteResult,
} from "shared/DTO/pcCatalog/types.js";
import { assignablePcCatalogDetail } from "shared/DTO/pcCatalog/assignable.js";
import type { CompendiumCampaigns } from "shared/domain/compendiumScope.js";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import type { Spell, SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";

/** One read through the catalog seam. `retry` re-runs a failed read; it never writes. */
export type PcCatalogLoad<T> = {
  data: T | undefined;
  status: "loading" | "ready" | "error";
  error?: string;
  retry: () => void;
};

/** A GM catalog write's result. `ok` carries the refreshed detail when the host has it, with `renamed` after a rename. */
export type PcCatalogWriteOutcome =
  | { kind: "ok"; detail?: PcCatalogWriteResult }
  | { kind: "invalid"; issues: WriteIssue[] }
  | { kind: "unavailable" }
  | { kind: "failed"; message: string; conflict?: PcCatalogRevisionConflict };

export function classSpellList(build: PcBuild, entry: PcClass | undefined) {
  if (!entry) return undefined;
  const [listOptionId] = pcCastingListIds({ classes: [entry] });
  return listOptionId === undefined ? undefined : { listOptionId, listOwners: pcSpellListOwners(build, entry) };
}

/** A lookup over the visible spell index (existing spell catalog; no separate spell list). */
export type PcSpellSearch = Pick<PcSpellListQuery, "listOptionId" | "listOwners"> & {
  /** Name text, case-insensitive. Empty lists the first matches. */
  q: string;
  /** Exact spell levels (0 = cantrip). */
  levels?: number[];
  /** Class tags, case-insensitive. */
  classes?: string[];
  /** Source books. */
  sources?: string[];
  /** Damage types, case-insensitive: a spell dealing any of them matches. */
  damageTypes?: string[];
  /** At most this many results (default 25). */
  limit?: number;
};

/** A tool the Compendium has as an item: its name, and the book its item is read from. */
export type PcToolItem = { name: string; source: string };

/**
 * Several options' details at once, as a character takes them: a GM's read without the targets players
 * cannot see (`assignablePcCatalogDetail`), since the character's save refuses those.
 */
export type PcCatalogDetails = {
  options: ReadonlyMap<number, PcCatalogOptionDetail>;
  /** Options without usable data, including hidden and removed options. */
  failed: ReadonlySet<number>;
  /** Failed reads that did not settle as hidden or removed. */
  retryable?: ReadonlySet<number>;
  loading: boolean;
  /** Reads every option again, e.g. after the server refused a line. */
  refresh: () => void;
};

/** One option's read as a host's query reports it. `data: null` is a settled read the server refused (hidden or removed). */
export type PcCatalogDetailRead = {
  data: PcCatalogOptionDetail | null | undefined;
  status: "pending" | "success" | "error";
  isFetching: boolean;
};

/** Sorts reads into options and failed: a refused read is failed, not still loading. Options are as a character takes them. */
export function catalogDetailsFrom(
  ids: readonly number[], reads: readonly PcCatalogDetailRead[], refresh: () => void,
): PcCatalogDetails {
  const options = new Map<number, PcCatalogOptionDetail>();
  const failed = new Set<number>();
  const retryable = new Set<number>();
  reads.forEach((read, index) => {
    if (read.data) options.set(ids[index], assignablePcCatalogDetail(read.data));
    else if (read.status !== "pending") {
      failed.add(ids[index]);
      if (read.status === "error") retryable.add(ids[index]);
    }
  });
  return { options, failed, retryable, loading: reads.some(read => read.isFetching), refresh };
}

/**
 * The GM's lifecycle actions on a stored option: reset to official, duplicate, delete and campaign
 * placement. Every member rejects with the server's message on failure.
 */
export type PcCatalogLifecycle = {
  /** The query key of an option's official read, so the Reset dialog reads it fresh. */
  officialKey: (id: number) => readonly unknown[];
  /** The official version in the write shape; rejects for a homebrew option. */
  official: (id: number) => Promise<PcCatalogOptionAuthoring>;
  reset: (id: number) => Promise<PcCatalogWriteResult>;
  duplicate: (id: number, input: PcCatalogDuplicateInput) => Promise<PcCatalogOptionDetail>;
  /** Rejects with `DependantsError` while live options belong to this one and `cascade` is off, or when `expected` differs from their number. */
  remove: (id: number, cascade: boolean, expected?: number) => Promise<void>;
  /** The records that use the option (a React hook, like the adapter's own reads). */
  useUsage?: (id: number) => PcCatalogLoad<RecordUsage>;
  campaigns: (id: number) => Promise<CompendiumCampaigns>;
  /** `inCampaign` false: the read's campaign no longer has the option. */
  setCampaigns: (id: number, campaignIds: CompendiumCampaigns) => Promise<{ inCampaign: boolean }>;
};

/**
 * Catalog seam for the Features lookup, option authoring and spell pickers (surfaces U9). Step 08
 * implements it over React Query; hosts (10, 11) provide it. Components never import query modules.
 *
 * The `use*` members are React hooks: call them unconditionally, and keep the adapter object stable
 * for the life of the component tree.
 */
export type PcCatalogAdapter = {
  /** The campaign in scope, or null for a GM's global library. */
  campaignId: number | null;
  /** GM: may create, copy, edit and hide/show catalog options. Players: false. */
  canAuthor: boolean;
  /** One page of visible options. `offset`/`limit` follow step 04 (1–100, default 25). */
  /** Assignment reads require a campaign. Hosts with only a library can omit this hook. */
  useEligible?: (request: Omit<PcEligibilityRequest, "campaignId">, options?: { enabled?: boolean }) => PcCatalogLoad<PcEligibilityPage>;
  useSearch: (query: Omit<PcCatalogQuery, "campaignId">, options?: { enabled?: boolean }) => PcCatalogLoad<PcCatalogPage>;
  /** One option's detail, as the viewer reads it (a GM's names hidden targets); `null` reads nothing. */
  useDetail: (id: number | null) => PcCatalogLoad<PcCatalogOptionDetail>;
  /**
   * The details of `ids` as a character takes them (see PcCatalogDetails), read fresh when the caller mounts or asks for an ID first: catalog edits in
   * another browser are not pushed, and an acquire preview must match what the server will apply.
   */
  useDetails: (ids: readonly number[]) => PcCatalogDetails;
  useSpellSearch: (query: PcSpellSearch, options?: { enabled?: boolean }) => PcCatalogLoad<SpellSummary[]>;
  useSpellDetail: (id: number | null) => PcCatalogLoad<Spell>;
  /**
   * The Compendium's tools: mundane tool items the viewer can see, one per name, for a custom or swapped tool
   * proficiency (R8). Absent where the host reads no items; the rules' list of tool names stands in.
   */
  useToolItems?: (options?: { enabled?: boolean }) => PcCatalogLoad<PcToolItem[]>;
  useCauldronPotions?: (enabled: boolean) => PcCatalogLoad<CauldronPotion[]>;
  /** Official player-visible plan items and spells, or an item search for a crafting project. */
  useArtificer?: (sheet: PcSheet, craft?: string) => PcCatalogLoad<ArtificerOptions>;
  /** GM: `POST /pc-options`. New rows start visible. */
  create: (input: PcCatalogCreateInput) => Promise<PcCatalogWriteOutcome>;
  /** GM: replace the whole option from the draft’s authoring copy and revision. */
  update: (id: number, input: PcCatalogReplaceInput) => Promise<PcCatalogWriteOutcome>;
  /** GM: hide or show any row. Hosts refresh every catalog read for the campaign afterwards. */
  setVisibility: (id: number, hidden: boolean) => Promise<PcCatalogWriteOutcome>;
  /** GM, standalone Compendium library: reset, duplicate, delete and campaigns. Absent where the host offers none. */
  lifecycle?: PcCatalogLifecycle;
};

export const PcCatalogAdapterContext = createContext<PcCatalogAdapter | null>(null);

/** The host's catalog adapter, or null where the host offers no lookup. */
export function usePcCatalogAdapter(): PcCatalogAdapter | null {
  return useContext(PcCatalogAdapterContext);
}

export type PcEligibilityDraft = Pick<PcEligibilityRequest, "classes" | "levels" | "picks" | "held" | "choice">;

/**
 * What the character holds from the catalog, as a feature or as a saved answer (a feat's own style is only an answer),
 * less the answer being chosen and what came with it: an answer never marks its own picks "Already taken" (D2), while a
 * pick of another open choice does.
 */
function heldOptions(build: PcBuild, choice: PcEligibilityRequest["choice"], replacing: readonly string[]) {
  const own = new Set<string>(replacing);
  for (let size = -1; size !== own.size;) {
    size = own.size;
    for (const { id, from } of build.features) {
      if (from && ((from.ref === choice?.owner && from.choice === choice.key) || own.has(from.ref.replace(/^feature:/, "")))) own.add(id);
    }
  }
  const features = new Map<string, PcBuild["features"][number]>(build.features.map(feature => [`feature:${feature.id}`, feature]));
  const answered = pcBuildOrigins(build).flatMap(({ ref, origin }) => own.has(ref.replace(/^feature:/, "")) ? []
    : (features.get(ref)?.choices ?? origin.choices ?? []).filter(({ key }) => ref !== choice?.owner || key !== choice.key)
      .flatMap(({ selections }) => selections.map(({ catalogId, label }) => ({ catalogId, name: label }))));
  const added = build.features.filter(({ id }) => !own.has(id)).map(({ source }) => source);
  const held = new Map([...answered, ...added].flatMap(({ catalogId, name }) => catalogId === undefined ? []
    : [[catalogId, { id: catalogId, name: name.slice(0, PC_CATALOG_LIMITS.name).trim() }] as const]));
  return [...held.values()].slice(0, PC_LIMITS.entries);
}

/** The preview has already applied releases and same-save answers. Never send the rest of the sheet. */
export function eligibilityDraft(
  build: PcBuild, choice?: PcEligibilityRequest["choice"],
  /** Features that are the answer being picked for, where no `choice` names it: a level's feat, an outside pick. */
  replacing: readonly string[] = [],
): PcEligibilityDraft {
  const classes = build.classes.map(({ id, level, origin, subclass }) => ({
    id, level, ...(origin.catalogId === undefined ? {} : { catalogId: origin.catalogId }),
    ...(subclass ? { subclassId: subclass.catalogId ?? null } : {}),
  }));
  const levels = build.levels?.map(({ level, classId }) => ({ level, classId }));
  // LevelUpBody advances the class before it records the new level on Confirm.
  const total = classes.reduce((sum, entry) => sum + entry.level, 0);
  if (levels && levels.length + 1 === total) {
    const pending = classes.find(entry => levels.filter(record => record.classId === entry.id).length < entry.level);
    if (pending) levels.push({ level: total, classId: pending.id });
  }
  const features = new Map<PcOriginRef, PcBuild["features"][number]>(build.features.map(feature => [`feature:${feature.id}`, feature]));
  const picks = pcBuildOrigins(build).flatMap(({ ref: owner, origin }) => {
    const optionId = origin.catalogId;
    if (optionId === undefined) return [];
    return (features.get(owner)?.choices ?? origin.choices ?? []).flatMap(({ key, selections }) =>
      selections.flatMap(({ catalogId }) => catalogId === undefined ? [] : [{ owner, optionId, key, targetId: catalogId }]));
  });
  const held = heldOptions(build, choice, replacing);
  return { classes, ...(levels ? { levels } : {}), picks, ...(held.length ? { held } : {}), ...(choice ? { choice } : {}) };
}
