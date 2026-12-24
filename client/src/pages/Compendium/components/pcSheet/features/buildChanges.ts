import { useState } from "react";
import type { PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcBuild, PcBuildSave, PcFeature, PcFeatureId, PcManualPoolId, PcOrigin, PcPoolDefinition, PcSheet, PcTiming } from "shared/DTO/pcSheets/types.js";
import { pcCatalogParagraphs, pcPickedFrom } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcWithFeatHeirs } from "shared/domain/encounters/dnd5e/pcAcquire/sharedFeats.js";
import { withoutFeature } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { relinkFeaturePreferences } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { PC_LIMITS, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { usePcSheetAdapter, type PcCommandOutcome } from "../adapter.js";
import { useCommand, type CommandState, type SubmitOptions } from "../useCommand.js";

/** A new character-local ID. Never in the reserved `legacy:` or generated pool namespaces. */
export function newLocalId(prefix: "attack" | "class" | "feature" | "pool" | "source" | "spell"): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}

/** Structural equality of JSON values, ignoring key order and undefined members (as step 05 compares). */
export function sameJson(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([key, entry]) => [key, canonical(entry)]))
      : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

export const CATALOG_KIND_LABELS: Record<PcCatalogKind, string> = {
  class: "Class",
  subclass: "Subclass",
  classFeature: "Class feature",
  subclassFeature: "Subclass feature",
  species: "Species",
  lineage: "Lineage",
  background: "Background",
  feat: "Feat",
  optionalFeature: "Optional feature",
};

export const TIMING_OPTIONS: readonly { value: PcTiming; label: string }[] = [
  { value: "action", label: "Action" },
  { value: "bonus action", label: "Bonus Action" },
  { value: "reaction", label: "Reaction" },
  { value: "other", label: "Other" },
];

export const OPTIONAL_TIMING_OPTIONS: readonly { value: PcTiming | ""; label: string }[] = [
  { value: "", label: "None" },
  ...TIMING_OPTIONS,
];

/** Readable paragraphs of a catalog option, the same as the server writes. */
export const catalogParagraphs = pcCatalogParagraphs;

/** The origin a catalog feature records: the server re-resolves it from `catalogId` on save. */
export function catalogOrigin(detail: PcCatalogOptionDetail): PcOrigin {
  return { name: detail.name, book: detail.source, ...(detail.page !== undefined ? { page: detail.page } : {}), catalogId: detail.id };
}

/**
 * Whether a feature came from the catalog but the viewer can no longer see its live entry: the server
 * keeps the book/page and drops `catalogId` when the link is out of scope (step 05).
 */
export const isRedactedCatalogFeature = (feature: PcFeature) => feature.source.book !== undefined && feature.source.catalogId === undefined;

/** Uses configured for a new or edited feature (ResourceConfigFields). */
export type ResourceConfig = {
  capacity: number;
  recovery: "short" | "long" | "dawn" | "manual";
  /** The pool's maximum follows its scaling rule; `capacity` is not used. */
  scaled?: true;
};

export const recoveryRules = (config: ResourceConfig): PcPoolDefinition["recovery"] =>
  config.recovery === "short" || config.recovery === "long"
    ? [{ on: config.recovery, kind: "all" }]
    : [{ on: config.recovery, kind: "manual" }];

export function poolFromConfig(id: PcManualPoolId, label: string, source: PcOrigin, config: ResourceConfig): PcPoolDefinition {
  return { id, label, capacity: config.capacity, source, recovery: recoveryRules(config) };
}

/** The config a pool's form starts from. Fixed/choice recoveries read as their rest kind. */
export function configFromPool(pool: PcPoolDefinition): ResourceConfig {
  const rule = pool.recovery.find(entry => entry.on !== "initiative");
  return { capacity: pool.capacity, recovery: rule?.on ?? "manual", ...(pool.scaling ? { scaled: true as const } : {}) };
}

/**
 * An existing pool after Configure uses. Only the fields the user changed from `opening` (the form's
 * starting values) are written onto `pool`, the latest copy: a capacity-only edit keeps recovery rules
 * (partial or several rules included) that changed elsewhere since the form opened, and the label,
 * source and other fields are kept.
 */
export function reconfigurePool(pool: PcPoolDefinition, config: ResourceConfig, opening: ResourceConfig = configFromPool(pool)): PcPoolDefinition {
  const next: PcPoolDefinition = { ...pool };
  if (opening.scaled && !config.scaled) {
    // Made manual: the number the player set replaces the scaling rule.
    delete next.scaling;
    next.capacity = config.capacity;
  } else if (!config.scaled && config.capacity !== opening.capacity) next.capacity = config.capacity;
  if (config.recovery !== opening.recovery) next.recovery = recoveryRules(config);
  return next;
}

