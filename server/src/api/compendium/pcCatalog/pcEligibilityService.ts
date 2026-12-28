import type { PcEligibilityClass, PcEligibilityHeld, PcEligibilityPage, PcEligibilityPick, PcEligibilityRequest } from "shared/DTO/pcCatalog/eligibility.js";
import type { PcCatalogChoice, PcCatalogEdition, PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { isPcOriginKind, parsePcOriginRef } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcSpellcastingLevel } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcTakesSubclass } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { pcTakenCheck } from "shared/domain/encounters/dnd5e/pcRepeats.js";
import { pcProgressionGrantIds } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { repeatsDiscipline } from "shared/domain/encounters/dnd5e/pcMonk/disciplineChanges.js";
import {
  decodePcPrerequisites, evaluatePcPrerequisites, isPcStyleFamily, pcPrerequisiteContext, repeatsPcFreePick,
  type PcFreePick, type PcPickTarget, type PcPrerequisiteClass,
} from "shared/domain/encounters/dnd5e/pcPrerequisites.js";
import type { PoolConnection } from "mysql2/promise";
import { NotFoundError } from "src/api/HttpErrors.js";
import { editionOf } from "src/imports/5etools/convert/pcChoicePools.js";
import { dnd5ePool, withReadSnapshot, type SqlExecutor } from "src/db.js";
import { eligibilityCandidates, readEligibilityLinks, readSubclassLenders } from "./pcCatalogModel.js";
import { findAssignablePcOption, projectPcCatalogIdentity } from "./pcCatalogOptionModel.js";
import type { PcEligibilityLinkRow } from "./types.js";

const unavailable = () => new NotFoundError("PC option not found");

async function pickTargets(connection: PoolConnection, campaignId: number, ids: number[]) {
  const found = new Map<number, PcPickTarget>();
  const query = { limit: PC_CATALOG_LIMITS.pageSize, offset: 0 };
  for await (const row of eligibilityCandidates(connection, campaignId, query, ids)) found.set(row.id, projectPcCatalogIdentity(row));
  return found;
}

/**
 * On save supply the locked executor, surviving answers (including earlier accepted picks)
 * and a candidate from the server-resolved definition. Never use the preview request on save.
 * Only free optional-feature and feat answers can repeat across progression slots.
 */
export async function pcFreePickCheck(connection: PoolConnection, campaignId: number, accepted: readonly PcEligibilityPick[], held: readonly PcEligibilityHeld[] = []) {
  const owners = await readEligibilityLinks(connection, campaignId, [...new Set(accepted.map(pick => pick.optionId))]);
  const targets = await pickTargets(connection, campaignId, [...new Set([...accepted.map(pick => pick.targetId), ...held.map(row => row.id)])]);
  const picks: PcFreePick[] = [];
  for (const { owner, optionId, key, targetId } of accepted) {
    const choice = owners.get(optionId)?.choices.find(entry => entry.key === key);
    if (choice?.kind === "optionalFeature" || choice?.kind === "feat") picks.push({ owner, choice, targetId, target: targets.get(targetId) });
  }
  const features = held.flatMap(({ id }) => {
    const target = targets.get(id);
    return target?.families?.some(isPcStyleFamily) ? [{ ...target, id }] : [];
  });
  return (candidate: PcFreePick, option?: PcCatalogOptionDetail) =>
    repeatsDiscipline(option, candidate, picks) ?? repeatsPcFreePick(candidate, picks, features);
}

// Import keys keep the original class name, subclass short name and printing across GM edits.
// Only the two separators escaped by the converter need decoding.
function identity(row: PcEligibilityLinkRow | undefined, kind: "class" | "subclass") {
  if (row?.kind !== kind || !row.import_key?.startsWith(`${kind}:`)) return null;
  const parts = row.import_key.slice(kind.length + 1).split("|")
    .map(value => value.replaceAll("%7C", "|").replaceAll("%25", "%"));
  if (parts.length !== (kind === "class" ? 2 : 4) || parts.some(value => !value)) return null;
  const source = parts[parts.length - 1];
  return kind === "class" ? { name: parts[0], source }
    : { name: row.official_name || parts[0], shortName: parts[0], source };
}

async function linkedClasses(executor: SqlExecutor, { campaignId, classes }: PcEligibilityRequest): Promise<PcPrerequisiteClass[]> {
  const ids = classes.flatMap(entry => [entry.catalogId, entry.subclassId]).filter(id => id != null);
  const links = await readEligibilityLinks(executor, campaignId, [...new Set(ids)]);
  return classes.map(({ id, level, catalogId, subclassId }) => {
    const parent = catalogId === undefined ? undefined : links.get(catalogId);
    const child = subclassId == null ? undefined : links.get(subclassId);
    const base = identity(parent, "class");
    const subclass = subclassId === undefined ? undefined
      : child && parent && child.parent_id !== null && pcTakesSubclass(parent.id, parent.lender_ids ?? [], child.parent_id) ? identity(child, "subclass") : null;
    const spellcastingLevel = base ? pcSpellcastingLevel(parent?.spellcasting)
      ?? (subclass === null ? undefined : pcSpellcastingLevel(child?.spellcasting)) : undefined;
    return { id, level, identity: base, subclass, spellcastingLevel };
  });
}

