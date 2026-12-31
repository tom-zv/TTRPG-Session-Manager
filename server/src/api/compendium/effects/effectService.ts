import { isDeepStrictEqual } from "node:util";
import type { PoolConnection } from "mysql2/promise";
import {
  isProtectedEffectField, localEffectCandidate, sourceProjection, toEffectRow,
  type EffectChoice, type EffectEditInput, type EffectOffer, type EffectShareInput, type EffectSourceKind, type EffectSuggestion,
} from "shared/DTO/effects/library.js";
import type { EffectPreset, EffectSource } from "shared/DTO/effects/types.js";
import { validateCampaignsInput, type CompendiumCampaignsInput, type CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";
import { effectContext, spellContext } from "shared/domain/dnd5e/effects/suggestions.js";
import { resolveEffectSnapshot, validateEffectPreset } from "shared/domain/dnd5e/effects/spec.js";
import { ConflictError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { canRead } from "src/api/pcSheets/pcSheetAccess.js";
import { dnd5ePool, withReadSnapshot, withTransaction } from "src/db.js";
import entityModel from "../entities/dnd5e/dnd5eEntityModel.js";
import { checkCampaigns } from "../compendiumScope.js";
import { fetchSpellEffects } from "../spells/spellModel.js";
import * as model from "./effectModel.js";
import { matches, matchSources, readSuggestionActor } from "./effectSuggestions.js";
import { effectProvenance, projectPreset, toLibraryEffect, toSpellOffer } from "./effectTransformer.js";

/** Construct from the authenticated user. Unresolved sources stay private until
 * the caller supplies an access check against the current installation. */
export interface EffectAccess extends model.EffectViewer {
  canReadSource?: (db: PoolConnection, viewer: model.EffectViewer, source: EffectSource, binding?: model.SourceBinding) => Promise<boolean>;
  /** The same answers as canReadSource for many links at once, in the links' order. Optional: without it each link is asked alone. */
  readableSources?: (db: PoolConnection, viewer: model.EffectViewer, links: SourceLink[]) => Promise<boolean[]>;
}

export interface SourceLink {
  source: EffectSource;
  binding?: model.SourceBinding;
}

const missing = () => new NotFoundError("Effect not found.");

async function checkAccess(db: PoolConnection, viewer: EffectAccess, lock: boolean) {
  if (viewer.campaignId !== null && !await model.hasCampaignAccess(db, viewer, lock)) throw missing();
}

/** Each preset as the viewer may see it. A link with more than one binding is never readable. */
async function visiblePresets(db: PoolConnection, viewer: EffectAccess,
  entries: { preset: EffectPreset; bindings?: model.SourceBinding[] }[]) {
  const links: SourceLink[] = [];
  const owners: number[] = [];
  entries.forEach(({ preset, bindings = [] }, index) => {
    for (const source of preset.sources ?? []) {
      const found = bindings.filter(binding => matches(source, binding));
      if (found.length > 1) continue;
      links.push({ source, binding: found[0] });
      owners.push(index);
    }
  });
  const answers = links.length === 0 ? []
    : viewer.readableSources ? await viewer.readableSources(db, viewer, links)
    : await Promise.all(links.map(({ source, binding }) => viewer.canReadSource?.(db, viewer, source, binding) ?? false));
  const visible = entries.map((): EffectSource[] => []);
  links.forEach((link, index) => { if (answers[index]) visible[owners[index]].push(link.source); });
  return entries.map(({ preset }, index) => projectPreset(preset, visible[index]));
}

async function visiblePreset(db: PoolConnection, viewer: EffectAccess, preset: EffectPreset, bindings: model.SourceBinding[] = []) {
  return (await visiblePresets(db, viewer, [{ preset, bindings }]))[0];
}

async function presentAll(db: PoolConnection, viewer: EffectAccess, rows: model.EffectRow[]) {
  const shown = await visiblePresets(db, viewer, rows.map(row => ({ preset: row.preset, bindings: row.metadata.sourceBindings })));
  // Named only to a viewer who can read the original: its name can tell what a renamed copy hides.
  const originals = new Map((await model.fetchEffects(db, viewer, [...new Set(rows.flatMap(row => row.derived_from_id ?? []))]))
    .map(row => [row.id, { id: row.id, name: row.preset.name }]));
  return rows.map((row, index) => toLibraryEffect(row, viewer, shown[index],
    row.derived_from_id === null ? undefined : originals.get(row.derived_from_id)));
}

async function present(db: PoolConnection, viewer: EffectAccess, row: model.EffectRow) {
  return (await presentAll(db, viewer, [row]))[0];
}

async function requireEffect(db: PoolConnection, viewer: EffectAccess, id: number) {
  const [row] = await model.fetchEffects(db, viewer, id);
  if (!row) throw missing();
  return row;
}

/** A player's homebrew that no GM shared: a GM can read it, but it is not offered beside the table's own effects. */
const isPlayersOwn = (row: model.EffectRow) => row.owner_id !== null && !row.owner_is_gm && !model.isShared(row);

/** What the viewer's spells leave. A player reads no Compendium before they select a campaign. */
async function spellOffers(db: PoolConnection, viewer: EffectAccess, ids?: readonly number[]) {
  if (viewer.campaignId === null && !viewer.isGm) return [];
  return (await fetchSpellEffects(db, viewer, ids)).flatMap(row => toSpellOffer(row) ?? []);
}

/** Everything the encounter screens offer: the library, then the spells. A GM finds the players' unshared homebrew in the Compendium. */
export function listEffects(viewer: EffectAccess): Promise<EffectOffer[]> {
  return withReadSnapshot(dnd5ePool, async db => {
    await checkAccess(db, viewer, false);
    const rows = await model.fetchEffects(db, viewer);
    return [...await presentAll(db, viewer, viewer.isGm ? rows.filter(row => !isPlayersOwn(row)) : rows), ...await spellOffers(db, viewer)];
  });
}

/** Everything the viewer may read. A row shows nothing of the sources, so their access is not looked up. */
export function listEffectRows(viewer: EffectAccess) {
  return withReadSnapshot(dnd5ePool, async db => {
    await checkAccess(db, viewer, false);
    const rows = await model.fetchEffects(db, viewer);
    return rows.map(row => toEffectRow({ id: row.id, ...effectProvenance(row), preset: row.preset }));
  });
}

/** The effects the viewer may see that link this record. */
export function listLinkedEffects(viewer: EffectAccess, kind: EffectSourceKind, sourceId: number) {
  return withReadSnapshot(dnd5ePool, async db => {
    await checkAccess(db, viewer, false);
    const candidate = localEffectCandidate(kind, sourceId);
    const isSource = (link: { kind: EffectSourceKind; id: number } | null) => link?.kind === kind && link.id === sourceId;
    // As for suggestions, a possible link only earns the scoped read. The projected links decide.
    const rows = (await model.fetchEffects(db, viewer)).filter(row => row.metadata.sourceBindings?.some(isSource)
      || row.preset.sources?.some(source => source.candidateId === candidate));
    return (await presentAll(db, viewer, rows)).filter(effect => effect.sourceLinks?.some(isSource));
  });
}

/**
 * The effects of one character or creature: those of the spells it can cast, those a record it holds is
 * linked to, and those a GM gave it.
 *
 * Homebrew joins only where it belongs. Several makers can copy the same item's effect, and a GM reads
 * them all, so a character gets the copies of whoever runs it and the shared ones, and a creature gets
 * the GMs' and the shared ones. A matching copy stands in for the effect it was made from.
 */
export function suggestEffects(viewer: EffectAccess, entityId: number) {
  return withReadSnapshot(dnd5ePool, async db => {
    const { campaignId, userId, isGm } = viewer;
    if (campaignId === null) throw new ValidationError("Select a campaign.");
    await checkAccess(db, viewer, false);
    const actor = await readSuggestionActor(db, { campaignId, userId, isGm }, entityId);
    if (!actor) return [];
    const choices = actor.isCreature && !isGm ? undefined : await model.readActorChoices(db, { userId, campaignId, entityId });
    const controllers = actor.isCreature ? undefined : await model.readControllers(db, entityId);
    const belongs = (row: model.EffectRow) => row.owner_id === null || model.isShared(row)
      || (controllers ? controllers.has(row.owner_id) : !!row.owner_is_gm || row.owner_id === userId);
    const candidates: { row: model.EffectRow; choice: EffectChoice | undefined; given: boolean; manual: boolean }[] = [];
    for (const row of await model.fetchEffects(db, viewer)) {
      const choice = choices?.get(row.id);
      if (choice?.hidden) continue;
      const given = !!row.character_ids?.includes(entityId);
      const manual = given || !!(choice?.added || choice?.pinned);
      if (!manual && !belongs(row)) continue;
      const bindings = row.metadata.sourceBindings;
      // Avoid projecting thousands of unrelated presets. A possible link only
      // earns a scoped read. It cannot authorize a match or contribute a DC.
      if (!manual && !row.preset.sources?.some(source => actor.grants.has(source.candidateId))
        && !bindings?.some(binding => actor.grants.has(localEffectCandidate(binding.kind, binding.id)))) continue;
      candidates.push({ row, choice, given, manual });
    }
    const effects = await presentAll(db, viewer, candidates.map(candidate => candidate.row));
    const suggestions: EffectSuggestion[] = [];
    const replaced = new Set<number>();
    const kept = new Set<number>();
    candidates.forEach(({ row, choice, given, manual }, index) => {
      const effect = effects[index];
      const matched = matchSources(actor, effect.preset.sources, row.metadata.sourceBindings);
      if (!manual && !matched.length) return;
      if (manual) kept.add(row.id);
      if (matched.length && row.derived_from_id !== null) replaced.add(row.derived_from_id);
      const result = resolveEffectSnapshot(effect.preset, {
        variantKey: choice?.variantKey, overrides: choice?.overrides, context: effectContext(actor, matched),
      });
      suggestions.push({ effect, matchedSources: matched.map(match => match.source), ...(given && { given }), choice,
        snapshot: result.ok ? result.value : null });
    });
    const spells = (await spellOffers(db, viewer, [...actor.spells.keys()])).map((effect): EffectSuggestion => {
      const result = resolveEffectSnapshot(effect.preset, { context: spellContext(actor, effect.id) });
      return { effect, matchedSources: [], snapshot: result.ok ? result.value : null };
    });
    return [...suggestions.filter(({ effect }) => !replaced.has(effect.id) || kept.has(effect.id))
      .sort((a, b) => Number(!!b.choice?.pinned) - Number(!!a.choice?.pinned)), ...spells];
  });
}

export function getEffect(viewer: EffectAccess, id: number) {
  return withReadSnapshot(dnd5ePool, async db => {
    await checkAccess(db, viewer, false);
    return present(db, viewer, await requireEffect(db, viewer, id));
  });
}

function validated(input: unknown) {
  const result = validateEffectPreset(input);
  if (!result.ok) throw new ValidationError("Invalid effect preset.", result.issues);
  return result.value;
}

async function checkSources(db: PoolConnection, viewer: EffectAccess, preset: EffectPreset, bindings?: model.SourceBinding[]) {
  const shown = await visiblePreset(db, viewer, preset, bindings);
  if (shown.sources?.length !== preset.sources?.length) throw new ValidationError("Unavailable effect source.");
}

export function createHomebrewEffect(viewer: EffectAccess, input: unknown) {
  const preset = validated(input);
  return withTransaction(dnd5ePool, async db => {
    await checkAccess(db, viewer, true);
    await checkSources(db, viewer, preset);
    const id = await model.insertHomebrew(db, viewer.userId, preset);
    return present(db, viewer, await requireEffect(db, viewer, id));
  });
}

type EffectChange =
  | ({ kind: "edit" } & Omit<EffectEditInput, "revision">)
  | { kind: "share" } & Omit<EffectShareInput, "revision">
  | { kind: "visibility"; change: CompendiumVisibilityInput }
  | { kind: "reset" };

async function edit(db: PoolConnection, viewer: EffectAccess, row: model.EffectRow,
  { patch, sourceProjection: opened }: Extract<EffectChange, { kind: "edit" }>) {
  const shown = await visiblePreset(db, viewer, row.preset, row.metadata.sourceBindings);
  if (opened !== undefined && Object.keys(patch).some(isProtectedEffectField) && opened !== sourceProjection(shown)) {
    throw new ConflictError("Effect sources changed.", { revision: row.revision });
  }
  const redacted = shown.sources?.length !== row.preset.sources?.length;
  let next = { ...row.preset };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (redacted && isProtectedEffectField(key)) {
      if (isDeepStrictEqual(value, shown[key as keyof EffectPreset])) continue;
      throw new ValidationError("Cannot replace protected effect fields.");
    }
    if (value === null) delete next[key as keyof EffectPreset];
    else next = { ...next, [key]: value };
  }
  const preset = validated(next);
  if (patch.sources !== undefined && !redacted) await checkSources(db, viewer, preset, row.metadata.sourceBindings);
  if (!isDeepStrictEqual(preset, row.preset)) await model.savePreset(db, row.id, preset, true);
}

async function lockVisible(db: PoolConnection, viewer: EffectAccess, id: number) {
  await checkAccess(db, viewer, true);
  await model.lockEffect(db, id);
  return requireEffect(db, viewer, id);
}

function checkRevision(row: model.EffectRow, revision: number) {
  if (row.revision !== revision) throw new ConflictError("Effect changed.", { revision: row.revision });
}

async function lockForEdit(db: PoolConnection, viewer: EffectAccess, id: number, revision: number) {
  const row = await lockVisible(db, viewer, id);
  if (!viewer.isGm && row.owner_id !== viewer.userId) throw missing();
  checkRevision(row, revision);
  return row;
}

export function duplicateEffect(viewer: EffectAccess, id: number, revision: number, name?: string) {
  return withTransaction(dnd5ePool, async db => {
    const row = await lockVisible(db, viewer, id);
    checkRevision(row, revision);
    // A copy gets only the viewer's projection, never the original's hidden links or baseline.
    const shown = await visiblePreset(db, viewer, row.preset, row.metadata.sourceBindings);
    const preset = name === undefined ? shown : validated({ ...shown, name });
    const sourceBindings = (row.metadata.sourceBindings ?? []).filter(binding =>
      preset.sources?.some(source => matches(source, binding)));
    const copy = await model.insertHomebrew(db, viewer.userId, preset, { id, sourceBindings });
    return present(db, viewer, await requireEffect(db, viewer, copy));
  }, "READ COMMITTED");
}

export function deleteEffect(viewer: EffectAccess, id: number, revision: number) {
  return withTransaction(dnd5ePool, async db => {
    await lockForEdit(db, viewer, id, revision);
    await model.softDeleteEffect(db, id);
  }, "READ COMMITTED");
}

export function setEffectCampaigns(viewer: EffectAccess, id: number, revision: number, input: CompendiumCampaignsInput) {
  return withTransaction(dnd5ePool, async db => {
    const row = await lockForEdit(db, viewer, id, revision);
    if (row.owner_id !== null) throw missing();
    const result = validateCampaignsInput(input);
    if (!result.ok) throw new ValidationError(result.error);
    const { campaignIds } = result.value;
    if (campaignIds) await checkCampaigns(db, campaignIds);
    await model.replaceCampaigns(db, row, campaignIds);
    const [updated] = await model.fetchEffects(db, viewer, id);
    return updated ? present(db, viewer, updated) : null;
  }, "READ COMMITTED");
}

export function changeEffect(viewer: EffectAccess, id: number, revision: number, change: EffectChange) {
  return withTransaction(dnd5ePool, async db => {
    const row = await lockForEdit(db, viewer, id, revision);
    const homebrew = row.owner_id !== null;

    switch (change.kind) {
      case "edit":
        await edit(db, viewer, row, change);
        break;
      case "share": {
        if (!viewer.isGm) throw missing();
        if (viewer.campaignId === null) throw new ValidationError("Select a campaign.");
        if (homebrew !== (change.campaign !== undefined)) throw new ValidationError("Only homebrew is shared with a campaign.");
        const party = await model.readPartyCharacters(db, viewer.campaignId);
        if (change.characterIds.some(entityId => !party.includes(entityId))) {
          throw new ValidationError("Choose characters in this campaign's party.");
        }
        if (homebrew) await model.setCampaignFlag(db, id, viewer.campaignId, change.campaign ? false : null);
        await model.replaceCharacters(db, id, party, change.characterIds);
        await model.advanceRevision(db, id);
        break;
      }
      case "visibility": {
        if (homebrew) throw missing();
        const { scope, hidden } = change.change;
        if (row.availability === "listed" && (scope === "library" || hidden === null)) {
          throw new ValidationError("Listed effects require campaign visibility.");
        }
        if (scope === "library") await model.setLibraryHidden(db, id, hidden);
        else if (viewer.campaignId !== null) {
          await model.setCampaignFlag(db, id, viewer.campaignId, hidden);
          await model.advanceRevision(db, id);
        } else throw new ValidationError("A campaign is required.");
        break;
      }
      case "reset":
        if (homebrew || !row.official) throw missing();
        await model.savePreset(db, id, row.official, false);
        break;
    }
    return present(db, viewer, await requireEffect(db, viewer, id));
  }, "READ COMMITTED");
}

/** Trusted pack input only. The caller can install an entire pack in one transaction. */
export async function upsertCatalogEffect(db: PoolConnection, entry: model.CatalogEffect) {
  // Compare the JSON representation because undefined fields inherit and are absent on reload.
  const preset: unknown = JSON.parse(JSON.stringify(validated(entry.preset)));
  const row = await model.claimCatalogEffect(db, entry);
  const metadata = { ...row.metadata, ...entry.metadata };
  if (row.import_revision !== entry.importRevision || !isDeepStrictEqual(row.official, preset)
    || !isDeepStrictEqual(row.metadata, metadata)) {
    await model.refreshCatalogEffect(db, row.id, { ...entry, metadata });
  }
  return row.id;
}

async function choiceKey(db: PoolConnection, viewer: EffectAccess, entityId: number, effectId: number) {
  const { userId, campaignId, isGm } = viewer;
  if (campaignId === null) throw missing();
  const allowed = isGm
    ? await entityModel.getEntitySummaryById(viewer, entityId, db)
    : await canRead(db, entityId, { userId, campaignId, isGm });
  if (!allowed) throw missing();
  return { userId, campaignId, entityId, effectId };
}

export function getEffectChoice(viewer: EffectAccess, entityId: number, id: number) {
  return withReadSnapshot(dnd5ePool, async db => {
    await checkAccess(db, viewer, false);
    await requireEffect(db, viewer, id);
    return model.readChoice(db, await choiceKey(db, viewer, entityId, id));
  });
}

export function setEffectChoice(viewer: EffectAccess, entityId: number, id: number, choice: EffectChoice | null) {
  return withTransaction(dnd5ePool, async db => {
    const row = await lockVisible(db, viewer, id);
    const key = await choiceKey(db, viewer, entityId, id);
    if (choice) {
      const result = resolveEffectSnapshot(row.preset, { variantKey: choice.variantKey, overrides: choice.overrides });
      if (!result.ok) throw new ValidationError("Invalid effect defaults.", result.issues);
    }
    await model.writeChoice(db, key, choice);
  }, "READ COMMITTED");
}