/** The character's current level (the class levels summed), or undefined before any class is set. */
export function currentCharacterLevel(build: PcBuild): number | undefined {
  const total = build.classes.reduce((sum, entry) => sum + entry.level, 0);
  return total >= 1 ? Math.min(total, PC_LIMITS.level) : undefined;
}

/**
 * Adds a feature, and its new pool when it tracks uses. A feature without `acquiredAtLevel` is stamped
 * with the current character level, so it lands on the timeline where it was taken. An explicit
 * level (an origin or starter feat at 1) is kept, and nothing is stamped before a class exists.
 */
export function addFeature(build: PcBuild, added: PcFeature, resource?: ResourceConfig): PcBuild {
  const level = added.acquiredAtLevel ?? currentCharacterLevel(build);
  const feature = level === undefined ? added : { ...added, acquiredAtLevel: level };
  if (!resource) return { ...build, features: [...build.features, feature] };
  const poolId = newLocalId("pool") as PcManualPoolId;
  return {
    ...build,
    features: [...build.features, { ...feature, poolIds: [...(feature.poolIds ?? []), poolId] }],
    pools: [...build.pools, poolFromConfig(poolId, feature.name, feature.source, resource)],
  };
}

export function replaceFeature(build: PcBuild, id: PcFeatureId, update: (feature: PcFeature) => PcFeature): PcBuild {
  return { ...build, features: build.features.map(feature => (feature.id === id ? update(feature) : feature)) };
}

/**
 * Removes a feature with what only it owns: the spell sources it grants (and attacks that cast them),
 * manual pools nothing else refers to, and the features held for its picks. An attack linked to it stays, as an attack of its own.
 * With `options` (`pcHeirOptionIds`), a feat held for its picks that another owner gives too stays as that one's, and one that an
 * owner hidden from the player may give stays for the save to settle (`states`, `PcSheet.catalogStates`).
 */
export function removeFeature(build: PcBuild, id: PcFeatureId, options?: ReadonlyMap<number, PcCatalogOptionDetail>, states?: PcSheet["catalogStates"]): PcBuild {
  const next = withoutFeature(build, id, options, states);
  return next === build ? build : relinkFeaturePreferences(next, new Set([id, ...pcPickedFrom(build, id).gone.map(feature => feature.id)]
    .filter(gone => !next.features.some(feature => feature.id === gone))));
}

/** Removes a feature whose owner gave it up, unless another owner gives it too: then it is that one's. */
export function releaseFeature(build: PcBuild, id: PcFeatureId, options: ReadonlyMap<number, PcCatalogOptionDetail>, states?: PcSheet["catalogStates"]): PcBuild {
  const shared = pcWithFeatHeirs(build, build.features.filter(feature => feature.id === id), options, { states });
  return shared.going.length ? removeFeature(shared.build, id, options, states) : shared.build;
}

const toWriteIssues = (issues: { field: string; message: string }[]): WriteIssue[] =>
  issues.map(issue => ({ path: issue.field, message: issue.message }));

export type BuildSave = {
  command: CommandState;
  /** Issues found before sending (step 01's validators); nothing was sent. */
  localIssues: WriteIssue[];
  /**
   * Validates the edited build with step 01's validators and, when valid, sends one revisioned
   * build save, with the acquire plan lines the user confirmed. Returns undefined when nothing was sent.
   */
  save: (edit: (build: PcBuild) => PcBuild, options?: SubmitOptions, acquire?: PcAcquireRequest[], confirm?: (change: PcBuildSave) => PcBuildSave) => Promise<PcCommandOutcome | undefined>;
  clear: () => void;
};

/** One build change at a time, through the sheet's shared command gate. */
export function useBuildSave(): BuildSave {
  const adapter = usePcSheetAdapter();
  const command = useCommand();
  const [localIssues, setLocalIssues] = useState<WriteIssue[]>([]);

  const save: BuildSave["save"] = async (edit, options, acquire, confirm) => {
    const { sheet } = adapter;
    const build = edit(sheet.build);
    const change = { expectedRevision: sheet.revisions.build, build, ...(acquire?.length ? { acquire } : {}) };
    const decoded = validatePcBuildSave(change);
    const issues = decoded.ok ? toWriteIssues(validatePcBuild(build)) : decoded.issues;
    setLocalIssues(issues);
    if (issues.length > 0) return undefined;
    return command.submit(() => adapter.saveBuild(confirm ? confirm(change) : change), options);
  };

  return {
    command,
    localIssues,
    save,
    clear: () => {
      setLocalIssues([]);
      command.dismiss();
    },
  };
}

/** Whether a rejected save named a catalog or spell link (hidden or removed since the preview). */
export const namesUnavailableLink = (issues: WriteIssue[]) => issues.some(issue => /\.(catalogId|spellId)$/.test(issue.path));