function fits(choice: PcCatalogChoice, row: PcCatalogOptionIdentity) {
  if ("options" in choice) return choice.options.some(option => option.id === row.id);
  if (choice.kind !== "feat" && choice.kind !== "optionalFeature") return false;
  const { families, sources } = choice.filter;
  return row.kind === choice.kind && (!families.length || row.families?.some(family => families.includes(family)))
    && (!sources?.length || sources.includes(row.source));
}

async function classOwner(executor: SqlExecutor, classes: PcEligibilityClass[], owner: string) {
  const { kind, id } = parsePcOriginRef(owner);
  const entry = classes.find(entry => entry.id === id);
  const optionId = kind === "class" ? entry?.catalogId : kind === "subclass" ? entry?.subclassId : undefined;
  if (!entry || !optionId) throw unavailable();
  const { catalogId } = entry;
  const lenders = kind === "subclass" && catalogId !== undefined
    ? await readSubclassLenders(executor, catalogId) : [];
  const matches = (option: PcCatalogOptionDetail) => option.id === optionId && option.kind === kind
    && (kind !== "subclass" || !option.parent || catalogId === undefined || pcTakesSubclass(catalogId, lenders, option.parent.id));
  return { classId: entry.id, optionId, matches };
}

/**
 * Eldritch Adept (TCE p79): "If the invocation has a prerequisite of any kind, you can choose that invocation only
 * if you're a warlock who meets the prerequisite." A Warlock keeps the ordinary level check; an unresolved class
 * could be one. No other printed feat that hands out a class option says so.
 */
function warlockOnly(option: PcCatalogOptionDetail, classes: readonly PcPrerequisiteClass[]) {
  return option.kind === "feat" && option.name === "Eldritch Adept" && option.source === "TCE"
    && classes.every(({ identity }) => identity && identity.name.toLowerCase() !== "warlock");
}

async function resolveChoice(executor: SqlExecutor, { campaignId, classes, choice }: PcEligibilityRequest) {
  if (!choice) return;
  const { owner, optionId, key, from } = choice;
  const option = await findAssignablePcOption({ campaignId, optionId }, executor);
  const definition = option?.choices.find(entry => entry.key === key);
  if (!option || !definition || !("options" in definition || definition.kind === "feat" || definition.kind === "optionalFeature")
    || parsePcOriginRef(owner).kind !== (isPcOriginKind(option.kind) ? option.kind : "feature")) throw unavailable();

  const grants = pcProgressionGrantIds(option, definition);
  const bound = { owner, option, definition, grants };
  if (option.kind === "class" || option.kind === "subclass") {
    const link = await classOwner(executor, classes, owner);
    if (from || !link.matches(option)) throw unavailable();
    return { ...bound, award: definition.level ? { classId: link.classId, level: definition.level } : undefined };
  }
  if (from) {
    const link = await classOwner(executor, classes, from.owner);
    const parent = await findAssignablePcOption({ campaignId, optionId: link.optionId }, executor);
    if (!parent || !link.matches(parent)) throw unavailable();
    const level = nestedLevel(parent, option, from.key);
    return { ...bound, award: level ? { classId: link.classId, level } : undefined };
  }
  return { ...bound, award: undefined };
}

function nestedLevel(parent: PcCatalogOptionDetail, option: PcCatalogOptionDetail, key?: string) {
  if (key) {
    const choice = parent.choices.find(entry => entry.key === key);
    if (!choice || !fits(choice, option)) throw unavailable();
    return choice.level;
  }
  const grant = parent.references.find(ref => ref.option.id === option.id
    && (ref.relation === "progression" || ref.relation === "feature" || ref.relation === "grant"));
  if (!grant) throw unavailable();
  return grant.level;
}

// The catalog stores an edition only for the core books; the importer's book list says it for the rest (TCE, XGE).
const printedEdition = ({ edition, source }: { edition?: PcCatalogEdition; source: string }) => editionOf({ edition }, source);

/**
 * Whether a family choice leaves a row out because the award's own edition has an option of that name and family
 * that the campaign can see. A printing is an imported option or a changed one: homebrew is neither hidden nor
 * hides another. An award without a readable edition leaves nothing out.
 */
