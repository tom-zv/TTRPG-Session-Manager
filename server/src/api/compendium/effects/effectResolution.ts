import type { PoolConnection } from "mysql2/promise";
import type { EffectContext, EffectSource } from "shared/DTO/effects/types.js";
import { effectContext } from "shared/domain/dnd5e/effects/suggestions.js";
import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { getEncounterDetailsById } from "src/api/encounters/encounterModel.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";
import { effectAccess } from "./effectAccess.js";
import { fetchEffects, hasCampaignAccess, lockEffect } from "./effectModel.js";
import { matches, matchSources, readSuggestionActor } from "./effectSuggestions.js";
import { projectPreset } from "./effectTransformer.js";

// The engine exposes only execute. The scoped catalog and sheet readers also need
// query on that same connection. Never fall back to a pool during expansion.
function isConnection(db: SqlExecutor): db is PoolConnection {
  return "query" in db && "release" in db && "commit" in db;
}

const unavailable = () => new Error("Effect unavailable. Review the preset and source and try again.");

/** The caller has locked the campaign, templates and sheets and checked control of the acting instance. */
export async function resolvePreset(
  db: SqlExecutor, encounterId: number, user: UserDB,
  intent: Extract<ApplicationIntent, { type: "preset" }>, templateId?: number,
): Promise<{ change: Extract<EffectChange, { type: "apply" }>; context?: EffectContext }> {
  if (!isConnection(db)) throw unavailable();
  const encounter = await getEncounterDetailsById(encounterId, db);
  if (encounter?.system !== "dnd5e") throw unavailable();
  const campaignId = encounter.campaign_id;
  const viewer = effectAccess(user, campaignId);
  if (!await hasCampaignAccess(db, viewer, true)) throw unavailable();
  await lockEffect(db, intent.presetId);
  const [row] = await fetchEffects(db, viewer, intent.presetId);
  if (!row || row.revision !== intent.revision) throw unavailable();

  const bindings = row.metadata.sourceBindings ?? [];
  const visible: EffectSource[] = [];
  const audience = { ...viewer, isGm: false };
  let publicText = row.owner_id === null ? !(row.campaign_hidden ?? row.is_hidden) : row.campaign_hidden === 0;
  for (const source of row.preset.sources ?? []) {
    const found = bindings.filter(binding => matches(source, binding));
    if (found.length > 1 || !await viewer.canReadSource?.(db, viewer, source, found[0])) continue;
    visible.push(source);
    if (viewer.isGm && !await viewer.canReadSource?.(db, audience, source, found[0])) publicText = false;
  }

  let context: EffectContext | undefined;
  if (typeof intent.source === "number") {
    if (templateId === undefined) throw unavailable();
    const actor = await readSuggestionActor(db, { ...viewer, campaignId }, templateId);
    if (!actor) throw unavailable();
    const grants = matchSources(actor, visible, bindings);
    // A stale suggestion must not silently become a manual application.
    if (row.preset.sources?.length && !grants.length) throw unavailable();
    context = effectContext(actor, grants);
  }

  // A private preview can include GM-only links. Replay carries no catalog
  // candidates, and protected text only when the table can read it too.
  const preset = structuredClone(projectPreset(row.preset, visible));
  delete preset.sources;
  if (!publicText) {
    delete preset.description;
    delete preset.reference;
    for (const variant of preset.variants ?? []) delete variant.rules.reference;
  }
  const { source, variantKey, targets, overrides, concentration } = intent;
  return { change: { type: "apply", preset, origin: { id: row.id, revision: row.revision },
    source, variantKey, targets, overrides, concentration }, context };
}