async function otherPrintings(
  connection: PoolConnection, campaignId: number, bound: Awaited<ReturnType<typeof resolveChoice>>,
) {
  const definition = bound?.definition;
  const edition = bound && printedEdition(bound.option);
  if (!edition || !definition || "options" in definition) return undefined;
  const own = new Map<string, string[]>();
  const query = { kind: definition.kind, limit: PC_CATALOG_LIMITS.pageSize, offset: 0 };
  for await (const row of eligibilityCandidates(connection, campaignId, query)) {
    const printing = projectPcCatalogIdentity(row);
    if (printing.origin === "homebrew" || printedEdition(printing) !== edition || !fits(definition, printing)) continue;
    const key = printing.name.toLowerCase();
    own.set(key, [...own.get(key) ?? [], ...printing.families ?? []]);
  }
  return (row: PcCatalogOptionIdentity) => row.origin !== "homebrew" && printedEdition(row) !== edition
    && !!row.families?.some(family => own.get(row.name.toLowerCase())?.includes(family));
}

/** What the character holds, read through the campaign's visibility: a hidden one keeps only the sheet's name. */
async function takenCheck(executor: SqlExecutor, { campaignId, held = [] }: PcEligibilityRequest) {
  const links = await readEligibilityLinks(executor, campaignId, [...new Set(held.map(({ id }) => id))]);
  return pcTakenCheck(held.map(({ id, name }) => {
    const link = links.get(id);
    return link ? { id, name: link.name, kind: link.kind, origin: link.origin } : { id, name };
  }));
}

export async function eligibleOptions(request: PcEligibilityRequest): Promise<PcEligibilityPage> {
  return withReadSnapshot(dnd5ePool, async connection => {
    const { campaignId, levels, picks = [], families, sources, excludeIds, includeUnmet,
      limit = PC_CATALOG_LIMITS.defaultPageSize, offset = 0 } = request;
    const bound = await resolveChoice(connection, request);
    const classes = await linkedClasses(connection, request);
    const context = pcPrerequisiteContext(classes, levels, bound?.award);
    if (!context) throw unavailable();
    const repeats = await pcFreePickCheck(connection, campaignId, picks, request.held);
    const exclude = new Set(excludeIds);
    let ids = request.ids;
    const definition = bound?.definition;
    if (definition && "options" in definition) {
      const selected = ids && new Set(ids);
      ids = definition.options.map(option => option.id).filter(id => !selected || selected.has(id));
    }
    const query = { ...request, limit, offset };
    if (definition?.kind === "feat" || definition?.kind === "optionalFeature") query.kind ??= definition.kind;
    // A read by ID (a held pick, a followed link) keeps whichever printing it names.
    const otherPrinting = request.ids ? undefined : await otherPrintings(connection, campaignId, bound);
    const barred = !!bound && warlockOnly(bound.option, classes);
    const taken = await takenCheck(connection, request);
    // This answer's own picks are sent when its held rows are read: a saved repeat keeps its book and can be changed.
    const answered = new Set(picks.filter(pick => pick.owner === bound?.owner && pick.key === request.choice?.key).map(pick => pick.targetId));
    // Each take of a repeatable option picks a different feat (Lessons of the First Ones, XPHB), a repeatable one too.
    const otherTakes = new Set(bound?.option.metadata.repeatable && definition?.kind === "feat"
      ? picks.filter(pick => pick.optionId === bound.option.id && pick.owner !== bound.owner).map(pick => pick.targetId) : []);

    const page: PcEligibilityPage = { rows: [], total: 0, limit, offset, unmetIds: [], unmetHidden: false };
    for await (const row of eligibilityCandidates(connection, campaignId, query, ids)) {
      const summary = projectPcCatalogIdentity(row);
      if (exclude.has(row.id) || bound?.grants.has(row.id)
        || (families?.length && !summary.families?.some(family => families.includes(family)))
        || (sources?.length && !sources.includes(row.source))
        || (bound && (!fits(bound.definition, summary)
          || (!answered.has(row.id) && repeats({ owner: bound.owner, choice: bound.definition, targetId: row.id, target: summary }, bound.option))))
        || otherPrinting?.(summary)) continue;

      const rules = decodePcPrerequisites(row.rules, new Set(row.positions));
      const unmet = (barred && Array.isArray(row.rules) && row.rules.length > 0)
        || evaluatePcPrerequisites(rules, context) === "unmet";
      if (unmet && !includeUnmet) {
        page.unmetHidden = true;
        continue;
      }
      page.total++;
      if (page.total <= offset || page.rows.length >= limit) continue;
      page.rows.push({ ...summary, parent: row.parent ? projectPcCatalogIdentity(row.parent) : undefined });
      if (unmet) page.unmetIds.push(row.id);
      if (row.repeatable) (page.repeatableIds ??= []).push(row.id);
      if (otherTakes.has(row.id) || taken(summary, row.repeatable ?? false)) (page.takenIds ??= []).push(row.id);
    }
    return page;
  });
}
